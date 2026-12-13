'use strict';
/* Testes locais:
   1) Unidade: crafting/inventário, mão vazia, dano de mão (-2), minério com
      picareta certa, loot de casa (odds), armadura, espada em área, arco,
      cozinha/comer, fome.
   2) Integração: sobe o servidor, 2 contas, sala por código, sincronização,
      chat, skins, craft/equip pela rede. */
const { spawn } = require('child_process');
const WebSocket = require('ws');
const S = require('./server.js');

let failures = 0;
function check(name, ok, extra = '') {
  console.log((ok ? '✔' : '✘') + ' ' + name + (extra ? ' — ' + extra : ''));
  if (!ok) failures++;
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ---------- Unidade ----------
function freshPlayer(room, x, y) {
  const p = S.makePlayer('teste', 'Teste', null, 'm0');
  p.x = x; p.y = y; p.lastAction = 0;
  room.players.set(p.id, p);
  return p;
}
function unitTests() {
  const room = S.makeRoom('UNIDADE');
  check('mundo grande: 170 árvores, 14 casas, minérios e 10 animais iniciais',
    room.trees.length === 170 && room.houses.length === 14 && room.animals.length === 10 &&
    room.ores.filter(o => o.kind === 'cobre').length >= 30 &&
    room.ores.filter(o => o.kind === 'diamante').length <= 8,
    `árvores ${room.trees.length}, casas ${room.houses.length}, animais ${room.animals.length}`);
  check('dia 2min30 / noite 2min', S.DAY_LEN === 150 && S.NIGHT_LEN === 120);

  // Crafting + inventário: item novo vai pra barra equipado
  const p = freshPlayer(room, S.BASE.x, S.BASE.y);
  p.inv.madeira = 10; p.inv.pedra = 10;
  let r = S.doCraft(room, p, 'machado1');
  check('craft machado de madeira vai pra barra equipado',
    r.ok && p.hotbar[0] && p.hotbar[0].kind === 'machado' && p.equipped === 'machado' && p.inv.madeira === 7);
  r = S.doCraft(room, p, 'machado3');
  check('pular nível de ferramenta é recusado', !r.ok);
  r = S.doCraft(room, p, 'machado2');
  check('melhorar machado pra pedra mantém na barra e equipa',
    r.ok && p.hotbar[0].level === 2 && p.equipped === 'machado');
  r = S.doCraft(room, p, 'picareta1');
  check('segunda ferramenta ocupa próximo espaço da barra',
    r.ok && p.hotbar[1].kind === 'picareta' && p.equipped === 'picareta');
  // Tocar no item equipa; tocar de novo / na Mão = mão vazia
  S.equipHotbar(p, 0);
  check('tocar item da barra equipa na mão', p.equipped === 'machado');
  S.equipHotbar(p, 0);
  check('tocar de novo guarda: mão vazia', p.equipped === null);
  S.equipHotbar(p, 1); S.equipHotbar(p, -1);
  check('slot da Mão deixa mão vazia', p.equipped === null);
  // Mochila: guardar e pegar de volta
  S.moveItem(p, 'hotbar', 0);
  check('guardar item da barra na mochila', p.hotbar[0] === null && p.backpack[0].kind === 'machado');
  S.moveItem(p, 'backpack', 0);
  check('pegar da mochila manda pra barra e equipa',
    p.backpack[0] === null && p.hotbar[0].kind === 'machado' && p.equipped === 'machado');
  // Barra cheia: craft vai pra mochila
  p.inv.madeira = 30; p.inv.pedra = 30; p.inv.pena = 5; p.inv.la = 5; p.inv.fruta = 3;
  S.doCraft(room, p, 'espada1'); S.doCraft(room, p, 'escudo1');
  check('barra cheia com 4 itens', p.hotbar.every(Boolean));
  r = S.doCraft(room, p, 'tocha');
  check('craft com barra cheia vai pra mochila', r.ok && p.backpack.some(i => i && i.kind === 'tocha'));
  r = S.doCraft(room, p, 'arco');
  check('arco vem com 5 flechas', r.ok && p.inv.flecha === 5 && !!S.findItem(p, 'arco'));
  r = S.doCraft(room, p, 'flechas');
  check('craft flechas com pena soma munição', r.ok && p.inv.flecha === 10);

  r = S.doCraft(room, p, 'arco');
  check('craft duplicado de arco é recusado', !r.ok);
  check('portão centralizado com 2 segmentos e cantos fechados',
    room.fence.filter(s => s.gate).length === 2 &&
    room.fence.some(s => s.gateMain));

  // Dano de mão vazia em árvore: exatamente -2; com machado, nada
  const tree = room.trees.find(t => t.hp > 0);
  tree.fruit = false;
  const p2 = freshPlayer(room, tree.x + 40, tree.y);
  room.animals = room.animals.filter(a => Math.hypot(a.x - p2.x, a.y - p2.y) > 200);
  p2.equipped = null;
  const hpBefore = p2.hp, woodBefore = p2.inv.madeira;
  const act = S.doAction(room, p2, Date.now() + 10000);
  check('bater em árvore de mão vazia custa exatamente 2 de vida',
    act === 'tree' && p2.hp === hpBefore - 2 && p2.inv.madeira > woodBefore,
    `vida ${hpBefore} -> ${p2.hp}`);
  p2.inv.madeira = 10; S.doCraft(room, p2, 'machado1');
  const hp2 = p2.hp;
  S.doAction(room, p2, Date.now() + 20000);
  check('cortar com machado não machuca', p2.hp === hp2);

  // Minério: ouro exige picareta de ferro; cobre exige pedra
  const gold = room.ores.find(o => o.kind === 'ouro');
  const p3 = freshPlayer(room, gold.x + 40, gold.y);
  room.animals = room.animals.filter(a => Math.hypot(a.x - p3.x, a.y - p3.y) > 200);
  for (const t of room.trees) if (Math.hypot(t.x - p3.x, t.y - p3.y) < 140) t.hp = 0;
  for (const h of room.houses) if (Math.abs(h.x - p3.x) < 220 && Math.abs(h.y - p3.y) < 220) h.looted = true;
  for (const r of room.rocks) if (Math.hypot(r.x - p3.x, r.y - p3.y) < 100) r.hp = 0;
  for (const o of room.ores) if (o !== gold && Math.hypot(o.x - p3.x, o.y - p3.y) < 100) o.hp = 0;
  p3.inv.madeira = 20; p3.inv.pedra = 20; p3.inv.ferro = 20;
  S.doCraft(room, p3, 'picareta1'); S.doCraft(room, p3, 'picareta2');
  let res = S.doAction(room, p3, Date.now() + 30000);
  check('ouro com picareta de pedra é bloqueado', res === 'ore-gated' && p3.inv.ouro === 0);
  S.doCraft(room, p3, 'picareta3');
  res = S.doAction(room, p3, Date.now() + 40000);
  check('ouro com picareta de ferro minera', res === 'mine' && p3.inv.ouro > 0);
  const copper = room.ores.find(o => o.kind === 'cobre' && o.hp > 0);
  p3.x = copper.x + 40; p3.y = copper.y;
  for (const t of room.trees) if (Math.hypot(t.x - p3.x, t.y - p3.y) < 140) t.hp = 0;
  for (const h of room.houses) if (Math.abs(h.x - p3.x) < 220 && Math.abs(h.y - p3.y) < 220) h.looted = true;
  res = S.doAction(room, p3, Date.now() + 50000);
  check('cobre minera com picareta melhor que pedra', res === 'mine' && p3.inv.cobre > 0);

  // Loot de casa: odds exatas com RNG controlado + faixas garantidas
  const seq = vals => { let i = 0; return () => vals[i++ % vals.length]; };
  let loot = S.rollHouseLoot(seq([0, 0, 0, 0, 0, 0.5, 0.5]));
  check('casa sempre dá cobre 2-4 e ferro 1-3',
    loot.cobre >= 2 && loot.cobre <= 4 && loot.ferro >= 1 && loot.ferro <= 3 && !loot.ouro && !loot.diamante);
  loot = S.rollHouseLoot(seq([0, 0, 0, 0, 0, 0.17, 0, 0.06]));
  check('ouro com chance 18% e diamante com 7% (raro, não impossível)',
    loot.ouro >= 1 && loot.ouro <= 2 && loot.diamante === 1);
  let goldCount = 0, diaCount = 0;
  for (let i = 0; i < 4000; i++) { const l = S.rollHouseLoot(); if (l.ouro) goldCount++; if (l.diamante) diaCount++; }
  check('frequência do loot perto de 18%/7%',
    goldCount / 4000 > 0.14 && goldCount / 4000 < 0.22 && diaCount / 4000 > 0.04 && diaCount / 4000 < 0.10,
    `ouro ${(goldCount / 40).toFixed(1)}%, diamante ${(diaCount / 40).toFixed(1)}%`);
  const house = room.houses[0];
  const p4 = freshPlayer(room, house.x, house.y + house.h / 2 + 30);
  const got = S.searchHouse(room, p4, house);
  check('vasculhar casa entrega loot uma vez só',
    !!got && p4.inv.cobre >= 2 && S.searchHouse(room, p4, house) === null && house.looted);

  // Armadura + escudo empilham; roupa e fome
  const p5 = freshPlayer(room, S.BASE.x, S.BASE.y);
  p5.inv.couro = 10; p5.inv.la = 10; p5.inv.diamante = 10; p5.inv.madeira = 10;
  S.doCraft(room, p5, 'armadura_couro');
  check('armadura de couro equipa na hora sem ocupar espaço',
    p5.armor === 'couro' && p5.hotbar.every(i => !i));
  check('couro reduz 10% do dano', Math.abs(S.damageAfterArmor(p5, 100) - 90) < 0.01);
  S.doCraft(room, p5, 'armadura_diamante');
  check('diamante reduz 60% do dano', Math.abs(S.damageAfterArmor(p5, 100) - 40) < 0.01);
  S.doCraft(room, p5, 'escudo1');
  check('escudo na mão empilha com armadura',
    S.damageAfterArmor(p5, 100) < 40 && Math.abs(S.damageAfterArmor(p5, 100) - 32) < 0.01);
  S.doCraft(room, p5, 'roupa_la');
  p5.moving = true; p5.running = false; p5.hp = 100;
  const rateWalk = S.hungerRate(p5);
  check('roupa de lã deixa a fome 30% mais lenta andando',
    Math.abs(rateWalk - 0.26 * 0.7) < 0.001, `taxa ${rateWalk.toFixed(3)}/s`);
  p5.clothes = null;
  check('fome andando: barra cheia dura ~6min25', Math.abs(100 / S.hungerRate(p5) - 385) < 3);
  p5.running = true;
  check('fome correndo: barra cheia dura ~3min53', Math.abs(100 / S.hungerRate(p5) - 233) < 3);
  p5.running = false; p5.hp = 50;
  check('machucado: fome 50% mais rápida', Math.abs(S.hungerRate(p5) - 0.26 * 1.5) < 0.001);

  // Espada bate em área; arco gasta flecha e mira sozinho
  const p6 = freshPlayer(room, 1000, 1000);
  p6.inv.madeira = 20; p6.inv.pedra = 10; p6.inv.pena = 5;
  S.doCraft(room, p6, 'espada1');
  room.attackers = [0, 1].map(i => ({ id: 9000 + i, kind: 'lobo', x: 1040 + i * 30, y: 1000,
    hp: 100, maxHp: 100, speed: 0, dmg: 0, bite: 8, lastBite: 0 }));
  room.animals = room.animals.filter(a => Math.hypot(a.x - 1000, a.y - 1000) > 300);
  let res6 = S.doAction(room, p6, Date.now() + 60000);
  check('espada acerta todos os lobos ao redor',
    res6 === 'sword' && room.attackers.every(a => a.hp < 100));
  S.doCraft(room, p6, 'arco');
  const arrowsBefore = p6.inv.flecha;
  room.attackers[0].x = 1300; room.attackers[0].y = 1000;
  room.attackers[1].x = 3000; room.attackers[1].y = 3000;
  room.animals = room.animals.filter(a => Math.hypot(a.x - 1000, a.y - 1000) > 600);
  res6 = S.doAction(room, p6, Date.now() + 70000);
  check('arco atira de longe gastando 1 flecha',
    res6 === 'bow' && p6.inv.flecha === arrowsBefore - 1 && room.attackers[0].hp < 82);
  room.attackers = [];

  // Cozinha e comer (melhor comida primeiro)
  const p7 = freshPlayer(room, S.BASE.x + 90, S.BASE.y - 20);
  p7.inv.carne = 1; p7.inv.fruta = 2; p7.hunger = 10;
  check('assar carne perto da fogueira da base', S.doCook(room, p7) && p7.inv.carneAssada === 1 && p7.inv.carne === 0);
  const ate = S.doEat(p7);
  check('comer escolhe a carne assada (melhor) primeiro', ate === 'carneAssada' && p7.hunger === 80);
  p7.x = 200; p7.y = 200; p7.inv.ovo = 1;
  check('longe da fogueira não assa', !S.doCook(room, p7) && p7.inv.ovo === 1);

  // Curativo cura e consome
  const p8 = freshPlayer(room, S.BASE.x, S.BASE.y);
  p8.inv.la = 4; p8.inv.fruta = 2; p8.hp = 40;
  S.doCraft(room, p8, 'curativo');
  const res8 = S.doAction(room, p8, Date.now() + 80000);
  check('curativo na mão cura 35 e some', res8 === 'bandage' && p8.hp === 75 && !S.findItem(p8, 'curativo'));

  // Pegar animal na mão e soltar na base = mora lá
  const chicken = room.animals.find(a => a.kind === 'galinha') ||
    (() => { const a = { id: 9100, kind: 'galinha', x: 0, y: 0, hp: 10, dir: 0, t: 1,
      penned: false, carriedBy: null, eggAt: Date.now() + 180000 }; room.animals.push(a); return a; })();
  const p9 = freshPlayer(room, S.BASE.x, S.BASE.y + 60);
  chicken.x = p9.x + 30; chicken.y = p9.y; chicken.carriedBy = null; chicken.penned = false;
  p9.equipped = null;
  let res9 = S.doAction(room, p9, Date.now() + 90000);
  check('mão vazia pega a galinha', res9 === 'pickup' && chicken.carriedBy === p9.id);
  res9 = S.doAction(room, p9, Date.now() + 100000);
  check('soltar dentro da base deixa a galinha morando lá',
    res9 === 'drop' && chicken.penned === true && !chicken.carriedBy);
}

// ---------- Integração ----------
const PORT = 3457;
const BASE_URL = `http://127.0.0.1:${PORT}`;
async function post(path, body) {
  const r = await fetch(BASE_URL + path, { method: 'POST',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return { status: r.status, data: await r.json() };
}
function client(token, create, code) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}`);
    const c = { ws, msgs: [], states: [], joined: null };
    ws.on('open', () => ws.send(JSON.stringify({ type: 'join', token, create, code })));
    ws.on('message', raw => {
      const m = JSON.parse(raw);
      c.msgs.push(m);
      if (m.type === 'state') c.states.push(m);
      if (m.type === 'joined') { c.joined = m; resolve(c); }
      if (m.type === 'error') reject(new Error(m.error));
    });
    ws.on('error', reject);
    setTimeout(() => reject(new Error('timeout ao entrar na sala')), 8000);
  });
}
const lastState = c => c.states[c.states.length - 1];

(async () => {
  unitTests();
  const server = spawn('node', ['server.js'], { cwd: __dirname,
    env: { ...process.env, PORT: String(PORT), DATABASE_URL: '' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let serverLog = '';
  server.stdout.on('data', d => serverLog += d);
  server.stderr.on('data', d => serverLog += d);
  try {
    let up = false;
    for (let i = 0; i < 50 && !up; i++) {
      try { const r = await fetch(BASE_URL + '/health'); up = r.ok; } catch { await sleep(200); }
    }
    check('servidor sobe e responde /health', up);
    const home = await fetch(BASE_URL + '/');
    const html = await home.text();
    check('GET / devolve a página do jogo completo',
      home.ok && html.includes('Sobreviva à Noite') && html.includes('Mochila') && html.includes('Criar'));

    const suffix = Math.floor(Math.random() * 1e6);
    const a1 = await post('/api/register', { name: 'TesteA' + suffix, password: 'senha123' });
    const a2 = await post('/api/register', { name: 'TesteB' + suffix, password: 'senha456' });
    check('cria 2 contas', a1.status === 200 && a2.status === 200 && !!a1.data.token && !!a2.data.token);
    check('resposta da conta não expõe senha/hash',
      !JSON.stringify(a1.data).includes('senha123') && !JSON.stringify(a1.data).includes('passHash'));
    const bad = await post('/api/login', { name: 'TesteA' + suffix, password: 'errada' });
    check('login com senha errada é recusado', bad.status === 401);
    const login = await post('/api/login', { name: 'TesteA' + suffix, password: 'senha123' });
    check('login com senha certa funciona', login.status === 200);

    const c1 = await client(a1.data.token, true, '');
    check('jogador 1 cria sala com código de 6 caracteres',
      !!c1.joined && /^[A-Z0-9]{6}$/.test(c1.joined.code), 'código ' + (c1.joined && c1.joined.code));
    check('joined traz mundo completo: árvores, casas, minérios, receitas',
      c1.joined.static.trees.length === 170 && c1.joined.static.houses.length === 14 &&
      c1.joined.static.ores.length > 50 && c1.joined.recipes.length >= 24);
    const c2 = await client(a2.data.token, false, c1.joined.code);
    check('jogador 2 entra pelo código', !!c2.joined && c2.joined.code === c1.joined.code);

    await sleep(600);
    let s = lastState(c1);
    check('estado compartilhado mostra os 2 jogadores', !!s && s.players.length === 2);
    check('estado tem cerca, animais, inventário e barra vazia no começo',
      !!s && s.fenceHp.length > 10 && s.animals.length >= 8 && !!s.me &&
      s.me.hotbar.every(i => i === null) && s.me.backpack.length === 5 && s.phase === 'dia');
    check('cerca começa inteira e tem portão',
      !!s && s.fenceHp.every(hp => hp === 100) && c1.joined.static.fence.some(f => f.gate));

    const before = lastState(c2).players.find(p => p.id === c1.joined.playerId);
    c1.ws.send(JSON.stringify({ type: 'input', x: 1, y: 0 }));
    await sleep(1200);
    c1.ws.send(JSON.stringify({ type: 'input', x: 0, y: 0 }));
    await sleep(300);
    const after = lastState(c2).players.find(p => p.id === c1.joined.playerId);
    check('posição do jogador 1 sincroniza pro jogador 2', after.x > before.x + 60,
      `x ${before.x} -> ${after.x}`);

    c1.ws.send(JSON.stringify({ type: 'chat', text: 'Defende o portão!' }));
    await sleep(500);
    check('chat chega no outro jogador',
      c2.msgs.some(m => m.type === 'chat' && m.text === 'Defende o portão!'));

    // Craft sem material é recusado com aviso; equip inválido não quebra
    c1.ws.send(JSON.stringify({ type: 'craft', recipeId: 'armadura_diamante' }));
    c1.ws.send(JSON.stringify({ type: 'equip', index: 0 }));
    c1.ws.send(JSON.stringify({ type: 'moveItem', from: 'backpack', index: 0 }));
    c1.ws.send(JSON.stringify({ type: 'cook' }));
    await sleep(600);
    check('craft sem materiais é recusado com aviso',
      c1.msgs.some(m => m.type === 'toast' && /Faltam materiais/.test(m.text)));
    check('equip/move/cook inválidos não quebram o servidor', !!lastState(c1));

    c2.ws.send(JSON.stringify({ type: 'action' }));
    await sleep(500);
    check('ação do jogador 2 é processada sem erro', !!lastState(c2));

    c1.ws.send(JSON.stringify({ type: 'equipSkin', skinId: 'f0' }));
    await sleep(400);
    check('equipa skin feminina grátis',
      c1.msgs.some(m => m.type === 'account' && m.account.equippedSkin === 'f0'));
    c1.ws.send(JSON.stringify({ type: 'buySkin', skinId: 'm7' }));
    await sleep(400);
    check('comprar skin de 100 sem moedas é recusado',
      c1.msgs.some(m => m.type === 'toast' && /Faltam/.test(m.text)));

    c1.ws.close(); c2.ws.close();
  } catch (e) {
    check('teste sem exceções', false, e.message);
    console.log('--- log do servidor ---\n' + serverLog);
  } finally {
    server.kill();
  }
  console.log(failures === 0 ? '\nTODOS OS TESTES PASSARAM ✔' : `\n${failures} TESTE(S) FALHARAM ✘`);
  process.exit(failures === 0 ? 0 : 1);
})();
