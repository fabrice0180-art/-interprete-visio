// Intègre la clé DeepL dans le logiciel, chiffrée, au moment de la fabrication.
// La clé vient du secret GitHub DEEPL_API_KEY : elle n'est jamais écrite dans le code du dépôt.
// Sans secret, le logiciel est fabriqué sans clé intégrée (DeepL reste réglable à la main).
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const OUT = path.join(__dirname, '..', 'cle-integree.json');
// Doit rester identique à PEPPER dans main.js
const PEPPER = 'IV|fr.fabricem.interpretevisio|deepl|2026';

const key = String(process.env.DEEPL_API_KEY || '').trim();
if (!key) {
  fs.rmSync(OUT, { force: true });
  console.log('Pas de secret DEEPL_API_KEY : fabrication sans clé DeepL intégrée.');
  process.exit(0);
}
if (!/^[0-9a-f-]{36}(:fx)?$/i.test(key)) {
  console.error('Le secret DEEPL_API_KEY ne ressemble pas à une clé DeepL (xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx:fx).');
  process.exit(1);
}

const salt = crypto.randomBytes(32);
const iv = crypto.randomBytes(12);
const k = crypto.createHash('sha256').update(Buffer.concat([salt, Buffer.from(PEPPER)])).digest();
const c = crypto.createCipheriv('aes-256-gcm', k, iv);
const data = Buffer.concat([c.update(key, 'utf8'), c.final()]);

fs.writeFileSync(OUT, JSON.stringify({
  v: 1,
  s: salt.toString('base64'),
  iv: iv.toString('base64'),
  tag: c.getAuthTag().toString('base64'),
  d: data.toString('base64'),
  tail: key.slice(-6)
}));
console.log('Clé DeepL intégrée et chiffrée (…' + key.slice(-6) + ').');
