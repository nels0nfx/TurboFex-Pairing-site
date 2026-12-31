'use strict';
// The dashboard's control channel, Phase 2 (v3.40.0). Used by dash.js.
//
//  - The BOT opens every connection. It asks "POST /api/bot/poll" with a short status and waits (long poll, up to 25 s) for work, so it
//    works behind any host and needs no open port.
//  - The site answers with signed commands. A command is a short JSON text plus an Ed25519 signature made with a site key. The bot has the
//    matching public key (it saves it the first time it polls) and refuses anything unsigned, expired, meant for another bot or older than the
//    last command it ran. The site never sends anything else: no shell, no files, no chat text.
//  - Commands: status, restart, update, settings (a fixed list of values), and signin.code (the bot sends a 6-digit sign-in code to the owner).
//  - Every command an owner sends is written to an audit list on the account (last 100). The bot also tells the owner in WhatsApp.
//  - Switches: the owner can pause one bot on the site; the bot's owner can switch remote control off in WhatsApp; the site owner can close it
//    for everybody with the setting DASHBOARD_CONTROL=off.
const crypto = require('crypto');
const { createGroups, GROUP_CMDS } = require('./dashgroups');
const { createTools, TOOLS_CMDS, SECRET_CMDS } = require('./dashtools');
const { createPlugins, PLUGIN_CMDS } = require('./dashplugins');
const ADMIN_CMDS = ['admins.add', 'admins.remove'];
const MAX_ADMINS = 10;
const WIPE = [...SECRET_CMDS, 'signin.code', 'admins.add'];   // what is in these (keys, a sign-in code, a phone number) is dropped as soon as the bot has it

const CMD_TTL = 2 * 60 * 1000, HOLD_MS = 25 * 1000, IDLE_GAP = 1, REPLACED_GAP = 120, MAX_PER_POLL = 5, AUDIT_KEEP = 100;
const CODE_TTL = 10 * 60 * 1000, CODE_TRIES = 5, CODES_PER_HOUR = 3;
const TYPES = ['status', 'restart', 'update', 'settings', 'db.save'];
const DB_KINDS = ['PostgreSQL', 'MySQL', 'MongoDB'], MIN_DB = 3000000;
const LANGS = ['en', 'fr', 'es', 'pt', 'ar', 'id'];
const SETTING_KEYS = ['mode', 'prefix', 'lang', 'autoupdate', 'anticall', 'linkpreview'];
const ED_SEED_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const eq = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };

// checks the values of a "settings" command (the bot checks them again, on its own)
function cleanSettings(a) {
  if (!a || typeof a !== 'object' || Array.isArray(a)) return null;
  const out = {};
  for (const k of Object.keys(a)) {
    const v = a[k];
    if (!SETTING_KEYS.includes(k)) return null;
    if (k === 'mode' && (v === 'public' || v === 'private')) out.mode = v;
    else if (k === 'prefix' && typeof v === 'string' && /^[^\sA-Za-z0-9]{1,3}$/.test(v)) out.prefix = v;
    else if (k === 'lang' && (v === 'auto' || LANGS.includes(v))) out.lang = v;
    else if ((k === 'autoupdate' || k === 'linkpreview') && typeof v === 'boolean') out[k] = v;
    else if (k === 'anticall' && ['off', 'reject', 'block'].includes(v)) out.anticall = v;
    else return null;
  }
  return Object.keys(out).length ? out : null;
}
// a small flat result from the bot: short texts, numbers, true/false and short lists. Shown as text only.
function cleanData(d) {
  const out = {};
  if (!d || typeof d !== 'object' || Array.isArray(d)) return out;
  let n = 0;
  for (const k of Object.keys(d)) {
    if (n >= 12 || !/^[a-z]{1,12}$/.test(k)) continue;
    const v = d[k];
    if (typeof v === 'string') out[k] = v.slice(0, 60);
    else if (typeof v === 'number' && Number.isFinite(v)) out[k] = Math.round(v * 100) / 100;
    else if (typeof v === 'boolean') out[k] = v;
    else if (Array.isArray(v)) out[k] = v.filter((x) => typeof x === 'string').slice(0, 8).map((x) => x.slice(0, 24));
    else continue;
    n++;
  }
  return out;
}

function createCtl(h) {
  const { bots, audits, now, save, drop, ev, botAuth, signInBot, signInAs, idHash, maskNum, isOpen, env, secret, ONLINE_MS } = h;
  const holdMs = Number(env.DASH_HOLD_MS) > 0 ? Number(env.DASH_HOLD_MS) : HOLD_MS;
  const cmds = new Map(), queue = new Map(), waiters = new Map(), codes = new Map(), codeLog = new Map(), pollLog = new Map();

  // ---------- the signing key ----------
  // From the setting DASH_SIGN_KEY (64 hex letters) when it is set, otherwise made from the site secret, so it stays the same after a restart.
  const seedHex = /^[0-9a-f]{64}$/i.test(String(env.DASH_SIGN_KEY || '')) ? String(env.DASH_SIGN_KEY) : crypto.createHmac('sha256', String(secret)).update('tfx-dash-sign-v1').digest('hex');
  const priv = crypto.createPrivateKey({ key: Buffer.concat([ED_SEED_PREFIX, Buffer.from(seedHex, 'hex')]), format: 'der', type: 'pkcs8' });
  const pub = crypto.createPublicKey(priv).export({ type: 'spki', format: 'der' }).subarray(-32).toString('base64');
  const controlOpen = () => String(env.DASHBOARD_CONTROL || '') !== 'off';

  // ---------- audit ----------
  function auditOf(acctId) {
    let a = audits.get(acctId);
    if (!a) { a = { id: acctId, list: [] }; audits.set(acctId, a); }
    return a;
  }
  function auditAdd(c, rec) {
    if (!c.acct) return;
    const a = auditOf(c.acct);
    a.list.unshift({ id: c.id, t: c.cr, bot: c.bot, l: rec ? rec.l : '', type: c.type, by: c.dev || '', st: c.st, note: c.info || '' });
    a.list.length = Math.min(a.list.length, AUDIT_KEEP);
    save('au', a);
  }
  function auditSet(c, st, note) {
    c.st = st; if (note !== undefined) c.note = note;
    if (!c.acct) return;
    const a = audits.get(c.acct); const e = a && a.list.find((x) => x.id === c.id);
    if (e) { e.st = st; if (note !== undefined) e.note = String(note).slice(0, 120); save('au', a); }
  }

  // ---------- what a bot reports ----------
  // how its own database is doing (bot 3.0.0+). Only these fields are kept, and anything that looks like a link with a login is blanked.
  function readDb(d) {
    if (!d || typeof d !== 'object' || Array.isArray(d)) return null;
    if (d.set !== true) return { set: false };
    const num = (x, max) => (Number.isInteger(x) && x >= 0 && x < max ? x : -1);
    const ago = num(d.ago, 1e8);
    return {
      set: true, ok: d.ok === true, stopped: d.stopped === true, kind: DB_KINDS.includes(d.kind) ? d.kind : '',
      files: Math.max(0, num(d.files, 1e6)), savedAt: ago < 0 ? 0 : now() - ago * 1000,
      problem: String(d.problem || '').replace(/[^\x20-\x7e]/g, ' ').replace(/[a-z0-9+]+:\/\/\S*@\S*/gi, '[link]').slice(0, 220),
    };
  }
  const reVer = /^\d{1,3}\.\d{1,3}\.\d{1,3}$/;
  function readStatus(rec, b) {
    const v = reVer.test(String(b.v)) ? String(b.v) : '', up = Number.isInteger(b.up) && b.up >= 0 && b.up < 1e9 ? b.up : 0;
    const plat = /^[a-z0-9]{2,12}$/i.test(String(b.plat || '')) ? String(b.plat).toLowerCase() : '', mode = b.mode === 'public' || b.mode === 'private' ? b.mode : '';
    const mem = Number.isInteger(b.mem) && b.mem >= 0 && b.mem < 65536 ? b.mem : 0, node = /^v\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(String(b.node || '')) ? String(b.node) : '';
    const remote = b.remote !== false;
    const c = b.cfg && typeof b.cfg === 'object' && !Array.isArray(b.cfg) ? b.cfg : {}, cfg = {};
    if (c.mode === 'public' || c.mode === 'private') cfg.mode = c.mode;
    if (typeof c.prefix === 'string' && c.prefix.length <= 3) cfg.prefix = c.prefix;
    if (typeof c.lang === 'string' && (c.lang === 'auto' || LANGS.includes(c.lang))) cfg.lang = c.lang;
    if (typeof c.autoupdate === 'boolean') cfg.autoupdate = c.autoupdate;
    if (['off', 'reject', 'block'].includes(c.anticall)) cfg.anticall = c.anticall;
    if (typeof c.linkpreview === 'boolean') cfg.linkpreview = c.linkpreview;
    const db = readDb(b.db);
    const sig = [v, mode, plat, node, remote, JSON.stringify(cfg), db ? [db.set, db.ok, db.kind, db.problem, db.stopped].join(',') : ''].join('|'), first = !rec.at;
    rec.db = db;
    rec.v = v; rec.up = up; rec.plat = plat; rec.mode = mode; rec.mem = mem; rec.node = node; rec.remote = remote; rec.cfg = cfg; rec.at = now(); rec.last = rec.at;
    if (first || sig !== rec.sig || now() - (rec.ps || 0) > 15 * 60 * 1000) { rec.sig = sig; rec.ps = now(); save('bot', rec); }
  }

  // ---------- commands ----------
  function signed(c, rec) {
    const p = JSON.stringify({ b: rec.id, s: c.seq, i: c.id, t: c.type, a: c.args || {}, x: c.exp });
    return { p, s: crypto.sign(null, Buffer.from(p), priv).toString('base64') };
  }
  function take(rec) {
    const q = queue.get(rec.id) || [], out = [], keep = [];
    for (const c of q) {
      if (c.exp <= now()) { auditSet(c, 'expired', 'The bot did not pick it up in time.'); if (WIPE.includes(c.type)) c.args = {}; continue; }
      if (c.type !== 'signin.code' && (rec.paused || !controlOpen())) { auditSet(c, 'failed', 'Remote control is off.'); continue; }
      if (out.length < MAX_PER_POLL) { c.st = 'sent'; c.sent = now(); if (c.acct) auditSet(c, 'sent'); out.push(signed(c, rec)); if (WIPE.includes(c.type)) c.args = SECRET_CMDS.includes(c.type) ? { name: (c.args || {}).name } : {}; } else keep.push(c);
    }
    if (keep.length) queue.set(rec.id, keep); else queue.delete(rec.id);
    return out;
  }
  function enqueue(rec, type, args, acct, dev, info) {
    const id = crypto.randomBytes(6).toString('hex'), seq = Math.max((rec.seq || 0) + 1, now());   // always grows, even if the site's saved copy is old
    rec.seq = seq;
    const c = { id, bot: rec.id, acct: acct || null, type, args: args || {}, st: 'queued', cr: now(), exp: now() + CMD_TTL, seq, dev: dev || '', note: '', info: info ? String(info).slice(0, 120) : '', res: null };
    cmds.set(id, c);
    const q = queue.get(rec.id) || []; q.push(c); queue.set(rec.id, q);
    auditAdd(c, rec);
    const w = waiters.get(rec.id); if (w) w.finish(take(rec));
    return c;
  }
  const pending = (rec) => [...cmds.values()].filter((c) => c.bot === rec.id && (c.st === 'queued' || c.st === 'sent') && c.exp > now() - 60000 && c.type !== 'signin.code');

  // POST /api/bot/poll
  async function poll(header, b, conn) {
    const rec = botAuth(header); if (!rec) return { status: 401, error: 'Unknown bot.' };
    if (!b || typeof b !== 'object') return { status: 400, error: 'Bad request.' };
    const t = now(), log = (pollLog.get(rec.id) || []).filter((x) => t - x < 60000);
    if (log.length >= 40) return { status: 429, error: 'Too often.', retry: 30 };
    log.push(t); pollLog.set(rec.id, log);
    readStatus(rec, b);
    const watching = t - (rec.watch || 0) < 90000;
    const reply = (list) => ({ status: 200, json: { ok: true, cmds: list, next: watching || list.length ? 0 : IDLE_GAP, t: now(), pub } });
    let list = take(rec);
    if (list.length) return reply(list);
    let replaced = false;
    list = await new Promise((resolve) => {
      // One bot can end up asking twice at once (bots up to at least 3.9.3 start a second asking loop after a WhatsApp reconnect). The older request
      // is told to stay quiet for two minutes, otherwise the two keep cutting each other off and ask about once a second.
      const old = waiters.get(rec.id); if (old) old.finish([], true);
      const w = { finish: (l, newer) => { replaced = !!newer; clearTimeout(timer); if (waiters.get(rec.id) === w) waiters.delete(rec.id); resolve(l); } };
      const timer = setTimeout(() => w.finish([]), holdMs);
      waiters.set(rec.id, w);
      if (conn && conn.onClose) conn.onClose(() => { clearTimeout(timer); if (waiters.get(rec.id) === w) waiters.delete(rec.id); resolve([]); });
    });
    const out = reply(list);
    if (replaced) out.json.next = REPLACED_GAP;
    return out;
  }
  // POST /api/bot/result
  function result(header, b) {
    const rec = botAuth(header); if (!rec) return { status: 401, error: 'Unknown bot.' };
    const c = b && typeof b.id === 'string' ? cmds.get(b.id) : null;
    if (!c || c.bot !== rec.id || (c.st !== 'sent' && c.st !== 'queued')) return { status: 404, error: 'Unknown command.' };
    if (TOOLS_CMDS.includes(c.type)) { tl.onResult(rec, c, b); c.res = {}; if (SECRET_CMDS.includes(c.type)) c.args = {}; }
    else if (ADMIN_CMDS.includes(c.type)) { adminResult(rec, c, b); c.res = {}; c.args = {}; }
    else if (PLUGIN_CMDS.includes(c.type)) { pl.onResult(rec, c, b); c.res = {}; }
    else if (GROUP_CMDS.includes(c.type)) { gr.onResult(rec, c, b); c.res = {}; } else c.res = cleanData(b.data);
    c.done = now();
    const note = b.ok ? (c.info || '') : String(b.error || 'It did not work.').replace(/[^\x20-\x7e]/g, ' ').slice(0, 120);
    auditSet(c, b.ok ? 'done' : 'failed', note);
    if (b.ok && c.type === 'settings' && c.args) { rec.cfg = { ...(rec.cfg || {}), ...c.args }; save('bot', rec); }   // the page shows the new values at once; the bot's next report confirms them
    ev('dash.cmd', { type: c.type, ok: !!b.ok, numm: rec.l });
    return { status: 200, json: { ok: true } };
  }

  // ---------- number and code sign-in ----------
  const digitsOf = (n) => { const d = String(n || '').replace(/[\s\-().+]/g, ''); return /^\d{7,15}$/.test(d) ? d : ''; };
  function codeSend(number) {
    const digits = digitsOf(number); if (!digits || !isOpen()) return;
    const nh = idHash(digits), t = now(), log = (codeLog.get(nh) || []).filter((x) => t - x < 3600 * 1000);
    if (log.length >= CODES_PER_HOUR) return;
    log.push(t); codeLog.set(nh, log);
    if (codeLog.size > 20000) for (const [k, v] of codeLog) if (!v.length || t - v[v.length - 1] > 3600 * 1000) codeLog.delete(k);
    let rec = [...bots.values()].filter((x) => x.nh === nh && x.at && t - x.at < 7 * 86400000).sort((x, y) => y.at - x.at)[0], forAdmin = false;
    if (!rec) { rec = adminBot(nh, true); forAdmin = !!rec; }   // an invited group admin: the code comes from the bot that invited them
    if (!rec) return;   // the page answers the same either way
    const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
    codes.set(nh, { h: sha(nh + ':' + code), exp: t + CODE_TTL, tries: 0 });
    enqueue(rec, 'signin.code', forAdmin ? { code, to: digits } : { code }, null, '');
    ev('dash.code.sent', { numm: rec.l });
  }
  function codeVerify(number, code, ua) {
    const digits = digitsOf(number); if (!digits || !/^\d{6}$/.test(String(code || ''))) return null;
    const nh = idHash(digits), c = codes.get(nh); if (!c) return null;
    if (c.exp < now() || c.tries >= CODE_TRIES) { codes.delete(nh); return null; }
    c.tries++;
    if (!eq(c.h, sha(nh + ':' + code))) return null;
    codes.delete(nh);
    const rec = [...bots.values()].filter((x) => x.nh === nh).sort((x, y) => (y.at || 0) - (x.at || 0))[0];
    if (rec) return signInBot(rec, ua);
    const g = adminBot(nh, false), grant = g && g.admins.find((x) => x.nh === nh);
    return grant ? signInAs({ nh, l: grant.l }, ua) : null;
  }
  // a bot (most recently seen) that invited this number as a group admin
  function adminBot(nh, online) {
    const t = now();
    return [...bots.values()].filter((x) => (x.admins || []).some((a) => a.nh === nh) && (!online || (x.at && t - x.at < 7 * 86400000))).sort((x, y) => (y.at || 0) - (x.at || 0))[0] || null;
  }
  // ---------- group admins ----------
  const adminsOf = (rec) => (rec.admins || []).map((a) => ({ id: a.id, label: a.label, l: a.l, at: a.at }));
  function adminResult(rec, c, b) {
    const m = c.meta || {};
    if (c.type === 'admins.add' && b.ok && b.data && /^[0-9a-f]{8}$/.test(String(b.data.id)) && m.nh) {
      rec.admins = (rec.admins || []).filter((a) => a.nh !== m.nh).concat([{ id: b.data.id, nh: m.nh, l: m.l, label: m.label, at: now() }]).slice(-MAX_ADMINS);
      save('bot', rec);
    }
  }
  // the owner's calls: add (the bot messages the person; only then is the access granted here) and remove (done here at once, the bot is told too)
  function adminAct(rec, acct, dev, b) {
    const a = String(b.action || '');
    if (a === 'add') {
      const digits = digitsOf(b.number), label = String(b.label || '').replace(/[\u0000-\u001f\u007f*_~`]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 30);
      if (!digits) return { status: 400, error: 'That does not look like a WhatsApp number. Use the full number with the country code.' };
      if (!label) return { status: 400, error: 'Give this admin a short name so you can recognise them.' };
      const nh = idHash(digits);
      if ((rec.admins || []).some((x) => x.nh === nh)) return { status: 409, error: 'That number is already a group admin.' };
      if ((rec.admins || []).length >= MAX_ADMINS) return { status: 409, error: 'You can have up to ' + MAX_ADMINS + ' group admins. Remove one first.' };
      const r = sendWrite(rec, acct, dev, 'admins.add', { label, number: digits }, 'group admin invited: ' + label, MIN_ADMINS);
      if (r.status === 200) { const c = cmds.get(r.json.id); if (c) c.meta = { nh, l: maskNum ? maskNum(digits) : '+•••', label }; }
      return r;
    }
    if (a === 'remove') {
      const id = String(b.id || ''), x = (rec.admins || []).find((y) => y.id === id);
      if (!x) return { status: 404, error: 'That admin is not on the list.' };
      rec.admins = rec.admins.filter((y) => y.id !== id); save('bot', rec);
      const r = sendWrite(rec, acct, dev, 'admins.remove', { id }, 'group admin removed: ' + x.label, MIN_ADMINS);
      return r.status === 200 ? r : { status: 200, json: { ok: true, note: 'Removed here. The bot could not be told right now, but this person can no longer use the dashboard.' } };
    }
    return { status: 400, error: 'Unknown action.' };
  }

  // ---------- the web side (signed-in owner) ----------
  function botView(rec) {
    const t = now();
    return { id: rec.id, label: rec.l, online: !!rec.at && t - rec.at < ONLINE_MS, lastSeen: rec.at || 0, version: rec.v, uptime: rec.up, platform: rec.plat, mode: rec.mode, mem: rec.mem || 0, node: rec.node || '', cfg: rec.cfg || {}, remote: rec.remote !== false, paused: !!rec.paused, db: rec.db || null };
  }
  function detail(rec, acctId) {
    rec.watch = now();   // somebody is looking: the bot is told to poll quickly
    const recent = [...cmds.values()].filter((c) => c.bot === rec.id && c.acct === acctId).sort((x, y) => y.cr - x.cr).slice(0, 8)
      .map((c) => ({ id: c.id, type: c.type, st: c.exp <= now() && c.st === 'queued' ? 'expired' : c.st, t: c.cr, note: c.note, res: c.res }));
    const a = audits.get(acctId), list = a ? a.list.filter((e) => e.bot === rec.id).slice(0, 20) : [];
    return { bot: botView(rec), control: controlOpen(), cmds: recent, audit: list.map((e) => ({ t: e.t, type: e.type, by: e.by, st: e.st, note: e.note })), now: now() };
  }
  // returns { status, json } for a command typed in the dashboard
  function send(rec, acct, b, dev) {
    if (!controlOpen()) return { status: 403, error: 'Remote control is switched off on this site.' };
    if (rec.paused) return { status: 409, error: 'Remote control is paused for this bot. Switch it on first.' };
    if (!b || !TYPES.includes(b.type)) return { status: 400, error: 'Unknown action.' };
    if (!rec.at || now() - rec.at > ONLINE_MS) return { status: 409, error: 'The bot is offline right now. Try again when it is online.' };
    if (rec.remote === false) return { status: 409, error: 'Remote control is switched off on the bot. Send the dashboard command in WhatsApp with "remote on".' };
    let args = {};
    if (b.type === 'db.save' && verNum(rec.v) < MIN_DB) return { status: 409, error: 'Update the bot to version 3.0.0 or newer to use this.' };
    if (b.type === 'restart' && b.confirm !== true) return { status: 400, error: 'Confirm the restart first.' };
    if (b.type === 'update') {
      args = { apply: b.args && b.args.apply === true };
      if (args.apply && b.confirm !== true) return { status: 400, error: 'Confirm the update first.' };
    }
    if (b.type === 'settings') { args = cleanSettings(b.args); if (!args) return { status: 400, error: 'Those values are not allowed.' }; }
    const t = now(), recent = [...cmds.values()].filter((c) => c.bot === rec.id && c.acct && t - c.cr < 60000).length;
    if (recent >= 10) return { status: 429, error: 'Too many actions. Wait a minute.' };
    if (pending(rec).length >= 3) return { status: 429, error: 'Wait for the current actions to finish.' };
    const c = enqueue(rec, b.type, args, acct, dev);
    ev('dash.cmd.queued', { type: c.type, numm: rec.l });
    return { status: 200, json: { ok: true, id: c.id } };
  }

  // ---------- group pages (dashgroups.js) ----------
  const verNum = (v) => { const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(String(v || '')); return m ? (+m[1]) * 1e6 + (+m[2]) * 1e3 + (+m[3]) : 0; };
  const MIN_TOOLS = 2002006, MIN_BACKUP = 2002007, MIN_PLUGINS = 2002008, MIN_ADMINS = 2002009;
  function gate(rec, minVer) {
    if (!controlOpen()) return { status: 403, error: 'Remote control is switched off on this site.' };
    if (rec.paused) return { status: 409, error: 'Remote control is paused for this bot. Switch it on first.' };
    if (!rec.at || now() - rec.at > ONLINE_MS) return { status: 409, error: 'The bot is offline right now. Try again when it is online.' };
    if (rec.remote === false) return { status: 409, error: 'Remote control is switched off on the bot. Send the dashboard command in WhatsApp with "remote on".' };
    if (verNum(rec.v) < (minVer || 2002002)) return { status: 409, error: minVer === MIN_ADMINS ? 'Update the bot to version 2.2.9 or newer to use group admins.' : minVer === MIN_PLUGINS ? 'Update the bot to version 2.2.8 or newer to manage plugins here.' : minVer === MIN_BACKUP ? 'Update the bot to version 2.2.7 or newer to use backups here.' : minVer === MIN_TOOLS ? 'Update the bot to version 2.2.6 or newer to use the owner tools.' : minVer ? 'Update the bot to version 2.2.4 or newer to change its settings here.' : 'Update the bot to version 2.2.2 or newer to manage groups.' };
    return null;
  }
  const pendingReads = (rec) => [...cmds.values()].filter((c) => c.bot === rec.id && !c.acct && (GROUP_CMDS.includes(c.type) || c.type === 'tools.get' || c.type === 'plugins.get' || c.type === 'plugins.store') && (c.st === 'queued' || c.st === 'sent') && c.exp > now()).length;
  function sendWrite(rec, acct, dev, type, args, info, minVer) {
    const bad = gate(rec, minVer || (type.startsWith('owner.') ? 2002004 : 0)); if (bad) return bad;
    const t = now(), recent = [...cmds.values()].filter((c) => c.bot === rec.id && c.acct && t - c.cr < 60000).length;
    if (recent >= 10) return { status: 429, error: 'Too many actions. Wait a minute.' };
    if (pending(rec).length >= 3) return { status: 429, error: 'Wait for the current actions to finish.' };
    const c = enqueue(rec, type, args, acct, dev, info);
    ev('dash.cmd.queued', { type: c.type, numm: rec.l });
    return { status: 200, json: { ok: true, id: c.id } };
  }
  const tl = createTools({ now, enqueue: (rec, type, args, acct, dev) => enqueue(rec, type, args, acct, dev), pendingReads: (rec) => pendingReads(rec), sendWrite, MIN_TOOLS, MIN_BACKUP });
  const pl = createPlugins({ now, enqueue: (rec, type, args, acct, dev) => enqueue(rec, type, args, acct, dev), pendingReads: (rec) => pendingReads(rec), sendWrite, MIN_PLUGINS: MIN_PLUGINS });
  const gr = createGroups({ now, enqueue: (rec, type, args, acct, dev) => enqueue(rec, type, args, acct, dev), pendingReads, sendWrite });
  // the page's calls; a read first checks the same gate as a write
  const groupsApi = {
    view: (rec, hd, adm) => { rec.watch = now(); return { status: 200, json: { ...gr.view(rec, hd, adm), control: controlOpen(), paused: !!rec.paused, online: !!rec.at && now() - rec.at < ONLINE_MS, remote: rec.remote !== false, version: rec.v || '', supported: verNum(rec.v) >= 2002002 } }; },
    refresh: (rec, hd, adm) => gate(rec) || gr.refresh(rec, hd, adm),
    toolsView: (rec) => { rec.watch = now(); return { status: 200, json: { ...tl.view(rec), control: controlOpen(), paused: !!rec.paused, online: !!rec.at && now() - rec.at < ONLINE_MS, remote: rec.remote !== false, version: rec.v || '', supported: verNum(rec.v) >= MIN_TOOLS, backup: verNum(rec.v) >= MIN_BACKUP } }; },
    toolsRefresh: (rec) => gate(rec, MIN_TOOLS) || tl.refresh(rec),
    toolsAct: (rec, acct, dev, b) => tl.act(rec, acct, dev, b),
    backupFile: (rec) => tl.takeFile(rec),
    pluginsView: (rec) => { rec.watch = now(); return { status: 200, json: { ...pl.view(rec), control: controlOpen(), paused: !!rec.paused, online: !!rec.at && now() - rec.at < ONLINE_MS, remote: rec.remote !== false, version: rec.v || '', supported: verNum(rec.v) >= MIN_PLUGINS } }; },
    pluginsRefresh: (rec, b) => gate(rec, MIN_PLUGINS) || pl.refresh(rec, b),
    pluginsAct: (rec, acct, dev, b) => pl.act(rec, acct, dev, b),
    get: (rec, hd, adm) => gate(rec) || gr.get(rec, hd, adm),
    set: (rec, acct, dev, hd, values, adm) => gr.set(rec, acct, dev, hd, values, adm),
    adminsView: (rec) => { rec.watch = now(); return { status: 200, json: { admins: adminsOf(rec), max: MAX_ADMINS, control: controlOpen(), paused: !!rec.paused, online: !!rec.at && now() - rec.at < ONLINE_MS, remote: rec.remote !== false, version: rec.v || '', supported: verNum(rec.v) >= MIN_ADMINS, now: now() } }; },
    adminAct: (rec, acct, dev, b) => adminAct(rec, acct, dev, b),
    ownerView: (rec) => { rec.watch = now(); return { status: 200, json: { ...gr.ownerView(rec), control: controlOpen(), paused: !!rec.paused, online: !!rec.at && now() - rec.at < ONLINE_MS, remote: rec.remote !== false, version: rec.v || '', supported: verNum(rec.v) >= 2002004 } }; },
    ownerRefresh: (rec) => { const bad = gate(rec, 2002004); return bad || gr.ownerRefresh(rec); },
    ownerSet: (rec, acct, dev, values) => gr.ownerSet(rec, acct, dev, values),
  };

  function forget(botId) { gr.forget(botId); tl.forget(botId); pl.forget(botId); queue.delete(botId); const w = waiters.get(botId); if (w) w.finish([]); pollLog.delete(botId); for (const [k, c] of cmds) if (c.bot === botId) cmds.delete(k); }
  function sweep() {
    const t = now();
    for (const [k, c] of cmds) { if (t - c.cr > 3600 * 1000) cmds.delete(k); else if ((c.st === 'queued' || c.st === 'sent') && c.exp + 60000 < t) { auditSet(c, c.st === 'sent' ? 'lost' : 'expired', c.st === 'sent' ? 'No answer from the bot.' : 'The bot did not pick it up in time.'); } }
    for (const [k, c] of codes) if (c.exp < t) codes.delete(k);
    for (const [k, v] of pollLog) if (!v.length || t - v[v.length - 1] > 120000) pollLog.delete(k);
  }
  return { poll, result, detail, send, groups: groupsApi, codeSend, codeVerify, forget, sweep, auditOf, audits, pub, controlOpen, _: { cmds, queue, codes, cleanSettings, cleanData, CMD_TTL } };
}

module.exports = { createCtl, cleanSettings, cleanData };
