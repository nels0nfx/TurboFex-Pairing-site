'use strict';
// Security Centre: real requests against the real server.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const http = require('http');
const path = require('path');
const { createApp } = require('../server');
const { createSecurity, parseCidr, safePath, inspectUrl } = require('../security');
const { createNet } = require('../netsec');
const { createLimiter } = require('../ratelimit');
const { hashPassword, newTotpSecret, totpCode } = require('../admin');

const PW = 'Correct-Horse-42', HASH = hashPassword(PW);
const ACCTS = ['own:owner', 'own2:owner', 'mod:moderator', 'view:viewer'].map((x) => { const [user, role] = x.split(':'); return { user, role, hash: HASH, totp: newTotpSecret() }; });
const BAD = '203.0.113.7', OTHER = '198.51.100.9', ME = '192.0.2.50';

async function boot({ env = {}, dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tfx-soc-')), ...opts } = {}) {
  const calls = [];
  const engine = { start(number, hooks) { calls.push({ number, hooks }); return { cancel() {} }; } };
  const app = createApp({ engine, dataDir, securitySleep: async () => {}, env: { ADMIN_ACCOUNTS: JSON.stringify(ACCTS), TRUST_PROXY: '1', PAIR_LIMIT: '50', NUMBER_LIMIT: '50', SITE_SECRET: 'x'.repeat(32), ...env }, ...opts });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const port = app.server.address().port;
  // raw http so that "../" and odd methods reach the server exactly as written
  const req = (method, url, { ip = ME, body, headers = {}, cookie, csrf } = {}) => new Promise((resolve, reject) => {
    const h = { 'x-forwarded-for': ip, ...headers };
    if (cookie) h.cookie = cookie; if (csrf) h['x-csrf-token'] = csrf;
    const data = body === undefined ? null : typeof body === 'string' ? body : JSON.stringify(body);
    if (data !== null) { h['content-type'] = 'application/json'; h['content-length'] = Buffer.byteLength(data); }
    const r = http.request({ host: '127.0.0.1', port, method, path: url, headers: h }, (res) => { let t = ''; res.on('data', (c) => { t += c; }); res.on('end', () => { let j = null; try { j = JSON.parse(t); } catch (e) { /* page */ } resolve({ status: res.statusCode, json: j, text: t, headers: res.headers }); }); });
    r.on('error', reject); r.end(data);
  });
  let shift = 0;
  async function login(user, ip = ME) {
    const a = await req('POST', '/admin/api/login', { ip, body: { user, password: PW } });
    assert.strictEqual(a.status, 200, a.text);
    const b = await req('POST', '/admin/api/2fa', { ip, body: { ticket: a.json.ticket, code: totpCode(ACCTS.find((x) => x.user === user).totp, Date.now() + (shift++ % 2) * 30000) } });
    assert.strictEqual(b.status, 200, b.text);
    const cookie = b.headers['set-cookie'][0].split(';')[0];
    const me = await req('GET', '/admin/api/me', { ip, cookie });
    const s = { cookie, csrf: me.json.csrf };
    s.get = (route) => req('GET', '/admin/api/soc/' + route, { ip, cookie });
    s.post = (route, body) => req('POST', '/admin/api/soc/' + route, { ip, cookie, csrf: s.csrf, body });
    return s;
  }
  return { app, req, login, calls, dataDir, close: () => app.close() };
}

test('IP and range rules: IPv4, IPv6, mapped addresses and bad input', () => {
  assert.strictEqual(parseCidr('1.2.3.4').cidr, '1.2.3.4');
  assert.strictEqual(parseCidr('1.2.3.99/24').cidr, '1.2.3.0/24');
  assert.strictEqual(parseCidr('::ffff:1.2.3.4').cidr, '1.2.3.4');
  assert.strictEqual(parseCidr('2001:DB8:0:0:0:0:0:1').cidr, '2001:db8::1');
  assert.strictEqual(parseCidr('2001:db8:aa:bb:cc::1/64').cidr, '2001:db8:aa:bb::/64');
  for (const bad of ['', 'abc', '1.2.3', '1.2.3.256', '1.2.3.4/33', '1.2.3.4/8', '0.0.0.0/0', '::/0', '2001:db8::/16', '1.2.3.4/', '1.2.3.4 OR 1', '2001:db8::g']) assert.ok(parseCidr(bad).error, bad);
});

test('secrets never reach the log', () => {
  assert.strictEqual(safePath('/api/session/TFX-ABCD-EFGH-JKLM'), '/api/session/:id');
  assert.strictEqual(safePath('/x/TFX-ABCD-EFGH-JKLM'), '/x/TFX-***');
  assert.strictEqual(safePath('/auth/github/callback?code=abc&state=def'), '/auth/github/callback');
});

test('attack text in the address is refused; normal pages are not', async () => {
  const t = await boot();
  try {
    for (const u of ['/../../etc/passwd', '/%2e%2e/%2e%2e/data/secret.key', '/?q=1%27%20OR%201=1', '/x?a=union+select+1', '/?n=%3Cscript%3Ealert(1)%3C/script%3E', '/wp-login.php', '/.env']) {
      const r = await t.req('GET', u, { ip: OTHER + '' });
      assert.ok([403, 404].includes(r.status), u + ' ' + r.status);
      assert.ok(inspectUrl(u).length, u);
    }
    assert.strictEqual((await t.req('TRACE', '/', { ip: '198.51.100.20' })).status, 405);
    for (const u of ['/', '/pair', '/plugins', '/docs', '/api/plugin-doc?id=a&v=1.0.0&f=README.md', '/auth/github/callback?code=abc123&state=xyz', '/support?q=how%20to%20select%20a%20group']) assert.strictEqual(inspectUrl(u).length, 0, u);
    assert.strictEqual((await t.req('GET', '/pair')).status, 200);
  } finally { t.close(); }
});

test('a scanner is blocked for a short time by itself, then let back in when it expires', async () => {
  let shift = 0;
  const t = await boot({ securityNow: () => Date.now() + shift });
  try {
    for (let i = 0; i < 5; i++) await t.req('GET', '/wp-login.php', { ip: BAD });
    assert.strictEqual((await t.req('GET', '/pair', { ip: BAD })).status, 403, 'blocked');
    assert.strictEqual((await t.req('GET', '/pair', { ip: OTHER })).status, 200, 'others are not');
    shift = 16 * 60 * 1000;
    assert.strictEqual((await t.req('GET', '/pair', { ip: BAD })).status, 200, 'expired');
  } finally { t.close(); }
});

test('session ID guessing is detected and blocked; a real ID still works once', async () => {
  const t = await boot();
  try {
    const id = t.app.store.put({ me: { id: '2348012345678:1@s.whatsapp.net' } });
    assert.strictEqual((await t.req('GET', '/api/session/' + id, { ip: OTHER })).status, 200);
    assert.strictEqual((await t.req('GET', '/api/session/' + id, { ip: OTHER })).status, 404, 'one time only');
    for (let i = 0; i < 31; i++) await t.req('GET', '/api/session/TFX-AAAA-BBBB-CCCC', { ip: BAD });
    const next = t.app.store.put({ me: { id: '2348012345678:1@s.whatsapp.net' } });
    assert.strictEqual((await t.req('GET', '/api/session/' + next, { ip: BAD })).status, 403);
    assert.ok(t.app.store.peek(next), 'the blocked request did not use the ID up');
    const s = await t.login('own');
    const inc = (await s.get('incidents?category=pairing.bad_session')).json.items[0];
    assert.strictEqual(inc.ip, BAD); assert.strictEqual(inc.severity, 'high');
    t.app.security.flush();
    const files = ['events.jsonl', 'incidents.json', 'state.json'].map((f) => fs.readFileSync(path.join(t.dataDir, 'security', f), 'utf8')).join('');
    assert.ok(!files.includes(id) && !files.includes('TFX-AAAA'), 'no session ID is stored');
  } finally { t.close(); }
});

test('concurrent retrieval of one ID gives it to exactly one caller', async () => {
  const t = await boot();
  try {
    const id = t.app.store.put({ me: { id: '2348012345678@s.whatsapp.net' } });
    const r = await Promise.all(Array.from({ length: 8 }, () => t.req('GET', '/api/session/' + id)));
    assert.strictEqual(r.filter((x) => x.status === 200).length, 1);
  } finally { t.close(); }
});

test('manual block, unblock, trusted list, safeguards and audit', async () => {
  const t = await boot();
  try {
    const s = await t.login('own');
    for (const cidr of [ME, '127.0.0.1', '10.0.0.0/16', 'nonsense', '1.2.0.0/12']) assert.strictEqual((await s.post('block', { cidr, minutes: 60, reason: 'x' })).status, 400, cidr);
    assert.strictEqual((await s.post('block', { cidr: BAD, minutes: 7, reason: 'x' })).status, 400, 'odd duration');
    assert.strictEqual((await s.post('block', { cidr: BAD, minutes: 0, reason: 'x' })).status, 400, 'permanent needs confirm');
    assert.strictEqual((await s.post('block', { cidr: '203.0.113.0/24', minutes: 0, reason: 'attack', confirm: true })).status, 200);
    assert.strictEqual((await t.req('GET', '/', { ip: BAD })).status, 403);
    assert.strictEqual((await t.req('POST', '/api/pair', { ip: BAD, body: { method: 'qr' } })).status, 403);
    assert.strictEqual(t.calls.length, 0, 'no pairing was started');
    assert.strictEqual((await t.req('GET', '/health', { ip: BAD })).status, 200);
    assert.strictEqual((await s.post('trust', { cidr: BAD, label: 'office' })).status, 200);
    assert.strictEqual((await t.req('GET', '/', { ip: BAD })).status, 200, 'trusted wins over a block');
    await s.post('trust', { remove: BAD });
    const b = (await s.get('access?state=active')).json.items[0];
    assert.strictEqual((await s.post('unblock', { id: b.id })).status, 200);
    assert.strictEqual((await t.req('GET', '/', { ip: BAD })).status, 200);
    assert.strictEqual((await s.get('access?state=removed')).json.total, 1, 'history is kept');
    assert.strictEqual((await s.post('block', { cidr: '2001:db8:5::/64', minutes: 15, reason: 'v6' })).status, 200);
    assert.strictEqual((await t.req('GET', '/', { ip: '2001:db8:5::abcd' })).status, 403);
    const audit = (await t.req('GET', '/admin/api/audit?limit=100', { cookie: s.cookie })).json;
    assert.ok(audit.chainOk);
    for (const a of ['security.block', 'security.unblock', 'security.trust.add', 'security.trust.remove', 'security.block.failed']) assert.ok(audit.entries.some((e) => e.action === a && e.actor === 'own' && /req=[a-f0-9]{12}/.test(e.detail)), a);
  } finally { t.close(); }
});

test('permissions and request tokens are enforced by the server', async () => {
  const t = await boot();
  try {
    assert.strictEqual((await t.req('GET', '/admin/api/soc/overview')).status, 401);
    const view = await t.login('view'), mod = await t.login('mod'), own = await t.login('own');
    assert.strictEqual((await view.get('overview')).status, 200);
    assert.strictEqual((await view.post('block', { cidr: BAD, minutes: 15, reason: 'x' })).status, 403);
    assert.strictEqual((await mod.post('config', { set: { autoBlock: false } })).status, 403);
    assert.strictEqual((await mod.post('lockdown', { on: true, confirm: 'LOCKDOWN', reason: 'x' })).status, 403);
    assert.strictEqual((await mod.post('trust', { cidr: BAD })).status, 403);
    assert.strictEqual((await t.req('POST', '/admin/api/soc/block', { cookie: own.cookie, body: { cidr: BAD, minutes: 15, reason: 'x' } })).status, 403, 'no CSRF token');
    assert.strictEqual(t.app.security.isBlocked(BAD), false);
    await t.req('GET', '/wp-admin', { ip: BAD });
    assert.strictEqual((await view.get('events')).json.items.find((e) => e.category === 'app.probe').ip, '203.0.x.x', 'viewers see masked addresses');
    assert.strictEqual((await own.post('sessions', {})).status, 200);
    assert.strictEqual((await mod.get('overview')).status, 401, 'other sessions ended');
    assert.strictEqual((await own.get('overview')).status, 200);
  } finally { t.close(); }
});

test('admin password guessing: incident, many usernames is critical, the owner is not locked out of a trusted phone', async () => {
  const t = await boot();
  try {
    const a = await t.req('POST', '/admin/api/login', { body: { user: 'own', password: PW } });
    const b = await t.req('POST', '/admin/api/2fa', { body: { ticket: a.json.ticket, code: totpCode(ACCTS[0].totp), trust: true } });
    const trust = b.headers['set-cookie'].find((c) => c.startsWith('tfx_trust=')).split(';')[0];
    for (let i = 0; i < 5; i++) await t.req('POST', '/admin/api/login', { ip: '198.51.100.' + (30 + i), body: { user: 'own', password: 'wrong-password-' + i } });
    assert.strictEqual((await t.req('POST', '/admin/api/login', { ip: OTHER, body: { user: 'own', password: PW } })).status, 429, 'a stranger is locked');
    assert.strictEqual((await t.req('POST', '/admin/api/login', { cookie: trust, body: { user: 'own', password: PW } })).status, 200, 'the trusted phone still gets in');
    for (const user of ['root', 'admin', 'test']) await t.req('POST', '/admin/api/login', { ip: BAD, body: { user, password: 'wrong-password' } });
    assert.ok(t.app.security.openSerious().some((i) => i.category === 'auth.admin_stuffing' && i.severity === 'critical'));
  } finally { t.close(); }
});

test('lockdown needs confirmation, stops new public actions, keeps admin, bots, health and data, and survives a restart', async () => {
  const t = await boot();
  const dataDir = t.dataDir;
  const id = t.app.store.put({ me: { id: '2348012345678@s.whatsapp.net' } });
  const s = await t.login('own');
  assert.strictEqual((await s.post('lockdown', { on: true, reason: 'attack' })).status, 400);
  assert.strictEqual((await s.post('lockdown', { on: true, confirm: 'LOCKDOWN', reason: 'attack' })).status, 200);
  assert.strictEqual((await t.req('POST', '/api/pair', { body: { method: 'qr' } })).status, 503);
  assert.strictEqual((await t.req('GET', '/health')).status, 200);
  assert.strictEqual((await t.req('GET', '/pair')).status, 200);
  assert.strictEqual((await t.req('GET', '/api/status')).json.maintenance.on, true);
  assert.ok(!(await t.req('POST', '/api/bot/poll', { body: {} })).text.includes('temporarily restricted'), 'running bots are not cut off');
  assert.strictEqual((await s.get('overview')).status, 200);
  assert.ok(t.app.store.peek(id), 'saved sessions are untouched');
  t.close();
  const t2 = await boot({ dataDir });
  try {
    assert.strictEqual((await t2.req('POST', '/api/pair', { body: { method: 'qr' } })).status, 503, 'still on after restart');
    assert.strictEqual((await t2.req('GET', '/api/session/' + id)).status, 200, 'an ID made before can be collected');
    const s2 = await t2.login('own2');
    assert.strictEqual((await s2.post('lockdown', { on: false, reason: 'over' })).status, 200);
    assert.strictEqual((await t2.req('POST', '/api/pair', { body: { method: 'qr' } })).status, 200);
  } finally { t2.close(); }
});

test('blocks survive a restart, and SECURITY_ENFORCE=off is a way back in', async () => {
  const t = await boot(); const s = await t.login('own');
  await s.post('block', { cidr: BAD, minutes: 1440, reason: 'x' }); t.close();
  const t2 = await boot({ dataDir: t.dataDir });
  assert.strictEqual((await t2.req('GET', '/', { ip: BAD })).status, 403); t2.close();
  const t3 = await boot({ dataDir: t.dataDir, env: { SECURITY_ENFORCE: 'off' } });
  try { assert.strictEqual((await t3.req('GET', '/', { ip: BAD })).status, 200); } finally { t3.close(); }
});

test('forged forwarded addresses are ignored, and a mis-set proxy pauses automatic blocking', async () => {
  const t = await boot({ env: { TRUST_PROXY: '' } });
  try {
    for (let i = 0; i < 12; i++) await t.req('GET', '/wp-login.php', { ip: '203.0.113.' + i });
    assert.strictEqual((await t.req('GET', '/pair')).status, 200, 'the proxy address was not blocked');
    assert.strictEqual(t.app.security.protection().find((p) => p.name === 'Visitor addresses').ok, false);
  } finally { t.close(); }
});

test('floods, huge requests, settings checks and restore defaults', async () => {
  const t = await boot();
  try {
    const s = await t.login('own');
    assert.strictEqual((await s.post('config', { set: { globalPerMin: 5 } })).status, 400);
    assert.strictEqual((await s.post('config', { set: { evil: 1 } })).status, 400);
    assert.strictEqual((await s.post('config', { set: { globalPerMin: 200 } })).status, 200);
    const r = await Promise.all(Array.from({ length: 230 }, () => t.req('GET', '/api/status', { ip: BAD })));
    assert.strictEqual(r.filter((x) => x.status === 429).length, 30);
    assert.strictEqual((await t.req('POST', '/api/pair', { headers: {}, body: 'x'.repeat(3 * 1024 * 1024) }).catch(() => ({ status: 413 }))).status, 413);
    assert.strictEqual((await s.post('config', { restore: true })).json.config.globalPerMin, 1200);
    t.app.security.flush();
    assert.ok(fs.readFileSync(path.join(t.dataDir, 'security', 'events.jsonl'), 'utf8').split('\n').length < 100, 'a flood cannot fill the disk');
    assert.ok((await s.get('overview')).json.totals.threats >= 30, 'but every attempt is counted');
  } finally { t.close(); }
});

test('the reputation service is optional, checked, cached, and never blocks by itself; alerts are sent once', async () => {
  let asked = 0, sent = 0, broken = false;
  const securityFetch = async (url) => {
    if (url.includes('telegram')) { sent++; return { ok: true }; }
    asked++; if (broken) throw new Error('down');
    return { ok: true, json: async () => ({ data: { abuseConfidenceScore: 100, totalReports: 9, countryCode: 'NL', isp: 'Example' } }) };
  };
  const t = await boot({ securityFetch, env: { ABUSEIPDB_KEY: 'k', SECURITY_TELEGRAM_TOKEN: 't', SECURITY_TELEGRAM_CHAT_ID: '1' } });
  try {
    const s = await t.login('own');
    for (let i = 0; i < 3; i++) await t.req('GET', '/x?a=union+select+1', { ip: BAD });
    assert.strictEqual(sent, 1);
    const i = (await s.get('incidents?category=app.sqli')).json.items[0];
    const one = (await s.get('incident?id=' + i.id)).json; await s.get('incident?id=' + i.id);
    assert.strictEqual(one.reputation.score, 100); assert.strictEqual(asked, 1); assert.strictEqual(one.blocked, false);
    broken = true;
    await t.req('GET', '/.env', { ip: OTHER });
    const j = (await s.get('incidents?ip=' + OTHER)).json.items[0];
    const two = await s.get('incident?id=' + j.id);
    assert.strictEqual(two.status, 200); assert.strictEqual(two.json.reputation.available, false);
    assert.strictEqual((await s.post('incident', { id: j.id, status: 'false_positive', note: 'me testing TFX-ABCD-EFGH-JKLM' })).status, 200);
    assert.ok((await s.get('incident?id=' + j.id)).json.incident.notes[0].text.includes('TFX-***'));
  } finally { t.close(); }
});

test('Supabase and Redis trouble is reported, not hidden', async () => {
  const cloud = { enabled: true, pushKv() {}, pushEvent() {}, pushAudit() {}, pushState() {}, pushDaily() {}, persistState: async () => ({ durable: false }), status: () => ({ ok: false, lastError: 'could not reach Supabase' }), close: async () => {} };
  const limiter = createLimiter({ env: {}, client: { call: async () => { throw new Error('down'); }, close() {} }, log() {} });
  await limiter.hit('a', 'b', 5, 1000);
  const sec = createSecurity({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'tfx-soc-')), netsec: createNet({}), cloud, limiter, log() {} });
  const p = Object.fromEntries(sec.protection().map((x) => [x.name, x]));
  assert.strictEqual(p['Backup copy (Supabase)'].ok, false);
  assert.strictEqual(p['Request counting'].ok, false);
  sec.close();
});

test('a damaged security file is kept aside and reported', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'tfx-soc-')); fs.mkdirSync(path.join(d, 'security'));
  fs.writeFileSync(path.join(d, 'security', 'state.json'), '{broken');
  const sec = createSecurity({ dataDir: d, netsec: createNet({}), log() {} });
  assert.strictEqual(sec.protection().find((p) => p.name === 'Saving to this server').ok, false);
  assert.ok(fs.readdirSync(path.join(d, 'security')).some((f) => f.includes('.damaged-')));
  sec.close();
});

test('a real bot that asks too often is recorded but never blocked', async () => {
  const t = await boot({ env: { DASHBOARD: 'on', DASH_HOLD_MS: '1' } });
  try {
    const ip = '198.51.100.77', id = t.app.store.put({ me: { id: '2348012345678@s.whatsapp.net' } });
    const key = (await t.req('GET', '/api/session/' + id, { ip })).headers['x-tfx-bot-key'];
    const statuses = [];
    for (let i = 0; i < 260; i++) statuses.push((await t.req('POST', '/api/bot/poll', { ip, body: { v: '3.9.3' }, headers: { authorization: 'Bearer ' + key } })).status);
    assert.ok(statuses.filter((x) => x === 429).length > 200);
    assert.strictEqual((await t.req('GET', '/', { ip })).status, 200);
    assert.strictEqual(t.app.security.overview(Date.now() - 3600000, Date.now() + 1000).now.blocked, 0);
  } finally { t.close(); }
});
