// Tiny .env helpers for the scripts: load it, and fill empty KEY= lines in place (values are never printed).
const fs = require('node:fs');
const path = require('node:path');
const FILE = path.join(__dirname, '..', '.env');

const load = () => process.loadEnvFile(FILE);
function fill(values) {
  let s = fs.readFileSync(FILE, 'utf8');
  for (const [k, v] of Object.entries(values)) {
    const re = new RegExp(`^${k}=.*$`, 'm');
    s = re.test(s) ? s.replace(re, `${k}=${v}`) : s + `\n${k}=${v}\n`;
    process.env[k] = v;
  }
  fs.writeFileSync(FILE, s);
}
module.exports = { load, fill };
