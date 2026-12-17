// EZhost - túnel rápido da Cloudflare.
// O PC abre uma conexão PRA FORA até a Cloudflare e ela entrega o site em https://xxx.trycloudflare.com.
// Ninguém entra na tua rede, não precisa abrir porta, e teu IP fica escondido.

const { spawn } = require('child_process');

const URL_RE = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/i;

function startQuickTunnel(cloudflared, localUrl, { onLog = () => {}, timeout = 45000 } = {}) {
  return new Promise((resolve, reject) => {
    const proc = spawn(cloudflared, ['tunnel', '--no-autoupdate', '--url', localUrl], { windowsHide: true });
    let settled = false;
    const finish = (err, url) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) {
        try { proc.kill(); } catch {}
        reject(err);
      } else resolve({ url, proc, stop: () => { try { proc.kill(); } catch {} } });
    };
    const onData = (d) => {
      for (const line of d.toString().split(/\r?\n/).filter(Boolean)) {
        onLog(line.replace(/^\S+\s+(INF|WRN|ERR)\s+/, '$1 '));
        const m = line.match(URL_RE);
        if (m && !/api\.trycloudflare\.com/i.test(m[0])) finish(null, m[0]);
        if (/failed to request quick Tunnel|error requesting/i.test(line)) finish(new Error('A Cloudflare não liberou o túnel agora. Tenta de novo em alguns segundos.'));
      }
    };
    proc.stdout.on('data', onData);
    proc.stderr.on('data', onData);
    proc.on('error', (e) => finish(new Error('Não consegui abrir o túnel: ' + e.message)));
    proc.on('exit', (code) => finish(new Error(`O túnel fechou antes de ficar pronto (código ${code}).`)));
    const timer = setTimeout(() => finish(new Error('O túnel demorou demais. Confere tua internet.')), timeout);
  });
}

module.exports = { startQuickTunnel, URL_RE };
