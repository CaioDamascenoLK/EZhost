// EZhost - conversa com o EZmysql (se ele estiver instalado nesse PC).
// Lê a config dele pra saber porta e senha do root, e cria um usuário só pro site.

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const mysql = require('mysql2/promise');

const SYSTEM_DBS = ['information_schema', 'mysql', 'performance_schema', 'sys'];

function appDataDir() {
  if (process.platform === 'win32') return process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Application Support');
  return process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
}

class EzMysqlLink {
  constructor(dir) {
    this.dir = dir || process.env.EZMYSQL_DIR || path.join(appDataDir(), 'EZmysql', 'ezmysql');
  }
  config() {
    try {
      return JSON.parse(fs.readFileSync(path.join(this.dir, 'config.json'), 'utf8'));
    } catch {
      return null;
    }
  }
  async _conn() {
    const c = this.config();
    if (!c) throw new Error('Não achei o EZmysql nesse PC.');
    try {
      return await mysql.createConnection({ host: '127.0.0.1', port: c.port, user: 'root', password: c.rootPassword, connectTimeout: 2000 });
    } catch {
      throw new Error('O EZmysql tá instalado mas desligado. Liga ele e tenta de novo.');
    }
  }

  // installed: achou a config | online: o servidor responde
  async status() {
    const c = this.config();
    if (!c) return { installed: false, online: false, databases: [] };
    let conn;
    try {
      conn = await this._conn();
      const [rows] = await conn.query('SHOW DATABASES');
      const databases = rows.map((r) => r.Database).filter((d) => !SYSTEM_DBS.includes(d));
      return { installed: true, online: true, port: c.port, databases };
    } catch {
      return { installed: true, online: false, port: c.port, databases: [] };
    } finally {
      if (conn) await conn.end().catch(() => {});
    }
  }

  // cria (ou recria) o usuário do site com acesso só àquele banco
  async connectSite(siteSlug, dbName) {
    if (!/^[A-Za-z0-9_]{1,64}$/.test(dbName)) throw new Error('Nome de banco inválido.');
    const user = ('site_' + siteSlug).slice(0, 32);
    const password = crypto.randomBytes(15).toString('base64url');
    const conn = await this._conn();
    try {
      const [dbs] = await conn.query('SHOW DATABASES LIKE ?', [dbName]);
      if (!dbs.length) await conn.query(`CREATE DATABASE ${mysql.escapeId(dbName)} CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
      await conn.query('DROP USER IF EXISTS ?@?', [user, 'localhost']);
      await conn.query('CREATE USER ?@? IDENTIFIED BY ?', [user, 'localhost', password]);
      await conn.query(`GRANT ALL PRIVILEGES ON ${mysql.escapeId(dbName)}.* TO ?@?`, [user, 'localhost']);
    } finally {
      await conn.end().catch(() => {});
    }
    return { name: dbName, user, password, port: this.config().port };
  }

  async disconnectSite(db) {
    if (!db || !db.user) return;
    const conn = await this._conn();
    try {
      await conn.query('DROP USER IF EXISTS ?@?', [db.user, 'localhost']);
    } finally {
      await conn.end().catch(() => {});
    }
  }
}

module.exports = { EzMysqlLink };
