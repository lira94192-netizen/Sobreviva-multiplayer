'use strict';
/* Sobreviva à Noite — servidor multiplayer (HTTP + WebSocket, um processo só).
   Versão completa: crafts, mochila/hotbar, minérios, armaduras, casas
   abandonadas, animais, cozinha e as 100 noites — tudo autoritativo aqui
   no servidor, pra todos os jogadores verem o mesmo mundo.
   Contas: nome + senha (hash scrypt). Persistência: Postgres via
   DATABASE_URL ou, sem ele, arquivo local data/accounts.json
   (efêmero no Render free). */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 3000;
const PUBLIC_DIR = path.join(__dirname, 'public');
const DATA_FILE = path.join(__dirname, 'data', 'accounts.json');

// ---------- Constantes do jogo ----------
const WORLD = { w: 4800, h: 3500 };
const BASE = { x: 2400, y: 1750, w: 560, h: 400 }; // centro e tamanho do cercado
const DAY_LEN = 150, NIGHT_LEN = 120, CYCLE = DAY_LEN + NIGHT_LEN; // 2min30 / 2min
const MAX_NIGHT = 100;
const TREE_REGROW = 45;  // segundos do toco até árvore adulta
const EGG_EVERY = 180;   // galinha bota ovo a cada 3 min
const COIN_EVERY = 120, COIN_AMOUNT = 5;
const SKIN_PRICES = [0, 20, 25, 50, 65, 75, 90, 100];
const SKINS = [];
['Explorador','Guarda da Floresta','Pescador','Pirata','Ninja','Cowboy','Astronauta','Rei da Floresta']
  .forEach((n, i) => SKINS.push({ id: 'm' + i, name: n, gender: 'm', price: SKIN_PRICES[i] }));
['Exploradora','Guarda da Floresta','Pescadora','Pirata','Ninja','Cowgirl','Astronauta','Rainha da Floresta']
  .forEach((n, i) => SKINS.push({ id: 'f' + i, name: n, gender: 'f', price: SKIN_PRICES[i] }));
const skinById = id => SKINS.find(s => s.id === id);

const LEVEL_NAMES = ['', 'madeira', 'pedra', 'ferro'];
const ITEMS = {
  machado: { name: 'Machado', icon: '🪓' }, picareta: { name: 'Picareta', icon: '⛏️' },
  espada: { name: 'Espada', icon: '🗡️' }, lanca: { name: 'Lança', icon: '🔱' },
  arco: { name: 'Arco', icon: '🏹' }, escudo: { name: 'Escudo', icon: '🛡️' },
  tocha: { name: 'Tocha', icon: '🔦' }, curativo: { name: 'Curativo', icon: '🩹' },
};
const RES_NAMES = { madeira:'madeira', pedra:'pedra', fruta:'fruta', ovo:'ovo', carne:'carne',
  coxa:'coxa de frango', pena:'pena', couro:'couro', la:'lã', cobre:'cobre', ferro:'ferro',
  ouro:'ouro', diamante:'diamante', flecha:'flecha', carneAssada:'carne assada',
  coxaAssada:'coxa assada', ovoFrito:'ovo frito' };
const ARMOR = { couro: 0.10, cobre: 0.18, ferro: 0.32, ouro: 0.45, diamante: 0.60 };
const CLOTHES = { couro: 0.20, la: 0.30 }; // redução do gasto de fome

/* Receitas do menu Criar (dentro da mochila). level = nível da ferramenta
   (1 madeira, 2 pedra, 3 ferro); pra melhorar precisa ter o nível anterior. */
const RECIPES = [
  { id:'machado1', kind:'machado', level:1, cost:{ madeira:3 }, desc:'Corta árvores rápido. Bater de mão machuca!' },
  { id:'machado2', kind:'machado', level:2, cost:{ madeira:2, pedra:3 }, desc:'Machado de pedra: corta mais rápido.' },
  { id:'machado3', kind:'machado', level:3, cost:{ madeira:2, ferro:3 }, desc:'Machado de ferro: o melhor pra madeira.' },
  { id:'picareta1', kind:'picareta', level:1, cost:{ madeira:3 }, desc:'Minera pedras. Bater de mão machuca!' },
  { id:'picareta2', kind:'picareta', level:2, cost:{ madeira:2, pedra:3 }, desc:'Picareta de pedra: minera cobre e ferro.' },
  { id:'picareta3', kind:'picareta', level:3, cost:{ madeira:2, ferro:3 }, desc:'Picareta de ferro: minera ouro e diamante.' },
  { id:'espada1', kind:'espada', level:1, cost:{ madeira:4 }, desc:'Bate em todos os lobos ao redor.' },
  { id:'espada2', kind:'espada', level:2, cost:{ madeira:2, pedra:3 }, desc:'Espada de pedra: dano em área maior.' },
  { id:'espada3', kind:'espada', level:3, cost:{ madeira:2, ferro:3 }, desc:'Espada de ferro: terror dos lobos.' },
  { id:'lanca', kind:'lanca', cost:{ madeira:4, pedra:2 }, desc:'Alcance maior, dano forte num alvo só.' },
  { id:'arco', kind:'arco', cost:{ madeira:4, pena:2 }, give:{ flecha:5 }, desc:'Atira de longe com mira automática. Vem com 5 flechas.' },
  { id:'flechas', name:'Flechas ×5', icon:'🏹', give:{ flecha:5 }, cost:{ madeira:2, pedra:1, pena:1 }, desc:'Munição pro arco (penas vêm das galinhas).' },
  { id:'escudo1', kind:'escudo', level:1, cost:{ madeira:5 }, desc:'Na mão, bloqueia parte das mordidas.' },
  { id:'escudo2', kind:'escudo', level:2, cost:{ madeira:2, pedra:4 }, desc:'Escudo de pedra: bloqueia mais.' },
  { id:'escudo3', kind:'escudo', level:3, cost:{ madeira:2, ferro:4 }, desc:'Escudo de ferro: bloqueia muito.' },
  { id:'tocha', kind:'tocha', cost:{ madeira:3 }, desc:'Ilumina a noite por 3 minutos.' },
  { id:'fogueira', name:'Fogueira', icon:'🔥', place:'campfire', cost:{ madeira:8, pedra:4 }, desc:'Coloca uma fogueira onde você está: assa carne, coxa e ovo.' },
  { id:'curativo', kind:'curativo', stack:true, cost:{ la:2, fruta:1 }, desc:'Na mão + Ação: recupera 35 de vida.' },
  { id:'armadura_couro', name:'Armadura de Couro', icon:'🥋', armor:'couro', cost:{ couro:5 }, desc:'Primeira armadura: -10% de dano. Couro vem da vaca.' },
  { id:'armadura_cobre', name:'Armadura de Cobre', icon:'🛡️', armor:'cobre', cost:{ cobre:6 }, desc:'-18% de dano das mordidas.' },
  { id:'armadura_ferro', name:'Armadura de Ferro', icon:'🛡️', armor:'ferro', cost:{ ferro:6 }, desc:'-32% de dano das mordidas.' },
  { id:'armadura_ouro', name:'Armadura de Ouro', icon:'👑', armor:'ouro', cost:{ ouro:6 }, desc:'-45% de dano das mordidas.' },
  { id:'armadura_diamante', name:'Armadura de Diamante', icon:'💎', armor:'diamante', cost:{ diamante:5 }, desc:'-60% de dano. A melhor de todas!' },
  { id:'roupa_couro', name:'Roupa de Couro', icon:'🧥', clothes:'couro', cost:{ couro:4 }, desc:'Fome desce 20% mais devagar.' },
  { id:'roupa_la', name:'Roupa de Lã', icon:'🧶', clothes:'la', cost:{ la:4 }, desc:'Fome desce 30% mais devagar. Lã vem da ovelha.' },
];
for (const r of RECIPES) {
  if (r.kind && !r.name) r.name = ITEMS[r.kind].name + (r.level ? ' de ' + LEVEL_NAMES[r.level] : '');
  if (!r.icon) r.icon = ITEMS[r.kind] ? ITEMS[r.kind].icon : '✨';
}
const recipeById = id => RECIPES.find(r => r.id === id);

// ---------- Utilidades ----------
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const rand = (a, b) => a + Math.random() * (b - a);
function seededRand(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }
const cleanName = n => String(n || '').trim().replace(/\s+/g, ' ').slice(0, 20);
const validName = n => /^[A-Za-zÀ-ÖØ-öø-ÿ0-9 _.-]{2,20}$/.test(n);
const costText = cost => Object.entries(cost).map(([k, v]) => `${v} ${RES_NAMES[k] || k}`).join(' + ');

// ---------- Senhas (scrypt) ----------
function hashPassword(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  return salt + ':' + crypto.scryptSync(pw, salt, 64).toString('hex');
}
function checkPassword(pw, stored) {
  try {
    const [salt, hash] = String(stored).split(':');
    return crypto.timingSafeEqual(crypto.scryptSync(pw, salt, 64), Buffer.from(hash, 'hex'));
  } catch { return false; }
}

// ---------- Persistência de contas ----------
const accounts = new Map();
let pool = null;
async function initStorage() {
  if (process.env.DATABASE_URL) {
    try {
      const { Pool } = require('pg');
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
const sessions = new Map();
function makeSession(key) {
  const token = crypto.randomBytes(32).toString('hex');
  sessions.set(token, key);
  return token;
}

// ---------- Mundo / salas ----------
let nextId = 1;
function fenceSegments() {
  const segs = [], step = 56;
  const x0 = BASE.x - BASE.w / 2, x1 = BASE.x + BASE.w / 2;
  const y0 = BASE.y - BASE.h / 2, y1 = BASE.y + BASE.h / 2;
  for (let x = x0; x < x1; x += step) segs.push({ x: x + step / 2, y: y0, horiz: true });
  const bottom = [];
  for (let x = x0; x < x1; x += step) bottom.push({ x: x + step / 2, y: y1, horiz: true });
  const byCenter = [...bottom].sort((a, b) => Math.abs(a.x - BASE.x) - Math.abs(b.x - BASE.x));
  byCenter[0].gate = true; byCenter[1].gate = true; byCenter[0].gateMain = true;
  segs.push(...bottom);
  for (let y = y0 + step; y < y1; y += step) segs.push({ x: x0, y, horiz: false });
  for (let y = y0 + step; y < y1; y += step) segs.push({ x: x1, y, horiz: false });
  return segs.map(s => ({ ...s, id: nextId++, hp: 100, maxHp: 100 }));
}
const farFromBase = (x, y, m = 90) =>
  Math.abs(x - BASE.x) > BASE.w / 2 + m || Math.abs(y - BASE.y) > BASE.h / 2 + m;

function makeWorld(seed) {
  const rnd = seededRand(seed);
  const trees = [], rocks = [], ores = [], houses = [];
  const place = (minDist, others) => {
    for (let i = 0; i < 300; i++) {
      const x = 70 + rnd() * (WORLD.w - 140), y = 70 + rnd() * (WORLD.h - 140);
      if (!farFromBase(x, y)) continue;
      if (others.some(o => Math.hypot(o.x - x, o.y - y) < minDist)) continue;
      return { x: Math.round(x), y: Math.round(y) };
    }
    return null;
  };
  // ~170 árvores bem espalhadas (tela limpa), renascem em ~45s
  for (let i = 0; i < 170; i++) { const p = place(150, trees); if (p)
    trees.push({ id: nextId++, ...p, hp: 5, fruit: rnd() < 0.35, regrowAt: 0 }); }
  for (let i = 0; i < 70; i++) { const p = place(170, rocks); if (p)
    rocks.push({ id: nextId++, ...p, hp: 5, regrowAt: 0 }); }
  // Minérios: cobre comum, ferro, ouro raro, diamante raríssimo
  const orePlan = [['cobre', 36], ['ferro', 28], ['ouro', 12], ['diamante', 6]];
  for (const [kind, n] of orePlan) for (let i = 0; i < n; i++) {
    const p = place(200, ores); if (p) ores.push({ id: nextId++, kind, ...p, hp: 5, regrowAt: 0 });
  }
  // 14 casas abandonadas quebradas, longe da base e umas das outras
  for (let i = 0; i < 14; i++) {
    const p = place(620, houses); if (!p) continue;
    houses.push({ id: nextId++, ...p, w: 150, h: 118, variant: Math.floor(rnd() * 4), looted: false });
  }
  return { trees, rocks, ores, houses };
}

/* Animais: spawn baixo (teto ~17 no mapa, começa com 10 bem espalhados,
   reposição lenta e longe) pra não poluir a tela. */
const ANIMAL_DEFS = {
  coelho:  { hp: 10,  speed: 46, flee: 165, cap: 4, drops: { carne: 1 } },
  veado:   { hp: 26,  speed: 40, flee: 150, cap: 3, drops: { carne: 3 } },
  galinha: { hp: 10,  speed: 42, flee: 95,  cap: 4, drops: { coxa: 1 }, carry: true },
  vaca:    { hp: 38,  speed: 28, flee: 0,   cap: 2, drops: { carne: 2, couro: 2 }, carry: true },
  ovelha:  { hp: 26,  speed: 32, flee: 0,   cap: 3, drops: { carne: 1, la: 2 }, carry: true },
  urso:    { hp: 130, speed: 58, flee: 0,   cap: 1, drops: { carne: 5 } },
};
function spawnAnimal(room, kind, far = true) {
  const players = [...room.players.values()];
  for (let i = 0; i < 40; i++) {
    const x = rand(90, WORLD.w - 90), y = rand(90, WORLD.h - 90);
    if (!farFromBase(x, y, 160)) continue;
    if (far && players.some(p => Math.hypot(p.x - x, p.y - y) < 750)) continue;
    if (room.houses.some(h => Math.abs(h.x - x) < 120 && Math.abs(h.y - y) < 100)) continue;
    const a = { id: nextId++, kind, x, y, hp: ANIMAL_DEFS[kind].hp,
      dir: rand(0, Math.PI * 2), t: rand(1, 4), walk: false,
      penned: false, carriedBy: null, aggro: false, lastBite: 0,
      eggAt: Date.now() + EGG_EVERY * 1000 };
    room.animals.push(a); return a;
  }
  return null;
}
function makeRoom(code) {
  const room = {
    code, createdAt: Date.now(), players: new Map(), chat: [],
    fence: fenceSegments(), ...makeWorld(Math.floor(Math.random() * 1e9)),
    animals: [], eggs: [], attackers: [], campfires: [],
    cycleStart: Date.now() - 10000, // começa de manhã: dia 1 tem 2min20
    night: 1, phase: 'dia', won: false,
    spawnQueue: 0, bearsQueued: 0, lastSpawn: 0, animalTimer: 5,
  };
  // Começa com 10 animais bem espalhados (urso só aparece depois)
  for (const [kind, n] of [['coelho',2],['veado',2],['galinha',3],['vaca',1],['ovelha',2]])
    for (let i = 0; i < n; i++) spawnAnimal(room, kind, false);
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

// ---------- Jogador / inventário ----------
function emptyInv() {
  return { madeira:0, pedra:0, fruta:0, ovo:0, carne:0, coxa:0, pena:0, couro:0, la:0,
           cobre:0, ferro:0, ouro:0, diamante:0, flecha:0,
           carneAssada:0, coxaAssada:0, ovoFrito:0 };
}
function makePlayer(key, name, ws, skin) {
  return { id: nextId++, key, name, ws,
    x: BASE.x + rand(-90, 90), y: BASE.y + rand(-40, 90), dir: 0,
    hp: 100, hunger: 100, skin: skin || 'm0', moving: false, running: false,
    input: { x: 0, y: 0 }, coinAt: Date.now(), lastAction: 0, warnedBareHand: false,
    inv: emptyInv(),
    hotbar: [null, null, null, null],          // 4 espaços (+ Mão + mochila na tela)
    backpack: [null, null, null, null, null],  // 5 espaços dentro da mochila
    equipped: null,                            // null = mão vazia
    armor: null, clothes: null };
}
function findItem(p, kind) {
  for (const area of ['hotbar', 'backpack']) {
    const index = p[area].findIndex(it => it && it.kind === kind);
    if (index >= 0) return { area, index, item: p[area][index] };
  }
  return null;
}
const equippedItem = p => p.equipped ? (findItem(p, p.equipped) || {}).item || null : null;
function addItem(p, item) {
  // Item novo: primeiro espaço livre da barra, já equipado; se cheia, mochila.
  const hi = p.hotbar.indexOf(null);
  if (hi >= 0) { p.hotbar[hi] = item; p.equipped = item.kind; return 'hotbar'; }
  const bi = p.backpack.indexOf(null);
  if (bi >= 0) { p.backpack[bi] = item; return 'backpack'; }
  return null;
}
function removeItem(p, kind) {
  const f = findItem(p, kind);
  if (f) p[f.area][f.index] = null;
  if (p.equipped === kind) p.equipped = null;
}
/* Tocar num item da barra equipa na mão (nunca abre o Criar);
   tocar de novo, ou na Mão, guarda e fica de mão vazia. */
function equipHotbar(p, index) {
  if (index === -1) { p.equipped = null; return true; } // slot da Mão
  const item = p.hotbar[index];
  if (!item) return false;
  p.equipped = p.equipped === item.kind ? null : item.kind;
  return true;
}
/* Dentro da mochila: tocar num item de lá manda pra barra (e equipa);
   tocar num da barra guarda na mochila. Se o destino estiver cheio, troca. */
function moveItem(p, from, index) {
  if (from !== 'hotbar' && from !== 'backpack') return false;
  const item = p[from][index];
  if (!item) return false;
  const to = from === 'hotbar' ? 'backpack' : 'hotbar';
  const free = p[to].indexOf(null);
  if (free >= 0) { p[to][free] = item; p[from][index] = null; }
  else { // troca com o primeiro do destino (ou com o equipado, indo pra barra)
    let swap = 0;
    if (to === 'hotbar' && p.equipped)
      swap = Math.max(0, p.hotbar.findIndex(it => it && it.kind === p.equipped));
    const other = p[to][swap];
    p[to][swap] = item; p[from][index] = other;
    if (other && p.equipped === other.kind) p.equipped = null;
  }
  if (to === 'hotbar') p.equipped = item.kind;
  else if (p.equipped === item.kind) p.equipped = null;
  return true;
}
function hungerRate(p) {
  // Fome lenta: barra cheia dura ~6min25 andando, ~3min53 correndo.
  let rate = p.running ? 0.43 : p.moving ? 0.26 : 0.15;
  if (p.clothes) rate *= 1 - (CLOTHES[p.clothes] || 0);
  if (p.hp < 100) rate *= 1.5; // machucado sente fome mais rápido
  return rate;
}
function damageAfterArmor(p, raw) {
  let dmg = raw * (1 - (ARMOR[p.armor] || 0));
  const eq = equippedItem(p);
  if (eq && eq.kind === 'escudo') dmg *= 1 - [0, 0.20, 0.32, 0.45][eq.level || 1];
  return dmg;
}

// ---------- Colisão / movimento ----------
function fenceBlocks(room, to, isPlayer) {
  for (const s of room.fence) {
    if (s.gate && isPlayer) continue;
    if (s.hp <= 0) continue;
    const half = s.horiz ? 30 : 46;
    const box = s.horiz ? { x0: s.x - half, x1: s.x + half, y0: s.y - 12, y1: s.y + 12 }
                        : { x0: s.x - 12, x1: s.x + 12, y0: s.y - half, y1: s.y + half };
    if (to.x > box.x0 && to.x < box.x1 && to.y > box.y0 && to.y < box.y1) return s;
  }
  return null;
}
function houseBlocks(room, to) {
  return room.houses.some(h => Math.abs(to.x - h.x) < h.w / 2 + 14 && Math.abs(to.y - h.y) < h.h / 2 + 14);
}
function moveEntity(room, e, dx, dy, isPlayer) {
  const nx = clamp(e.x + dx, 24, WORLD.w - 24);
  if (!fenceBlocks(room, { x: nx, y: e.y }, isPlayer) && !houseBlocks(room, { x: nx, y: e.y })) e.x = nx;
  const ny = clamp(e.y + dy, 24, WORLD.h - 24);
  if (!fenceBlocks(room, { x: e.x, y: ny }, isPlayer) && !houseBlocks(room, { x: e.x, y: ny })) e.y = ny;
}
function send(ws, obj) { if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj)); }
function broadcast(room, obj) { for (const p of room.players.values()) send(p.ws, obj); }
const toast = (p, text) => send(p.ws, { type: 'toast', text });

// ---------- Simulação ----------
function phaseOf(room, now) {
  const t = ((now - room.cycleStart) / 1000) % CYCLE;
  return t < DAY_LEN ? { phase: 'dia', left: DAY_LEN - t } : { phase: 'noite', left: CYCLE - t };
}
function startNight(room) {
  const n = Math.min(room.night, MAX_NIGHT);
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
  const ang = rand(0, Math.PI * 2), d = rand(520, 720);
  const n = Math.min(room.night, MAX_NIGHT);
  room.attackers.push({
    id: nextId++, kind: bear ? 'urso' : 'lobo',
    x: clamp(BASE.x + Math.cos(ang) * d, 30, WORLD.w - 30),
    y: clamp(BASE.y + Math.sin(ang) * d, 30, WORLD.h - 30),
    hp: bear ? 60 + n * 4 : 24 + n * 2, maxHp: bear ? 60 + n * 4 : 24 + n * 2,
    speed: bear ? 62 : rand(95, 120),
    dmg: bear ? 9 + n * 0.25 : 3.5 + n * 0.12,
    bite: bear ? 16 : 8, lastBite: 0,
  });
}
function bitePlayer(room, target, raw, now) {
  const dmg = damageAfterArmor(target, raw);
  target.hp = clamp(target.hp - dmg, 0, 100);
  send(target.ws, { type: 'hurt', amount: Math.round(dmg) });
}
function tickRoom(room, now, dt) {
  const { phase } = phaseOf(room, now);
  if (phase !== room.phase) {
    if (phase === 'noite') startNight(room);
    else {
      room.attackers = []; room.spawnQueue = 0;
      for (const s of room.fence) if (s.hp > 0) s.hp = Math.min(s.maxHp, s.hp + 15);
      for (const p of room.players.values()) {
        const acc = accounts.get(p.key);
        if (acc && Math.min(room.night, MAX_NIGHT) > acc.record) {
          acc.record = Math.min(room.night, MAX_NIGHT); saveAccounts();
        }
      }
      if (room.night >= MAX_NIGHT && !room.won) {
        room.won = true;
        broadcast(room, { type: 'win' });
      } else if (!room.won) {
        broadcast(room, { type: 'toast', text: `☀️ Vocês sobreviveram à noite ${room.night}!` });
      }
      room.night++;
    }
    room.phase = phase;
  }

  for (const p of room.players.values()) {
    const carrying = room.animals.find(a => a.carriedBy === p.id);
    const slow = carrying ? ({ galinha: 0.95, ovelha: 0.8, vaca: 0.58 })[carrying.kind] : 1;
    const mag = Math.hypot(p.input.x, p.input.y);
    p.running = mag > 0.85 && !carrying;
    const sp = (p.running ? 292 : 212) * slow * dt;
    if (mag > 0.08) {
      moveEntity(room, p, p.input.x / mag * sp, p.input.y / mag * sp, true);
      p.dir = Math.atan2(p.input.y, p.input.x);
      p.moving = true;
    } else p.moving = false;
    if (carrying) { carrying.x = p.x; carrying.y = p.y - 6; }
    p.hunger = clamp(p.hunger - dt * hungerRate(p), 0, 100);
    if (p.hunger <= 0) p.hp = clamp(p.hp - dt * 1.2, 0, 100);
    if (insideBase(p) && phase === 'dia') p.hp = clamp(p.hp + dt * 1.5, 0, 100);
    // Tocha apaga depois de 3 minutos
    const torch = findItem(p, 'tocha');
    if (torch && torch.item.expiresAt && now > torch.item.expiresAt) {
      removeItem(p, 'tocha');
      toast(p, '🔦 A tocha apagou. Faça outra na mochila > Criar.');
    }
    if (p.hp <= 0) {
      p.hp = 60; p.hunger = Math.max(p.hunger, 40);
      p.x = BASE.x + rand(-60, 60); p.y = BASE.y + 40;
      const carried = room.animals.find(a => a.carriedBy === p.id);
      if (carried) carried.carriedBy = null;
      toast(p, '💀 Você desmaiou e acordou na base.');
    }
    if (now - p.coinAt >= COIN_EVERY * 1000) {
      p.coinAt = now;
      const acc = accounts.get(p.key);
      if (acc) { acc.coins += COIN_AMOUNT; saveAccounts(); send(p.ws, { type: 'account', account: publicAccount(acc) }); }
      toast(p, `🪙 +${COIN_AMOUNT} moedas`);
    }
  }

  for (const t of room.trees) if (t.hp <= 0 && now >= t.regrowAt) { t.hp = 5; t.fruit = Math.random() < 0.35; }
  for (const r of [...room.rocks, ...room.ores]) if (r.hp <= 0 && now >= r.regrowAt) r.hp = 5;

  // Reposição lenta de animais: no máximo 1 a cada 5s, nascendo longe
  room.animalTimer -= dt;
  if (room.animalTimer <= 0) {
    room.animalTimer = 5;
    const missing = Object.entries(ANIMAL_DEFS)
      .filter(([kind, def]) => room.animals.filter(a => a.kind === kind && !a.penned && !a.carriedBy).length < def.cap)
      .map(([kind]) => kind);
    if (missing.length) spawnAnimal(room, missing[Math.floor(Math.random() * missing.length)]);
  }
  const players = [...room.players.values()];
  for (const a of room.animals) {
    if (a.carriedBy) continue;
    if (a.kind === 'galinha' && now >= a.eggAt) {
      a.eggAt = now + EGG_EVERY * 1000;
      if (room.eggs.length < 40)
        room.eggs.push({ id: nextId++, x: Math.round(a.x + rand(-14, 14)), y: Math.round(a.y + rand(-14, 14)) });
    }
    const def = ANIMAL_DEFS[a.kind];
    let nearest = null, nd = 1e9;
    for (const p of players) { const d = dist(a, p); if (d < nd) { nd = d; nearest = p; } }
    if (a.kind === 'urso' && (a.aggro || nd < 240) && nearest && phase === 'dia') {
      // Urso selvagem: perigoso, ataca quem chega perto ou bate nele
      if (nd < 52) {
        if (now - a.lastBite > 1000) { a.lastBite = now; bitePlayer(room, nearest, 15, now); }
      } else {
        const ang = Math.atan2(nearest.y - a.y, nearest.x - a.x);
        const ox = a.x, oy = a.y;
        moveEntity(room, a, Math.cos(ang) * 118 * dt, Math.sin(ang) * 118 * dt, false);
        if (Math.hypot(a.x - ox, a.y - oy) < 118 * dt * 0.35) {
          let seg = null, sd = 1e9;
          for (const s of room.fence) { if (s.gate) continue; const d = dist(a, s); if (d < sd) { sd = d; seg = s; } }
          if (seg && sd < 95 && seg.hp > 0) seg.hp = Math.max(0, seg.hp - 11 * dt);
        }
      }
      continue;
    }
    if (phase === 'noite' && a.kind !== 'urso') continue; // pacíficos dormem à noite
    if (def.flee && nearest && nd < 170 && !a.penned) {
      const ang = Math.atan2(a.y - nearest.y, a.x - nearest.x) + Math.sin(now / 300 + a.id) * 0.5;
      moveEntity(room, a, Math.cos(ang) * def.flee * dt, Math.sin(ang) * def.flee * dt, false);
      a.dir = ang;
      continue;
    }
    a.t -= dt;
    if (a.t <= 0) { a.t = rand(1.5, 4); a.dir = rand(0, Math.PI * 2); a.walk = Math.random() < 0.6; }
    if (a.walk) {
      const ox = a.x, oy = a.y;
      moveEntity(room, a, Math.cos(a.dir) * def.speed * dt, Math.sin(a.dir) * def.speed * dt, false);
      if (a.penned && !insideBase(a)) { a.x = ox; a.y = oy; a.dir += Math.PI; }
    }
  }
  for (const p of players)
    room.eggs = room.eggs.filter(e => {
      if (dist(p, e) < 34) { p.inv.ovo++; toast(p, '🥚 Pegou um ovo!'); return false; }
      return true;
    });

  if (phase === 'noite' && room.spawnQueue > 0 && room.attackers.length < 12 && now - room.lastSpawn > 1600) {
    room.lastSpawn = now; spawnAttacker(room);
  }
  for (const at of room.attackers) {
    let target = null, td = 1e9;
    for (const p of players) {
      const d = dist(at, p);
      if (d < td && (!insideBase(p) || insideBase(at))) { td = d; target = p; }
    }
    if (target && td < 46) {
      if (now - at.lastBite > 900) { at.lastBite = now; bitePlayer(room, target, at.bite, now); }
      continue;
    }
    const goal = target && (insideBase(at) || (td < 900 && !insideBase(target))) ? target : { x: BASE.x, y: BASE.y };
    const ang = Math.atan2(goal.y - at.y, goal.x - at.x);
    const ox = at.x, oy = at.y;
    moveEntity(room, at, Math.cos(ang) * at.speed * dt, Math.sin(ang) * at.speed * dt, false);
    if (Math.hypot(at.x - ox, at.y - oy) < at.speed * dt * 0.35) {
      let seg = null, sd = 1e9;
      for (const s of room.fence) { if (s.gate) continue; const d = dist(at, s); if (d < sd) { sd = d; seg = s; } }
      if (seg && sd < 95) seg.hp = Math.max(0, seg.hp - at.dmg * dt);
    }
  }
  room.attackers = room.attackers.filter(a => a.hp > 0);
  room.animals = room.animals.filter(a => a.hp > 0);
}

// ---------- Criar (crafting) ----------
function doCraft(room, p, recipeId, now = Date.now()) {
  const r = recipeById(recipeId);
  if (!r) return { ok: false, error: 'Receita desconhecida.' };
  const existing = r.kind ? findItem(p, r.kind) : null;
  if (r.level) {
    if (r.level === 1 && existing) return { ok: false, error: `Você já tem ${ITEMS[r.kind].name}. Melhore ele no Criar!` };
    if (r.level > 1 && (!existing || (existing.item.level || 1) !== r.level - 1))
      return { ok: false, error: `Precisa ter ${ITEMS[r.kind].name} de ${LEVEL_NAMES[r.level - 1]} primeiro.` };
  }
  if (r.kind && existing && !r.level && !r.stack && r.kind !== 'tocha')
    return { ok: false, error: `Você já tem ${ITEMS[r.kind].name}.` };
  if (r.armor && ARMOR[p.armor] >= ARMOR[r.armor])
    return { ok: false, error: 'Sua armadura atual já é igual ou melhor.' };
  if (r.clothes && CLOTHES[p.clothes] >= CLOTHES[r.clothes])
    return { ok: false, error: 'Sua roupa atual já é igual ou melhor.' };
  const needsSlot = r.kind && !existing;
  if (needsSlot && !p.hotbar.includes(null) && !p.backpack.includes(null))
    return { ok: false, error: 'Barra e mochila cheias! Guarde ou solte algo primeiro.' };
  for (const [k, v] of Object.entries(r.cost))
    if ((p.inv[k] || 0) < v)
      return { ok: false, error: `Faltam materiais: ${r.name} custa ${costText(r.cost)}.` };
  for (const [k, v] of Object.entries(r.cost)) p.inv[k] -= v;
  if (r.give) for (const [k, v] of Object.entries(r.give)) p.inv[k] += v;

  let where = '';
  if (r.place === 'campfire') {
    room.campfires.push({ id: nextId++, x: Math.round(p.x + Math.cos(p.dir) * 46), y: Math.round(p.y + Math.sin(p.dir) * 46) });
    where = ' colocada na sua frente';
  } else if (r.armor) { p.armor = r.armor; where = ' vestida na hora'; }
  else if (r.clothes) { p.clothes = r.clothes; where = ' vestida na hora'; }
  else if (r.kind) {
    if (existing && r.level) {
      existing.item.level = r.level;
      if (existing.area === 'hotbar') p.equipped = r.kind;
      where = ' melhorado';
    } else if (existing && r.stack) {
      existing.item.count = (existing.item.count || 1) + 1;
    } else if (existing && r.kind === 'tocha') {
      existing.item.expiresAt = now + 180000;
      if (existing.area === 'hotbar') p.equipped = 'tocha';
    } else {
      const item = { kind: r.kind };
      if (r.level) item.level = r.level;
      if (r.stack) item.count = 1;
      if (r.kind === 'tocha') item.expiresAt = now + 180000;
      where = addItem(p, item) === 'backpack' ? ' (barra cheia: foi pra mochila)' : ' na mão';
    }
  }
  toast(p, `🔨 Criou: ${r.name}${where}!`);
  broadcast(room, { type: 'event', kind: 'craft', by: p.name, item: r.name });
  return { ok: true };
}

// ---------- Casas abandonadas ----------
/* Loot da casa: madeira/pedra/fruta + cobre e ferro sempre;
   ouro raro (18%), diamante raríssimo (7%) — raro, mas não impossível. */
function rollHouseLoot(rng = Math.random) {
  const loot = {
    madeira: 3 + Math.floor(rng() * 4),       // 3-6
    pedra: 2 + Math.floor(rng() * 3),         // 2-4
    fruta: 1 + Math.floor(rng() * 3),         // 1-3
    cobre: 2 + Math.floor(rng() * 3),         // 2-4 sempre
    ferro: 1 + Math.floor(rng() * 3),         // 1-3 sempre
  };
  if (rng() < 0.18) loot.ouro = 1 + Math.floor(rng() * 2); // 18%: 1-2
  if (rng() < 0.07) loot.diamante = 1;                     // 7%: 1
  return loot;
}
function searchHouse(room, p, house, rng) {
  if (house.looted) return null;
  house.looted = true;
  const loot = rollHouseLoot(rng);
  for (const [k, v] of Object.entries(loot)) p.inv[k] += v;
  const parts = Object.entries(loot).map(([k, v]) => `${v} ${RES_NAMES[k]}`);
  toast(p, `🏚️ Vasculhou a casa: ${parts.join(', ')}!` +
    (loot.diamante ? ' 💎 DIAMANTE!' : loot.ouro ? ' ✨ OURO!' : ''));
  broadcast(room, { type: 'event', kind: 'loot', by: p.name, loot });
  return loot;
}

// ---------- Combate / coleta ----------
function giveDrops(p, drops) {
  const parts = [];
  for (const [k, v] of Object.entries(drops)) { p.inv[k] += v; parts.push(`${v} ${RES_NAMES[k]}`); }
  return parts.join(', ');
}
function hurtAnimal(room, p, a, dmg) {
  a.hp -= dmg;
  if (a.kind === 'urso') a.aggro = true;
  if (a.hp <= 0) {
    const drops = { ...ANIMAL_DEFS[a.kind].drops };
    if (a.kind === 'galinha' && Math.random() < 0.65) drops.pena = 1 + (Math.random() < 0.3 ? 1 : 0);
    toast(p, `🍖 ${giveDrops(p, drops)}!`);
    room.animals = room.animals.filter(x => x !== a);
  }
}
function hurtAttacker(room, p, at, dmg) {
  at.hp -= dmg;
  if (at.hp <= 0) {
    toast(p, `🍖 ${giveDrops(p, { carne: at.kind === 'urso' ? 3 : 1 })}!`);
    room.attackers = room.attackers.filter(x => x !== at);
  }
}
function bareHandHit(p) {
  // Bater em árvore/pedra de mão vazia custa exatamente 2 de vida.
  p.hp = clamp(p.hp - 2, 0, 100);
  send(p.ws, { type: 'hurt', amount: 2, bareHand: true });
  if (!p.warnedBareHand) {
    p.warnedBareHand = true;
    toast(p, 'Ai! Bater de mão machuca (-2 de vida). Faça um machado/picareta na mochila > Criar.');
  }
}
const nearFire = (room, p) =>
  Math.hypot(p.x - (BASE.x + 90), p.y - (BASE.y - 60)) < 130 ||
  room.campfires.some(c => dist(p, c) < 130);

function doAction(room, p, now = Date.now()) {
  if (now - p.lastAction < 260) return 'cooldown';
  p.lastAction = now;
  const eq = equippedItem(p);
  const carrying = room.animals.find(a => a.carriedBy === p.id);
  if (carrying) {
    carrying.carriedBy = null;
    carrying.x = p.x + Math.cos(p.dir) * 44; carrying.y = p.y + Math.sin(p.dir) * 44;
    carrying.penned = insideBase(carrying);
    toast(p, carrying.penned ? '🏕️ Animal morando na base!' : 'Soltou o animal.');
    return 'drop';
  }
  if (eq && eq.kind === 'curativo') {
    if (p.hp >= 100) { toast(p, 'Vida cheia, não precisa de curativo.'); return 'bandage-full'; }
    p.hp = clamp(p.hp + 35, 0, 100);
    eq.count = (eq.count || 1) - 1;
    if (eq.count <= 0) removeItem(p, 'curativo');
    toast(p, '🩹 Usou curativo: +35 de vida.');
    return 'bandage';
  }
  // Combate com arma equipada (mira automática no arco, área na espada)
  const targets = [
    ...room.attackers.map(a => ({ e: a, hostile: true })),
    ...room.animals.filter(a => !a.carriedBy).map(a => ({ e: a, hostile: false })),
  ].sort((a, b) => dist(p, a.e) - dist(p, b.e));
  const hitTarget = (t, dmg) => t.hostile ? hurtAttacker(room, p, t.e, dmg) : hurtAnimal(room, p, t.e, dmg);
  if (eq && eq.kind === 'arco') {
    const t = targets.find(t => dist(p, t.e) < 440);
    if (t) {
      if (p.inv.flecha <= 0) { /* sem flecha: deixa fazer outra ação */ } else {
      p.inv.flecha--;
      broadcast(room, { type: 'event', kind: 'shot', x: Math.round(p.x), y: Math.round(p.y),
                        tx: Math.round(t.e.x), ty: Math.round(t.e.y) });
      hitTarget(t, 34);
      return 'bow';
      }
    }
  }
  if (eq && eq.kind === 'espada') {
    const inRange = targets.filter(t => dist(p, t.e) < 118);
    if (inRange.length) {
      const dmg = [0, 18, 27, 40][eq.level || 1];
      for (const t of inRange) hitTarget(t, dmg);
      return 'sword';
    }
  }
  if (eq && eq.kind === 'lanca') {
    const t = targets.find(t => dist(p, t.e) < 140);
    if (t) { hitTarget(t, 32); return 'spear'; }
  }
  // Consertar cerca danificada: 2 madeiras + 1 pedra
  const seg = room.fence.filter(s => !s.gate && s.hp < s.maxHp && dist(p, s) < 100)
                        .sort((a, b) => a.hp - b.hp)[0];
  const attackerClose = room.attackers.some(a => dist(p, a) < 95);
  if (seg && !attackerClose) {
    if (p.inv.madeira >= 2 && p.inv.pedra >= 1) {
      p.inv.madeira -= 2; p.inv.pedra -= 1;
      seg.hp = Math.min(seg.maxHp, seg.hp + 85);
      toast(p, '🔨 Cerca consertada! (-2 madeiras, -1 pedra)');
      broadcast(room, { type: 'event', kind: 'repair', by: p.name });
      return 'repair';
    }
    toast(p, 'Faltam materiais: conserto custa 2 madeiras + 1 pedra.');
    return 'repair-lack';
  }
  // Vasculhar casa abandonada (uma vez por casa, vale pra sala toda)
  const house = room.houses.find(h => !h.looted &&
    Math.abs(p.x - h.x) < h.w / 2 + 62 && Math.abs(p.y - h.y) < h.h / 2 + 62);
  if (house) { searchHouse(room, p, house); return 'house'; }
  // Animal/atacante colado: mão vazia pega galinha/ovelha/vaca; com ferramenta, caça
  const close = targets.find(t => dist(p, t.e) < 92);
  if (close) {
    const a = close.e;
    if (!close.hostile && !eq && ANIMAL_DEFS[a.kind].carry) {
      a.carriedBy = p.id; a.penned = false;
      toast(p, `Pegou ${a.kind === 'vaca' ? 'a vaca' : a.kind === 'ovelha' ? 'a ovelha' : 'a galinha'} na mão! Solte dentro da base pra ela morar lá.`);
      return 'pickup';
    }
    const dmg = !eq ? 10 : eq.kind === 'machado' ? 14 + (eq.level || 1) * 3
      : eq.kind === 'picareta' ? 12 : eq.kind === 'tocha' ? 8 : eq.kind === 'escudo' ? 6 : 12;
    hitTarget(close, dmg);
    return 'hit';
  }
  // Árvore
  const tree = room.trees.filter(t => t.hp > 0 && dist(p, t) < 92)
                         .sort((a, b) => dist(p, a) - dist(p, b))[0];
  if (tree) {
    if (tree.fruit && !eq) { // colher fruta de mão não machuca
      tree.fruit = false; p.inv.fruta += 2;
      toast(p, '🍎 Colheu 2 frutas!');
      return 'fruit';
    }
    if (!eq) bareHandHit(p);
    else if (eq.kind !== 'machado') toast(p, 'Dica: equipa o machado na barra pra cortar rápido.');
    tree.hp -= eq && eq.kind === 'machado' ? (eq.level || 1) + 1 : 1;
    p.inv.madeira += eq && eq.kind === 'machado' ? 1 + (eq.level || 1) : 1;
    if (tree.hp <= 0) {
      p.inv.madeira += 3;
      if (tree.fruit) { p.inv.fruta += 2; tree.fruit = false; }
      tree.regrowAt = now + TREE_REGROW * 1000;
      toast(p, '🌱 Árvore caiu! Uma mudinha vai crescer aqui em ~45s.');
    }
    return 'tree';
  }
  // Pedra / minério
  const nodes = [
    ...room.rocks.filter(r => r.hp > 0).map(r => ({ e: r, kind: 'pedra' })),
    ...room.ores.filter(r => r.hp > 0).map(r => ({ e: r, kind: r.kind })),
  ].filter(n => dist(p, n.e) < 92).sort((a, b) => dist(p, a.e) - dist(p, b.e));
  if (nodes.length) {
    const { e: node, kind } = nodes[0];
    const pickLevel = eq && eq.kind === 'picareta' ? (eq.level || 1) : 0;
    const need = kind === 'ouro' || kind === 'diamante' ? 3
               : kind === 'cobre' || kind === 'ferro' ? 2 : 0;
    if (need && pickLevel < need) {
      if (!eq) bareHandHit(p);
      toast(p, `${kind === 'diamante' ? '💎' : kind === 'ouro' ? '✨' : '⛏️'} ${RES_NAMES[kind]} só sai com picareta de ${LEVEL_NAMES[need]}!`);
      return 'ore-gated';
    }
    if (!eq) bareHandHit(p);
    else if (eq.kind !== 'picareta') toast(p, 'Dica: equipa a picareta na barra pra minerar rápido.');
    node.hp -= pickLevel ? pickLevel + 1 : 1;
    p.inv[kind] += pickLevel ? 1 + (pickLevel > 1 ? 1 : 0) : 1;
    if (node.hp <= 0) {
      p.inv[kind] += 2;
      node.regrowAt = now + 75000;
      toast(p, `${kind === 'pedra' ? '🪨' : '⛏️'} +${RES_NAMES[kind]}! O veio se renova com o tempo.`);
    }
    return 'mine';
  }
  toast(p, 'Nada pra fazer aqui. Chegue perto de árvore, pedra, minério, casa, animal ou cerca danificada.');
  return 'nothing';
}

// ---------- Cozinha / comer ----------
function doCook(room, p) {
  if (!nearFire(room, p)) { toast(p, 'Chegue perto de uma fogueira pra assar.'); return false; }
  const options = [['carne', 'carneAssada', '🍖 Assou a carne!'],
                   ['coxa', 'coxaAssada', '🍗 Assou a coxa de frango!'],
                   ['ovo', 'ovoFrito', '🍳 Fritou o ovo!']];
  for (const [raw, cooked, msg] of options) if (p.inv[raw] > 0) {
    p.inv[raw]--; p.inv[cooked]++;
    toast(p, msg + ' Comida assada enche muito mais a fome.');
    return true;
  }
  toast(p, 'Sem carne, coxa ou ovo pra assar. Cace um animal ou pegue ovos da galinha.');
  return false;
}
function doEat(p) {
  if (p.hunger >= 100 && p.hp >= 100) { toast(p, 'Barriga cheia! Guarda a comida pra depois.'); return null; }
  // Comer escolhe automaticamente a melhor comida
  const foods = [['carneAssada', 70, '🍖 Comeu carne assada'], ['coxaAssada', 55, '🍗 Comeu coxa assada'],
                 ['ovoFrito', 42, '🍳 Comeu ovo frito'], ['carne', 35, '🍖 Comeu carne crua'],
                 ['coxa', 30, '🍗 Comeu coxa crua'], ['ovo', 22, '🥚 Comeu ovo'],
                 ['fruta', 18, '🍎 Comeu fruta']];
  for (const [k, v, msg] of foods) if (p.inv[k] > 0) {
    p.inv[k]--; p.hunger = clamp(p.hunger + v, 0, 100); p.hp = clamp(p.hp + 6, 0, 100);
    toast(p, msg);
    return k;
  }
  toast(p, 'Sem comida. Colha fruta, pegue ovos ou cace um animal.');
  return null;
}

// ---------- Estado enviado aos jogadores ----------
/* O mundo fixo (árvores, pedras, minérios, casas, cerca) vai uma vez só no
   "joined"; o estado 10x/s leva só o que muda, pra pesar pouco no celular. */
function staticWorld(room) {
  return {
    trees: room.trees.map(t => ({ id: t.id, x: t.x, y: t.y })),
    rocks: room.rocks.map(r => ({ id: r.id, x: r.x, y: r.y })),
    ores: room.ores.map(o => ({ id: o.id, kind: o.kind, x: o.x, y: o.y })),
    houses: room.houses.map(h => ({ id: h.id, x: h.x, y: h.y, w: h.w, h: h.h, variant: h.variant })),
    fence: room.fence.map(s => ({ id: s.id, x: s.x, y: s.y, horiz: s.horiz, gate: !!s.gate, gateMain: !!s.gateMain })),
  };
}
function roomState(room, now, forPlayer) {
  const { phase, left } = phaseOf(room, now);
  return {
    type: 'state', code: room.code, phase, phaseLeft: Math.ceil(left),
    night: Math.min(room.night, MAX_NIGHT), maxNight: MAX_NIGHT, won: room.won,
    attackersLeft: room.attackers.length + room.spawnQueue,
    fenceHp: room.fence.map(s => Math.round(s.hp)),
    treeState: room.trees.map(t => [t.hp > 0 ? 1 : 0, t.fruit ? 1 : 0,
      t.hp > 0 ? 1 : Math.round(clamp(1 - (t.regrowAt - now) / (TREE_REGROW * 1000), 0, 1) * 100) / 100]),
    rockHp: room.rocks.map(r => r.hp > 0 ? 1 : 0),
    oreHp: room.ores.map(o => o.hp > 0 ? 1 : 0),
    houseLooted: room.houses.map(h => h.looted ? 1 : 0),
    campfires: room.campfires,
    animals: room.animals.map(a => ({ id: a.id, kind: a.kind, x: Math.round(a.x), y: Math.round(a.y),
      hp: Math.round(a.hp), penned: a.penned, carriedBy: a.carriedBy, sleeping: phase === 'noite' && a.kind !== 'urso' && !a.carriedBy })),
    eggs: room.eggs,
    attackers: room.attackers.map(a => ({ id: a.id, kind: a.kind, x: Math.round(a.x), y: Math.round(a.y),
      hp: Math.round(a.hp), maxHp: a.maxHp })),
    players: [...room.players.values()].map(p => ({
      id: p.id, name: p.name, x: Math.round(p.x), y: Math.round(p.y), dir: Math.round(p.dir * 100) / 100,
      hp: Math.round(p.hp), hunger: Math.round(p.hunger), skin: p.skin, moving: p.moving,
      equipped: p.equipped, armor: p.armor, clothes: p.clothes })),
    me: forPlayer ? { inv: forPlayer.inv, hotbar: forPlayer.hotbar, backpack: forPlayer.backpack,
                      equipped: forPlayer.equipped, armor: forPlayer.armor, clothes: forPlayer.clothes } : null,
  };
}

// ---------- Rede ----------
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
    if (++msgCount > 60) return;
    let m; try { m = JSON.parse(raw); } catch { return; }
    if (!m || typeof m.type !== 'string') return;

    if (m.type === 'join') {
      if (player) return; // já entrou: ignora join repetido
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
      for (const old of [...room.players.values()])
        if (old.key === key) { room.players.delete(old.id); try { old.ws.close(); } catch {} }
      player = makePlayer(key, acc.name, ws, acc.equippedSkin);
      room.players.set(player.id, player);
      send(ws, { type: 'joined', code, playerId: player.id, world: WORLD, base: BASE,
                 account: publicAccount(acc), skins: SKINS, recipes: RECIPES, items: ITEMS,
                 static: staticWorld(room), chat: room.chat.slice(-30) });
      broadcast(room, { type: 'toast', text: `👋 ${player.name} entrou na sala!` });
      return;
    }
    if (!player || !room) return;
    const acc = accounts.get(player.key);
    switch (m.type) {
      case 'input': {
        player.input = { x: clamp(Number(m.x) || 0, -1, 1), y: clamp(Number(m.y) || 0, -1, 1) };
        break;
      }
      case 'action': doAction(room, player, now); break;
      case 'eat': doEat(player); break;
      case 'cook': doCook(room, player); break;
      case 'craft': {
        const r = doCraft(room, player, String(m.recipeId || ''), now);
        if (!r.ok) toast(player, r.error);
        break;
      }
      case 'equip': equipHotbar(player, clamp(Math.floor(Number(m.index)), -1, 3)); break;
      case 'moveItem': moveItem(player, String(m.from || ''), clamp(Math.floor(Number(m.index)) || 0, 0, 4)); break;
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
            { toast(player, `Faltam ${skin.price - acc.coins} moedas pra essa skin.`); break; }
          acc.coins -= skin.price; acc.skins.push(skin.id);
        }
        acc.equippedSkin = skin.id; player.skin = skin.id; saveAccounts();
        send(ws, { type: 'account', account: publicAccount(acc) });
        toast(player, `👕 Skin equipada: ${skin.name}`);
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

if (require.main === module) {
  let lastTick = Date.now();
  setInterval(() => {
    const now = Date.now();
    const dt = clamp((now - lastTick) / 1000, 0, 0.5);
    lastTick = now;
    for (const room of rooms.values()) {
      if (room.players.size === 0) continue;
      tickRoom(room, now, dt);
      for (const p of room.players.values()) send(p.ws, roomState(room, now, p));
    }
  }, 100);
  initStorage().then(() => server.listen(PORT, () =>
    console.log(`Sobreviva à Noite multiplayer rodando na porta ${PORT}`)));
}

module.exports = { RECIPES, ITEMS, ARMOR, CLOTHES, WORLD, BASE, DAY_LEN, NIGHT_LEN,
  makeRoom, makePlayer, doAction, doCraft, doCook, doEat, equipHotbar, moveItem,
  findItem, addItem, hungerRate, damageAfterArmor, rollHouseLoot, searchHouse,
  tickRoom, roomState, staticWorld, phaseOf, nearFire, ANIMAL_DEFS };
