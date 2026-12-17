// EZhost - servidor de site estático, feito pra não vazar nada.
// Só entrega arquivos de dentro da pasta, nunca arquivos escondidos (.env, .git...),
// nunca lista pasta, e manda cabeçalhos de segurança.

const http = require('http');
const fs = require('fs');
const path = require('path');

const MIME = {
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.txt': 'text/plain; charset=utf-8', '.xml': 'application/xml; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.webp': 'image/webp', '.avif': 'image/avif', '.ico': 'image/x-icon', '.bmp': 'image/bmp',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf',
  '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.wav': 'audio/wav', '.mp4': 'video/mp4', '.webm': 'video/webm',
  '.pdf': 'application/pdf', '.wasm': 'application/wasm', '.zip': 'application/zip',
  '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json', '.map': 'application/json'
};

// arquivos que nunca saem, mesmo sem ponto no começo
const BLOCKED = /(^|\/)(\.(?!well-known(\/|$))[^/]*|node_modules|package(-lock)?\.json|composer\.(json|lock)|.*\.(php|phtml|sql|sqlite|db|bak|log|ini|env|pem|key))(\/|$)/i;

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'SAMEORIGIN',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()'
};

function isBlocked(rel) {
  return BLOCKED.test(rel.replace(/\\/g, '/'));
}

function createStaticServer(root, onLog = () => {}) {
  const realRoot = fs.realpathSync(root);

  const send404 = (res) => {
    const custom = path.join(realRoot, '404.html');
    res.writeHead(404, { ...SECURITY_HEADERS, 'Content-Type': 'text/html; charset=utf-8' });
    if (fs.existsSync(custom)) fs.createReadStream(custom).pipe(res);
    else res.end('<!doctype html><meta charset="utf-8"><title>404</title><body style="font-family:sans-serif;text-align:center;padding:60px;background:#0e121b;color:#e8ecf4"><h1>404</h1><p>Essa página não existe.</p></body>');
  };

  // acha o arquivo real, sem deixar sair da pasta
  const resolve = (urlPath) => {
    let rel;
    try {
      rel = decodeURIComponent(urlPath.split('?')[0]);
    } catch {
      return null;
    }
    if (rel.includes('\0')) return null;
    rel = path.posix.normalize('/' + rel.replace(/\\/g, '/')).slice(1);
    if (isBlocked(rel)) return null;
    const candidates = [rel];
    if (rel === '' || rel.endsWith('/')) candidates[0] = rel + 'index.html';
    else candidates.push(rel + '.html', rel + '/index.html'); // URL limpa: /sobre -> sobre.html
    for (const c of candidates) {
      const full = path.join(realRoot, c);
      let real;
      try {
        real = fs.realpathSync(full);
      } catch {
        continue;
      }
      if (real !== realRoot && !real.startsWith(realRoot + path.sep)) continue; // atalho pra fora da pasta
      if (isBlocked(path.relative(realRoot, real))) continue;
      const st = fs.statSync(real);
      if (st.isFile()) return { file: real, stat: st, redirect: null };
      if (st.isDirectory() && !c.endsWith('/') && fs.existsSync(path.join(real, 'index.html'))) {
        return { redirect: '/' + c + '/' };
      }
    }
    return null;
  };

  const server = http.createServer((req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { ...SECURITY_HEADERS, Allow: 'GET, HEAD' });
      return res.end();
    }
    const found = resolve(req.url);
    onLog(`${req.method} ${req.url} ${found ? (found.redirect ? 301 : 200) : 404}`);
    if (!found) return send404(res);
    if (found.redirect) {
      res.writeHead(301, { ...SECURITY_HEADERS, Location: found.redirect });
      return res.end();
    }
    const { file, stat } = found;
    const etag = `W/"${stat.size}-${stat.mtimeMs.toString(36)}"`;
    const headers = {
      ...SECURITY_HEADERS,
      'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'Last-Modified': stat.mtime.toUTCString(),
      ETag: etag,
      'Cache-Control': /\.html?$/i.test(file) ? 'no-cache' : 'public, max-age=3600'
    };
    if (req.headers['if-none-match'] === etag) {
      res.writeHead(304, headers);
      return res.end();
    }
    // suporte a Range (vídeo e áudio pulam pra frente)
    const range = req.headers.range && req.headers.range.match(/^bytes=(\d*)-(\d*)$/);
    if (range && stat.size > 0) {
      let start = range[1] === '' ? stat.size - Number(range[2]) : Number(range[1]);
      let end = range[1] !== '' && range[2] !== '' ? Number(range[2]) : stat.size - 1;
      start = Math.max(0, start);
      end = Math.min(end, stat.size - 1);
      if (start > end) {
        res.writeHead(416, { ...headers, 'Content-Range': `bytes */${stat.size}` });
        return res.end();
      }
      res.writeHead(206, { ...headers, 'Content-Range': `bytes ${start}-${end}/${stat.size}`, 'Content-Length': end - start + 1, 'Accept-Ranges': 'bytes' });
      if (req.method === 'HEAD') return res.end();
      return fs.createReadStream(file, { start, end }).pipe(res);
    }
    res.writeHead(200, { ...headers, 'Content-Length': stat.size, 'Accept-Ranges': 'bytes' });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(file).pipe(res);
  });
  return server;
}

module.exports = { createStaticServer, isBlocked };
