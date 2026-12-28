'use strict';
// API keys for the AI Hub, encrypted with Electron's safeStorage (DPAPI on Windows,
// Keychain on macOS, libsecret on Linux). A key is never written in plain text: if
// encryption is not available, saving is refused.

const fs = require('fs');
const path = require('path');
const { tr } = require('./i18n');

const NAMES = ['anthropic-admin', 'anthropic-api', 'openai-admin', 'openrouter'];

class Secrets {
  // safeStorage: Electron's module, or a stand-in with the same three methods (tests).
  constructor(file, safeStorage) {
    this.file = file;
    this.safe = safeStorage;
  }

  read() {
    try { return JSON.parse(fs.readFileSync(this.file, 'utf8')) || {}; } catch { return {}; }
  }

  write(data) {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }

  available() {
    try { return !!this.safe && this.safe.isEncryptionAvailable(); } catch { return false; }
  }

  set(name, value) {
    if (!NAMES.includes(name)) throw new Error(tr('Unknown key'));
    const v = String(value || '').trim();
    if (!v) throw new Error(tr('The key is empty'));
    if (v.length > 4096 || /\s/.test(v)) throw new Error(tr('That does not look like an API key'));
    if (!this.available()) throw new Error(tr('Secure storage is not available on this computer, so the key was not saved'));
    const data = this.read();
    data[name] = this.safe.encryptString(v).toString('base64');
    this.write(data);
  }

  get(name) {
    const enc = this.read()[name];
    if (!enc || !this.available()) return null;
    try { return this.safe.decryptString(Buffer.from(enc, 'base64')); } catch { return null; }
  }

  has(name) { return !!this.read()[name]; }

  delete(name) {
    const data = this.read();
    delete data[name];
    this.write(data);
  }

  // Which keys are saved; never the keys themselves.
  status() {
    return Object.fromEntries(NAMES.map((n) => [n, this.has(n)]));
  }
}

module.exports = { Secrets, NAMES };
