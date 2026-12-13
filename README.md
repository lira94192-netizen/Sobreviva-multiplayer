# 🌲 Sobreviva à Noite — Multiplayer completo (grátis no Render)

Jogo de sobrevivência multiplayer **completo, igual ao jogo de um jogador**:
crie sua conta, crie uma sala, mande o **código de 6 caracteres** pros amigos
e defendam juntos a base cercada dos lobos e ursos por **100 noites**.
Joga no celular (deitado) e no computador.

Tem tudo: **crafts** de machado/picareta/espada/lança/arco/escudo/tocha/
fogueira/curativo (melhorando madeira → pedra → ferro), **mochila** com
barra de 4 itens + mão vazia, **minérios** (cobre, ferro, ouro raro e
diamante raríssimo), **armaduras** (couro → cobre → ferro → ouro →
diamante) e roupas, **14 casas abandonadas** pra vasculhar, **animais**
(coelho, veado, galinha que bota ovo a cada 3 min, vaca, ovelha e urso),
**cozinha** na fogueira, skins masculinas/femininas e chat da sala.

Link público atual: **https://sobreviva-multiplayer-frqh.onrender.com**

---

## 🔄 Como atualizar o jogo que já está no ar (Marcel)

O jogo já está publicado. Pra colocar esta versão nova no **mesmo link**,
é só trocar os arquivos no GitHub — o Render republica sozinho:

1. Abra o repositório **https://github.com/lira94192-netizen/Sobreviva-multiplayer**
2. Envie de novo (upload) estes arquivos na **raiz** do repositório,
   substituindo os antigos: `server.js`, `package.json`, `README.md`
   (e `test.js`/`render.yaml`, se quiser deixar tudo igualzinho).
   Link direto: https://github.com/lira94192-netizen/Sobreviva-multiplayer/upload/main
3. Envie o `index.html` novo **dentro da pasta `public`**:
   https://github.com/lira94192-netizen/Sobreviva-multiplayer/upload/main/public
4. Toque em **Commit changes** nos dois envios.
5. Espere uns 2–5 minutos: o Render detecta a mudança e republica sozinho.
   Abra https://sobreviva-multiplayer-frqh.onrender.com e confira se entrou
   a versão nova (mochila 🎒 na barra de baixo = deu certo!).

> ⚠️ Não apague a pasta `public` nem coloque o `index.html` na raiz —
> ele precisa ficar dentro de `public/`, senão o jogo não abre.

---

## Como colocar no ar do zero (passo a passo)

Você só precisa fazer isso uma vez. Leva uns 10 minutos.

### 1. Crie uma conta gratuita no Render
- Entre em **https://render.com** e clique em **Get Started** / **Sign Up**.
- Dá pra entrar com sua conta do **GitHub** ou com **e-mail e senha**.
- Não precisa de cartão de crédito pro plano gratuito.

### 2. Suba o código pro GitHub (jeito mais fácil)
O Render publica o jogo a partir de um repositório do GitHub.

1. Crie uma conta gratuita em **https://github.com** (se ainda não tiver).
2. Clique em **New repository**, dê um nome (ex.: `sobreviva-multiplayer`) e crie.
3. Na página do repositório, clique em **uploading an existing file** e
   arraste **todos os arquivos desta pasta** (menos a pasta `node_modules`,
   se ela existir — ela não vai no ZIP), mantendo o `index.html` dentro da
   pasta `public/`.
4. Clique em **Commit changes**.

### 3. Crie o serviço no Render
1. No painel do Render, clique em **New +** → **Blueprint**.
2. Conecte sua conta do GitHub e escolha o repositório do jogo.
   O Render lê o arquivo `render.yaml` desta pasta e já configura tudo
   (plano **free**, comando de instalação e de início).
3. Clique em **Apply** / **Create** e espere o deploy terminar
   (a primeira vez leva alguns minutos).

   *Alternativa manual:* **New +** → **Web Service** → escolha o repositório →
   Runtime **Node**, Build Command `npm install`, Start Command `npm start`,
   plano **Free**. (Cuidado: o Render pode pré-selecionar um plano pago —
   escolha sempre o **$0/month**.)

### 4. Pegue o link e mande pros amigos 🎉
- No topo da página do serviço no Render aparece o endereço público.
- Abra o link, **crie sua conta no jogo**, clique em **Criar sala** e copie o
  **código de 6 caracteres** que aparece no topo da tela.
- Mande o **link + código** pros amigos (WhatsApp serve!). Cada um cria a
  conta dele no jogo e entra na sua sala pelo código. Cabem até **8 jogadores**.

---

## ⚠️ Coisas importantes do plano gratuito

- **O servidor dorme:** se ninguém entrar por **15 minutos**, o Render desliga
  o servidor pra economizar. O primeiro a abrir o link depois disso espera
  **cerca de 1 minuto** até ele acordar (a página fica carregando). Depois
  disso, joga normal. Avisem no grupo: "abre o link e espera um pouquinho".
- **As contas podem resetar sem banco de dados:** sem a variável
  `DATABASE_URL` (passo opcional abaixo), as contas ficam num arquivo dentro
  do servidor, e o disco do plano gratuito é **temporário** — em redeploy ou
  quando o servidor dorme/acorda, contas, moedas e skins **podem ser
  apagadas**. Pra jogar de brincadeira, tudo bem; pra guardar o progresso,
  faça o passo abaixo (também é grátis).

## 💾 (Recomendado) Banco de dados gratuito pras contas não resetarem

1. Crie uma conta gratuita no **Neon** (https://neon.tech) ou no **Supabase**
   (https://supabase.com) e crie um banco **Postgres** gratuito.
2. Copie a **connection string** do banco (começa com `postgres://` ou
   `postgresql://`). **Não compartilhe essa senha com ninguém.**
3. No Render, abra seu serviço → **Environment** → **Add Environment
   Variable**: nome `DATABASE_URL`, valor = a connection string que você copiou.
4. Salve e aguarde o redeploy. Pronto: as contas ficam salvas no banco
   externo e sobrevivem ao sono/redeploy do Render.

## Como jogar

- **Celular:** vire o aparelho deitado; use o joystick virtual (empurre até
  o fim pra correr) e o botão **Ação**. No computador: **WASD**/setas +
  **Espaço**, **1–4** troca o item da barra, **Q** mão vazia, **B** mochila.
- **Barra de baixo:** ✋ Mão (vazia) + 4 espaços + 🎒 Mochila (5 espaços
  dentro). Tocar num item equipa na mão; tocar de novo guarda. Item só
  aparece depois de criar. O botão **🔨 Criar** fica dentro da mochila.
- De dia (2min30): corte árvores 🪵 (bater de mão machuca: **-2 de vida**!),
  minere pedras e minérios ⛏️, vasculhe as casas abandonadas 🏚️, cace ou
  pegue galinha/ovelha/vaca na mão e solte dentro da base pra montar a
  fazendinha (a galinha bota ovo a cada 3 minutos). Árvores cortadas
  renascem em ~45 segundos. Asse carne/coxa/ovo na fogueira 🔥 — enche
  muito mais a fome.
- De noite (2min): lobos e ursos atacam a cerca. Conserte os trechos
  danificados (custa **2 madeiras + 1 pedra**) ou eles arrebentam e invadem!
- Sobreviva às **100 noites** pra zerar o jogo. 🏆
- Skins masculinas e femininas na barraca 👕: grátis + 20/25/50/65/75/90/100
  moedas. Você ganha **5 moedas a cada 2 minutos** jogando.
- Use o **chat da sala** pra combinar a defesa.

## Rodar no seu computador (opcional, pra testar)

```bash
npm install
npm start
# abra http://localhost:3000
npm test   # testes automáticos (crafts, inventário, loot, multiplayer...)
```

Variáveis de ambiente: `PORT` (o Render define sozinho) e `DATABASE_URL`
(opcional, Postgres). Sem `DATABASE_URL`, as contas ficam em
`data/accounts.json` nesta pasta.
