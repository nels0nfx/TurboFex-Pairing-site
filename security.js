'use strict';
// TurboFex Security Centre - the server side. Everything that protects the site is decided HERE, before any route runs:
//  1) gate()  : blocked addresses, emergency lockdown, attack requests, floods and sign-in delays are refused.
//  2) observe : what the routes answered (401, 403, 404, 429 ...) is turned into security events and incidents.
//  3) api()   : what the owner's dashboard may read and change (permissions are checked here, never only in the page).
// Full internet addresses are kept ONLY for requests that raised a security event, for `retentionDays` days.
// Nothing here stores passwords, codes, session IDs, cookies, request bodies or query strings.
const crypto = require('crypto');
const fs = require('fs');
const net = require('net');
const path = require('path');
const { limitKey } = require('./netsec');

const MIN = 60 * 1000, HOUR = 60 * MIN, DAY = 24 * HOUR, BUCKET = 5 * MIN;
const EVENT_MAX = 5000, INCIDENT_MAX = 500, BLOCK_MAX = 1000, TIMELINE_MAX = 40, PER_MINUTE_EACH = 20, EVENTS_PER_MINUTE = 600;
const SEVERITIES = ['low', 'medium', 'high', 'critical'];
const DURATIONS = [15, 60, 360, 1440, 10080, 0];   // minutes; 0 = permanent
const STATUSES = ['open', 'investigating', 'resolved', 'false_positive'];

// one line per kind of attack. auto = the setting that says after how many tries the address is blocked for a short time
const RULES = {
  'app.sqli': { sev: 'high', why: 'The address contained database-attack text', auto: 'probeBlockAfter' },
  'app.xss': { sev: 'high', why: 'The address contained script-injection text', auto: 'probeBlockAfter' },
  'app.traversal': { sev: 'high', why: 'The address tried to reach files outside the site', auto: 'probeBlockAfter' },
  'app.probe': { sev: 'medium', why: 'Looked for software this site does not run (scanner)', auto: 'probeBlockAfter' },
  'app.method': { sev: 'low', why: 'Used a request method the site does not accept' },
  'app.oversize': { sev: 'medium', why: 'Sent a request larger than the site accepts' },
  'scan.notfound': { sev: 'medium', why: 'Asked for many pages that do not exist' },
  'auth.admin_fail': { sev: 'medium', why: 'Wrong admin password or code', auto: 'loginBlockAfter', windowMin: 15 },
  'auth.admin_stuffing': { sev: 'critical', why: 'One address tried several different admin usernames' },
  'auth.admin_locked': { sev: 'high', why: 'Admin sign-in was locked after repeated failures' },
  'auth.admin_denied': { sev: 'high', why: 'A signed-in admin request was refused (role or request token)' },
  'auth.dash_fail': { sev: 'low', why: 'A dashboard sign-in link or code did not work' },
  'auth.session_reuse': { sev: 'low', why: 'Used an admin session that has ended' },
  'pairing.bad_session': { sev: 'low', why: 'Asked for a session ID that is wrong, expired or already used', auto: 'sessionBlockAfter', windowMin: 15 },
  'pairing.excess': { sev: 'medium', why: 'Too many pairing attempts' },
  'pairing.refused': { sev: 'low', why: 'A refused visitor or number tried to pair again' },
  'api.rate': { sev: 'medium', why: 'Went over a request limit', auto: 'rateBlockAfter' },
  'api.unauthorized': { sev: 'low', why: 'Called a bot or internal address without a valid key' },
  'api.webhook_signature': { sev: 'high', why: 'A webhook arrived with a wrong signature' },
  'api.malformed': { sev: 'low', why: 'Sent data the site could not read' },
  'traffic.spike': { sev: 'high', why: 'Traffic rose far above the usual level' },
  'traffic.flood': { sev: 'high', why: 'One address sent far too many requests' },
  'access.blocked': { sev: 'low', why: 'A blocked address tried again' },
  'access.lockdown': { sev: 'low', why: 'Refused because emergency lockdown is on' },
};

const DEFAULTS = {
  autoBlock: true, autoBlockMinutes: 15, sensitivity: 'normal', probeBlockAfter: 5, loginBlockAfter: 8, sessionBlockAfter: 30, rateBlockAfter: 200,
  loginLockPerAddress: 8, loginLockPerUser: 5, loginDelay: true, globalPerMin: 1200, sessionPerMin: 20, adminPostPerMin: 120,
  spikeFactor: 5, spikeFloor: 600, retentionDays: 14, notify: true, intel: true,
};
const RANGES = {
  autoBlockMinutes: [15, 10080], probeBlockAfter: [2, 100], loginBlockAfter: [3, 100], sessionBlockAfter: [10, 1000], rateBlockAfter: [20, 1000],
  loginLockPerAddress: [3, 50], loginLockPerUser: [3, 50], globalPerMin: [200, 20000], sessionPerMin: [5, 200], adminPostPerMin: [30, 600],
  spikeFactor: [2, 50], spikeFloor: [100, 100000], retentionDays: [1, 30],
};
const BOOLS = ['autoBlock', 'loginDelay', 'notify', 'intel'];
const SENS = { relaxed: 2, normal: 1, strict: 0.5 };

// ---------- addresses ----------
function normIp(input) {
  let s = String(input || '').trim().toLowerCase().split('%')[0];
  s = s.replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/, '');
  if (net.isIP(s) === 4) return s;
  if (net.isIP(s) !== 6) return '';
  try { const h = new URL('http://[' + s + ']').hostname.slice(1, -1); const m = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(h); if (m) { const a = parseInt(m[1], 16), b = parseInt(m[2], 16); return [a >> 8, a & 255, b >> 8, b & 255].join('.'); } return h; } catch (e) { return ''; }
}
function toBig(ip) {
  if (net.isIP(ip) === 4) return ip.split('.').reduce((n, x) => (n << 8n) + BigInt(x), 0n);
  const [head, tail] = ip.split('::'); const a = head ? head.split(':') : [], b = tail ? tail.split(':') : [];
  const all = tail === undefined ? a : [...a, ...Array(8 - a.length - b.length).fill('0'), ...b];
  return all.reduce((n, x) => (n << 16n) + BigInt(parseInt(x, 16)), 0n);
}
function fromBig(n, bits) {
  if (bits === 32) return [24n, 16n, 8n, 0n].map((s) => String((n >> s) & 255n)).join('.');
  return normIp(Array.from({ length: 8 }, (_, i) => ((n >> BigInt(112 - 16 * i)) & 0xffffn).toString(16)).join(':'));
}
// "1.2.3.4", "2001:db8::1" or a range like "1.2.3.0/24". Returns { cidr, addr, bits, single } or { error }
function parseCidr(input) {
  const s = String(input || '').trim();
  const m = /^([0-9a-fA-F:.]+)(?:\/(\d{1,3}))?$/.exec(s);
  if (!m || s.length > 60) return { error: 'That is not a valid IP address or range.' };
  const ip = normIp(m[1]);
  if (!ip) return { error: 'That is not a valid IP address or range.' };
  const max = net.isIP(ip) === 4 ? 32 : 128;
  if (m[2] !== undefined && net.isIP(m[1]) === 6 && max === 32) return { error: 'Write an IPv4 range in IPv4 form.' };
  const bits = m[2] === undefined ? max : Number(m[2]);
  if (bits > max) return { error: 'The number after / is too big for this address.' };
  const min = max === 32 ? 16 : 32;
  if (bits < min) return { error: 'That range is too wide. The widest allowed is /' + min + '.' };
  const shift = BigInt(max - bits), addr = fromBig((toBig(ip) >> shift) << shift, max);
  return { cidr: bits === max ? addr : addr + '/' + bits, addr, bits, max, single: bits === max };
}
const contains = (r, ip) => { if (!ip || (net.isIP(ip) === 4 ? 32 : 128) !== r.max) return false; const s = BigInt(r.max - r.bits); return (toBig(ip) >> s) === (toBig(r.addr) >> s); };
const overlaps = (a, b) => a.max === b.max && (contains(a, b.addr) || contains(b, a.addr));
const INTERNAL = ['127.0.0.0/8', '10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '169.254.0.0/16', '0.0.0.0/8', '::1/128', 'fc00::/7', 'fe80::/10'].map((c) => {
  const [a, b] = c.split('/'); return { addr: normIp(a), bits: Number(b), max: net.isIP(a) === 4 ? 32 : 128 };
});
const maskIp = (ip) => (!ip ? 'unknown' : net.isIP(ip) === 4 ? ip.split('.').slice(0, 2).join('.') + '.x.x' : ip.split(':').slice(0, 2).join(':') + '::x');

// ---------- keeping secrets out ----------
const redact = (s) => String(s || '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/TFX[-_ %20]*[A-Z0-9]{4}[-_ %20]*[A-Z0-9]{4}[-_ %20]*[A-Z0-9]{4}/gi, 'TFX-***');
function safePath(p) {
  let s = String(p || '').split(/[?#]/)[0];
  s = s.replace(/^(\/api\/(?:session|cancel|job|dash\/backup))\/.+$/i, '$1/:id');
  return redact(s).replace(/[A-Za-z0-9_-]{24,}/g, ':id').replace(/\d{9,}/g, ':n').slice(0, 100);
}

// ---------- request signatures (address line only, never the body: plugin code legitimately contains scripts and SQL) ----------
const SIGS = [
  ['app.traversal', /(\.\.[\/\\])|([\/\\]\.\.([\/\\?]|$))|\/etc\/passwd|\\windows\\|\u0000/],
  ['app.sqli', /\bunion\b[\s+/*]+(all[\s+/*]+)?select\b|'\s*or\s+'?\d+'?\s*=\s*'?\d+|;\s*drop\s+table\b|\bsleep\s*\(\s*\d+\s*\)|information_schema|\bbenchmark\s*\(/],
  ['app.xss', /<\s*script\b|javascript\s*:|<[^>]*\son(error|load)\s*=/],
  ['app.probe', /^\/+(wp-admin|wp-login|wp-content|wp-includes|phpmyadmin|pma|\.env|\.git\/|\.aws|\.ssh|cgi-bin|vendor\/phpunit|actuator|server-status|boaform|hnap1)|^[^?]*\.(php|asp|aspx|jsp|cgi)($|\?|\/)/],
];
const METHODS = new Set(['GET', 'HEAD', 'POST', 'OPTIONS']);
function inspectUrl(raw) {
  let s = String(raw || '');
  for (let i = 0; i < 2; i++) { try { const d = decodeURIComponent(s); if (d === s) break; s = d; } catch (e) { s = s.replace(/%2e/gi, '.').replace(/%2f/gi, '/').replace(/%5c/gi, '\\').replace(/%3c/gi, '<').replace(/%27/g, "'").replace(/%20/g, ' '); break; } }
  s = s.toLowerCase();
  return SIGS.filter(([, re]) => re.test(s)).map(([c]) => c);
}

// which event (if any) a finished request stands for
function classify(method, p, status) {
  if (p === '/admin/api/login' || p === '/admin/api/2fa') return status === 429 ? 'auth.admin_locked' : null;   // wrong passwords are reported by admin.js (it knows the username)
  if (p.startsWith('/admin/api/')) return status === 403 ? 'auth.admin_denied' : status === 429 ? 'api.rate' : null;
  if (p.startsWith('/api/session/')) return status === 400 || status === 404 || status === 429 ? 'pairing.bad_session' : status === 403 ? 'pairing.refused' : null;   // hammering past the limit is still guessing
  if (p === '/api/pair') return status === 429 ? 'pairing.excess' : status === 403 ? 'pairing.refused' : null;
  if (status === 429) return 'api.rate';
  if (status === 413) return 'app.oversize';
  if (p === '/github/webhook') return status === 401 ? 'api.webhook_signature' : null;
  if (p === '/api/dash/redeem' || p === '/api/dash/job-login' || p === '/api/dash/code-verify') return status === 400 || status === 401 || status === 403 ? 'auth.dash_fail' : null;
  if (p.startsWith('/api/bot/') || p.startsWith('/bot/') || p.startsWith('/api/fleet/')) return status === 401 ? 'api.unauthorized' : null;
  if (status === 404 && !p.startsWith('/admin') && !p.startsWith('/api/plugin') && !p.startsWith('/api/job/') && p !== '/favicon.ico') return 'scan.notfound';
  return null;
}

// while lockdown is on these still work: looking at pages, the admin, running bots, webhooks and collecting an ID that was already made
function allowedInLockdown(method, p) {
  if (p === '/health' || p === '/admin' || p.startsWith('/admin/')) return true;
  if (method === 'POST') return p.startsWith('/api/bot/') || p.startsWith('/bot/') || p.startsWith('/api/fleet/') || p === '/github/webhook';
  return (method === 'GET' || method === 'HEAD') && !p.startsWith('/auth/');
}

function createSecurity({ env = {}, dataDir, secret = '', cloud = null, netsec, limiter = null, now = Date.now, fetchImpl = globalThis.fetch, log = (m) => console.warn(m), sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const dir = path.join(dataDir, 'security');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const F = { state: path.join(dir, 'state.json'), incidents: path.join(dir, 'incidents.json'), events: path.join(dir, 'events.jsonl') };
  const enforcing = String(env.SECURITY_ENFORCE || '').toLowerCase() !== 'off';   // the break-glass switch on the server
  const rid = (n = 8) => crypto.randomBytes(n).toString('hex');
  const health = { writeError: '', loadError: '', gateError: '', proxyHidden: false, notify: '', intel: '' };

  function readJson(file, fallback) {
    let text; try { text = fs.readFileSync(file, 'utf8'); } catch (e) { return fallback; }
    try { const v = JSON.parse(text); return v && typeof v === 'object' ? { ...fallback, ...v } : fallback; }
    catch (e) { health.loadError = path.basename(file) + ' was damaged; a copy was kept and defaults are in use.'; try { fs.renameSync(file, file + '.damaged-' + now()); } catch (x) { /* keep going */ } log('SECURITY: ' + health.loadError); return fallback; }
  }
  const atomic = (file, text) => { try { fs.writeFileSync(file + '.tmp', text, { mode: 0o600 }); fs.renameSync(file + '.tmp', file); health.writeError = ''; return true; } catch (e) { health.writeError = 'Security data could not be written to the server disk.'; log('SECURITY: ' + health.writeError + ' ' + e.message); return false; } };

  const st = readJson(F.state, { config: {}, blocks: [], allow: [], lockdown: { on: false }, adminIps: {} });
  const inc = readJson(F.incidents, { list: [], buckets: {}, since: now() });
  const cfg = () => ({ ...DEFAULTS, ...st.config });
  const threshold = (k) => Math.max(2, Math.round(cfg()[k] * SENS[cfg().sensitivity]));

  let events = [], seq = 0;
  try { for (const l of fs.readFileSync(F.events, 'utf8').split('\n').slice(-EVENT_MAX - 1)) { if (!l) continue; try { const e = JSON.parse(l); if (e && e.id) events.push(e); } catch (x) { /* skipped */ } } } catch (e) { /* first start */ }
  for (const e of events) seq = Math.max(seq, e.seq || 0);
  let appendBuf = [], appendTimer = null, stateTimer = null, incTimer = null, incDirty = false, cloudIncAt = 0;

  // ----- saving -----
  function saveState() {
    const ok = atomic(F.state, JSON.stringify(st));
    if (ok && cloud && cloud.enabled) cloud.pushKv('sc:state', st);
    return ok;
  }
  function flush(force = false) {
    if (force && cloud && cloud.enabled) { cloud.pushKv('sc:incidents', inc); cloudIncAt = now(); }
    clearTimeout(appendTimer); clearTimeout(incTimer); clearTimeout(stateTimer); appendTimer = incTimer = stateTimer = null;
    if (appendBuf.length) { try { fs.appendFileSync(F.events, appendBuf.join(''), { mode: 0o600 }); } catch (e) { health.writeError = 'Security events could not be written to the server disk.'; } appendBuf = []; }
    if (incDirty) { incDirty = false; atomic(F.incidents, JSON.stringify(inc)); if (cloud && cloud.enabled && now() - cloudIncAt > 30000) { cloudIncAt = now(); cloud.pushKv('sc:incidents', inc); } }
  }
  const later = () => { if (!appendTimer) { appendTimer = setTimeout(() => flush(), 2000); appendTimer.unref(); } };
  function compact() {
    flush();
    const c = cfg(), from = now() - c.retentionDays * DAY;
    events = events.filter((e) => e.t >= from).slice(-EVENT_MAX);
    atomic(F.events, events.map((e) => JSON.stringify(e) + '\n').join(''));
    inc.list = inc.list.filter((i) => i.last >= from || i.status === 'investigating').slice(-INCIDENT_MAX);
    for (const k of Object.keys(inc.buckets)) if (Number(k) < now() - 31 * DAY) delete inc.buckets[k];
    st.blocks = st.blocks.filter((b) => active(b) || (b.removedAt || b.until || b.at) >= now() - 90 * DAY).slice(-BLOCK_MAX * 2);
    for (const [ip, t] of Object.entries(st.adminIps)) if (now() - t > 30 * DAY) delete st.adminIps[ip];
    incDirty = true; flush(); saveState();
  }

  // ----- blocks and the trusted list -----
  const active = (b) => !b.removedAt && (!b.until || b.until > now());
  const blockStatus = (b) => (b.removedAt ? 'removed' : b.until && b.until <= now() ? 'expired' : 'active');
  const rangeOf = (x) => parseCidr(x.cidr);
  const allowedIp = (ip) => st.allow.find((a) => contains(rangeOf(a), ip)) || null;
  const blockFor = (ip) => (ip && !allowedIp(ip) ? st.blocks.find((b) => active(b) && contains(rangeOf(b), ip)) || null : null);
  const isInternal = (ip) => !ip || INTERNAL.some((r) => contains(r, ip)) || netsec.isProxy(ip);
  // why a range must not be blocked (null = it may)
  function protectedReason(r, myIp) {
    if (INTERNAL.some((x) => overlaps(r, x)) || (r.single && netsec.isProxy(r.addr))) return 'That is this server, a private network or your proxy. Blocking it would take the site offline.';
    for (const p of String(env.TRUSTED_PROXIES || '').split(',')) { const q = parseCidrLoose(p); if (q && overlaps(r, q)) return 'That range includes your trusted proxy.'; }
    if (myIp && contains(r, myIp)) return 'You cannot block your own connection.';
    const a = st.allow.find((x) => overlaps(r, rangeOf(x)));
    if (a) return 'That overlaps the trusted address ' + a.cidr + '. Remove it from the trusted list first.';
    return null;
  }
  function parseCidrLoose(s) { const [a, b] = String(s).trim().split('/'); const ip = normIp(a); if (!ip) return null; const max = net.isIP(ip) === 4 ? 32 : 128; return { addr: ip, bits: b === undefined ? max : Number(b), max }; }
  function addBlock({ cidr, minutes, reason, by, auto = false, incident = null }) {
    for (const b of st.blocks) if (b.cidr === cidr && active(b)) { b.removedAt = now(); b.removedBy = 'replaced'; }
    const b = { id: rid(6), cidr, reason: redact(reason).slice(0, 160), by, auto, incident, at: now(), until: minutes ? now() + minutes * MIN : null, removedAt: null, removedBy: null };
    st.blocks.push(b); return b;
  }

  // ----- notifications (Telegram, optional). One message per incident. -----
  const sentAt = [];
  function notify(text) {
    if (!cfg().notify) return;
    const token = env.SECURITY_TELEGRAM_TOKEN, chat = env.SECURITY_TELEGRAM_CHAT_ID;
    if (!token || !chat) return;
    while (sentAt.length && now() - sentAt[0] > HOUR) sentAt.shift();
    if (sentAt.length >= 20) { health.notify = 'More than 20 alerts in an hour: the rest were not sent.'; return; }
    sentAt.push(now());
    Promise.resolve(fetchImpl('https://api.telegram.org/bot' + token + '/sendMessage', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ chat_id: chat, text: 'TurboFex security: ' + redact(text).slice(0, 500) }), signal: AbortSignal.timeout(5000) }))
      .then((r) => { health.notify = r && r.ok ? '' : 'Telegram refused the last alert.'; }, () => { health.notify = 'The last alert could not be sent to Telegram.'; });
  }

  let failSaid = 0;
  function failing(what) { if (now() - failSaid > HOUR) { failSaid = now(); notify('A protection part is failing: ' + what); } }

  // ----- events and incidents -----
  function bucket() { const k = String(Math.floor(now() / BUCKET) * BUCKET); return inc.buckets[k] || (inc.buckets[k] = { total: 0, rejected: 0, sev: {}, cat: {} }); }
  const flood = new Map(); let floodFrom = 0, floodTotal = 0;
  const seen = new Map();   // ip|category -> times (for thresholds)
  function hitsOf(ip, cat, windowMs) {
    const k = ip + '|' + cat; let l = seen.get(k);
    if (!l) { if (seen.size >= 20000) seen.delete(seen.keys().next().value); l = []; seen.set(k, l); }
    const t = now(); while (l.length && t - l[0] >= windowMs) l.shift();
    l.push(t); if (l.length > 2100) l.shift();
    return l.length;
  }

  function record(category, { ip = '', req = null, path: p = '', response = 'logged', rules = null, detail = '', sev = null, noBlock = false } = {}) {
    const rule = RULES[category]; if (!rule) return null;
    ip = normIp(ip);
    const key = ip ? limitKey(ip) : 'all';
    const n = hitsOf(key, category, (rule.windowMin || 10) * MIN);
    // 404s are normal now and then: only a burst of them is an event
    if (category === 'scan.notfound' && n < threshold('probeBlockAfter') * 5) return null;
    let severity = sev || rule.sev;
    if (category === 'pairing.bad_session' && n >= 8) severity = n >= threshold('sessionBlockAfter') ? 'high' : 'medium';
    if (category === 'auth.admin_fail' && n >= 5) severity = 'high';
    const rejected = response === 'rejected' || response === 'rate limited' || response === 'refused';
    const b = bucket(); b.total++; if (rejected) b.rejected++; b.cat[category] = (b.cat[category] || 0) + 1; b.sev[severity] = (b.sev[severity] || 0) + 1; incDirty = true;

    // ---- incident: one per address and kind while it is open
    const passive = category === 'access.blocked' || category === 'access.lockdown';
    let i = null;
    if (!passive) {
      i = inc.list.find((x) => x.key === key && x.category === category && (x.status === 'open' || x.status === 'investigating') && now() - x.last < 6 * HOUR);
      if (!i && !(category === 'pairing.bad_session' && n < 3) && !(category === 'auth.dash_fail' && n < 3)) {
        i = { id: rid(6), key, ip, category, severity, status: 'open', first: now(), last: now(), count: 0, rules: [], endpoints: [], responses: [], notes: [], agent: '', method: '', timeline: [], notified: false, manualSeverity: false };
        inc.list.push(i); if (inc.list.length > INCIDENT_MAX) inc.list.shift();
      }
    }
    const endpoint = safePath(p || (req && req.url) || '');
    const agent = req ? redact(req.headers['user-agent'] || '').slice(0, 120) : '';
    if (i) {
      i.count++; i.last = now();
      if (!i.manualSeverity && SEVERITIES.indexOf(severity) > SEVERITIES.indexOf(i.severity)) i.severity = severity;
      if (endpoint && !i.endpoints.includes(endpoint) && i.endpoints.length < 15) i.endpoints.push(endpoint);
      for (const r of rules || [category]) if (!i.rules.includes(r)) i.rules.push(r);
      if (!i.responses.includes(response)) i.responses.push(response);
      if (agent) i.agent = agent;
      if (req) i.method = req.method;
    }

    // ---- the event itself, with a ceiling so an attack cannot fill the disk (the counters above still count everything)
    if (now() - floodFrom > MIN) { flood.clear(); floodFrom = now(); floodTotal = 0; }
    const fk = key + '|' + category, fn = (flood.get(fk) || 0) + 1; flood.set(fk, fn);
    let e = null;
    if (fn <= PER_MINUTE_EACH && floodTotal < EVENTS_PER_MINUTE) {
      floodTotal++;
      e = { id: rid(8), seq: ++seq, t: now(), ip, category, severity, endpoint, method: req ? req.method : '', reason: rule.why + (detail ? ' (' + redact(detail).slice(0, 80) + ')' : ''), agent, detection: (rules || [category]).join(', '), response, incident: i ? i.id : null };
      events.push(e); if (events.length > EVENT_MAX) events = events.slice(-Math.floor(EVENT_MAX * 0.9));
      appendBuf.push(JSON.stringify(e) + '\n');
      if (i) { i.timeline.push({ t: e.t, endpoint, response, reason: e.reason }); if (i.timeline.length > TIMELINE_MAX) i.timeline.shift(); }
    }
    later();

    // ---- automatic temporary block (never permanent, never a trusted, private or admin address)
    const c = cfg();
    if (!noBlock && enforcing && c.autoBlock && rule.auto && ip && n >= threshold(rule.auto) && (!i || i.status !== 'false_positive') && !health.proxyHidden && !isInternal(ip) && !allowedIp(ip) && !st.adminIps[ip] && !blockFor(ip)
      && !inc.list.some((x) => x.key === key && x.category === category && x.status === 'false_positive' && now() - x.last < DAY)) {
      const cidr = net.isIP(ip) === 6 ? parseCidr(limitKey(ip)).cidr : ip;
      const r = parseCidr(cidr);
      if (!st.allow.some((a) => overlaps(r, rangeOf(a)))) {
        addBlock({ cidr, minutes: c.autoBlockMinutes, reason: 'Automatic: ' + rule.why, by: 'automatic', auto: true, incident: i && i.id });
        saveState();
        if (i) { i.responses.push('blocked ' + c.autoBlockMinutes + ' min'); }
        if (e) e.response = 'blocked ' + c.autoBlockMinutes + ' min';
        if (i && !i.notified) { i.notified = true; notify(rule.why + '. ' + maskIp(ip) + ' was blocked for ' + c.autoBlockMinutes + ' minutes.'); }
      }
    }
    if (i && !i.notified && (i.severity === 'critical' || i.severity === 'high')) { i.notified = true; notify(i.severity.toUpperCase() + ': ' + rule.why + (ip ? ' from ' + maskIp(ip) : '') + '.'); }
    return e;
  }

  // ----- traffic volume -----
  let minute = 0, inMinute = 0, spikeSaid = false; const past = [], addresses = new Set();
  function traffic(ip) {
    const m = Math.floor(now() / MIN);
    if (m !== minute) { if (minute) { past.push(inMinute); if (past.length > 60) past.shift(); } minute = m; inMinute = 0; spikeSaid = false; addresses.clear(); }
    inMinute++; if (addresses.size < 5000) addresses.add(ip);
    if (spikeSaid || past.length < 10) return;
    const sorted = [...past].sort((a, b) => a - b), usual = sorted[Math.floor(sorted.length / 2)];
    if (inMinute > Math.max(cfg().spikeFloor, usual * cfg().spikeFactor)) { spikeSaid = true; record('traffic.spike', { detail: inMinute + ' requests in a minute from ' + addresses.size + ' addresses; usual ' + usual }); }
  }
  const perIp = new Map(); let perIpMinute = 0;
  async function overGlobal(ip) {
    const key = limitKey(ip), max = cfg().globalPerMin;
    if (limiter && limiter.shared) return limiter.hit('sec-global', key, max, MIN);
    const m = Math.floor(now() / MIN); if (m !== perIpMinute) { perIp.clear(); perIpMinute = m; }
    if (!perIp.has(key) && perIp.size >= 50000) return false;
    const n = (perIp.get(key) || 0) + 1; perIp.set(key, n); return n > max;
  }

  const HEAD = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer' };
  function refuse(res, status, error, extra = {}) { res._tfxSecurity = true; res.writeHead(status, { ...HEAD, ...extra }); res.end(JSON.stringify({ error })); return true; }

  // runs before every route. true = already answered.
  async function gate(req, res, { ip: rawIp, path: p, isAdmin = () => false }) {
    try {
      if (p === '/health') return false;
      const ip = normIp(rawIp), peer = normIp(req.socket && req.socket.remoteAddress);
      if (req.headers['x-forwarded-for'] && String(env.TRUST_PROXY || '') !== '1' && netsec.isProxy(peer)) health.proxyHidden = true;
      traffic(ip);
      const admin = isAdmin(req);
      if (admin && ip && !isInternal(ip) && now() - (st.adminIps[ip] || 0) > HOUR) { st.adminIps[ip] = now(); saveState(); }
      res.once('finish', () => {
        if (res._tfxSecurity) return;
        try { const c = classify(req.method, p, res.statusCode); if (c) record(c, { ip, req, path: p, response: res.statusCode === 429 ? 'rate limited' : 'refused', noBlock: !!res.tfxKnownBot }); } catch (e) { health.gateError = 'A security check failed: ' + e.message.slice(0, 80); }
      });
      if (!enforcing) return false;
      // a signed-in (or trusted-device) admin is never shut out of the admin by a block or a flood
      const adminPath = admin && (p === '/admin' || p.startsWith('/admin/') || /^\/[a-z0-9._-]+\.(js|css|png|svg)$/i.test(p));
      if (!adminPath && blockFor(ip)) { record('access.blocked', { ip, req, path: p, response: 'rejected' }); return refuse(res, 403, 'Access from this connection is restricted. Try again later.'); }
      if (!adminPath && ip && !allowedIp(ip) && !isInternal(ip) && await overGlobal(ip)) { record('traffic.flood', { ip, req, path: p, response: 'rate limited' }); return refuse(res, 429, 'Too many requests. Wait a minute.', { 'Retry-After': '60' }); }
      if (!METHODS.has(req.method)) { record('app.method', { ip, req, path: p, response: 'rejected', detail: req.method.slice(0, 12) }); return refuse(res, 405, 'Not allowed.', { Allow: 'GET, HEAD, POST' }); }
      const hits = inspectUrl(req.url);
      if (hits.length) { record(hits[0], { ip, req, path: p, response: 'rejected', rules: hits }); return refuse(res, 404, 'Not found.'); }
      if (Number(req.headers['content-length']) > 2.5 * 1024 * 1024) { record('app.oversize', { ip, req, path: p, response: 'rejected' }); return refuse(res, 413, 'Too big.', { Connection: 'close' }); }
      if (st.lockdown.on && !allowedInLockdown(req.method, p)) { record('access.lockdown', { ip, req, path: p, response: 'rejected' }); return refuse(res, 503, 'TurboFex is temporarily restricted for safety. Please try again later.', { 'Retry-After': '600' }); }
      // slow down password guessing: each failure after the second waits twice as long (up to 8 seconds)
      if (cfg().loginDelay && req.method === 'POST' && (p === '/admin/api/login' || p === '/admin/api/2fa') && ip) {
        const l = (seen.get(limitKey(ip) + '|auth.admin_fail') || []).filter((t) => now() - t < 15 * MIN).length;
        if (l >= 3) await sleep(Math.min(8000, 500 * 2 ** (l - 3)));
      }
      return false;
    } catch (e) {
      // a broken check must not take the site down, but it is never hidden
      health.gateError = 'A security check failed: ' + String(e && e.message).slice(0, 80); log('SECURITY: ' + health.gateError); failing(health.gateError);
      return false;
    }
  }

  // called by admin.js when a password or code is wrong
  const users = new Map();
  function adminFailed(ipRaw, req, user) {
    const ip = normIp(ipRaw), key = ip ? limitKey(ip) : 'all';
    record('auth.admin_fail', { ip, req, path: '/admin/api/login', response: 'refused' });
    if (!user) return;
    let m = users.get(key); if (!m) { if (users.size >= 5000) users.clear(); m = new Map(); users.set(key, m); }
    m.set(crypto.createHmac('sha256', secret).update('u:' + user).digest('hex').slice(0, 8), now());
    for (const [u, t] of m) if (now() - t > 15 * MIN) m.delete(u);
    if (m.size === 3) record('auth.admin_stuffing', { ip, req, path: '/admin/api/login', response: 'refused' });
  }

  // ----- threat intelligence (AbuseIPDB, optional). Looked up only when an admin asks; it never blocks anyone by itself. -----
  const intelCache = new Map(); let intelDay = '', intelUsed = 0;
  async function lookup(ip) {
    if (!env.ABUSEIPDB_KEY || !cfg().intel) return { available: false, reason: 'Outside reputation checks are not set up.' };
    if (!ip || isInternal(ip)) return { available: false, reason: 'No public address to check.' };
    const c = intelCache.get(ip); if (c && now() - c.at < DAY) return c.data;
    const day = new Date(now()).toISOString().slice(0, 10); if (day !== intelDay) { intelDay = day; intelUsed = 0; }
    if (intelUsed >= 200) return { available: false, reason: 'Today\'s lookup limit is used up.' };
    intelUsed++;
    try {
      const r = await fetchImpl('https://api.abuseipdb.com/api/v2/check?maxAgeInDays=90&ipAddress=' + encodeURIComponent(ip), { headers: { Key: env.ABUSEIPDB_KEY, Accept: 'application/json' }, signal: AbortSignal.timeout(4000) });
      if (!r.ok) throw new Error('status ' + r.status);
      const d = (await r.json()).data;
      if (!d || typeof d.abuseConfidenceScore !== 'number') throw new Error('unexpected answer');
      const txt = (v) => redact(v || '').slice(0, 80);
      const data = { available: true, source: 'AbuseIPDB (outside opinion, not something seen here)', score: Math.max(0, Math.min(100, d.abuseConfidenceScore)), reports: Number(d.totalReports) || 0, country: txt(d.countryCode), isp: txt(d.isp), usage: txt(d.usageType), tor: !!d.isTor };
      if (intelCache.size >= 500) intelCache.delete(intelCache.keys().next().value);
      intelCache.set(ip, { at: now(), data }); health.intel = '';
      return data;
    } catch (e) { health.intel = 'The reputation service did not answer.'; return { available: false, reason: health.intel }; }
  }

  // ---------- what the dashboard reads ----------
  function protection() {
    const c = cfg(), redis = !!(limiter && limiter.shared), redisDown = !!(limiter && limiter.degraded && limiter.degraded());
    const cs = cloud && cloud.enabled ? cloud.status() : null;
    const items = [
      ['Blocking and attack filtering', enforcing, enforcing ? 'On' : 'OFF: SECURITY_ENFORCE=off is set on the server'],
      ['Visitor addresses', !health.proxyHidden, health.proxyHidden ? 'Hidden behind your proxy. Set TRUST_PROXY=1 on the server. Automatic blocking is paused.' : 'Readable'],
      ['Automatic blocking', c.autoBlock && enforcing && !health.proxyHidden, c.autoBlock ? 'Short blocks of ' + c.autoBlockMinutes + ' min' : 'Switched off'],
      ['Saving to this server', !health.writeError && !health.loadError, health.writeError || health.loadError || 'Working'],
      ['Backup copy (Supabase)', !!cs && cs.ok !== false, !cs ? 'Not set up: records live on this server only' : cs.ok === false ? cs.lastError : 'Connected'],
      ['Request counting', !redisDown, redisDown ? 'Redis is not answering: counting on this server with stricter limits' : redis ? 'Shared through Redis (block list is still per server)' : 'This server only (right for one server)'],
      ['Security checks', !health.gateError, health.gateError || 'Running'],
      ['Phone alerts (Telegram)', !!(env.SECURITY_TELEGRAM_TOKEN && env.SECURITY_TELEGRAM_CHAT_ID) && c.notify && !health.notify, !env.SECURITY_TELEGRAM_TOKEN || !env.SECURITY_TELEGRAM_CHAT_ID ? 'Not set up' : health.notify || (c.notify ? 'On' : 'Switched off')],
      ['Outside reputation check', !!env.ABUSEIPDB_KEY && c.intel && !health.intel, !env.ABUSEIPDB_KEY ? 'Not set up (optional)' : health.intel || (c.intel ? 'Ready' : 'Switched off')],
    ];
    return items.map(([name, ok, note]) => ({ name, ok, note }));
  }
  function overview(from, to) {
    const keys = Object.keys(inc.buckets).map(Number).filter((t) => t + BUCKET > from && t <= to).sort((a, b) => a - b);
    const tot = { threats: 0, rejected: 0, auth: 0, pairing: 0, api: 0 }, sev = { low: 0, medium: 0, high: 0, critical: 0 }, cats = {};
    const step = Math.max(BUCKET, Math.ceil((to - from) / 24 / BUCKET) * BUCKET), series = Array.from({ length: Math.ceil((to - from) / step) }, (_, i) => ({ t: from + i * step, n: 0 }));
    for (const k of keys) {
      const b = inc.buckets[String(k)];
      tot.rejected += b.rejected;
      for (const [c, n] of Object.entries(b.cat)) { if (c.startsWith('access.')) continue; cats[c] = (cats[c] || 0) + n; tot.threats += n; if (c.startsWith('auth.')) tot.auth += n; else if (c.startsWith('pairing.')) tot.pairing += n; else if (c.startsWith('api.')) tot.api += n; }
      for (const s of SEVERITIES) sev[s] += b.sev[s] || 0;
      const s = series[Math.max(0, Math.min(series.length - 1, Math.floor((k - from) / step)))]; if (s) s.n += b.total;
    }
    const inRange = inc.list.filter((i) => i.last >= from && i.first <= to);
    return {
      from, to, recordingSince: inc.since, totals: tot, severity: sev, categories: Object.entries(cats).map(([category, count]) => ({ category, why: (RULES[category] || {}).why || category, count })).sort((a, b) => b.count - a.count), series,
      now: { activeIncidents: inc.list.filter((i) => i.status === 'open' || i.status === 'investigating').length, seriousIncidents: inRange.filter((i) => i.severity === 'high' || i.severity === 'critical').length, blocked: st.blocks.filter(active).length, lockdown: st.lockdown.on ? st.lockdown : null },
      protection: protection(),
    };
  }
  const page = (list, q) => { const size = Math.min(100, Math.max(5, Number(q.get('limit')) || 25)), pg = Math.max(1, Math.floor(Number(q.get('page')) || 1)); return { total: list.length, page: pg, pages: Math.max(1, Math.ceil(list.length / size)), items: list.slice((pg - 1) * size, pg * size) }; };
  function filtered(list, q, timeKey) {
    const has = (v, w) => String(v || '').toLowerCase().includes(w);
    const sev = q.get('severity'), cat = q.get('category'), ip = String(q.get('ip') || '').toLowerCase(), ep = String(q.get('endpoint') || '').toLowerCase(), from = Number(q.get('from')) || 0, to = Number(q.get('to')) || Infinity, status = q.get('status');
    return list.filter((x) => (!sev || x.severity === sev) && (!cat || x.category === cat || x.category.startsWith(cat + '.')) && (!ip || has(x.ip, ip)) && (!ep || has(x.endpoint || (x.endpoints || []).join(' '), ep)) && (!status || (status === 'active' ? x.status === 'open' || x.status === 'investigating' : x.status === status)) && x[timeKey] >= from && x[timeKey] <= to);
  }
  const blockView = (b, full) => ({ ...b, cidr: full ? b.cidr : maskIp(b.cidr.split('/')[0]), status: blockStatus(b) });
  const hide = (x, full) => { const y = { ...x }; if (!full) { y.ip = maskIp(x.ip); delete y.key; } return y; };   // always a copy: callers trim it

  // ---------- the dashboard API. ctx = { route, post, query, body, can(perm), user, ip, audit(action,target,detail), sessions } ----------
  const DENY = { status: 403, json: { error: 'Your role is not allowed to do this.' } };
  const bad = (error, status = 400) => ({ status, json: { error } });
  async function api(ctx) {
    const { route, post, query: q, body: b = {}, can, user, audit } = ctx, myIp = normIp(ctx.ip);
    const need = (perm) => { if (can(perm)) return true; audit('denied', 'security/' + route, perm); return false; };
    const full = can('security.investigate');
    if (!full && q) { q.delete('ip'); q.delete('q'); }   // searching would reveal the addresses that are hidden from this role
    const reason = () => redact(b.reason || '').trim().slice(0, 160);
    const failed = (action, target, error, status) => { audit(action + '.failed', target, error); return bad(error, status); };
    const done = (ok, json) => (ok ? { status: 200, json: { ok: true, ...json } } : bad('The change could not be saved on the server.', 500));
    const change = (mutate) => { const snap = JSON.stringify(st); mutate(); if (saveState()) return true; Object.assign(st, JSON.parse(snap)); return false; };

    if (!need('security.view')) return DENY;
    if (!post) {
      if (route === 'overview') { const to = Number(q.get('to')) || now(), from = Number(q.get('from')) || to - DAY; if (!(from < to) || to - from > 31 * DAY) return bad('Choose a date range of up to 31 days.'); return { status: 200, json: overview(from, to) }; }
      if (route === 'events') {
        const after = Number(q.get('after')) || 0;
        const list = filtered(events, q, 't').filter((e) => e.seq > after).reverse();
        const pg = page(list, q); const status = new Map(inc.list.map((i) => [i.id, i.status]));
        return { status: 200, json: { ...pg, items: pg.items.map((e) => ({ ...hide(e, full), status: status.get(e.incident) || '' })), latest: seq, serverTime: now() } };
      }
      if (route === 'incidents') { const pg = page(filtered(inc.list, q, 'last').slice().sort((a, b2) => b2.last - a.last), q); return { status: 200, json: { ...pg, items: pg.items.map((i) => { const x = hide(i, full); delete x.timeline; delete x.notes; return x; }) } }; }
      if (route === 'incident') {
        const i = inc.list.find((x) => x.id === q.get('id')); if (!i) return bad('That incident is no longer kept.', 404);
        const covers = (bl) => !!i.ip && contains(rangeOf(bl), i.ip);
        return { status: 200, json: { incident: hide(i, full), why: (RULES[i.category] || {}).why, related: inc.list.filter((x) => x !== i && x.key === i.key).slice(-10).reverse().map((x) => ({ id: x.id, category: x.category, severity: x.severity, status: x.status, last: x.last, count: x.count })), blocks: st.blocks.filter(covers).reverse().map((x) => blockView(x, full)), blocked: !!blockFor(i.ip), trusted: !!(i.ip && allowedIp(i.ip)), reputation: full && i.ip ? await lookup(i.ip) : { available: false, reason: 'Not shown for your role.' } } };
      }
      if (route === 'access') {
        const find = String(q.get('q') || '').toLowerCase(), state = q.get('state');
        const list = st.blocks.slice().reverse().map((x) => blockView(x, full)).filter((x) => (!state || x.status === state) && (!find || (x.cidr + ' ' + x.reason + ' ' + x.by).toLowerCase().includes(find)));
        return { status: 200, json: { ...page(list, q), active: st.blocks.filter(active).length, allow: full ? st.allow : [], yourIp: full ? myIp : '', durations: DURATIONS } };
      }
      if (route === 'config') return { status: 200, json: { config: cfg(), defaults: DEFAULTS, ranges: RANGES, lockdown: st.lockdown, protection: protection(), proxy: { trustProxy: String(env.TRUST_PROXY || '') === '1', extra: can('security.settings') ? String(env.TRUSTED_PROXIES || '') : '' }, canEdit: can('security.settings'), sessions: can('security.settings') && ctx.sessions ? ctx.sessions.list() : null } };
      return bad('Not found.', 404);
    }

    if (route === 'incident') {
      if (!need('security.investigate')) return DENY;
      const i = inc.list.find((x) => x.id === b.id); if (!i) return failed('security.incident', String(b.id).slice(0, 12), 'That incident is no longer kept.', 404);
      const before = i.status + '/' + i.severity;
      if (b.status !== undefined && !STATUSES.includes(b.status)) return bad('Unknown status.');
      if (b.severity !== undefined && !SEVERITIES.includes(b.severity)) return bad('Unknown severity.');
      if (b.status) i.status = b.status;
      if (b.severity) { i.severity = b.severity; i.manualSeverity = true; }
      const note = redact(b.note || '').trim().slice(0, 500);
      if (note) { i.notes.push({ t: now(), by: user, text: note }); if (i.notes.length > 30) i.notes.shift(); }
      incDirty = true; flush();
      audit('security.incident', i.id, `before=${before} after=${i.status}/${i.severity}${note ? ' note added' : ''}`);
      return { status: 200, json: { ok: true } };
    }
    if (route === 'block') {
      if (!need('security.block')) return DENY;
      let target = b.cidr;
      const i = b.incident ? inc.list.find((x) => x.id === b.incident) : null;
      if (b.incident) { if (!i || !i.ip) return bad('That incident has no address to block.'); target = net.isIP(i.ip) === 6 ? limitKey(i.ip) : i.ip; }
      const r = parseCidr(target); if (r.error) return failed('security.block', redact(target).slice(0, 60), r.error);
      const minutes = Number(b.minutes);
      if (!DURATIONS.includes(minutes)) return bad('Choose one of the listed durations.');
      if (!reason()) return bad('Write why you are blocking it.');
      if (minutes === 0 && b.confirm !== true) return bad('Confirm the permanent block.');
      const why = protectedReason(r, myIp) || (Object.keys(st.adminIps).some((a) => contains(r, a)) && b.confirmAdmin !== true ? 'An admin signed in from there in the last 30 days.' : null);
      if (why) return failed('security.block', r.cidr, why);
      if (st.blocks.filter(active).length >= BLOCK_MAX) return bad('The block list is full. Remove some first.');
      const ok = change(() => addBlock({ cidr: r.cidr, minutes, reason: reason(), by: user, incident: i ? i.id : null }));
      if (ok) { if (i) { i.responses.push('blocked by ' + user); incDirty = true; later(); } audit('security.block', r.cidr, `after=blocked ${minutes || 'permanent'}${minutes ? 'min' : ''} reason=${reason()}`); }
      return done(ok, { cidr: r.cidr });
    }
    if (route === 'unblock') {
      if (!need('security.block')) return DENY;
      let list = [];
      if (b.incident) { const i = inc.list.find((x) => x.id === b.incident); if (i && i.ip) list = st.blocks.filter((x) => active(x) && contains(rangeOf(x), i.ip)); }
      else list = st.blocks.filter((x) => x.id === b.id && active(x));
      if (!list.length) return failed('security.unblock', String(b.id || b.incident || '').slice(0, 12), 'Nothing is blocked there now.', 404);
      const ok = change(() => { for (const x of list) { x.removedAt = now(); x.removedBy = user; } });
      if (ok) for (const x of list) { audit('security.unblock', x.cidr, `before=blocked (${x.reason}) after=allowed`); seen.forEach((v, k) => { if (k.startsWith(limitKey(x.cidr.split('/')[0]) + '|')) seen.delete(k); }); }
      return done(ok);
    }
    if (route === 'trust') {
      if (!need('security.trusted')) return DENY;
      if (b.remove) {
        const a = st.allow.find((x) => x.cidr === b.remove); if (!a) return failed('security.trust.remove', redact(b.remove).slice(0, 60), 'Not on the trusted list.', 404);
        const ok = change(() => { st.allow = st.allow.filter((x) => x !== a); });
        if (ok) audit('security.trust.remove', a.cidr, 'before=trusted after=normal');
        return done(ok);
      }
      const r = parseCidr(b.cidr); if (r.error) return failed('security.trust.add', redact(b.cidr).slice(0, 60), r.error);
      if (st.allow.some((x) => x.cidr === r.cidr)) return bad('That is already trusted.');
      if (st.allow.length >= 100) return bad('The trusted list is full.');
      const ok = change(() => st.allow.push({ cidr: r.cidr, label: redact(b.label || '').slice(0, 60), by: user, at: now() }));
      if (ok) audit('security.trust.add', r.cidr, 'after=trusted ' + redact(b.label || '').slice(0, 60));
      return done(ok, { cidr: r.cidr });
    }
    if (route === 'config') {
      if (!need('security.settings')) return DENY;
      const next = b.restore === true ? {} : { ...st.config };
      for (const [k, v] of Object.entries(b.restore === true ? {} : b.set || {})) {
        if (BOOLS.includes(k)) { if (typeof v !== 'boolean') return failed('security.config', k, k + ' must be on or off.'); next[k] = v; }
        else if (k === 'sensitivity') { if (!SENS[v]) return failed('security.config', k, 'Unknown sensitivity.'); next[k] = v; }
        else if (Object.prototype.hasOwnProperty.call(RANGES, k)) { const n = Number(v), [lo, hi] = RANGES[k]; if (!Number.isInteger(n) || n < lo || n > hi || (k === 'autoBlockMinutes' && !DURATIONS.includes(n))) return failed('security.config', k, k === 'autoBlockMinutes' ? 'Choose 15, 60, 360, 1440 or 10080 minutes.' : `${k} must be a whole number from ${lo} to ${hi}.`); next[k] = n; }
        else return failed('security.config', redact(k).slice(0, 30), 'Unknown setting.');
      }
      const before = cfg(), ok = change(() => { st.config = next; });
      if (ok) { const after = cfg(), diff = Object.keys(DEFAULTS).filter((k) => before[k] !== after[k]); audit('security.config', b.restore ? 'defaults' : diff.join(','), diff.map((k) => `${k}: ${before[k]} -> ${after[k]}`).join('; ')); if (diff.length) notify('Security settings were changed by ' + user + ': ' + diff.join(', ') + '.'); }
      return done(ok, { config: cfg() });
    }
    if (route === 'lockdown') {
      if (!need('security.lockdown')) return DENY;
      if (typeof b.on !== 'boolean') return bad('Say on or off.');
      if (b.on && b.confirm !== 'LOCKDOWN') return failed('security.lockdown.on', 'site', 'Type LOCKDOWN to confirm.');
      if (b.on && !reason()) return bad('Write why you are locking the site down.');
      const before = st.lockdown.on, ok = change(() => { st.lockdown = b.on ? { on: true, by: user, at: now(), reason: reason() } : { on: false, by: user, at: now(), reason: reason() }; });
      if (ok) { audit(b.on ? 'security.lockdown.on' : 'security.lockdown.off', 'site', `before=${before} after=${b.on} reason=${reason()}`); notify('Emergency lockdown ' + (b.on ? 'ON' : 'OFF') + ' by ' + user + (reason() ? ': ' + reason() : '') + '.'); }
      return done(ok);
    }
    if (route === 'sessions') {
      if (!need('security.settings') || !ctx.sessions) return DENY;
      const r = await ctx.sessions.revokeOthers();
      if (r.ok) audit('security.sessions.revoke', 'all other admin sessions', `signed out=${r.count} trusted devices forgotten`);
      return r.ok ? { status: 200, json: r } : bad(r.error, 500);
    }
    return bad('Not found.', 404);
  }

  const sweeper = setInterval(() => {
    try { compact(); if (health.writeError) failing(health.writeError); } catch (e) { health.gateError = 'Clean-up failed: ' + e.message.slice(0, 80); failing(health.gateError); }
  }, 10 * MIN); sweeper.unref();

  return {
    gate, api, record, adminFailed, inspectUrl, protection, overview,
    config: cfg, lockdown: () => (st.lockdown.on ? st.lockdown : null), isBlocked: (ip) => !!blockFor(normIp(ip)),
    openSerious: () => inc.list.filter((i) => i.status === 'open' && (i.severity === 'high' || i.severity === 'critical') && now() - i.last < DAY),
    flush: (force) => { flush(force); },
    close() { clearInterval(sweeper); flush(); },
  };
}

module.exports = { createSecurity, parseCidr, normIp, contains, safePath, classify, inspectUrl, DEFAULTS, DURATIONS };
