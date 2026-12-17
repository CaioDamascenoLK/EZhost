// EZhost - interface. JS puro, sem framework.

// ---------- utilidades ----------
function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'value') el.value = v;
    else if (k === 'checked') el.checked = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  fillInto(el, kids, false);
  return el;
}
function fillInto(el, kids, replace = true) {
  const list = kids.flat(Infinity).filter((k) => k !== null && k !== undefined && k !== false && k !== '')
    .map((k) => (k instanceof Node ? k : document.createTextNode(String(k))));
  if (replace) el.replaceChildren(...list);
  else el.append(...list);
}
const fill = (el, ...kids) => fillInto(el, kids);
const $ = (s) => document.querySelector(s);
const call = (m, ...a) => window.ez.call(m, ...a);

function toast(msg, err = false) {
  const t = h('div', { class: 'toast' + (err ? ' err' : '') }, msg);
  $('#toasts').append(t);
  while ($('#toasts').children.length > 3) $('#toasts').firstChild.remove();
  setTimeout(() => t.remove(), err ? 7000 : 3000);
}
async function safe(fn, okMsg) {
  try {
    const r = await fn();
    if (okMsg) toast(okMsg);
    return r;
  } catch (e) {
    toast(e.message, true);
    throw e;
  }
}
async function copy(text) {
  await navigator.clipboard.writeText(text);
  toast('Copiado!');
}
function slugify(s) {
  return s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim().replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 64);
}

const TYPES = {
  static: { label: 'Estático', ico: '📄', desc: 'HTML, CSS e JS' },
  node: { label: 'Node.js', ico: '🟢', desc: 'Servidor em JavaScript' },
  php: { label: 'PHP', ico: '🐘', desc: 'PHP com ou sem banco' }
};
const STATUS = { running: 'No ar', stopped: 'Parado', starting: 'Ligando...', stopping: 'Parando...', error: 'Deu ruim' };

// ---------- estado ----------
const S = {
  sites: [],
  runtimes: {},
  platform: '',
  mode: localStorage.getItem('ez-mode') || 'simples',
  view: 'home',
  id: null,
  progress: null,
  ezm: null,
  showLogs: false
};
const dev = () => S.mode === 'dev';
const site = () => S.sites.find((s) => s.id === S.id);

async function refresh() {
  const st = await call('getState');
  S.sites = st.sites;
  S.runtimes = st.runtimes;
  S.platform = st.platform;
}
function go(view, extra = {}) {
  Object.assign(S, { view, showLogs: false }, extra);
  render();
}

// ---------- modais ----------
function modal({ title, body, actions }) {
  const close = () => back.remove();
  const btns = actions.map((a) => h('button', { class: 'btn ' + (a.class || ''), onclick: async () => {
    if (a.onClick && (await a.onClick()) === false) return;
    close();
  } }, a.label));
  const box = h('div', { class: 'modal' }, h('h2', {}, title), body, h('div', { class: 'actions' }, btns));
  const back = h('div', { class: 'backdrop', onmousedown: (e) => { if (e.target === back) close(); } }, box);
  $('#modal-root').append(back);
  const first = box.querySelector('input, select');
  if (first) first.focus();
  box.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') close();
    if (e.key === 'Enter' && e.target.tagName === 'INPUT') btns[btns.length - 1].click();
  });
}
function confirmBox(title, text, label = 'Remover') {
  return new Promise((res) => modal({
    title,
    body: h('p', { class: 'sub', style: 'margin:0' }, text),
    actions: [{ label: 'Cancelar', class: 'ghost', onClick: () => res(false) }, { label, class: 'danger solid', onClick: () => res(true) }]
  }));
}

// ---------- ações ----------
async function addSite() {
  const s = await safe(() => call('pickAndAdd'));
  if (!s) return;
  toast(`Site "${s.name}" adicionado (${TYPES[s.type].label})`);
  await refresh();
  go('site', { id: s.id });
}

async function runtimeInstall(kind) {
  S.progress = { what: kind, done: 0, total: 0 };
  render();
  try {
    await safe(() => call(kind === 'php' ? 'installPhp' : 'installCloudflared'), kind === 'php' ? 'PHP instalado!' : 'Túnel instalado!');
  } finally {
    S.progress = null;
    await refresh();
    render();
  }
}

async function toggleRun(s, on) {
  try { await safe(() => call(on ? 'start' : 'stop', s.id)); } catch {}
  await refresh();
  render();
}

async function togglePublic(s, on) {
  if (on && !S.runtimes.cloudflared) {
    if (!S.runtimes.canDownload && S.platform !== 'linux') return toast('Instala o cloudflared no sistema pra usar o túnel.', true);
    await runtimeInstall('cloudflared');
    if (!S.runtimes.cloudflared) return;
  }
  try { await safe(() => call(on ? 'publish' : 'unpublish', s.id), on ? 'Teu site tá na internet! 🌎' : 'Saiu da internet'); } catch {}
  await refresh();
  render();
}

// ---------- topo e menu ----------
function renderTop() {
  const on = S.sites.filter((s) => s.status === 'running').length;
  const pub = S.sites.filter((s) => s.publicStatus === 'on').length;
  const st = $('#status');
  st.className = 'status' + (on ? ' running' : '');
  fill(st, h('span', { class: 'dot' + (on ? ' running' : '') }),
    !S.sites.length ? 'Nenhum site ainda' : `${on} ${on === 1 ? 'site no ar' : 'sites no ar'}` + (pub ? ` · ${pub} na internet` : ''));
  document.querySelectorAll('#mode button').forEach((b) => b.classList.toggle('on', b.dataset.mode === S.mode));
}

function navItem(ico, label, view, extra = {}, right) {
  const on = S.view === view && (extra.id === undefined || extra.id === S.id);
  return h('button', { class: 'nav-item' + (on ? ' on' : ''), onclick: () => go(view, extra) }, h('span', { class: 'ico' }, ico), h('span', { style: 'overflow:hidden;text-overflow:ellipsis;white-space:nowrap' }, label), right);
}

function renderSide() {
  fill($('#side'),
    navItem('🏠', 'Início', 'home'),
    h('h4', {}, 'Sites'),
    S.sites.map((s) => navItem(TYPES[s.type].ico, s.name, 'site', { id: s.id }, [
      s.publicStatus === 'on' ? h('span', { class: 'globe', title: 'Na internet' }, '🌎') : '',
      h('span', { class: 'dot ' + s.status })
    ])),
    h('button', { class: 'nav-item add', onclick: addSite }, h('span', { class: 'ico' }, '+'), 'Novo site'),
    h('h4', {}, 'EZhost'),
    navItem('⚙', 'Ferramentas', 'tools')
  );
}

// ---------- telas ----------
function viewHome() {
  if (!S.sites.length) {
    return h('div', { class: 'hero' },
      h('div', { style: 'font-size:64px' }, '🌐'),
      h('h1', {}, 'Bora colocar teu primeiro site no ar'),
      h('p', {}, 'Escolhe a pasta do site e o EZhost descobre sozinho se é HTML, Node ou PHP. Depois é um clique pra ele ir pra internet com HTTPS, sem abrir porta no roteador.'),
      h('button', { class: 'btn primary', onclick: addSite }, '📁 Escolher pasta do site')
    );
  }
  return h('div', {},
    h('h1', {}, 'Teus sites'),
    h('p', { class: 'sub' }, 'Liga, desliga e coloca na internet com um clique.'),
    h('div', { class: 'cards' },
      S.sites.map((s) => h('div', { class: 'card click site-card', onclick: () => go('site', { id: s.id }) },
        h('div', { class: 'row' }, h('span', { style: 'font-size:22px' }, TYPES[s.type].ico), h('div', { class: 'title', style: 'flex:1' }, s.name), h('span', { class: 'dot ' + s.status })),
        h('div', { class: 'meta' }, `${TYPES[s.type].label} · ${STATUS[s.status]}`),
        h('div', { class: 'links' },
          s.status === 'running' ? s.localUrl : '',
          s.publicUrl ? h('div', { class: 'pub' }, s.publicUrl.replace('https://', '🌎 ')) : '')
      )),
      h('div', { class: 'card click new', onclick: addSite }, '+ Novo site')
    )
  );
}

function switchEl(checked, disabled, onChange) {
  return h('label', { class: 'switch' }, h('input', { type: 'checkbox', checked, disabled, onchange: (e) => onChange(e.target.checked) }), h('span'));
}
function urlBox(url, isPublic) {
  return h('div', { class: 'url' + (isPublic ? ' public' : '') },
    h('a', { href: '#', onclick: (e) => { e.preventDefault(); call('openUrl', url); } }, url),
    h('button', { class: 'btn sm', onclick: () => copy(url) }, 'Copiar'),
    h('button', { class: 'btn sm', onclick: () => call('openUrl', url) }, 'Abrir ↗'));
}
function progressBar(p) {
  const pct = p.total ? Math.round((p.done / p.total) * 100) : 0;
  return h('div', {}, h('div', { class: 'bar' }, h('div', { style: `width:${pct}%` })),
    h('div', { class: 'sub', style: 'margin:0' }, `Baixando ${p.what === 'php' ? 'o PHP' : 'o túnel'}... ${(p.done / 1048576).toFixed(0)} MB${p.total ? ` de ${(p.total / 1048576).toFixed(0)} MB` : ''}`));
}

async function dbPanel(s) {
  if (s.type === 'static') return '';
  const ezm = await call('ezmysqlStatus').catch(() => ({ installed: false }));
  let body;
  if (s.db) {
    body = h('div', {},
      h('p', { class: 'sub' }, 'Conectado no banco ', h('code', {}, s.db.name), ' com um usuário só desse site (', h('code', {}, s.db.user), '). Ele não enxerga os outros bancos.'),
      !ezm.online ? h('div', { class: 'note warn', style: 'margin-top:10px' }, 'O EZmysql tá desligado, então o site não vai conseguir usar o banco agora.') : '',
      h('div', { class: 'snip' },
        h('h4', {}, 'No teu código, usa as variáveis (já vêm prontas):'),
        h('pre', { class: 'code' }, s.type === 'php'
          ? "$pdo = new PDO(\n  'mysql:host=' . getenv('DB_HOST') . ';port=' . getenv('DB_PORT') . ';dbname=' . getenv('DB_NAME') . ';charset=utf8mb4',\n  getenv('DB_USER'),\n  getenv('DB_PASSWORD')\n);"
          : "const mysql = require('mysql2/promise');\nconst db = mysql.createPool(process.env.DATABASE_URL);")),
      h('div', { class: 'row', style: 'margin-top:12px' },
        dev() ? h('button', { class: 'btn sm', onclick: async () => {
          const env = await call('dbSecrets', s.id);
          const txt = Object.entries(env).map(([k, v]) => `${k}=${v}`).join('\n');
          modal({ title: 'Variáveis do banco', body: h('pre', { class: 'code' }, txt), actions: [{ label: 'Copiar', class: 'ghost', onClick: () => { copy(txt); return false; } }, { label: 'Fechar', class: 'primary' }] });
        } }, '🔑 Ver variáveis') : '',
        h('button', { class: 'btn ghost sm', onclick: async () => {
          if (!(await confirmBox('Desconectar o banco?', 'O usuário do site é apagado. Os dados do banco continuam lá.', 'Desconectar'))) return;
          await safe(() => call('disconnectDb', s.id), 'Banco desconectado'); await refresh(); render();
        } }, 'Desconectar')
      )
    );
  } else if (!ezm.installed) {
    body = h('p', { class: 'sub' }, 'Instala o EZmysql nesse PC que o EZhost conecta o banco sozinho, sem tu digitar senha nenhuma.');
  } else if (!ezm.online) {
    body = h('div', {}, h('p', { class: 'sub' }, 'O EZmysql tá instalado mas desligado. Liga ele e clica em atualizar.'),
      h('button', { class: 'btn sm', style: 'margin-top:10px', onclick: render }, '↻ Atualizar'));
  } else {
    const NEW = '__novo__';
    const suggested = slugify(s.name);
    const sel = h('select', { class: 'input', style: 'flex:1' },
      h('option', { value: NEW }, `+ Criar banco novo "${suggested}"`),
      ezm.databases.map((d) => h('option', { value: d }, d)));
    body = h('div', {},
      h('p', { class: 'sub' }, 'O EZmysql tá ligado! Escolhe um banco e o EZhost cria um usuário só pra esse site e passa a senha pro código sozinho.'),
      h('div', { class: 'row', style: 'margin-top:12px;flex-wrap:nowrap' }, sel,
        h('button', { class: 'btn primary', onclick: async () => {
          const db = sel.value === NEW ? suggested : sel.value;
          await safe(() => call('connectDb', s.id, db), `Conectado no banco "${db}"`); await refresh(); render();
        } }, 'Conectar'))
    );
  }
  return h('div', { class: 'panel' }, h('h3', {}, '🗄 Banco de dados ', h('span', { class: 'chip' }, 'EZmysql')), body);
}

async function viewSite() {
  const s = site();
  if (!s) return viewHome();
  const busy = ['starting', 'stopping'].includes(s.status);
  const running = s.status === 'running';
  const needsPhp = s.type === 'php' && !S.runtimes.php;
  const pubBusy = s.publicStatus === 'opening' || (S.progress && S.progress.what === 'cloudflared');

  // painel: neste PC
  const local = h('div', { class: 'panel' },
    h('div', { class: 'panel-head' },
      h('div', {}, h('h3', {}, h('span', { class: 'dot ' + s.status }), 'Neste PC · ', STATUS[s.status]),
        h('p', { class: 'sub' }, running ? 'Só este PC acessa por enquanto.' : 'Liga pra testar o site aqui no teu navegador.')),
      switchEl(running || s.status === 'starting', busy || needsPhp || !s.exists, (on) => toggleRun(s, on))),
    running ? urlBox(s.localUrl, false) : '',
    s.error ? h('div', { class: 'note err', style: 'margin-top:12px' }, s.error) : '',
    !s.exists ? h('div', { class: 'note err', style: 'margin-top:12px' }, 'A pasta desse site não existe mais. Ela foi movida ou apagada?') : ''
  );

  // painel: PHP faltando
  const php = needsPhp ? h('div', { class: 'panel' },
    h('h3', {}, '🐘 Falta o PHP'),
    h('p', { class: 'sub' }, S.runtimes.canDownload ? 'Esse site é PHP. O EZhost baixa o PHP 8.4 (uns 30 MB) e guarda dentro dele, sem instalar nada no Windows.' : 'Esse site é PHP. Instala pelo sistema: sudo apt install php-cli php-mysql'),
    S.progress && S.progress.what === 'php' ? progressBar(S.progress)
      : S.runtimes.canDownload ? h('button', { class: 'btn primary', style: 'margin-top:12px', onclick: () => runtimeInstall('php') }, 'Baixar PHP') : ''
  ) : '';

  // painel: internet
  const pub = h('div', { class: 'panel' },
    h('div', { class: 'panel-head' },
      h('div', {}, h('h3', {}, '🌎 Na internet', s.publicStatus === 'on' ? h('span', { class: 'chip green' }, 'HTTPS') : ''),
        h('p', { class: 'sub' }, s.publicStatus === 'on'
          ? 'Qualquer pessoa com o link acessa, de qualquer lugar. Teu IP fica escondido e nenhuma porta do roteador foi aberta.'
          : s.publicStatus === 'opening' ? 'Abrindo o túnel da Cloudflare...'
          : 'Gera um link https grátis pela Cloudflare. Não precisa abrir porta nem ter domínio.')),
      switchEl(s.publicStatus === 'on' || s.publicStatus === 'opening', pubBusy || busy || needsPhp || !s.exists, (on) => togglePublic(s, on))),
    S.progress && S.progress.what === 'cloudflared' ? progressBar(S.progress) : '',
    s.publicUrl ? urlBox(s.publicUrl, true) : '',
    s.publicUrl ? h('p', { class: 'sub', style: 'margin-top:10px;font-size:12px' }, 'Esse link muda toda vez que tu liga. Com domínio próprio (em breve) ele fica fixo.') : '',
    s.publicError ? h('div', { class: 'note err', style: 'margin-top:12px' }, s.publicError) : ''
  );

  // configurações do site
  const name = h('input', { class: 'input', value: s.name });
  const type = h('select', { class: 'input' }, Object.entries(TYPES).map(([k, v]) => h('option', { value: k, selected: k === s.type }, `${v.ico} ${v.label}`)));
  const entry = h('input', { class: 'input', value: s.entry || '', placeholder: 'server.js' });
  const docroot = h('input', { class: 'input', value: s.docroot || '', placeholder: '(a própria pasta)' });
  const port = h('input', { class: 'input', type: 'number', value: s.port });
  const autoStart = h('input', { type: 'checkbox', checked: !!s.autoStart });
  const autoPublic = h('input', { type: 'checkbox', checked: !!s.autoPublic });
  const settings = h('details', { class: 'panel' },
    h('summary', {}, '⚙ Configurações do site'),
    h('div', { class: 'settings' },
      h('div', { class: 'field' }, h('label', {}, 'Nome'), name),
      h('div', { class: 'field' }, h('label', {}, 'Tipo'), type),
      s.type === 'node' ? h('div', { class: 'field' }, h('label', {}, 'Arquivo principal'), entry) : '',
      s.type === 'php' ? h('div', { class: 'field' }, h('label', {}, 'Pasta pública'), docroot) : '',
      h('div', { class: 'field' }, h('label', {}, 'Porta local'), port, h('div', { class: 'hint' }, s.type === 'node' ? 'Teu código recebe ela em process.env.PORT.' : 'Só muda se der conflito.')),
      h('label', { class: 'check full' }, autoStart, 'Ligar sozinho quando o EZhost abrir'),
      h('label', { class: 'check full' }, autoPublic, 'Colocar na internet sozinho quando ligar'),
      h('div', { class: 'row full', style: 'margin-top:10px' },
        h('button', { class: 'btn primary', onclick: async () => {
          const ch = { name: name.value.trim() || s.name, type: type.value, port: port.value, autoStart: autoStart.checked, autoPublic: autoPublic.checked };
          if (s.type === 'node') ch.entry = entry.value.trim() || null;
          if (s.type === 'php') ch.docroot = docroot.value.trim();
          await safe(() => call('updateSite', s.id, ch), 'Salvo'); await refresh(); render();
        } }, 'Salvar'),
        h('button', { class: 'btn ghost', onclick: async () => { await safe(() => call('redetect', s.id), 'Detectei de novo'); await refresh(); render(); } }, '🔍 Detectar tipo de novo'),
        h('div', { class: 'spacer' }),
        h('button', { class: 'btn danger', onclick: async () => {
          if (!(await confirmBox(`Remover "${s.name}" do EZhost?`, 'Os arquivos do site NÃO são apagados, ele só sai da lista. Se tiver banco conectado, o usuário do site é apagado (os dados ficam).'))) return;
          await safe(() => call('removeSite', s.id), 'Site removido'); await refresh(); go('home', { id: null });
        } }, 'Remover site')
      )
    )
  );

  // logs
  const showLogs = dev() || S.showLogs;
  let logs = '';
  if (showLogs) {
    const lines = await call('logs', s.id);
    const pre = h('pre', { class: 'logs', id: 'logbox', style: 'height:260px' }, lines.join('\n') || 'Nada ainda.');
    setTimeout(() => (pre.scrollTop = pre.scrollHeight));
    logs = h('div', { class: 'panel' }, h('h3', { style: 'margin-bottom:10px' }, '📜 Logs'), pre);
  }

  return h('div', { style: 'max-width:860px' },
    h('div', { class: 'site-head' }, h('span', { style: 'font-size:30px' }, TYPES[s.type].ico), h('h1', {}, s.name), h('span', { class: 'chip' }, TYPES[s.type].label),
      h('div', { class: 'spacer' }), h('button', { class: 'btn ghost sm', onclick: () => call('openFolder', s.id) }, '📁 Abrir pasta'),
      !dev() ? h('button', { class: 'btn ghost sm', onclick: () => { S.showLogs = !S.showLogs; render(); } }, S.showLogs ? 'Esconder logs' : '📜 Logs') : ''),
    h('div', { class: 'path', style: 'margin-bottom:22px' }, s.folder + (s.type === 'node' && s.entry ? ` → ${s.entry}` : '')),
    php, local, pub, await dbPanel(s), logs, settings
  );
}

async function viewTools() {
  const r = S.runtimes;
  const ezm = await call('ezmysqlStatus').catch(() => ({ installed: false }));
  const row = (title, ok, desc, action) => h('div', { class: 'user' },
    h('div', { style: 'flex:1;min-width:0' }, h('b', {}, title, ' '), h('span', { class: 'chip ' + (ok ? 'green' : '') }, ok ? 'pronto' : 'não instalado'),
      h('div', { class: 'sub', style: 'margin:4px 0 0;word-break:break-all' }, desc)), action || '');
  return h('div', { style: 'max-width:760px' },
    h('h1', {}, 'Ferramentas'),
    h('p', { class: 'sub' }, 'O que o EZhost usa por baixo dos panos. Ele baixa sozinho quando precisa.'),
    h('div', { class: 'list' },
      row('Túnel da Cloudflare', !!r.cloudflared, r.cloudflared || 'Baixa sozinho na primeira vez que tu coloca um site na internet.',
        !r.cloudflared && (r.canDownload || S.platform === 'linux') ? h('button', { class: 'btn sm', disabled: !!S.progress, onclick: () => runtimeInstall('cloudflared') }, 'Baixar') : ''),
      row('PHP', !!r.php, r.php || 'Só precisa se tu tiver site em PHP.',
        !r.php && r.canDownload ? h('button', { class: 'btn sm', disabled: !!S.progress, onclick: () => runtimeInstall('php') }, 'Baixar') : ''),
      row('Node.js', true, 'Já vem dentro do EZhost, ninguém precisa instalar.'),
      row('EZmysql', ezm.installed, ezm.installed ? (ezm.online ? `Ligado na porta ${ezm.port}. Os sites podem usar banco.` : 'Instalado, mas desligado agora.') : 'Instala o EZmysql pra dar banco de dados pros teus sites.')
    ),
    S.progress ? h('div', { style: 'margin-top:14px' }, progressBar(S.progress)) : ''
  );
}

// ---------- render ----------
let token = 0;
async function render() {
  const my = ++token;
  renderTop();
  renderSide();
  let content;
  try {
    const views = { home: viewHome, site: viewSite, tools: viewTools };
    content = await (views[S.view] || viewHome)();
  } catch (e) {
    content = h('div', { class: 'note err' }, e.message);
  }
  if (my !== token) return;
  fill($('#main'), content);
}

// ---------- início ----------
document.querySelectorAll('#mode button').forEach((b) => b.addEventListener('click', () => {
  S.mode = b.dataset.mode;
  localStorage.setItem('ez-mode', S.mode);
  render();
}));

window.ez.on('site', (s) => {
  const i = S.sites.findIndex((x) => x.id === s.id);
  if (i >= 0) S.sites[i] = s;
  // não redesenha no meio da digitação nas configurações
  const typing = document.activeElement && ['INPUT', 'SELECT', 'TEXTAREA'].includes(document.activeElement.tagName) && document.activeElement.type !== 'checkbox';
  if (!typing) render();
  else { renderTop(); renderSide(); }
});
window.ez.on('log', ({ id, line }) => {
  const box = document.getElementById('logbox');
  if (box && id === S.id) {
    box.textContent += (box.textContent === 'Nada ainda.' ? '' : '\n') + line;
    box.textContent = box.textContent.replace(/^Nada ainda\./, '');
    box.scrollTop = box.scrollHeight;
  }
});
let lastDraw = 0;
window.ez.on('progress', (p) => {
  S.progress = p;
  if (Date.now() - lastDraw > 200) { lastDraw = Date.now(); render(); }
});

(async () => {
  await refresh();
  render();
})();
