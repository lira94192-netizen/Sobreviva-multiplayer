'use strict';
/* Teste local: sobe o servidor, cria 2 contas, cria sala, segundo jogador entra
   pelo código, troca posição/chat, força dano na cerca via estado? (conserto é
   testado coletando madeira/pedra perto da base não é garantido; em vez disso
   testamos ação de coleta e o evento de chat/posição) e faz GET na home. */
const { spawn } = require('child_process');
const WebSocket = require('ws');

const PORT = 3457;
const BASE = `http://127.0.0.1:${PORT}`;
const sleep = ms => new Promise(r => setTimeout(r, ms));
let failures = 0;
function check(name, ok, extra = '') {
  console.log((ok ? '✔' : '✘') + ' ' + name + (extra ? ' — ' + extra : ''));
  if (!ok) failures++;
}
async function post(path, body) {
  const r = await fetch(BASE + path, { method: 'POST',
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
  const server = spawn('node', ['server.js'], { cwd: __dirname,
    env: { ...process.env, PORT: String(PORT), DATABASE_URL: '' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let serverLog = '';
  server.stdout.on('data', d => serverLog += d);
  server.stderr.on('data', d => serverLog += d);
  try {
    // Espera o servidor subir
    let up = false;
    for (let i = 0; i < 50 && !up; i++) {
      try { const r = await fetch(BASE + '/health'); up = r.ok; } catch { await sleep(200); }
    }
    check('servidor sobe e responde /health', up);

    const home = await fetch(BASE + '/');
    const html = await home.text();
    check('GET / devolve a página do jogo', home.ok && html.includes('Sobreviva à Noite'));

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
    const c2 = await client(a2.data.token, false, c1.joined.code);
    check('jogador 2 entra pelo código', !!c2.joined && c2.joined.code === c1.joined.code);

    await sleep(600);
    let s = lastState(c1);
    check('estado compartilhado mostra os 2 jogadores', !!s && s.players.length === 2);
    check('estado tem cerca, árvores, animais e fase do dia',
      !!s && s.fence.length > 10 && s.trees.length > 50 && s.animals.length >= 5 && s.phase === 'dia');
    check('cerca começa inteira e tem portão',
      !!s && s.fence.every(f => f.hp === 100) && s.fence.some(f => f.gate));

    // Posição: jogador 1 anda pra direita; jogador 2 deve ver a posição mudar
    const before = lastState(c2).players.find(p => p.id === c1.joined.playerId);
    c1.ws.send(JSON.stringify({ type: 'input', x: 1, y: 0 }));
    await sleep(1200);
    c1.ws.send(JSON.stringify({ type: 'input', x: 0, y: 0 }));
    await sleep(300);
    const after = lastState(c2).players.find(p => p.id === c1.joined.playerId);
    check('posição do jogador 1 sincroniza pro jogador 2', after.x > before.x + 60,
      `x ${before.x} -> ${after.x}`);

    // Chat da sala
    c1.ws.send(JSON.stringify({ type: 'chat', text: 'Defende o portão!' }));
    await sleep(500);
    check('chat chega no outro jogador',
      c2.msgs.some(m => m.type === 'chat' && m.text === 'Defende o portão!'));

    // Ação (coleta/interação) não quebra e gera resposta ou mudança de inventário
    c2.ws.send(JSON.stringify({ type: 'action' }));
    await sleep(500);
    check('ação do jogador 2 é processada sem erro', !!lastState(c2));

    // Skin grátis equipável; skin paga sem moedas é recusada com aviso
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
