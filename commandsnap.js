'use strict';
// The bot's command numbers, categories and version for the home and Bot pages (v4.11.0).
// The bot's repository carries site-commands.json; the running site reads it from GitHub now and then, so the pages follow each
// release by themselves. public/commands.json (shipped with the site) is used until then, and whenever GitHub cannot be read.
const fs = require('node:fs');
const path = require('node:path');
const { validate } = require('./tools/refresh-commands');

const URL_DEFAULT = 'https://raw.githubusercontent.com/nels0nfx/TurboFex/main/site-commands.json';
const EVERY = 15 * 60 * 1000;
let live = null;

const bundled = () => { try { return JSON.parse(fs.readFileSync(path.join(__dirname, 'public', 'commands.json'), 'utf8')); } catch (e) { return null; } };
const parts = (v) => String(v).split('.').map(Number);
const older = (a, b) => { const x = parts(a), y = parts(b); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i]; return false; };

// only a file of exactly the expected shape replaces what is shown, and never an older bot version than the site shipped with
function accept(j) {
  try {
    if (!j || !Array.isArray(j.categories) || validate(j, [], null).length) return false;
    if (!Number.isInteger(j.bot.all) || j.bot.all < j.bot.commands || j.bot.all > 5000) return false;
    if (j.categories.some((c) => c.title.length > 30 || c.commands.some((x) => typeof x.description !== 'string' || x.description.length > 200))) return false;
    const ours = bundled();
    if (ours && older(j.bot.version, ours.bot.version)) return false;
    live = j;
    return true;
  } catch (e) { return false; }
}
async function refresh(fetchImpl = fetch, url = process.env.TFX_COMMANDS_URL || URL_DEFAULT) {
  try {
    const r = await fetchImpl(url, { signal: AbortSignal.timeout(8000), headers: { 'User-Agent': 'TurboFex-Pair' } });
    if (!r.ok) return false;
    const text = await r.text();
    return text.length <= 512 * 1024 && accept(JSON.parse(text));
  } catch (e) { return false; }
}
function start() { refresh(); const t = setInterval(() => refresh(), EVERY); if (t.unref) t.unref(); }
const current = () => live || bundled();
const reset = () => { live = null; };

module.exports = { current, refresh, start, accept, reset };
