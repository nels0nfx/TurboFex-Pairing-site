'use strict';
// The user dashboard, Phase 1 (v3.39.0): accounts, sign-in with a one-time link that the user's OWN bot sends to their chat, and a read-only
// list of the bots they deployed.
//
// How it works:
//  - Trust starts at the pairing. When a bot collects its login (/api/session/:id) the site already knows the real number, so it also makes
//    a bot record and gives the bot a long-lived key (header X-TFX-Bot-Key). Only a hash of the key is kept.
//  - The bot reports in with that key (/api/bot/heartbeat) and, when the owner types .dashboard, asks for a one-time sign-in link (/api/bot/dash/link).
//  - The link is https://site/dashboard#in=<token>. The token sits after the # so it is never sent to the site by a page fetch or written in a log, and a
//    chat link preview cannot use it up. The page sends it to /api/dash/redeem (once, valid 5 minutes).
//  - An account is a random id with a list of sign-in methods (today only "whatsapp": a keyed hash of the number plus a masked label).
//    Every bot record with the same number hash belongs to that account.
//  - The browser holds a signed-in cookie (HttpOnly). The site keeps only a hash of its secret, so "sign out everywhere" really works.
// Never kept: chat text, contacts, groups, full phone numbers, the login (session) files.
// Kept on disk (and in Supabase when it is on, under the key prefix "da:"): accounts, bot records, browser sessions. Sign-in links live in memory only.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { createCtl } = require('./dashctl');

const DAY = 86400000;
const LINK_TTL = 5 * 60 * 1000, SESSION_TTL = 30 * DAY, BEAT_NEXT = 120, ONLINE_MS = 5 * 60 * 1000, MIN_BEAT_GAP = 20 * 1000;
const MAX_BOTS = 50000, MAX_SESSIONS = 10, MAX_BOTS_PER_ACCOUNT = 30, UNSEEN_KEEP = 7 * DAY, GONE_KEEP = 120 * DAY, PERSIST_GAP = 15 * 60 * 1000;
const reBot = /^[0-9a-f]{16}$/, reSecret = /^[0-9a-f]{32}$/, reTok = /^[A-Za-z0-9_-]{32,64}$/, reVer = /^\d{1,3}\.\d{1,3}\.\d{1,3}$/;
const COOKIE = 'tfx_acct';
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const eq = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };

function createDash({ env = {}, dataDir, secret, cloud, events, maskNum, now = Date.now }) {
  const dir = path.join(dataDir, 'dash');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const accts = new Map(), bots = new Map(), sess = new Map(), byIdentity = new Map(), links = new Map(), audits = new Map();
  let ctl = null;   // the control channel (dashctl.js), made below
  const idHash = (digits) => crypto.createHmac('sha256', String(secret)).update('wa:' + digits).digest('hex');
  const fileOf = (kind, id) => path.join(dir, kind + '_' + id + '.json');
  const ev = (type, f) => { try { if (events) events.record(type, f || {}); } catch (e) { /* the log never breaks the dashboard */ } };

  // ---------- saving ----------
  function save(kind, rec) {
    try { const f = fileOf(kind, rec.id), tmp = f + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(rec), { mode: 0o600 }); fs.renameSync(tmp, f); } catch (e) { /* the copy in memory still works */ }
    if (cloud && cloud.pushKv) cloud.pushKv('da:' + kind + ':' + rec.id, rec);
  }
  function drop(kind, id) {
    try { fs.rmSync(fileOf(kind, id), { force: true }); } catch (e) { /* not important */ }
    if (cloud && cloud.pushKv) cloud.pushKv('da:' + kind + ':' + id, { gone: true });
  }
  function load() {
    for (const f of fs.readdirSync(dir)) {
      const m = /^(acct|bot|sess|au)_([0-9a-f]{16})\.json$/.exec(f); if (!m) continue;
      let v = null; try { v = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); } catch (e) { /* unreadable: ignored */ }
      if (!v || v.gone || v.id !== m[2]) { try { fs.rmSync(path.join(dir, f), { force: true }); } catch (e) { /* ok */ } continue; }
      (m[1] === 'acct' ? accts : m[1] === 'bot' ? bots : m[1] === 'au' ? audits : sess).set(v.id, v);
    }
    for (const a of accts.values()) for (const i of a.ids || []) byIdentity.set(i.t + ':' + i.h, a.id);
  }
  load();

  const isOpen = () => String(env.DASHBOARD || '') !== 'off' && (!!(cloud && cloud.enabled) || String(env.DASHBOARD || '') === 'on');

  // ---------- bots ----------
  // called when a bot collects its login: returns the key the bot must keep, or null when the dashboard is closed
  function issue(digits) {
    if (!isOpen() || !/^\d{6,15}$/.test(String(digits))) return null;
    if (bots.size >= MAX_BOTS) { sweep(); if (bots.size >= MAX_BOTS) return null; }
    const id = crypto.randomBytes(8).toString('hex'), key = crypto.randomBytes(16).toString('hex'), nh = idHash(digits);
    const rec = { id, kh: sha(key), nh, l: maskNum ? maskNum(digits) : '+•••', created: now(), at: 0, v: '', up: 0, plat: '', mode: '', acct: byIdentity.get('whatsapp:' + nh) || null, ps: 0 };
    bots.set(id, rec); save('bot', rec);
    ev('dash.bot.issued', { numm: rec.l });
    return { id, header: id + '.' + key };
  }
  function botAuth(header) {   // "Bearer <botId>.<key>"
    const m = /^Bearer ([0-9a-f]{16})\.([0-9a-f]{32})$/.exec(String(header || '')); if (!m) return null;
    const rec = bots.get(m[1]); return rec && eq(rec.kh, sha(m[2])) ? rec : null;
  }
  function heartbeat(header, b) {
    const rec = botAuth(header); if (!rec) return { status: 401, error: 'Unknown bot.' };
    if (rec.last && now() - rec.last < MIN_BEAT_GAP) return { status: 429, error: 'Too often.', retry: BEAT_NEXT };
    if (!b || typeof b !== 'object') return { status: 400, error: 'Bad request.' };
    const v = reVer.test(String(b.v)) ? String(b.v) : '', up = Number.isInteger(b.up) && b.up >= 0 && b.up < 1e9 ? b.up : 0;
    const plat = /^[a-z0-9]{2,12}$/i.test(String(b.plat || '')) ? String(b.plat).toLowerCase() : '', mode = b.mode === 'public' || b.mode === 'private' ? b.mode : '';
    const changed = v !== rec.v || mode !== rec.mode || plat !== rec.plat, first = !rec.at;
    rec.v = v; rec.up = up; rec.plat = plat; rec.mode = mode; rec.at = now(); rec.last = rec.at;
    if (changed || first || now() - (rec.ps || 0) > PERSIST_GAP) { rec.ps = now(); save('bot', rec); }
    return { status: 200, json: { ok: true, next: BEAT_NEXT } };
  }
  function removeBot(rec) { bots.delete(rec.id); drop('bot', rec.id); if (ctl) ctl.forget(rec.id); }

  // ---------- sign-in links ----------
  function mintLink(header, publicUrl) {
    const rec = botAuth(header); if (!rec) return { status: 401, error: 'Unknown bot.' };
    for (const [k, l] of links) if (l.exp < now()) links.delete(k);
    if (links.size > 5000) return { status: 503, error: 'Busy. Try again in a minute.' };
    let recent = 0; for (const l of links.values()) if (l.bot === rec.id) recent++;
    if (recent >= 5) return { status: 429, error: 'Too many links. Use the last one or wait a few minutes.' };
    const token = crypto.randomBytes(24).toString('base64url');
    links.set(sha(token), { bot: rec.id, exp: now() + LINK_TTL });
    const tail = '/dashboard#in=' + token;
    return { status: 200, json: { ok: true, path: tail, url: publicUrl ? publicUrl + tail : '', minutes: LINK_TTL / 60000 } };
  }
  // used by a link and by "Open dashboard" on the pairing page: signs in the owner of this bot, creating the account on the first time
  const signInBot = (rec, ua) => signInAs({ nh: rec.nh, l: rec.l }, ua);
  // signs in the person with this number (hash), creating their account the first time. A bot owner gets their bots; an invited group admin gets none.
  function signInAs(rec, ua) {
    let aid = byIdentity.get('whatsapp:' + rec.nh), a = aid && accts.get(aid), created = false;
    if (!a) {
      a = { id: crypto.randomBytes(8).toString('hex'), created: now(), ids: [{ t: 'whatsapp', h: rec.nh, l: rec.l }], flags: {} };
      accts.set(a.id, a); byIdentity.set('whatsapp:' + rec.nh, a.id); save('acct', a); created = true;
    }
    let n = 0; for (const b of bots.values()) if (b.nh === rec.nh && b.acct !== a.id && n < MAX_BOTS_PER_ACCOUNT) { b.acct = a.id; save('bot', b); n++; }
    const sid = crypto.randomBytes(8).toString('hex'), sec = crypto.randomBytes(16).toString('hex');
    const mine = [...sess.values()].filter((s) => s.acct === a.id).sort((x, y) => x.last - y.last);
    while (mine.length >= MAX_SESSIONS) { const old = mine.shift(); sess.delete(old.id); drop('sess', old.id); }
    const s = { id: sid, h: sha(sec), acct: a.id, created: now(), last: now(), dev: deviceOf(ua) };
    sess.set(sid, s); save('sess', s);
    ev(created ? 'dash.account.created' : 'dash.login', { numm: rec.l });
    return { cookie: sid + '.' + sec, created };
  }
  function redeem(token, ua) {
    if (!reTok.test(String(token))) return null;
    const k = sha(token), l = links.get(k); if (!l) return null;
    links.delete(k);   // works once
    if (l.exp < now()) return null;
    const rec = bots.get(l.bot); if (!rec) return null;
    return signInBot(rec, ua);
  }
  function deviceOf(ua) {
    const u = String(ua || '');
    const os = /Android/i.test(u) ? 'Android' : /iPhone|iPad|iOS/i.test(u) ? 'iPhone' : /Windows/i.test(u) ? 'Windows' : /Mac OS/i.test(u) ? 'Mac' : /Linux/i.test(u) ? 'Linux' : 'Device';
    const br = /Edg\//i.test(u) ? 'Edge' : /OPR\/|Opera/i.test(u) ? 'Opera' : /Firefox/i.test(u) ? 'Firefox' : /Chrome|CriOS/i.test(u) ? 'Chrome' : /Safari/i.test(u) ? 'Safari' : 'browser';
    return os + ' · ' + br;
  }

  // ---------- browser sessions ----------
  function cookieOf(req) {
    for (const part of String(req.headers.cookie || '').split(';')) { const i = part.indexOf('='); if (i > 0 && part.slice(0, i).trim() === COOKIE) return part.slice(i + 1).trim(); }
    return '';
  }
  function sessionOf(req) {
    const m = /^([0-9a-f]{16})\.([0-9a-f]{32})$/.exec(cookieOf(req)); if (!m) return null;
    const s = sess.get(m[1]); if (!s || !eq(s.h, sha(m[2]))) return null;
    if (now() - s.last > SESSION_TTL) { sess.delete(s.id); drop('sess', s.id); return null; }
    const a = accts.get(s.acct); if (!a) { sess.delete(s.id); drop('sess', s.id); return null; }
    if (now() - s.last > 3600 * 1000) { s.last = now(); save('sess', s); }   // slides the 30 days, saved at most once an hour
    return { s, a };
  }
  const cookieHeader = (value, secure, maxAge) => `${COOKIE}=${value}; Path=/; Max-Age=${maxAge}; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`;

  function view(req, ctxSess) {
    const { s, a } = ctxSess, t = now();
    const list = [...bots.values()].filter((b) => b.acct === a.id).sort((x, y) => (y.at || 0) - (x.at || 0)).map((b) => ({
      id: b.id, label: b.l, online: !!b.at && t - b.at < ONLINE_MS, lastSeen: b.at || 0, version: b.v, uptime: b.up, platform: b.plat, mode: b.mode, since: b.created, paused: !!b.paused,
      // the last few actions for Home. Reading this does not mark the bot as watched, so it does not make the bot report more often.
      log: ((audits.get(a.id) || {}).list || []).filter((e) => e.bot === b.id).slice(0, 5).map((e) => ({ t: e.t, type: e.type, st: e.st, by: e.by })),
    }));
    const ses = [...sess.values()].filter((x) => x.acct === a.id).sort((x, y) => y.last - x.last).map((x) => ({ id: x.id, device: x.dev, last: x.last, current: x.id === s.id }));
    const mine = new Set((a.ids || []).filter((i) => i.t === 'whatsapp').map((i) => i.h));
    const helping = [...bots.values()].filter((b) => b.acct !== a.id && (b.admins || []).some((x) => mine.has(x.nh))).map((b) => ({ id: b.id, owner: b.l, as: (b.admins.find((x) => mine.has(x.nh)) || {}).label || '', online: !!b.at && t - b.at < ONLINE_MS }));
    return { signedIn: true, account: { id: a.id.slice(0, 6), created: a.created, name: a.name || '', methods: (a.ids || []).map((i) => ({ type: i.t, label: i.l })) }, bots: list, helping, sessions: ses, now: t };
  }

  function removeAccount(a) {
    for (const b of [...bots.values()]) if (b.acct === a.id) removeBot(b);
    for (const s of [...sess.values()]) if (s.acct === a.id) { sess.delete(s.id); drop('sess', s.id); }
    for (const i of a.ids || []) byIdentity.delete(i.t + ':' + i.h);
    accts.delete(a.id); drop('acct', a.id);
    if (audits.has(a.id)) { audits.delete(a.id); drop('au', a.id); }
  }

  ctl = createCtl({ bots, audits, now, save, drop, ev, botAuth, signInBot, signInAs, idHash, maskNum, isOpen, env, secret, ONLINE_MS });

  // ---------- housekeeping ----------
  function sweep() {
    const t = now();
    ctl.sweep();
    for (const [k, l] of links) if (l.exp < t) links.delete(k);
    for (const b of [...bots.values()]) if ((!b.at && t - b.created > UNSEEN_KEEP) || (b.at && !b.acct && t - b.at > GONE_KEEP)) removeBot(b);
    for (const s of [...sess.values()]) if (t - s.last > SESSION_TTL) { sess.delete(s.id); drop('sess', s.id); }
  }
  sweep();
  const timer = setInterval(sweep, 3600 * 1000); timer.unref();

  // who is this account for that bot? 'owner', or an invited group admin ({ admin: id, label }), or null
  function accessOf(rec, a) {
    if (!rec || !a) return null;
    if (rec.acct === a.id) return { owner: true };
    const mine = new Set((a.ids || []).filter((i) => i.t === 'whatsapp').map((i) => i.h));
    const g = (rec.admins || []).find((x) => mine.has(x.nh));
    return g ? { admin: g.id, label: g.label } : null;
  }

  // ---------- the web interface ----------
  // ctx: { ip, send, readBody, limited, publicUrl, secure, jobBot }. Returns true when the request was answered here.
  async function handle(req, res, p, ctx) {
    const { send, readBody, limited, ip } = ctx;
    const json = async (max = 4096) => { try { const t = await readBody(req, max); return t ? JSON.parse(t) : {}; } catch (e) { return null; } };
    const csrf = () => String(req.headers['x-requested-with'] || '') === 'tfx';   // a page of another site cannot add this header
    const closed = () => send(res, 503, { error: 'The dashboard is not open yet.' });

    if (req.method === 'GET' && p === '/api/dash/status') return send(res, 200, { open: isOpen() }), true;

    // --- from the bot ---
    if (p === '/api/bot/heartbeat' || p === '/api/bot/poll' || p === '/api/bot/result' || p === '/api/bot/dash/link' || p === '/api/bot/dash/unlink') {
      if (req.method !== 'POST') return send(res, 405, { error: 'Use POST.' }), true;
      if (!isOpen()) return closed(), true;
      if (await limited('dashbot', ip, 600, 60 * 1000)) return send(res, 429, { error: 'Too many requests.' }), true;
      const auth = req.headers.authorization;
      if (p === '/api/bot/poll' || p === '/api/bot/result') {
        const b = await json(p === '/api/bot/result' ? 262144 : 8192); if (b === null) return send(res, 400, { error: 'Bad request.' }), true;
        const r = p === '/api/bot/poll' ? await ctl.poll(auth, b, { onClose: (fn) => req.on('close', fn) }) : ctl.result(auth, b);
        if (p === '/api/bot/poll' && r.status === 429) res.tfxKnownBot = true;   // a real bot (its key was checked) asking too often: recorded, never blocked
        return send(res, r.status, r.json || { error: r.error, ...(r.retry ? { retry: r.retry } : {}) }), true;
      }
      if (p === '/api/bot/heartbeat') {
        const b = await json(); if (b === null) return send(res, 400, { error: 'Bad request.' }), true;
        const r = heartbeat(auth, b); return send(res, r.status, r.json || { error: r.error, ...(r.retry ? { retry: r.retry } : {}) }), true;
      }
      if (p === '/api/bot/dash/link') {
        const r = mintLink(auth, ctx.publicUrl());
        return send(res, r.status, r.json || { error: r.error }), true;
      }
      const rec = botAuth(auth); if (!rec) return send(res, 401, { error: 'Unknown bot.' }), true;   // the owner typed ".dashboard off": the bot is forgotten here
      removeBot(rec); ev('dash.bot.unlinked', { numm: rec.l, by: 'bot' }); return send(res, 200, { ok: true }), true;
    }

    if (!p.startsWith('/api/dash/')) return false;
    if (!isOpen()) return closed(), true;

    // --- sign in ---
    if (p === '/api/dash/redeem' || p === '/api/dash/job-login') {
      if (req.method !== 'POST' || !csrf()) return send(res, 400, { error: 'Bad request.' }), true;
      if (await limited('dashin', ip, 20, 10 * 60 * 1000)) return send(res, 429, { error: 'Too many tries. Wait a few minutes.' }), true;
      const b = await json(); if (!b) return send(res, 400, { error: 'Bad request.' }), true;
      let r = null;
      if (p === '/api/dash/redeem') r = redeem(b.token, req.headers['user-agent']);
      else { const bid = ctx.jobBot && /^[0-9a-f]{32}$/.test(String(b.jobId)) ? ctx.jobBot(String(b.jobId)) : null; const rec = bid && bots.get(bid); r = rec ? signInBot(rec, req.headers['user-agent']) : null; }
      if (!r) return send(res, 400, { error: 'This link expired or was already used. Ask your bot for a new one.' }), true;
      res.setHeader('Set-Cookie', cookieHeader(r.cookie, ctx.secure, SESSION_TTL / 1000));
      return send(res, 200, { ok: true, created: r.created }), true;
    }

    if (p === '/api/dash/code-send' || p === '/api/dash/code-verify') {
      if (req.method !== 'POST' || !csrf()) return send(res, 400, { error: 'Bad request.' }), true;
      if (await limited(p === '/api/dash/code-send' ? 'dashcs' : 'dashcv', ip, p === '/api/dash/code-send' ? 6 : 20, 10 * 60 * 1000)) return send(res, 429, { error: 'Too many tries. Wait a few minutes.' }), true;
      const b = await json(); if (!b) return send(res, 400, { error: 'Bad request.' }), true;
      if (p === '/api/dash/code-send') { ctl.codeSend(b.number); return send(res, 200, { ok: true, minutes: 10 }), true; }   // the same answer whether or not a bot exists
      const r = ctl.codeVerify(b.number, b.code, req.headers['user-agent']);
      if (!r) return send(res, 400, { error: 'That code did not work. Ask for a new one.' }), true;
      res.setHeader('Set-Cookie', cookieHeader(r.cookie, ctx.secure, SESSION_TTL / 1000));
      return send(res, 200, { ok: true }), true;
    }

    // --- everything below needs a signed-in browser ---
    const me = sessionOf(req);
    if (req.method === 'GET' && p === '/api/dash/me') return send(res, 200, me ? view(req, me) : { signedIn: false }), true;
    if (req.method === 'GET' && p.startsWith('/api/dash/bot/')) {
      const rec = me && reBot.test(p.slice(14)) ? bots.get(p.slice(14)) : null;
      if (!me) return send(res, 401, { error: 'Please sign in again.' }), true;
      if (await limited('dashget', ip, 120, 60 * 1000)) return send(res, 429, { error: 'Too many requests.' }), true;
      if (!rec || rec.acct !== me.a.id) return send(res, 404, { error: 'That bot is not on your account.' }), true;
      return send(res, 200, ctl.detail(rec, me.a.id)), true;
    }
    if (req.method === 'GET' && p.startsWith('/api/dash/tools/')) {   // /api/dash/tools/<botId>
      if (!me) return send(res, 401, { error: 'Please sign in again.' }), true;
      if (await limited('dashget', ip, 120, 60 * 1000)) return send(res, 429, { error: 'Too many requests.' }), true;
      const bid = p.slice(16), rec = reBot.test(bid) ? bots.get(bid) : null;
      if (!rec || rec.acct !== me.a.id) return send(res, 404, { error: 'That bot is not on your account.' }), true;
      const r = ctl.groups.toolsView(rec);
      res.setHeader('Cache-Control', 'no-store');
      return send(res, r.status, r.json || { error: r.error }), true;
    }
    if (req.method === 'GET' && p.startsWith('/api/dash/admins/')) {   // /api/dash/admins/<botId>: the owner's list of group admins
      if (!me) return send(res, 401, { error: 'Please sign in again.' }), true;
      if (await limited('dashget', ip, 120, 60 * 1000)) return send(res, 429, { error: 'Too many requests.' }), true;
      const bid = p.slice(17), rec = reBot.test(bid) ? bots.get(bid) : null;
      if (!rec || rec.acct !== me.a.id) return send(res, 404, { error: 'That bot is not on your account.' }), true;
      const r = ctl.groups.adminsView(rec);
      res.setHeader('Cache-Control', 'no-store');
      return send(res, r.status, r.json || { error: r.error }), true;
    }
    if (req.method === 'GET' && p.startsWith('/api/dash/plugins/')) {   // /api/dash/plugins/<botId>
      if (!me) return send(res, 401, { error: 'Please sign in again.' }), true;
      if (await limited('dashget', ip, 120, 60 * 1000)) return send(res, 429, { error: 'Too many requests.' }), true;
      const bid = p.slice(18), rec = reBot.test(bid) ? bots.get(bid) : null;
      if (!rec || rec.acct !== me.a.id) return send(res, 404, { error: 'That bot is not on your account.' }), true;
      const r = ctl.groups.pluginsView(rec);
      res.setHeader('Cache-Control', 'no-store');
      return send(res, r.status, r.json || { error: r.error }), true;
    }
    if (req.method === 'GET' && p.startsWith('/api/dash/backup/')) {   // /api/dash/backup/<botId>: the packed file, once
      if (!me) return send(res, 401, { error: 'Please sign in again.' }), true;
      if (await limited('dashget', ip, 120, 60 * 1000)) return send(res, 429, { error: 'Too many requests.' }), true;
      const bid = p.slice(17), rec = reBot.test(bid) ? bots.get(bid) : null;
      if (!rec || rec.acct !== me.a.id) return send(res, 404, { error: 'That bot is not on your account.' }), true;
      const f = ctl.groups.backupFile(rec);
      if (!f) return send(res, 404, { error: 'The file is not ready, or it was already downloaded. Ask for it again.' }), true;
      let raw; try { raw = require('zlib').gunzipSync(Buffer.from(f.b64, 'base64'), { maxOutputLength: 8 * 1024 * 1024 }); } catch (e) { return send(res, 500, { error: 'The file could not be opened. Ask for it again.' }), true; }
      res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Disposition': `attachment; filename="${f.name}"`, 'Cache-Control': 'no-store', 'Content-Length': raw.length, 'X-Content-Type-Options': 'nosniff' });
      return res.end(raw), true;
    }
    if (req.method === 'GET' && p.startsWith('/api/dash/owner/')) {   // /api/dash/owner/<botId>
      if (!me) return send(res, 401, { error: 'Please sign in again.' }), true;
      if (await limited('dashget', ip, 120, 60 * 1000)) return send(res, 429, { error: 'Too many requests.' }), true;
      const bid = p.slice(16), rec = reBot.test(bid) ? bots.get(bid) : null;
      if (!rec || rec.acct !== me.a.id) return send(res, 404, { error: 'That bot is not on your account.' }), true;
      const r = ctl.groups.ownerView(rec);
      return send(res, r.status, r.json || { error: r.error }), true;
    }
    if (req.method === 'GET' && p.startsWith('/api/dash/groups/')) {   // /api/dash/groups/<botId>[/<group handle>]
      if (!me) return send(res, 401, { error: 'Please sign in again.' }), true;
      if (await limited('dashget', ip, 120, 60 * 1000)) return send(res, 429, { error: 'Too many requests.' }), true;
      const [bid, hd] = p.slice(17).split('/');
      const rec = reBot.test(bid || '') ? bots.get(bid) : null, acc = accessOf(rec, me.a);
      if (!acc) return send(res, 404, { error: 'That bot is not on your account.' }), true;
      const r = ctl.groups.view(rec, hd, acc.admin);
      return send(res, r.status, r.json || { error: r.error }), true;
    }
    if (req.method !== 'POST') return send(res, 404, { error: 'Not found.' }), true;
    if (!csrf()) return send(res, 400, { error: 'Bad request.' }), true;
    if (!me) return send(res, 401, { error: 'Please sign in again.' }), true;
    if (await limited('dashact', ip, 60, 60 * 1000)) return send(res, 429, { error: 'Too many requests.' }), true;
    const clear = () => res.setHeader('Set-Cookie', cookieHeader('', ctx.secure, 0));

    if (p === '/api/dash/logout') { sess.delete(me.s.id); drop('sess', me.s.id); clear(); return send(res, 200, { ok: true }), true; }
    if (p === '/api/dash/logout-all') { for (const s of [...sess.values()]) if (s.acct === me.a.id) { sess.delete(s.id); drop('sess', s.id); } clear(); return send(res, 200, { ok: true }), true; }
    if (p === '/api/dash/name') {   // the name Home greets you with. Empty removes it.
      const b = await json(); if (!b || typeof b.name !== 'string') return send(res, 400, { error: 'Bad request.' }), true;
      me.a.name = [...b.name.replace(/[\p{C}<>]/gu, ' ').replace(/\s+/g, ' ').trim()].slice(0, 30).join('').trim(); save('acct', me.a);
      return send(res, 200, { ok: true, name: me.a.name }), true;
    }
    if (p === '/api/dash/unlink') {
      const b = await json(); const rec = b && reBot.test(String(b.botId)) ? bots.get(String(b.botId)) : null;
      if (!rec || rec.acct !== me.a.id) return send(res, 404, { error: 'That bot is not on your account.' }), true;
      removeBot(rec); ev('dash.bot.unlinked', { numm: rec.l, by: 'owner' }); return send(res, 200, { ok: true }), true;
    }
    if (p === '/api/dash/cmd' || p === '/api/dash/pause') {
      const b = await json(); const rec = b && reBot.test(String(b.botId)) ? bots.get(String(b.botId)) : null;
      if (!rec || rec.acct !== me.a.id) return send(res, 404, { error: 'That bot is not on your account.' }), true;
      if (p === '/api/dash/pause') { rec.paused = b.paused === true; save('bot', rec); ev('dash.pause', { on: rec.paused, numm: rec.l }); return send(res, 200, { ok: true, paused: rec.paused }), true; }
      const r = ctl.send(rec, me.a.id, b, deviceOf(req.headers['user-agent']));
      return send(res, r.status, r.json || { error: r.error }), true;
    }
    if (p === '/api/dash/admins-do') {
      const b = await json(4096); const rec = b && reBot.test(String(b.botId)) ? bots.get(String(b.botId)) : null;
      if (!rec || rec.acct !== me.a.id) return send(res, 404, { error: 'That bot is not on your account.' }), true;
      const r = ctl.groups.adminAct(rec, me.a.id, deviceOf(req.headers['user-agent']), b);
      return send(res, r.status, r.json || { error: r.error }), true;
    }
    if (p === '/api/dash/plugins' || p === '/api/dash/plugins-do') {
      const b = await json(65536); const rec = b && reBot.test(String(b.botId)) ? bots.get(String(b.botId)) : null;
      if (!rec || rec.acct !== me.a.id) return send(res, 404, { error: 'That bot is not on your account.' }), true;
      const r = p === '/api/dash/plugins' ? ctl.groups.pluginsRefresh(rec, b) : ctl.groups.pluginsAct(rec, me.a.id, deviceOf(req.headers['user-agent']), b);
      return send(res, r.status, r.json || { error: r.error }), true;
    }
    if (p === '/api/dash/tools' || p === '/api/dash/tools-do') {
      const b = await json(65536); const rec = b && reBot.test(String(b.botId)) ? bots.get(String(b.botId)) : null;
      if (!rec || rec.acct !== me.a.id) return send(res, 404, { error: 'That bot is not on your account.' }), true;
      const r = p === '/api/dash/tools' ? ctl.groups.toolsRefresh(rec) : ctl.groups.toolsAct(rec, me.a.id, deviceOf(req.headers['user-agent']), b);
      return send(res, r.status, r.json || { error: r.error }), true;
    }
    if (p === '/api/dash/owner' || p === '/api/dash/owner-set') {
      const b = await json(65536); const rec = b && reBot.test(String(b.botId)) ? bots.get(String(b.botId)) : null;
      if (!rec || rec.acct !== me.a.id) return send(res, 404, { error: 'That bot is not on your account.' }), true;
      const r = p === '/api/dash/owner' ? ctl.groups.ownerRefresh(rec) : ctl.groups.ownerSet(rec, me.a.id, deviceOf(req.headers['user-agent']), b.set);
      return send(res, r.status, r.json || { error: r.error }), true;
    }
    if (p === '/api/dash/groups' || p === '/api/dash/group-get' || p === '/api/dash/group-set') {
      const b = await json(65536); const rec = b && reBot.test(String(b.botId)) ? bots.get(String(b.botId)) : null, acc = accessOf(rec, me.a);
      if (!acc) return send(res, 404, { error: 'That bot is not on your account.' }), true;
      // an invited group admin: the change is audited on the owner's account with the admin's name, and the bot checks the admin again
      const who = acc.owner ? me.a.id : rec.acct, dev = acc.owner ? deviceOf(req.headers['user-agent']) : `${acc.label} (group admin)`;
      const r = p === '/api/dash/groups' ? ctl.groups.refresh(rec, b.h === undefined ? undefined : String(b.h), acc.admin) : p === '/api/dash/group-get' ? ctl.groups.get(rec, String(b.h), acc.admin) : ctl.groups.set(rec, who, dev, String(b.h), b.set, acc.admin);
      return send(res, r.status, r.json || { error: r.error }), true;
    }
    if (p === '/api/dash/delete-account') {
      const b = await json(); if (!b || b.confirm !== 'delete') return send(res, 400, { error: 'Confirm first.' }), true;
      removeAccount(me.a); clear(); ev('dash.account.deleted', {}); return send(res, 200, { ok: true }), true;
    }
    return send(res, 404, { error: 'Not found.' }), true;
  }

  const stats = () => ({ open: isOpen(), accounts: accts.size, bots: bots.size, sessions: sess.size });
  return { handle, issue, isOpen, stats, sweep, close: () => clearInterval(timer), _: { bots, accts, sess, links, idHash, botAuth, ONLINE_MS, BEAT_NEXT, ctl, audits } };
}

module.exports = { createDash, COOKIE };
