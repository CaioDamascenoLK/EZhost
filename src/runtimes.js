// EZhost - os programas que o EZhost usa por baixo: PHP e o túnel da Cloudflare.
// No Windows ele baixa sozinho e guarda dentro da pasta do app.

const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

const IS_WIN = process.platform === 'win32';
const exe = (n) => (IS_WIN ? n + '.exe' : n);

const PHP_URLS = [
  'https://downloads.php.net/~windows/releases/latest/php-8.4-nts-Win32-vs17-x64-latest.zip',
  'https://windows.php.net/downloads/releases/latest/php-8.4-nts-Win32-vs17-x64-latest.zip'
];
const CLOUDFLARED_URL = {
  win32: 'https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe',
  linux: 'https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64'
};

function run(file, args, opts = {}) {
  return new Promise((resolve, reject) => {
    execFile(file, args, { windowsHide: true, ...opts }, (err, stdout, stderr) => (err ? reject(Object.assign(err, { stderr })) : resolve(stdout)));
  });
}

function which(name) {
  const dirs = (process.env.PATH || '').split(path.delimiter);
  for (const d of dirs) {
    const p = path.join(d, exe(name));
    if (d && fs.existsSync(p)) return p;
  }
  return null;
}

async function download(url, dest, onProgress = () => {}) {
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const total = Number(res.headers.get('content-length')) || 0;
  const tmp = dest + '.part';
  const out = fs.createWriteStream(tmp);
  let done = 0;
  const reader = res.body.getReader();
  for (;;) {
    const { value, done: end } = await reader.read();
    if (end) break;
    done += value.length;
    if (!out.write(value)) await new Promise((r) => out.once('drain', r));
    onProgress({ done, total });
  }
  await new Promise((r, j) => out.end((e) => (e ? j(e) : r())));
  fs.renameSync(tmp, dest);
}

class Runtimes {
  constructor(binDir) {
    this.binDir = binDir;
    fs.mkdirSync(binDir, { recursive: true });
  }

  // ---------- PHP ----------
  phpPath() {
    const own = path.join(this.binDir, 'php', exe('php'));
    if (fs.existsSync(own)) return own;
    return process.env.EZ_PHP || which('php');
  }
  phpIni() {
    const p = this.phpPath();
    if (!p || !p.startsWith(this.binDir)) return null; // PHP do sistema usa o php.ini dele
    const dir = path.dirname(p);
    const ini = path.join(dir, 'php.ini');
    if (!fs.existsSync(ini)) {
      fs.writeFileSync(ini, [
        '; criado pelo EZhost',
        `extension_dir = "${path.join(dir, 'ext').replace(/\\/g, '/')}"`,
        'extension=pdo_mysql', 'extension=mysqli', 'extension=mbstring', 'extension=openssl',
        'extension=curl', 'extension=fileinfo', 'extension=gd', 'extension=intl', 'extension=zip',
        'display_errors = Off', 'log_errors = On', 'expose_php = Off',
        'upload_max_filesize = 64M', 'post_max_size = 64M', 'memory_limit = 256M',
        'variables_order = "EGPCS"', 'date.timezone = America/Sao_Paulo', ''
      ].join('\n'));
    }
    return ini;
  }
  async installPhp(onProgress) {
    if (!IS_WIN) throw new Error('No Linux/Mac instala o PHP pelo sistema (ex: sudo apt install php-cli php-mysql).');
    const dir = path.join(this.binDir, 'php');
    const zip = path.join(this.binDir, 'php.zip');
    let last;
    for (const url of PHP_URLS) {
      try {
        await download(url, zip, (p) => onProgress && onProgress({ what: 'php', ...p }));
        last = null;
        break;
      } catch (e) {
        last = e;
      }
    }
    if (last) throw new Error('Não consegui baixar o PHP. (' + last.message + ')');
    fs.mkdirSync(dir, { recursive: true });
    await run('tar', ['-xf', zip, '-C', dir]);
    fs.rmSync(zip, { force: true });
    if (!this.phpPath()) throw new Error('Baixei o PHP mas não achei o php.exe.');
    this.phpIni();
  }

  // ---------- cloudflared ----------
  cloudflaredPath() {
    const own = path.join(this.binDir, exe('cloudflared'));
    if (fs.existsSync(own)) return own;
    return process.env.EZ_CLOUDFLARED || which('cloudflared');
  }
  async installCloudflared(onProgress) {
    const url = CLOUDFLARED_URL[process.platform];
    if (!url) throw new Error('Não tenho o túnel pra esse sistema ainda.');
    const dest = path.join(this.binDir, exe('cloudflared'));
    try {
      await download(url, dest, (p) => onProgress && onProgress({ what: 'cloudflared', ...p }));
    } catch (e) {
      throw new Error('Não consegui baixar o túnel da Cloudflare. (' + e.message + ')');
    }
    if (!IS_WIN) fs.chmodSync(dest, 0o755);
  }

  state() {
    return { php: this.phpPath(), cloudflared: this.cloudflaredPath(), canDownload: IS_WIN };
  }
}

module.exports = { Runtimes };
