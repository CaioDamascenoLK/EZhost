// EZhost - gerencia os sites: guardar, detectar o tipo, ligar, desligar, túnel e banco.
// Não depende do Electron, então dá pra testar com Node puro.

const fs = require('fs');
const path = require('path');
const net = require('net');
const crypto = require('crypto');
const { spawn } = require('child_process');
const EventEmitter = require('events');
const { createStaticServer } = require('./static-server');
const { startQuickTunnel } = require('./tunnel');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function slugify(s) {
  return String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim()
    .replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'site';
}

function portFree(port) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', () => resolve(false));
    srv.once('listening', () => srv.close(() => resolve(true)));
    srv.listen(port, '127.0.0.1');
  });
}
function portOpen(port) {
  return new Promise((resolve) => {
    const s = net.connect({ port, host: '127.0.0.1' });
    s.once('connect', () => { s.destroy(); resolve(true); });
    s.once('error', () => resolve(false));
    s.setTimeout(800, () => { s.destroy(); resolve(false); });
  });
}

// olha a pasta e descobre que tipo de site é
function detect(folder) {
  const has = (f) => fs.existsSync(path.join(folder, f));
  if (has('package.json')) {
    let pkg = {};
    try { pkg = JSON.parse(fs.readFileSync(path.join(folder, 'package.json'), 'utf8')); } catch {}
    const start = pkg.scripts && pkg.scripts.start;
    const m = start && start.match(/^\s*node\s+([^\s&|;]+)/);
    let entry = m ? m[1] : pkg.main;
    if (!entry || !has(entry)) entry = ['server.js', 'index.js', 'app.js', 'main.js', 'server.mjs', 'index.mjs'].find(has);
    if (entry) {
      const deps = Object.keys({ ...(pkg.dependencies || {}) });
      return { type: 'node', entry, needsInstall: deps.length > 0 && !has('node_modules') };
    }
  }
  const phpRoot = has(path.join('public', 'index.php')) ? 'public' : '';
  if (phpRoot || fs.readdirSync(folder).some((f) => f.endsWith('.php'))) return { type: 'php', docroot: phpRoot };
  // sem package.json: se tem server.js/index.js e não tem index.html, é um servidor Node
  const nodeEntry = ['server.js', 'app.js', 'index.js', 'main.js'].find(has);
  if (nodeEntry && !has('index.html')) return { type: 'node', entry: nodeEntry, needsInstall: false };
  return { type: 'static' };
}

class SiteManager extends EventEmitter {
  constructor({ dataDir, runtimes, ezmysql }) {
    super();
    this.dataDir = dataDir;
    this.runtimes = runtimes;
    this.ezmysql = ezmysql;
    fs.mkdirSync(dataDir, { recursive: true });
    this.cfgPath = path.join(dataDir, 'sites.json');
    this.sites = this._load();
    this.live = {}; // id -> { server|proc, tunnel, status, publicUrl, error, logs }
  }

  _load() {
    try { return JSON.parse(fs.readFileSync(this.cfgPath, 'utf8')); } catch { return []; }
  }
  _save() {
    fs.writeFileSync(this.cfgPath, JSON.stringify(this.sites, null, 2));
  }
  _live(id) {
    if (!this.live[id]) this.live[id] = { status: 'stopped', publicStatus: 'off', logs: [] };
    return this.live[id];
  }
  log(id, line) {
    const l = this._live(id);
    const entry = `[${new Date().toLocaleTimeString('pt-BR')}] ${line}`;
    l.logs.push(entry);
    if (l.logs.length > 500) l.logs.shift();
    this.emit('log', { id, line: entry });
  }
  _emit(id) {
    this.emit('site', this.view(id));
  }
  // espera terminar de ligar/desligar antes de mexer
  async _settle(id) {
    for (let i = 0; i < 300 && ['starting', 'stopping'].includes(this._live(id).status); i++) await sleep(100);
  }
  async _restartIfRunning(id, why) {
    await this._settle(id);
    if (this._live(id).status !== 'running') return;
    this.log(id, why);
    await this.stop(id);
    await this.start(id);
  }

  get(id) {
    const s = this.sites.find((x) => x.id === id);
    if (!s) throw new Error('Site não encontrado.');
    return s;
  }

  // o que a interface enxerga (sem senha do banco)
  view(id) {
    const s = this.get(id);
    const l = this._live(id);
    return {
      ...s,
      db: s.db ? { name: s.db.name, user: s.db.user } : null,
      status: l.status,
      error: l.error || null,
      localUrl: `http://127.0.0.1:${s.port}`,
      publicStatus: l.publicStatus,
      publicUrl: l.publicUrl || null,
      publicError: l.publicError || null,
      exists: fs.existsSync(s.folder)
    };
  }
  list() {
    return this.sites.map((s) => this.view(s.id));
  }
  logs(id) {
    return this._live(id).logs;
  }

  async _freePort(from = 8080, skip = null) {
    const used = new Set(this.sites.filter((s) => s.id !== skip).map((s) => s.port));
    for (let p = from; p < from + 500; p++) {
      if (!used.has(p) && (await portFree(p))) return p;
    }
    throw new Error('Não achei porta livre.');
  }

  // ---------- criar / editar / apagar ----------
  async add(folder, name) {
    if (!folder || !fs.existsSync(folder) || !fs.statSync(folder).isDirectory()) throw new Error('Essa pasta não existe.');
    folder = path.resolve(folder);
    if (this.sites.some((s) => s.folder === folder)) throw new Error('Essa pasta já é um site no EZhost.');
    const d = detect(folder);
    name = (name || path.basename(folder)).trim();
    let slug = slugify(name);
    while (this.sites.some((s) => s.slug === slug)) slug += '_2';
    const site = {
      id: crypto.randomBytes(6).toString('hex'),
      name,
      slug,
      folder,
      type: d.type,
      entry: d.entry || null,
      docroot: d.docroot || '',
      port: await this._freePort(),
      autoPublic: false,
      autoStart: false,
      db: null
    };
    this.sites.push(site);
    this._save();
    return this.view(site.id);
  }

  async update(id, changes) {
    const s = this.get(id);
    const allowed = ['name', 'type', 'entry', 'docroot', 'port', 'autoPublic', 'autoStart'];
    await this._settle(id);
    const wasRunning = this._live(id).status === 'running';
    if (changes.type && !['static', 'node', 'php'].includes(changes.type)) throw new Error('Tipo inválido.');
    if (changes.port !== undefined) {
      const p = Number(changes.port);
      if (!Number.isInteger(p) || p < 1024 || p > 65535) throw new Error('A porta tem que ser um número entre 1024 e 65535.');
      if (this.sites.some((x) => x.id !== id && x.port === p)) throw new Error('Outro site já usa essa porta.');
      changes.port = p;
    }
    if (changes.entry !== undefined && changes.entry && !fs.existsSync(path.join(s.folder, changes.entry))) throw new Error(`Não achei "${changes.entry}" na pasta.`);
    if (wasRunning) await this.stop(id);
    for (const k of allowed) if (changes[k] !== undefined) s[k] = changes[k];
    this._save();
    if (wasRunning) await this.start(id);
    return this.view(id);
  }

  async redetect(id) {
    const s = this.get(id);
    const d = detect(s.folder);
    return this.update(id, { type: d.type, entry: d.entry || null, docroot: d.docroot || '' });
  }

  async remove(id) {
    const s = this.get(id);
    await this.stop(id);
    if (s.db && this.ezmysql) await this.ezmysql.disconnectSite(s.db).catch(() => {});
    this.sites = this.sites.filter((x) => x.id !== id);
    delete this.live[id];
    this._save();
  }

  // ---------- banco (EZmysql) ----------
  async connectDb(id, dbName) {
    const s = this.get(id);
    if (!this.ezmysql) throw new Error('EZmysql indisponível.');
    if (s.db) await this.ezmysql.disconnectSite(s.db).catch(() => {});
    s.db = await this.ezmysql.connectSite(s.slug, dbName);
    this._save();
    this.log(id, `Conectado no banco "${dbName}" com o usuário ${s.db.user}.`);
    if (s.type !== 'static') await this._restartIfRunning(id, 'Reiniciando pra pegar as variáveis do banco...');
    return this.view(id);
  }
  async disconnectDb(id) {
    const s = this.get(id);
    if (s.db && this.ezmysql) await this.ezmysql.disconnectSite(s.db).catch(() => {});
    s.db = null;
    this._save();
    this.log(id, 'Banco desconectado.');
    if (s.type !== 'static') await this._restartIfRunning(id, 'Reiniciando sem as variáveis do banco...');
    return this.view(id);
  }
  dbEnv(s) {
    if (!s.db) return {};
    const cfg = this.ezmysql && this.ezmysql.config();
    const port = (cfg && cfg.port) || s.db.port;
    return {
      DB_HOST: '127.0.0.1',
      DB_PORT: String(port),
      DB_USER: s.db.user,
      DB_PASSWORD: s.db.password,
      DB_NAME: s.db.name,
      DATABASE_URL: `mysql://${encodeURIComponent(s.db.user)}:${encodeURIComponent(s.db.password)}@127.0.0.1:${port}/${s.db.name}`
    };
  }
  // pra mostrar na tela "como usar no código"
  dbSecrets(id) {
    const s = this.get(id);
    return this.dbEnv(s);
  }

  // ---------- ligar / desligar ----------
  async start(id) {
    const s = this.get(id);
    const l = this._live(id);
    if (l.status === 'running' || l.status === 'starting') return this.view(id);
    if (!fs.existsSync(s.folder)) throw new Error('A pasta desse site sumiu. Ela foi movida ou apagada?');
    l.status = 'starting';
    l.error = null;
    this._emit(id);
    try {
      if (!(await portFree(s.port))) {
        const old = s.port;
        s.port = await this._freePort(s.port + 1, s.id);
        this._save();
        this.log(id, `A porta ${old} tava ocupada por outro programa, usando a ${s.port}.`);
      }
      if (s.type === 'static') await this._startStatic(s, l);
      else if (s.type === 'node') await this._startProcess(s, l, this._nodeCommand(s));
      else if (s.type === 'php') await this._startProcess(s, l, this._phpCommand(s));
      l.status = 'running';
      this.log(id, `No ar em http://127.0.0.1:${s.port}`);
      this._emit(id);
      if (s.autoPublic) this.publish(id).catch(() => {});
      return this.view(id);
    } catch (e) {
      await this._kill(l);
      l.status = 'error';
      l.error = e.message;
      this.log(id, 'Erro: ' + e.message);
      this._emit(id);
      throw e;
    }
  }

  async _startStatic(s, l) {
    const server = createStaticServer(s.folder, (line) => this.log(s.id, line));
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(s.port, '127.0.0.1', resolve);
    });
    l.server = server;
  }

  _nodeCommand(s) {
    const d = detect(s.folder);
    if (d.needsInstall) throw new Error('Esse projeto tem dependências mas não tem a pasta node_modules. Roda "npm install" na pasta dele uma vez.');
    const entry = s.entry || d.entry;
    if (!entry) throw new Error('Não achei o arquivo principal (server.js, index.js...). Escolhe ele nas configurações do site.');
    // o próprio Electron roda Node, então ninguém precisa ter Node instalado
    const env = process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {};
    return { file: process.execPath, args: [entry], env };
  }

  _phpCommand(s) {
    const php = this.runtimes.phpPath();
    if (!php) throw new Error('O PHP ainda não tá instalado.');
    const ini = this.runtimes.phpIni();
    const docroot = path.join(s.folder, s.docroot || '');
    const router = path.join(this.dataDir, 'php-router.php');
    fs.writeFileSync(router, PHP_ROUTER);
    const args = [];
    if (ini) args.push('-c', ini);
    args.push('-S', `127.0.0.1:${s.port}`, '-t', docroot, router);
    return { file: php, args, env: {} };
  }

  async _startProcess(s, l, cmd) {
    const env = {
      ...process.env,
      ...cmd.env,
      PORT: String(s.port),
      HOST: '127.0.0.1',
      NODE_ENV: 'production',
      ...this.dbEnv(s)
    };
    const proc = spawn(cmd.file, cmd.args, { cwd: s.folder, env, windowsHide: true });
    l.proc = proc;
    let exited = null;
    // o servidor do PHP fala "Accepted/Closing" a cada visita; isso só polui o log
    const noise = /\] \S+:\d+ (Accepted|Closing|Closed without sending a request.*)$/;
    const onData = (d) => d.toString().split(/\r?\n/).filter((l) => l && !noise.test(l)).forEach((line) => this.log(s.id, line));
    proc.stdout.on('data', onData);
    proc.stderr.on('data', onData);
    proc.on('error', (e) => { exited = e.message; });
    proc.on('exit', (code) => {
      exited = exited || `código ${code}`;
      l.proc = null;
      if (l.status === 'running') {
        l.status = 'error';
        l.error = `O site parou sozinho (${exited}). Olha os logs.`;
        this.log(s.id, l.error);
        this._stopTunnel(l);
        this._emit(s.id);
      }
    });
    const deadline = Date.now() + 20000;
    while (Date.now() < deadline) {
      if (exited) throw new Error(`O site fechou logo ao ligar (${exited}). Olha os logs.`);
      if (await portOpen(s.port)) return;
      await sleep(250);
    }
    throw new Error(
      s.type === 'node'
        ? `O site ligou mas não abriu a porta ${s.port}. O código precisa escutar em process.env.PORT (ex: app.listen(process.env.PORT)).`
        : 'O PHP não respondeu a tempo.'
    );
  }

  async _kill(l) {
    if (l.server) {
      await new Promise((r) => { l.server.close(() => r()); l.server.closeAllConnections && l.server.closeAllConnections(); });
      l.server = null;
    }
    if (l.proc) {
      const p = l.proc;
      await new Promise((r) => {
        const t = setTimeout(() => { try { p.kill('SIGKILL'); } catch {} r(); }, 4000);
        p.once('exit', () => { clearTimeout(t); r(); });
        try { p.kill(); } catch { r(); }
      });
      l.proc = null;
    }
  }

  async stop(id) {
    const l = this._live(id);
    this._stopTunnel(l);
    l.status = 'stopping';
    await this._kill(l);
    l.status = 'stopped';
    l.error = null;
    this._emit(id);
    return this.view(id);
  }

  // ---------- na internet ----------
  _stopTunnel(l) {
    if (l.tunnel) l.tunnel.stop();
    l.tunnel = null;
    l.publicUrl = null;
    l.publicStatus = 'off';
    l.publicError = null;
  }
  async publish(id) {
    const s = this.get(id);
    const l = this._live(id);
    if (l.status !== 'running') await this.start(id);
    if (l.publicStatus === 'on' || l.publicStatus === 'opening') return this.view(id);
    const cf = this.runtimes.cloudflaredPath();
    if (!cf) throw new Error('O túnel da Cloudflare ainda não tá instalado.');
    l.publicStatus = 'opening';
    l.publicError = null;
    this._emit(id);
    this.log(id, 'Abrindo o túnel da Cloudflare...');
    try {
      const t = await startQuickTunnel(cf, `http://127.0.0.1:${s.port}`, { onLog: (line) => this.log(id, '[túnel] ' + line) });
      l.tunnel = t;
      l.publicUrl = t.url;
      l.publicStatus = 'on';
      this.log(id, `Na internet: ${t.url}`);
      t.proc.on('exit', () => {
        if (l.tunnel === t) {
          l.tunnel = null;
          l.publicUrl = null;
          l.publicStatus = 'error';
          l.publicError = 'O túnel caiu. Liga de novo.';
          this._emit(id);
        }
      });
    } catch (e) {
      l.publicStatus = 'error';
      l.publicError = e.message;
      this.log(id, 'Túnel: ' + e.message);
      this._emit(id);
      throw e;
    }
    this._emit(id);
    return this.view(id);
  }
  async unpublish(id) {
    const l = this._live(id);
    this._stopTunnel(l);
    this.log(id, 'Saiu da internet.');
    this._emit(id);
    return this.view(id);
  }

  async stopAll() {
    for (const s of this.sites) await this.stop(s.id).catch(() => {});
  }
}

// roteador do servidor do PHP: bloqueia arquivos sensíveis antes de qualquer coisa
const PHP_ROUTER = `<?php
// criado pelo EZhost
$uri = rawurldecode(parse_url($_SERVER['REQUEST_URI'] ?? '/', PHP_URL_PATH) ?? '/');
if (strpos($uri, "\\0") !== false || preg_match('#(^|/)(\\.(?!well-known(/|$))[^/]*|vendor|node_modules|composer\\.(json|lock)|package(-lock)?\\.json|[^/]*\\.(sql|sqlite|db|bak|log|ini|env|pem|key))(/|$)#i', $uri)) {
    http_response_code(404);
    header('Content-Type: text/html; charset=utf-8');
    echo '<!doctype html><meta charset="utf-8"><title>404</title><body style="font-family:sans-serif;text-align:center;padding:60px"><h1>404</h1><p>Essa página não existe.</p></body>';
    return true;
}
header('X-Content-Type-Options: nosniff');
header('X-Frame-Options: SAMEORIGIN');
header('Referrer-Policy: strict-origin-when-cross-origin');
header_remove('X-Powered-By');
$file = $_SERVER['DOCUMENT_ROOT'] . $uri;
if ($uri !== '/' && is_file($file)) return false;
if (is_dir($file) && is_file(rtrim($file, '/') . '/index.php')) return false;
if (is_dir($file) && is_file(rtrim($file, '/') . '/index.html')) return false;
// URL bonita: tudo que não é arquivo vai pro index.php (Laravel, Slim, WordPress...)
$front = $_SERVER['DOCUMENT_ROOT'] . '/index.php';
if (is_file($front)) { $_SERVER['SCRIPT_NAME'] = '/index.php'; require $front; return true; }
return false;
`;

module.exports = { SiteManager, detect, slugify };
