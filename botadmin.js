'use strict';
// The owner's bot control (v4.4.0): the STAMP, the bot check-in and the admin "Bots" page data.
//
//  - STAMP: a short text signed with this site's key, given to a bot when it collects its login. The bot (v2.8.0+) keeps it and starts only with it.
//  - CHECK-IN: the bot sends its stamp to /api/fleet/check and gets a SIGNED answer: ok, paused, banned or logout, plus messages and jobs.
//  - This is separate from the user dashboard: it does not use the dashboard key, and ".dashboard off" or unlinking has no effect on it.
// v4.4.0: the admin Bots page now shows the bot's full WhatsApp number and its WhatsApp display name, at the owner's request. Chat
// text, contacts, groups and the session are still never kept here.
// The signing key comes from SITE_SECRET (or data/secret.key). If that secret changes, every stamp already given stops being accepted.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const DAY = 86400000, ONLINE_MS = 5 * 60 * 1000, DEPLOYED_MS = 30 * DAY, NEXT = 30, SAVE_GAP = 15 * 60 * 1000;
const MAX_BOTS = 50000, MAX_MSGS = 10, MAX_HIST = 30, JOB_TTL = DAY, MSG_TTL = 30 * DAY;
const ED_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');
const reVer = /^\d{1,3}\.\d{1,3}\.\d{1,3}$/;
const clean = (s, n = 200) => String(s || '').replace(/[\u0000-\u001f]+/g, ' ').trim().slice(0, n);

function createFleet({ dataDir, secret, cloud, dash, now = Date.now }) {
  const dir = path.join(dataDir, 'fleet');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const key = crypto.createPrivateKey({ key: Buffer.concat([ED_PREFIX, crypto.createHmac('sha256', String(secret)).update('fleet-sign-v1').digest()]), format: 'der', type: 'pkcs8' });
  const pubKey = crypto.createPublicKey(key);
  const publicKey = pubKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64');
  const sign = (text) => crypto.sign(null, Buffer.from(text), key).toString('base64');
  const hashNum = (digits) => crypto.createHmac('sha256', String(secret)).update('wa:' + digits).digest('hex');   // the same hash the dashboard uses
  const idOf = (nh) => nh.slice(0, 16);

  const bots = new Map();
  let flags = { id: 'all', stopAll: null };
  for (const f of fs.readdirSync(dir)) {
    const m = /^(bot|flags)_([0-9a-z]{1,16})\.json$/.exec(f); if (!m) continue;
    try { const v = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); if (m[1] === 'flags') flags = v; else if (v && v.nh) bots.set(v.id, v); } catch (e) { console.error('Bot control: could not read ' + f); }
  }
  function save(kind, rec) {
    try { const f = path.join(dir, kind + '_' + rec.id + '.json'); fs.writeFileSync(f + '.tmp', JSON.stringify(rec), { mode: 0o600 }); fs.renameSync(f + '.tmp', f); } catch (e) { console.error('Bot control: could not save', e.message); }
    if (cloud && cloud.pushKv) cloud.pushKv('fl:' + kind + ':' + rec.id, rec);
  }
  function recordFor(nh, label) {
    let r = bots.get(idOf(nh));
    if (!r) {
      if (bots.size >= MAX_BOTS) return null;
      r = { id: idOf(nh), nh, l: label || '+•••', name: '', created: now(), at: 0, v: '', up: 0, plat: '', mode: '', paused: null, ban: null, logout: 0, msgs: [], jobs: [], hist: [] };
      bots.set(r.id, r);
    }
    return r;
  }
  const note = (r, what, by) => { r.hist.unshift({ t: now(), what: clean(what, 140), by: by || '' }); r.hist.length = Math.min(r.hist.length, MAX_HIST); };
  const banOf = (r) => (r && r.ban && (!r.ban.until || r.ban.until > now()) ? r.ban : null);

  // ---------- stamps ----------
  function stampFor(r) {
    const p = Buffer.from(JSON.stringify({ k: 'stamp', n: r.nh, l: r.l, iat: now() })).toString('base64url');
    return p + '.' + sign(p).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  function readStamp(s) {
    const m = /^([A-Za-z0-9_-]{20,600})\.([A-Za-z0-9_-]{80,90})$/.exec(String(s || '')); if (!m) return null;
    try {
      if (!crypto.verify(null, Buffer.from(m[1]), pubKey, Buffer.from(m[2], 'base64url'))) return null;
      const v = JSON.parse(Buffer.from(m[1], 'base64url').toString('utf8'));
      return v && v.k === 'stamp' && /^[0-9a-f]{64}$/.test(v.n) ? v : null;
    } catch (e) { return null; }
  }
  const numberBan = (digits) => banOf(bots.get(idOf(hashNum(String(digits).replace(/\D/g, '')))));
  // a bot collects its login (or an already connected one asks): returns the stamp, or null when the number is banned or unknown
  // (the full number is kept here, at the owner's request, for the admin Bots page only - never shown anywhere a bot's own owner can see it)
  function issue(digits) {
    if (!/^\d{6,16}$/.test(String(digits))) return null;
    return issueHash(hashNum(digits), '+' + digits, 'Bot linked');
  }
  function issueHash(nh, label, why) {
    const r = recordFor(nh, label); if (!r || banOf(r)) return null;
    r.l = label || r.l; note(r, why); save('bot', r);
    return stampFor(r);
  }

  // ---------- check-in ----------
  function check(b) {
    const s = b && readStamp(b.stamp); if (!s) return { status: 401, error: 'Bad stamp.' };
    if (!/^[A-Za-z0-9_-]{8,64}$/.test(String(b.nonce || ''))) return { status: 400, error: 'Bad request.' };
    const r = recordFor(s.n, s.l); if (!r) return { status: 503, error: 'Full.' };
    const t = now(), v = reVer.test(String(b.v)) ? String(b.v) : '', plat = /^[a-z0-9]{2,12}$/i.test(String(b.plat || '')) ? String(b.plat) : '', mode = b.mode === 'public' || b.mode === 'private' ? b.mode : '';
    const name = clean(b.name, 60); // the bot's own WhatsApp display name, shown on the admin Bots page (owner's choice)
    let changed = v !== r.v || plat !== r.plat || mode !== r.mode || !r.at || t - (r.saved || 0) > SAVE_GAP;
    if (name && name !== r.name) { r.name = name; changed = true; }
    Object.assign(r, { v, plat, mode, at: t, up: Number.isInteger(b.up) && b.up >= 0 && b.up < 1e9 ? b.up : 0 });
    const done = new Set(Array.isArray(b.done) ? b.done.slice(0, 40).map(String) : []);
    for (const k of ['msgs', 'jobs']) {
      const keep = r[k].filter((x) => !done.has(x.id) && t - x.at < (k === 'jobs' ? JOB_TTL : MSG_TTL));
      if (keep.length !== r[k].length) { r[k] = keep; changed = true; }
    }
    if (changed) { r.saved = t; save('bot', r); }
    const ban = banOf(r);
    let state = 'ok', reason = '', until = 0;
    if (ban) { state = 'banned'; reason = ban.reason; until = ban.until || 0; }
    else if (r.logout && s.iat <= r.logout.at) { state = 'logout'; reason = r.logout.reason; }   // a stamp made by pairing AGAIN is newer and is not logged out
    else if (r.paused) { state = 'paused'; reason = r.paused.reason; }
    else if (flags.stopAll) { state = 'paused'; reason = flags.stopAll.reason; }
    const p = JSON.stringify({ b: r.nh, n: String(b.nonce), t, state, reason, until, msgs: ban ? [] : r.msgs.map((m) => ({ id: m.id, text: m.text })), cmds: ban ? [] : r.jobs.map((j) => ({ id: j.id, type: j.type })) });
    return { status: 200, json: { p, s: sign(p), next: NEXT } };
  }

  // ---------- the admin page ----------
  // bots that check in (v2.8.0+) together with older ones the user dashboard already hears from
  function list() {
    const t = now(), out = new Map();
    for (const d of dash && dash._ ? dash._.bots.values() : []) {
      const id = idOf(d.nh), old = out.get(id);
      if (old && old.at >= (d.at || 0)) continue;
      out.set(id, { id, label: d.l, name: '', at: d.at || 0, v: d.v, platform: d.plat, mode: d.mode, since: d.created, stamped: false });
    }
    for (const r of bots.values()) {
      const old = out.get(r.id), mine = !!r.at;
      out.set(r.id, { id: r.id, label: r.l, name: r.name || (old ? old.name : ''), at: Math.max(r.at, old ? old.at : 0), v: mine ? r.v : old ? old.v : '', platform: mine ? r.plat : old ? old.platform : '', mode: mine ? r.mode : old ? old.mode : '', since: old ? Math.min(old.since, r.created) : r.created, stamped: mine });
    }
    const rows = [...out.values()].map((x) => {
      const r = bots.get(x.id), ban = banOf(r);
      return { ...x, online: !!x.at && t - x.at < ONLINE_MS, banned: ban ? { reason: ban.reason, until: ban.until || 0 } : null, paused: r && r.paused ? r.paused.reason : null, waiting: r ? r.msgs.length + r.jobs.length : 0, history: r ? r.hist.slice(0, 10) : [] };
    }).sort((a, b) => b.at - a.at);
    const live = rows.filter((x) => x.at && t - x.at < DEPLOYED_MS && !x.banned);
    return { bots: rows.slice(0, 1000), totals: { deployed: live.length, online: live.filter((x) => x.online).length, paused: rows.filter((x) => x.paused).length, banned: rows.filter((x) => x.banned).length }, stopAll: flags.stopAll, publicKey, now: t };
  }
  function find(id) {
    let r = bots.get(String(id)); if (r) return r;
    for (const d of dash && dash._ ? dash._.bots.values() : []) if (idOf(d.nh) === id) return recordFor(d.nh, d.l);
    return null;
  }
  const entry = (extra) => ({ id: crypto.randomBytes(8).toString('hex'), at: now(), ...extra });
  const addMsg = (r, text) => { r.msgs.push(entry({ text })); r.msgs = r.msgs.slice(-MAX_MSGS); };

  function action(b, by) {
    const r = find(b && b.id); if (!r) return { status: 404, error: 'Bot not found.' };
    const what = String(b.action || ''), reason = clean(b.reason);
    const stamped = !!r.at;
    if (['pause', 'logout', 'ban'].includes(what) && !reason) return { status: 400, error: 'Write the reason the owner will see.' };
    if (['pause', 'resume', 'logout', 'message', 'restart', 'update'].includes(what) && !stamped) return { status: 409, error: 'This bot needs version 2.8.0 before you can do that. You can still ban it.' };
    if (what === 'pause') { r.paused = { reason, at: now() }; note(r, 'Paused: ' + reason, by); }
    else if (what === 'resume') { r.paused = null; note(r, 'Resumed', by); }
    else if (what === 'logout') { r.logout = { at: now(), reason }; note(r, 'Logged out: ' + reason, by); }
    else if (what === 'ban') {
      const days = Number(b.days); if (![0, 1, 7].includes(days)) return { status: 400, error: 'Choose 1 day, 7 days or forever.' };
      r.ban = { reason, at: now(), until: days ? now() + days * DAY : 0, by }; note(r, 'Banned ' + (days ? days + ' day(s)' : 'forever') + ': ' + reason, by);
    } else if (what === 'unban') { r.ban = null; note(r, 'Unbanned', by); }
    else if (what === 'message') { const text = clean(b.text, 500); if (!text) return { status: 400, error: 'Write the message.' }; addMsg(r, text); note(r, 'Message: ' + text, by); }
    else if (what === 'restart' || what === 'update') { r.jobs = r.jobs.filter((j) => j.type !== what); r.jobs.push(entry({ type: what })); note(r, what === 'restart' ? 'Restart asked' : 'Update asked', by); }
    else return { status: 400, error: 'Unknown action.' };
    save('bot', r);
    return { status: 200, json: { ok: true } };
  }
  function all(b, by) {
    const what = String((b && b.action) || '');
    if (what === 'stop') { const reason = clean(b.reason); if (!reason) return { status: 400, error: 'Write the reason owners will see.' }; flags.stopAll = { reason, at: now(), by }; save('flags', flags); return { status: 200, json: { ok: true } }; }
    if (what === 'resume') { flags.stopAll = null; save('flags', flags); return { status: 200, json: { ok: true } }; }
    if (what === 'message') {
      const text = clean(b.text, 500); if (!text) return { status: 400, error: 'Write the message.' };
      let n = 0; for (const r of bots.values()) if (r.at && !banOf(r)) { addMsg(r, text); note(r, 'Message to all: ' + text, by); save('bot', r); n++; }
      return { status: 200, json: { ok: true, sent: n } };
    }
    return { status: 400, error: 'Unknown action.' };
  }

  // the public routes bots use
  async function handle(req, res, p, { ip, send, readBody, limited }) {
    if (req.method === 'GET' && p === '/api/fleet/key') return send(res, 200, { key: publicKey }), true;
    if (req.method !== 'POST' || (p !== '/api/fleet/check' && p !== '/api/fleet/stamp')) return false;
    if (await limited('fleet' + p, ip, p === '/api/fleet/check' ? 600 : 30, 60 * 1000)) return send(res, 429, { error: 'Please wait.' }), true;
    let b; try { b = JSON.parse((await readBody(req, 4096)) || '{}'); } catch (e) { return send(res, 400, { error: 'Bad request.' }), true; }
    if (!b || typeof b !== 'object' || Array.isArray(b)) return send(res, 400, { error: 'Bad request.' }), true;
    if (p === '/api/fleet/stamp') {   // a bot that was already connected before stamps existed: it proves itself with its dashboard key
      const d = dash && dash._ ? dash._.botAuth(req.headers.authorization) : null;
      if (!d) return send(res, 401, { error: 'Unknown bot.' }), true;
      // the bot may also send its own number here, once, so the admin Bots page can show it in full rather than the old masked label.
      // once this label is upgraded it is kept: a later call with no number (or a number that does not match) never regresses it.
      const digits = /^\d{6,16}$/.test(String(b.number || '')) ? String(b.number) : '';
      const existing = bots.get(idOf(d.nh));
      const label = digits && hashNum(digits) === d.nh ? '+' + digits : existing ? existing.l : d.l;
      const stamp = issueHash(d.nh, label, 'Stamp given to a connected bot');
      return send(res, stamp ? 200 : 403, stamp ? { stamp, key: publicKey } : { error: 'This number is banned.' }), true;
    }
    const r = check(b);
    return send(res, r.status, r.error ? { error: r.error } : r.json), true;
  }
  return { handle, issue, numberBan, check, list, action, all, publicKey, readStamp };
}
module.exports = { createFleet };
