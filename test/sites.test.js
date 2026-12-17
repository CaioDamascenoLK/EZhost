// Testes do EZhost: sites estático/Node/PHP de verdade, segurança, túnel (falso) e EZmysql.
// Uso: npm test

const fs = require('fs');
const path = require('path');
const http = require('http');
const assert = require('assert');
const { SiteManager, detect } = require('../src/sites');
const { Runtimes } = require('../src/runtimes');
const { EzMysqlLink } = require('../src/ezmysql');

const base = path.join(__dirname, '..', '.test-data');
fs.rmSync(base, { recursive: true, force: true });
const w = (p, c) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, c); };

function get(url, opts = {}) {
  return new Promise((resolve, reject) => {
    const o = { method: opts.method || 'GET', headers: opts.headers || {} };
    if (opts.rawPath) o.path = opts.rawPath;
    const req = http.request(url, o, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

const step = (s) => console.log('✔', s);
const skip = (s) => console.log('⚠', s);

(async () => {
  // ---------- pastas de exemplo ----------
  const outside = path.join(base, 'segredo-fora.txt');
  w(outside, 'NAO PODE VAZAR');
  const st = path.join(base, 'sites', 'meu-portfolio');
  w(path.join(st, 'index.html'), '<h1>Oi do Caio</h1>');
  w(path.join(st, 'sobre.html'), '<h1>Sobre</h1>');
  w(path.join(st, 'blog', 'index.html'), '<h1>Blog</h1>');
  w(path.join(st, '404.html'), '<h1>Perdido?</h1>');
  w(path.join(st, '.env'), 'DB_PASSWORD=supersecreta');
  w(path.join(st, '.git', 'config'), '[remote] url=segredo');
  w(path.join(st, 'backup.sql'), 'INSERT INTO senhas');
  w(path.join(st, 'node_modules', 'x', 'index.js'), 'segredo');
  w(path.join(st, '.well-known', 'security.txt'), 'Contact: caio');
  w(path.join(st, 'video.mp4'), Buffer.alloc(1000, 7));
  try { fs.symlinkSync(outside, path.join(st, 'atalho.txt')); } catch {}

  const nd = path.join(base, 'sites', 'api-node');
  w(path.join(nd, 'package.json'), JSON.stringify({ name: 'api', scripts: { start: 'node server.js' } }));
  w(path.join(nd, 'server.js'), `require('http').createServer((q, r) => { r.setHeader('content-type','application/json'); r.end(JSON.stringify({ ok: true, db: process.env.DB_NAME || null, url: q.url })); }).listen(process.env.PORT, process.env.HOST);`);
  const bad = path.join(base, 'sites', 'node-teimoso');
  w(path.join(bad, 'index.js'), `require('http').createServer((q, r) => r.end('x')).listen(45999, '127.0.0.1');`);
  const crash = path.join(base, 'sites', 'node-quebrado');
  w(path.join(crash, 'index.js'), `throw new Error('bug de propósito')`);
  const ph = path.join(base, 'sites', 'loja-php');
  w(path.join(ph, 'index.php'), `<?php header('content-type: text/plain'); echo 'php:' . (getenv('DB_NAME') ?: 'sem-banco') . ':' . parse_url($_SERVER['REQUEST_URI'], PHP_URL_PATH);`);
  w(path.join(ph, 'info.php'), `<?php echo 'info';`);
  w(path.join(ph, '.env'), 'SEGREDO=1');
  w(path.join(ph, 'config.ini'), 'senha=1');
  w(path.join(ph, 'vendor', 'autoload.php'), '<?php echo "vendor";');

  // ---------- detecção ----------
  assert.deepEqual(detect(st), { type: 'static' });
  assert.equal(detect(nd).type, 'node');
  assert.equal(detect(nd).entry, 'server.js');
  assert.equal(detect(ph).type, 'php');
  step('detecta estático, Node e PHP sozinho');

  // túnel falso: imprime um link igual o cloudflared e fica vivo
  const fakeCf = path.join(base, 'cloudflared-fake');
  w(fakeCf, `#!/usr/bin/env node
console.error('INF Requesting new quick Tunnel on trycloudflare.com...');
setTimeout(() => console.error('INF |  https://caio-teste-legal.trycloudflare.com  |'), 300);
setInterval(() => {}, 1000);`);
  fs.chmodSync(fakeCf, 0o755);
  process.env.EZ_CLOUDFLARED = fakeCf;

  const runtimes = new Runtimes(path.join(base, 'bin'));
  const ezmDir = path.join(base, 'ezmysql-data');
  const sites = new SiteManager({ dataDir: path.join(base, 'ezhost'), runtimes, ezmysql: new EzMysqlLink(ezmDir) });
  let mysqlServer = null;

  try {
    // ---------- estático ----------
    const s1 = await sites.add(st);
    assert.equal(s1.type, 'static');
    assert.equal(s1.name, 'meu-portfolio');
    await sites.start(s1.id);
    const u = `http://127.0.0.1:${sites.get(s1.id).port}`;
    let r = await get(u + '/');
    assert.equal(r.status, 200);
    assert.match(r.body, /Oi do Caio/);
    assert.equal(r.headers['x-content-type-options'], 'nosniff');
    assert.equal((await get(u + '/sobre')).status, 200);
    r = await get(u + '/blog');
    assert.equal(r.status, 301);
    assert.equal(r.headers.location, '/blog/');
    assert.match((await get(u + '/blog/')).body, /Blog/);
    r = await get(u + '/nao-existe');
    assert.equal(r.status, 404);
    assert.match(r.body, /Perdido/);
    step('estático: index, URL limpa (/sobre), pasta com /, 404 personalizado');

    for (const p of ['/.env', '/.git/config', '/backup.sql', '/node_modules/x/index.js', '/%2e%65nv', '/../segredo-fora.txt', '/..%2f..%2fsegredo-fora.txt', '/blog/..%2f.env', '/atalho.txt', '/.ENV']) {
      const res = await get(u, { rawPath: p });
      assert.equal(res.status, 404, `${p} deveria ser 404 e foi ${res.status}`);
      assert.ok(!/supersecreta|segredo|NAO PODE VAZAR|INSERT/.test(res.body), `${p} vazou!`);
    }
    assert.equal((await get(u + '/.well-known/security.txt')).status, 200);
    assert.equal((await get(u + '/', { method: 'POST' })).status, 405);
    step('estático: bloqueia .env, .git, .sql, node_modules, sair da pasta (../, %2f) e atalho pra fora');

    r = await get(u + '/video.mp4', { headers: { Range: 'bytes=10-19' } });
    assert.equal(r.status, 206);
    assert.equal(r.headers['content-range'], 'bytes 10-19/1000');
    r = await get(u + '/index.html');
    assert.equal((await get(u + '/index.html', { headers: { 'If-None-Match': r.headers.etag } })).status, 304);
    step('estático: Range pra vídeo e cache (304)');

    // ---------- túnel ----------
    let v = await sites.publish(s1.id);
    assert.equal(v.publicStatus, 'on');
    assert.equal(v.publicUrl, 'https://caio-teste-legal.trycloudflare.com');
    v = await sites.unpublish(s1.id);
    assert.equal(v.publicUrl, null);
    await sites.publish(s1.id);
    await sites.stop(s1.id);
    assert.equal(sites.view(s1.id).publicStatus, 'off');
    step('túnel: pega o link https, desliga, e cai junto quando o site para');

    // ---------- Node ----------
    const s2 = await sites.add(nd, 'API do Caio');
    assert.equal(s2.slug, 'api_do_caio');
    await sites.start(s2.id);
    r = await get(`http://127.0.0.1:${sites.get(s2.id).port}/teste`);
    assert.deepEqual(JSON.parse(r.body), { ok: true, db: null, url: '/teste' });
    step('Node: liga com PORT, responde e não precisa de Node instalado (usa o do app)');

    const s3 = await sites.add(bad);
    await assert.rejects(sites.start(s3.id), /process\.env\.PORT/);
    assert.equal(sites.view(s3.id).status, 'error');
    const s4 = await sites.add(crash);
    await assert.rejects(sites.start(s4.id), /fechou logo ao ligar/);
    assert.ok(sites.logs(s4.id).some((l) => /bug de propósito/.test(l)));
    step('Node: explica quando o código ignora a PORT e quando quebra (com o erro nos logs)');

    // ---------- PHP ----------
    if (runtimes.phpPath()) {
      const s5 = await sites.add(ph);
      await sites.start(s5.id);
      const pu = `http://127.0.0.1:${sites.get(s5.id).port}`;
      assert.equal((await get(pu + '/')).body, 'php:sem-banco:/');
      assert.equal((await get(pu + '/produtos/42')).body, 'php:sem-banco:/produtos/42');
      assert.equal((await get(pu + '/info.php')).body, 'info');
      for (const p of ['/.env', '/config.ini', '/vendor/autoload.php', '/.ENV']) {
        const res = await get(pu, { rawPath: p });
        assert.equal(res.status, 404, `PHP ${p} deveria ser 404`);
      }
      assert.ok(!(await get(pu + '/')).headers['x-powered-by']);
      step('PHP: roda, URL bonita vai pro index.php, bloqueia .env/.ini/vendor, esconde versão');
    } else skip('PHP não instalado aqui, pulei');

    // ---------- EZmysql ----------
    const ezmSrc = process.env.EZMYSQL_SRC || path.join(__dirname, '..', '..', 'ezmysql', 'src', 'server.js');
    if (fs.existsSync(ezmSrc)) {
      const { ServerManager } = require(ezmSrc);
      mysqlServer = new ServerManager(ezmDir);
      mysqlServer.config.port = 3397;
      mysqlServer._saveConfig();
      await mysqlServer.start();
      const link = sites.ezmysql;
      const stt = await link.status();
      assert.equal(stt.online, true);
      sites.start(s2.id).catch(() => {}); // conecta o banco no meio do "ligando"
      v = await sites.connectDb(s2.id, 'api_db');
      assert.equal(v.db.user, 'site_api_do_caio');
      assert.equal(v.db.password, undefined); // senha não vai pra tela
      r = await get(`http://127.0.0.1:${sites.get(s2.id).port}/`);
      assert.equal(JSON.parse(r.body).db, 'api_db');
      const env = sites.dbSecrets(s2.id);
      const mysql = require('mysql2/promise');
      const c = await mysql.createConnection({ host: env.DB_HOST, port: Number(env.DB_PORT), user: env.DB_USER, password: env.DB_PASSWORD, database: env.DB_NAME });
      await c.query('CREATE TABLE t (id INT)');
      await assert.rejects(c.query('CREATE DATABASE outro'), /denied/);
      await c.end();
      step('EZmysql: cria banco + usuário só do site, reinicia e o código recebe DB_* (sem acesso a outros bancos)');
      await sites.remove(s2.id);
      const c2 = await mysql.createConnection({ host: '127.0.0.1', port: mysqlServer.config.port, user: 'root', password: mysqlServer.config.rootPassword });
      const [us] = await c2.query("SELECT User FROM mysql.user WHERE User='site_api_do_caio'");
      assert.equal(us.length, 0);
      await c2.end();
      step('EZmysql: apagar o site apaga o usuário do banco');
    } else skip('EZmysql não encontrado ao lado, pulei a integração');

    // ---------- persistência ----------
    const again = new SiteManager({ dataDir: path.join(base, 'ezhost'), runtimes, ezmysql: sites.ezmysql });
    assert.ok(again.list().some((x) => x.name === 'meu-portfolio'));
    step('os sites ficam salvos depois de fechar');

    await sites.stopAll();
    console.log('\nTudo certo 🎉');
  } catch (e) {
    console.error('\n✘ FALHOU:', e);
    for (const s of sites.sites) console.error(`--- logs ${s.name}\n` + sites.logs(s.id).slice(-8).join('\n'));
    await sites.stopAll();
    process.exitCode = 1;
  } finally {
    if (mysqlServer) await mysqlServer.stop().catch(() => {});
  }
})();
