'use strict';
/* Sobreviva à Noite — servidor multiplayer (HTTP + WebSocket, um processo só).
   Contas: nome + senha (hash scrypt). Persistência: Postgres via DATABASE_URL
   ou, sem ele, arquivo local data/accounts.json (efêmero no Render free). */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 3000;
const PUBLIC_DIR = path.join(__dirname, 'public');
const DATA_FILE = path.join(__dirname, 'data', 'accounts.json');

// ---------- Constantes do jogo ----------
const WORLD = { w: 2400, h: 1600 };
const BASE = { x: 1200, y: 800, w: 560, h: 400 }; // centro e tamanho do cercado
const DAY_LEN = 150, NIGHT_LEN = 120, CYCLE = DAY_LEN + NIGHT_LEN; // 2min30 / 2min
const MAX_NIGHT = 100;
const TREE_REGROW = 45; // segundos da mudinha até árvore adulta
const EGG_EVERY = 180;  // galinha bota ovo a cada 3 min
const COIN_EVERY = 120, COIN_AMOUNT = 5;
const SKIN_PRICES = [0, 20, 25, 50, 65, 75, 90, 100];
const SKINS = [];
['Explorador','Guarda da Floresta','Pescador','Pirata','Ninja','Cowboy','Astronauta','Rei da Floresta']
  .forEach((n, i) => SKINS.push({ id: 'm' + i, name: n, gender: 'm', price: SKIN_PRICES[i] }));
['Exploradora','Guarda da Floresta','Pescadora','Pirata','Ninja','Cowgirl','Astronauta','Rainha da Floresta']
  .forEach((n, i) => SKINS.push({ id: 'f' + i, name: n, gender: 'f', price: SKIN_PRICES[i] }));
const skinById = id => SKINS.find(s => s.id === id);

// ---------- Utilidades ----------
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const rand = (a, b) => a + Math.random() * (b - a);
const pick = arr => arr[Math.floor(Math.random() * arr.length)];
function seededRand(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }
const cleanName = n => String(n || '').trim().replace(/\s+/g, ' ').slice(0, 20);
const validName = n => /^[A-Za-zÀ-ÖØ-öø-ÿ0-9 _.-]{2,20}$/.test(n);

// ---------- Senhas (scrypt) ----------
function hashPassword(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(pw, salt, 64).toString('hex');
  return salt + ':' + hash;
}
function checkPassword(pw, stored) {
  try {
    const [salt, hash] = String(stored).split(':');
    const test = crypto.scryptSync(pw, salt, 64);
    return crypto.timingSafeEqual(test, Buffer.from(hash, 'hex'));
  } catch { return false; }
}

// ---------- Persistência de contas ----------
const accounts = new Map(); // chave: nome em minúsculas
let pool = null;
async function initStorage() {
  if (process.env.DATABASE_URL) {
    try {
      const { Pool } = require('pg'); // driver opcional/lazy
      pool = new Pool({ connectionString: process.env.DATABASE_URL,
        ssl: /localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL) ? false : { rejectUnauthorized: false } });
      await pool.query('CREATE TABLE IF NOT EXISTS accounts (name TEXT PRIMARY KEY, data JSONB NOT NULL)');
      const { rows } = await pool.query('SELECT name, data FROM accounts');
      for (const r of rows) accounts.set(r.name, r.data);
      console.log('[contas] Postgres conectado,', accounts.size, 'contas carregadas.');
      return;
    } catch (e) {
      console.error('[contas] Falha no Postgres, usando arquivo local:', e.message);
      pool = null;
    }
  }
  try {
    const raw = fs.readFileSync(DATA_FILE, 'utf8');
    for (const [k, v] of Object.entries(JSON.parse(raw))) accounts.set(k, v);
    console.log('[contas] Arquivo local,', accounts.size, 'contas carregadas.');
  } catch { console.log('[contas] Começando sem contas salvas (arquivo local).'); }
  if (!process.env.DATABASE_URL)
    console.warn('[contas] AVISO: sem DATABASE_URL as contas ficam em arquivo local. No Render free o disco é efêmero e as contas podem resetar em redeploy/sono. Veja o README.');
}
let saveTimer = null;
function saveAccounts() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    if (pool) {
      try {
        for (const [k, v] of accounts)
          await pool.query('INSERT INTO accounts(name,data) VALUES($1,$2) ON CONFLICT(name) DO UPDATE SET data=$2',
            [k, JSON.stringify(v)]);
      } catch (e) { console.error('[contas] erro ao salvar no Postgres:', e.message); }
    } else {
      try {
        fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
        fs.writeFileSync(DATA_FILE, JSON.stringify(Object.fromEntries(accounts)));
      } catch (e) { console.error('[contas] erro ao salvar arquivo:', e.message); }
    }
  }, 400);
}
function publicAccount(a) {
  return { name: a.name, coins: a.coins, skins: a.skins, equippedSkin: a.equippedSkin, record: a.record };
}
function newAccount(name, pw) {
  return { name, passHash: hashPassword(pw), coins: 0, skins: ['m0', 'f0'],
           equippedSkin: 'm0', record: 0, createdAt: Date.now() };
}

// ---------- Sessões ----------
const sessions = new Map(); // token -> chave da conta
function makeSession(key) {
  const token = crypto.randomBytes(32).toString('hex');
  sessions.set(token, key);
  return token;
}

// ---------- Mundo / salas ----------
let nextId = 1;
function fenceSegments() {
  // Trechos da cerca ao redor da base; o trecho do meio embaixo é o portão.
  const segs = [], step = 56;
  const x0 = BASE.x - BASE.w / 2, x1 = BASE.x + BASE.w / 2;
  const y0 = BASE.y - BASE.h / 2, y1 = BASE.y + BASE.h / 2;
  for (let x = x0; x < x1; x += step) segs.push({ x: x + step / 2, y: y0, horiz: true });
  const bottom = [];
  for (let x = x0; x < x1; x += step) bottom.push({ x: x + step / 2, y: y1, horiz: true });
  bottom.sort((a, b) => Math.abs(a.x - BASE.x) - Math.abs(b.x - BASE.x))[0].gate = true;
  segs.push(...bottom);
  for (let y = y0 + step; y < y1; y += step) segs.push({ x: x0, y: y + step / 2 - step / 2, horiz: false });
  for (let y = y0 + step; y < y1; y += step) segs.push({ x: x1, y: y + step / 2 - step / 2, horiz: false });
  return segs.map(s => ({ ...s, id: nextId++, hp: 100, maxHp: 100 }));
}
function makeWorld(seed) {
  const rnd = seededRand(seed);
  const trees = [], rocks = [];
  const farFromBase = (x, y) => Math.abs(x - BASE.x) > BASE.w / 2 + 70 || Math.abs(y - BASE.y) > BASE.h / 2 + 70;
  let guard = 0;
  while (trees.length < 90 && guard++ < 4000) { // quantidade moderada
    const x = 60 + rnd() * (WORLD.w - 120), y = 60 + rnd() * (WORLD.h - 120);
    if (!farFromBase(x, y)) continue;
    if (trees.some(t => Math.hypot(t.x - x, t.y - y) < 110)) continue;
    trees.push({ id: nextId++, x, y, hp: 3, fruit: rnd() < 0.35, regrowAt: 0, seed: Math.floor(rnd() * 1e9) });
  }
  guard = 0;
  while (rocks.length < 45 && guard++ < 3000) {
    const x = 60 + rnd() * (WORLD.w - 120), y = 60 + rnd() * (WORLD.h - 120);
    if (!farFromBase(x, y)) continue;
    rocks.push({ id: nextId++, x, y, hp: 3, regrowAt: 0 });
  }
  return { trees, rocks };
}
function spawnAnimal(room, kind) {
  // Nasce longe da base e dos jogadores (spawn baixo, sem poluir).
  for (let i = 0; i < 30; i++) {
    const x = rand(80, WORLD.w - 80), y = rand(80, WORLD.h - 80);
    if (Math.abs(x - BASE.x) < BASE.w / 2 + 120 && Math.abs(y - BASE.y) < BASE.h / 2 + 120) continue;
    const a = { id: nextId++, kind, x, y, dir: rand(0, Math.PI * 2), t: rand(1, 4),
                penned: false, carriedBy: null, eggAt: Date.now() + EGG_EVERY * 1000 };
    room.animals.push(a); return a;
  }
}
const ANIMAL_CAPS = { galinha: 4, ovelha: 3, vaca: 2 };
function makeRoom(code) {
  const room = {
    code, createdAt: Date.now(), players: new Map(), chat: [],
    fence: fenceSegments(), ...makeWorld(Math.floor(Math.random() * 1e9)),
    animals: [], eggs: [], attackers: [],
    cycleStart: Date.now(), night: 1, phase: 'dia', won: false,
    spawnQueue: 0, lastSpawn: 0, animalTimer: 0,
  };
  for (let i = 0; i < 3; i++) spawnAnimal(room, 'galinha');
  for (let i = 0; i < 2; i++) spawnAnimal(room, 'ovelha');
  spawnAnimal(room, 'vaca');
  return room;
}
const rooms = new Map();
function makeCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code;
  do { code = Array.from({ length: 6 }, () => chars[Math.floor(Math.random() * chars.length)]).join(''); }
  while (rooms.has(code));
  return code;
}
const insideBase = p => Math.abs(p.x - BASE.x) < BASE.w / 2 && Math.abs(p.y - BASE.y) < BASE.h / 2;

// Colisão com a cerca: jogador só passa pelo portão ou por trecho arrebentado.
function fenceBlocks(room, from, to, isPlayer) {
  for (const s of room.fence) {
    if (s.gate && isPlayer) continue;
    if (s.hp <= 0) continue;
    const half = 30;
    const box = s.horiz ? { x0: s.x - half, x1: s.x + half, y0: s.y - 12, y1: s.y + 12 }
                        : { x0: s.x - 12, x1: s.x + 12, y0: s.y - half, y1: s.y + half };
    if (to.x > box.x0 && to.x < box.x1 && to.y > box.y0 && to.y < box.y1) return s;
  }
  return null;
}
function moveEntity(room, e, dx, dy, isPlayer) {
  const nx = clamp(e.x + dx, 24, WORLD.w - 24);
  if (!fenceBlocks(room, e, { x: nx, y: e.y }, isPlayer)) e.x = nx;
  const ny = clamp(e.y + dy, 24, WORLD.h - 24);
  if (!fenceBlocks(room, e, { x: e.x, y: ny }, isPlayer)) e.y = ny;
}

// ---------- Simulação ----------
function phaseOf(room, now) {
  const t = ((now - room.cycleStart) / 1000) % CYCLE;
  return t < DAY_LEN ? { phase: 'dia', left: DAY_LEN - t } : { phase: 'noite', left: CYCLE - t };
}
function startNight(room) {
  const n = room.night;
  const wolves = Math.min(3 + Math.floor(n * 0.7), 26);
  const bears = Math.min(Math.floor(n / 3), 6);
  room.spawnQueue = wolves + bears;
  room.bearsQueued = bears;
  room.lastSpawn = 0;
  broadcast(room, { type: 'toast', text: `🌙 Noite ${n} de ${MAX_NIGHT}: lobos e ursos estão atacando a base!` });
}
function spawnAttacker(room) {
  const bear = room.bearsQueued > 0 && (room.spawnQueue <= room.bearsQueued || Math.random() < 0.25);
  if (bear) room.bearsQueued--;
  room.spawnQueue--;
  const ang = rand(0, Math.PI * 2), d = rand(520, 700);
  const n = room.night;
  room.attackers.push({
    id: nextId++, kind: bear ? 'urso' : 'lobo',
    x: clamp(BASE.x + Math.cos(ang) * d, 30, WORLD.w - 30),
    y: clamp(BASE.y + Math.sin(ang) * d, 30, WORLD.h - 30),
    hp: bear ? 60 + n * 4 : 24 + n * 2,
    speed: bear ? 62 : rand(95, 120),
    dmg: bear ? 9 + n * 0.25 : 3.5 + n * 0.12, // dano/s na cerca
    bite: bear ? 16 : 8, lastBite: 0,
  });
}
function tickRoom(room, now, dt) {
  const { phase } = phaseOf(room, now);
  if (phase !== room.phase) {
    if (phase === 'noite') startNight(room);
    else { // amanheceu
      room.attackers = []; room.spawnQueue = 0;
      for (const s of room.fence) if (s.hp > 0) s.hp = Math.min(s.maxHp, s.hp + 15);
      for (const p of room.players.values()) {
        const acc = accounts.get(p.key);
        if (acc && room.night > acc.record) { acc.record = room.night; saveAccounts(); }
      }
      if (room.night >= MAX_NIGHT && !room.won) {
        room.won = true;
        broadcast(room, { type: 'win' });
      } else {
        broadcast(room, { type: 'toast', text: `☀️ Vocês sobreviveram à noite ${room.night}!` });
        room.night = Math.min(MAX_NIGHT, room.night + 1);
      }
    }
    room.phase = phase;
  }

  // Jogadores: movimento, fome, moedas
  for (const p of room.players.values()) {
    const carrying = room.animals.find(a => a.carriedBy === p.id);
    const slow = carrying ? ({ galinha: 0.95, ovelha: 0.8, vaca: 0.58 })[carrying.kind] : 1;
    const sp = 215 * slow * dt;
    if (p.input.x || p.input.y) {
      const m = Math.hypot(p.input.x, p.input.y) || 1;
      moveEntity(room, p, p.input.x / m * sp, p.input.y / m * sp, true);
      p.dir = Math.atan2(p.input.y, p.input.x);
      p.moving = true;
    } else p.moving = false;
    if (carrying) { carrying.x = p.x; carrying.y = p.y - 6; }
    p.hunger = clamp(p.hunger - dt * (p.moving ? 0.32 : 0.22), 0, 100);
    if (p.hunger <= 0) p.hp = clamp(p.hp - dt * 1.2, 0, 100);
    if (insideBase(p) && phase === 'dia') p.hp = clamp(p.hp + dt * 1.5, 0, 100);
    if (p.hp <= 0) { // renasce na base
      p.hp = 60; p.hunger = Math.max(p.hunger, 40);
      p.x = BASE.x + rand(-60, 60); p.y = BASE.y + 40;
      send(p.ws, { type: 'toast', text: '💀 Você desmaiou e acordou na base.' });
    }
    if (now - p.coinAt >= COIN_EVERY * 1000) {
      p.coinAt = now;
      const acc = accounts.get(p.key);
      if (acc) { acc.coins += COIN_AMOUNT; saveAccounts(); send(p.ws, { type: 'account', account: publicAccount(acc) }); }
      send(p.ws, { type: 'toast', text: `🪙 +${COIN_AMOUNT} moedas` });
    }
  }

  // Árvores/pedras renascendo
  for (const t of room.trees) if (t.hp <= 0 && now >= t.regrowAt) { t.hp = 3; t.fruit = Math.random() < 0.35; }
  for (const r of room.rocks) if (r.hp <= 0 && now >= r.regrowAt) r.hp = 3;

  // Animais
  room.animalTimer -= dt;
  if (room.animalTimer <= 0) {
    room.animalTimer = 6;
    for (const [kind, cap] of Object.entries(ANIMAL_CAPS))
      if (room.animals.filter(a => a.kind === kind && !a.penned).length < cap) spawnAnimal(room, kind);
  }
  for (const a of room.animals) {
    if (a.carriedBy) continue;
    if (a.kind === 'galinha' && now >= a.eggAt) {
      a.eggAt = now + EGG_EVERY * 1000;
      room.eggs.push({ id: nextId++, x: a.x + rand(-14, 14), y: a.y + rand(-14, 14) });
    }
    a.t -= dt;
    if (a.t <= 0) { a.t = rand(1.5, 4); a.dir = rand(0, Math.PI * 2); a.walk = Math.random() < 0.6; }
    if (a.walk && phase === 'dia') {
      const sp = (a.kind === 'galinha' ? 42 : 30) * dt;
      const ox = a.x, oy = a.y;
      moveEntity(room, a, Math.cos(a.dir) * sp, Math.sin(a.dir) * sp, false);
      if (a.penned && !insideBase(a)) { a.x = ox; a.y = oy; a.dir += Math.PI; }
    }
  }
  // Pegar ovos andando por cima
  for (const p of room.players.values())
    room.eggs = room.eggs.filter(e => {
      if (dist(p, e) < 34) { p.inv.ovo++; send(p.ws, { type: 'toast', text: '🥚 Pegou um ovo!' }); return false; }
      return true;
    });

  // Atacantes da noite
  if (phase === 'noite' && room.spawnQueue > 0 && room.attackers.length < 12 && now - room.lastSpawn > 1600) {
    room.lastSpawn = now; spawnAttacker(room);
  }
  for (const at of room.attackers) {
    // Alvo: jogador alcançável (fora da base ou cerca arrebentada); senão, a cerca.
    let target = null, td = 1e9;
    for (const p of room.players.values()) {
      const d = dist(at, p);
      if (d < td && (!insideBase(p) || insideBase(at))) { td = d; target = p; }
    }
    if (target && td < 46) {
      if (now - at.lastBite > 900) {
        at.lastBite = now;
        target.hp = clamp(target.hp - at.bite, 0, 100);
        send(target.ws, { type: 'hurt' });
      }
      continue;
    }
    const goal = target && td < 900 && !insideBase(target) ? target : { x: BASE.x, y: BASE.y };
    const ang = Math.atan2(goal.y - at.y, goal.x - at.x);
    const ox = at.x, oy = at.y;
    moveEntity(room, at, Math.cos(ang) * at.speed * dt, Math.sin(ang) * at.speed * dt, false);
    if (Math.hypot(at.x - ox, at.y - oy) < at.speed * dt * 0.35) {
      // Travado na cerca: roe o trecho mais perto.
      let seg = null, sd = 1e9;
      for (const s of room.fence) { const d = dist(at, s); if (d < sd) { sd = d; seg = s; } }
      if (seg && sd < 90) seg.hp = Math.max(0, seg.hp - at.dmg * dt);
    }
  }
  room.attackers = room.attackers.filter(a => a.hp > 0);
}
function roomState(room, now) {
  const { phase, left } = phaseOf(room, now);
  return {
    type: 'state', code: room.code, phase, phaseLeft: Math.ceil(left),
    night: room.night, maxNight: MAX_NIGHT, won: room.won,
    attackersLeft: room.attackers.length + room.spawnQueue,
    fence: room.fence.map(s => ({ id: s.id, x: s.x, y: s.y, horiz: s.horiz, gate: !!s.gate, hp: Math.round(s.hp) })),
    trees: room.trees.map(t => ({ id: t.id, x: t.x, y: t.y, hp: t.hp, fruit: t.fruit,
      grow: t.hp > 0 ? 1 : clamp(1 - (t.regrowAt - now) / (TREE_REGROW * 1000), 0, 1) })),
    rocks: room.rocks.map(r => ({ id: r.id, x: r.x, y: r.y, hp: r.hp })),
    animals: room.animals.map(a => ({ id: a.id, kind: a.kind, x: Math.round(a.x), y: Math.round(a.y),
      penned: a.penned, carriedBy: a.carriedBy })),
    eggs: room.eggs,
    attackers: room.attackers.map(a => ({ id: a.id, kind: a.kind, x: Math.round(a.x), y: Math.round(a.y), hp: Math.round(a.hp) })),
    players: [...room.players.values()].map(p => ({
      id: p.id, name: p.name, x: Math.round(p.x), y: Math.round(p.y), dir: p.dir,
      hp: Math.round(p.hp), hunger: Math.round(p.hunger), skin: p.skin, moving: p.moving, inv: p.inv })),
  };
}

// ---------- Ações do jogador ----------
function doAction(room, p, now) {
  const carrying = room.animals.find(a => a.carriedBy === p.id);
  if (carrying) { // soltar o animal
    carrying.carriedBy = null;
    carrying.x = p.x + Math.cos(p.dir) * 40; carrying.y = p.y + Math.sin(p.dir) * 40;
    carrying.penned = insideBase(carrying);
    send(p.ws, { type: 'toast', text: carrying.penned ? '🏕️ Animal morando na base!' : 'Soltou o animal.' });
    return;
  }
  // Consertar cerca danificada por perto: 2 madeiras + 1 pedra
  const seg = room.fence.filter(s => !s.gate && s.hp < s.maxHp && dist(p, s) < 95)
                        .sort((a, b) => a.hp - b.hp)[0];
  if (seg) {
    if (p.inv.madeira >= 2 && p.inv.pedra >= 1) {
      p.inv.madeira -= 2; p.inv.pedra -= 1;
      seg.hp = Math.min(seg.maxHp, seg.hp + 85);
      send(p.ws, { type: 'toast', text: '🔨 Cerca consertada! (-2 madeiras, -1 pedra)' });
      broadcast(room, { type: 'event', kind: 'repair', by: p.name });
    } else send(p.ws, { type: 'toast', text: 'Faltam materiais: conserto custa 2 madeiras + 1 pedra.' });
    return;
  }
  // Bater em atacante perto
  const at = room.attackers.filter(a => dist(p, a) < 95).sort((a, b) => dist(p, a) - dist(p, b))[0];
  if (at) {
    at.hp -= 14;
    if (at.hp <= 0) { p.inv.carne += at.kind === 'urso' ? 3 : 1; send(p.ws, { type: 'toast', text: '🍖 Pegou carne!' }); }
    return;
  }
  // Pegar animal na mão
  const an = room.animals.filter(a => !a.carriedBy && dist(p, a) < 80)
                         .sort((a, b) => dist(p, a) - dist(p, b))[0];
  if (an) { an.carriedBy = p.id; an.penned = false; send(p.ws, { type: 'toast', text: `Pegou ${an.kind === 'vaca' ? 'a vaca' : an.kind === 'ovelha' ? 'a ovelha' : 'a galinha'} na mão!` }); return; }
  // Cortar árvore adulta
  const tree = room.trees.filter(t => t.hp > 0 && dist(p, t) < 85).sort((a, b) => dist(p, a) - dist(p, b))[0];
  if (tree) {
    tree.hp--;
    p.inv.madeira += 2;
    if (tree.fruit && tree.hp === 0) { p.inv.fruta += 2; tree.fruit = false; }
    if (tree.hp <= 0) { tree.regrowAt = now + TREE_REGROW * 1000; send(p.ws, { type: 'toast', text: '🌱 A floresta se renova: uma mudinha vai crescer aqui.' }); }
    return;
  }
  // Minerar pedra
  const rock = room.rocks.filter(r => r.hp > 0 && dist(p, r) < 85).sort((a, b) => dist(p, a) - dist(p, b))[0];
  if (rock) {
    rock.hp--; p.inv.pedra += 2;
    if (rock.hp <= 0) rock.regrowAt = now + 60000;
    return;
  }
  send(p.ws, { type: 'toast', text: 'Nada pra fazer aqui. Chegue perto de árvore, pedra, animal ou cerca danificada.' });
}
function doEat(p) {
  const foods = [['carne', 45, '🍖 Comeu carne'], ['ovo', 30, '🥚 Comeu ovo'], ['fruta', 22, '🍎 Comeu fruta']];
  for (const [k, v, msg] of foods) if (p.inv[k] > 0) {
    p.inv[k]--; p.hunger = clamp(p.hunger + v, 0, 100); p.hp = clamp(p.hp + 6, 0, 100);
    send(p.ws, { type: 'toast', text: msg }); return;
  }
  send(p.ws, { type: 'toast', text: 'Sem comida. Colha fruta, pegue ovos ou cace à noite.' });
}

// ---------- Rede ----------
function send(ws, obj) { if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj)); }
function broadcast(room, obj) { for (const p of room.players.values()) send(p.ws, obj); }

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css',
               '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };
function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', c => { data += c; if (data.length > 8192) { req.destroy(); reject(new Error('grande')); } });
    req.on('end', () => { try { resolve(JSON.parse(data || '{}')); } catch { reject(new Error('json')); } });
    req.on('error', reject);
  });
}
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const json = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
  if (url.pathname === '/health') return json(200, { ok: true, rooms: rooms.size });
  if (req.method === 'POST' && (url.pathname === '/api/register' || url.pathname === '/api/login')) {
    try {
      const body = await readBody(req);
      const name = cleanName(body.name), pw = String(body.password || '');
      if (!validName(name)) return json(400, { error: 'Nome inválido: use 2 a 20 letras/números.' });
      if (pw.length < 4 || pw.length > 64) return json(400, { error: 'Senha precisa ter de 4 a 64 caracteres.' });
      const key = name.toLowerCase();
      if (url.pathname === '/api/register') {
        if (accounts.has(key)) return json(409, { error: 'Esse nome já existe. Tente entrar ou escolha outro.' });
        accounts.set(key, newAccount(name, pw)); saveAccounts();
      } else {
        const acc = accounts.get(key);
        if (!acc || !checkPassword(pw, acc.passHash)) return json(401, { error: 'Nome ou senha errados.' });
      }
      const acc = accounts.get(key);
      return json(200, { token: makeSession(key), account: publicAccount(acc), skins: SKINS });
    } catch { return json(400, { error: 'Pedido inválido.' }); }
  }
  // Arquivos estáticos (só dentro de public/)
  const rel = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
  const file = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!file.startsWith(PUBLIC_DIR)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('Não encontrado'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream',
                         'Cache-Control': 'no-cache' });
    res.end(data);
  });
});

const wss = new WebSocketServer({ server, maxPayload: 4096 });
wss.on('connection', ws => {
  let player = null, room = null, msgCount = 0, msgWindow = Date.now();
  ws.on('message', raw => {
    const now = Date.now();
    if (now - msgWindow > 1000) { msgWindow = now; msgCount = 0; }
    if (++msgCount > 60) return; // anti-spam simples
    let m; try { m = JSON.parse(raw); } catch { return; }
    if (!m || typeof m.type !== 'string') return;

    if (m.type === 'join') {
      const key = sessions.get(String(m.token || ''));
      const acc = key && accounts.get(key);
      if (!acc) return send(ws, { type: 'error', error: 'Sessão expirada. Entre de novo.' });
      let code = String(m.code || '').trim().toUpperCase();
      if (m.create || !code) { code = makeCode(); room = makeRoom(code); rooms.set(code, room); }
      else {
        room = rooms.get(code);
        if (!room) return send(ws, { type: 'error', error: 'Sala não encontrada. Confira o código.' });
        if (room.players.size >= 8) return send(ws, { type: 'error', error: 'Sala cheia (máx. 8 jogadores).' });
      }
      player = { id: nextId++, key, name: acc.name, ws, x: BASE.x + rand(-90, 90), y: BASE.y + rand(-40, 90),
                 dir: 0, hp: 100, hunger: 100, skin: acc.equippedSkin, moving: false,
                 input: { x: 0, y: 0 }, coinAt: now,
                 inv: { madeira: 0, pedra: 0, fruta: 0, ovo: 0, carne: 0 } };
      room.players.set(player.id, player);
      send(ws, { type: 'joined', code, playerId: player.id, world: WORLD, base: BASE,
                 account: publicAccount(acc), skins: SKINS, chat: room.chat.slice(-30) });
      broadcast(room, { type: 'toast', text: `👋 ${player.name} entrou na sala!` });
      return;
    }
    if (!player || !room) return;
    const acc = accounts.get(player.key);
    switch (m.type) {
      case 'input': {
        const x = clamp(Number(m.x) || 0, -1, 1), y = clamp(Number(m.y) || 0, -1, 1);
        player.input = { x, y };
        break;
      }
      case 'action': doAction(room, player, now); break;
      case 'eat': doEat(player); break;
      case 'chat': {
        const text = String(m.text || '').replace(/\s+/g, ' ').trim().slice(0, 140);
        if (!text) break;
        const entry = { name: player.name, text, at: now };
        room.chat.push(entry); if (room.chat.length > 60) room.chat.shift();
        broadcast(room, { type: 'chat', ...entry });
        break;
      }
      case 'buySkin': case 'equipSkin': {
        const skin = skinById(String(m.skinId || ''));
        if (!skin || !acc) break;
        if (!acc.skins.includes(skin.id)) {
          if (m.type !== 'buySkin') break;
          if (acc.coins < skin.price)
            { send(ws, { type: 'toast', text: `Faltam ${skin.price - acc.coins} moedas pra essa skin.` }); break; }
          acc.coins -= skin.price; acc.skins.push(skin.id);
        }
        acc.equippedSkin = skin.id; player.skin = skin.id; saveAccounts();
        send(ws, { type: 'account', account: publicAccount(acc) });
        send(ws, { type: 'toast', text: `👕 Skin equipada: ${skin.name}` });
        break;
      }
    }
  });
  ws.on('close', () => {
    if (room && player) {
      const carried = room.animals.find(a => a.carriedBy === player.id);
      if (carried) carried.carriedBy = null;
      room.players.delete(player.id);
      broadcast(room, { type: 'toast', text: `${player.name} saiu da sala.` });
      if (room.players.size === 0) setTimeout(() => { if (room.players.size === 0) rooms.delete(room.code); }, 5 * 60 * 1000);
    }
  });
});

// Loop principal: simula a 10x/s e manda o estado pra todo mundo.
let lastTick = Date.now();
setInterval(() => {
  const now = Date.now();
  const dt = clamp((now - lastTick) / 1000, 0, 0.5);
  lastTick = now;
  for (const room of rooms.values()) {
    if (room.players.size === 0) continue;
    tickRoom(room, now, dt);
    broadcast(room, roomState(room, now));
  }
}, 100);

initStorage().then(() => server.listen(PORT, () =>
  console.log(`Sobreviva à Noite multiplayer rodando na porta ${PORT}`)));
