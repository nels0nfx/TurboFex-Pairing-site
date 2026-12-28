'use strict';
// Security regression tests (v4.12.0). Each one tries the attack and checks it is refused, and that normal use still works.
const { test } = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const { createApp } = require('../server');
const { makeStore } = require('../store');
const { createNet, limitKey } = require('../netsec');
const { createLimiter } = require('../ratelimit');
const { createEvents } = require('../events');
const { hashPassword, newTotpSecret, totpCode } = require('../admin');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'tfx-sec-'));
const OWNER = { user: 'own', role: 'owner', hash: hashPassword('Correct-Horse-42'), totp: newTotpSecret() };
const MOD = { user: 'mod', role: 'moderator', hash: OWNER.hash, totp: newTotpSecret() };
const VIEW = { user: 'view', role: 'viewer', hash: OWNER.hash, totp: newTotpSecret() };
const fakeEngine = { start() { return { cancel() {} }; } };

async function boot(extra = {}, opts = {}) {
  const dataDir = opts.dataDir || tmp();
  const env = { ADMIN_ACCOUNTS: JSON.stringify([OWNER, MOD, VIEW]), SITE_SECRET: 'a-long-test-secret-0123456789', ...extra };
  const app = createApp({ engine: fakeEngine, dataDir, env, ...opts.app });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const port = app.server.address().port;
  // http.request (not fetch) so the Host and Origin headers can be forged like an attacker would
  const req = (method, url, { headers = {}, body, raw } = {}) => new Promise((resolve, reject) => {
    const data = raw !== undefined ? Buffer.from(raw) : body === undefined ? null : Buffer.from(JSON.stringify(body));
    const r = http.request({ host: '127.0.0.1', port, method, path: url, headers: { ...(data ? { 'content-type': 'application/json', 'content-length': data.length } : {}), ...headers } }, (res) => {
      const parts = []; res.on('data', (c) => parts.push(c)); res.on('end', () => { const text = Buffer.concat(parts).toString(); let json = null; try { json = JSON.parse(text); } catch (e) { /* not json */ } resolve({ status: res.statusCode, headers: res.headers, text, json }); });
    });
    r.on('error', reject); if (data) r.write(data); r.end();
  });
  async function signIn(acct = OWNER, { cookie, at = Date.now() } = {}) {
    const a = await req('POST', '/admin/api/login', { body: { user: acct.user, password: 'Correct-Horse-42' }, headers: cookie ? { cookie } : {} });
    const code = totpCode(acct.totp, at);
    const b = await req('POST', '/admin/api/2fa', { body: { ticket: a.json.ticket, code }, headers: cookie ? { cookie } : {} });
    if (b.status !== 200) return { status: b.status, code };
    const c = b.headers['set-cookie'][0].split(';')[0];
    const me = await req('GET', '/admin/api/me', { headers: { cookie: c } });
    return { status: 200, cookie: c, csrf: me.json.csrf, code, h: { cookie: c, 'x-csrf-token': me.json.csrf } };
  }
  return { app, req, signIn, dataDir, port, close: () => app.close() };
}

test('forwarded headers are only believed from our own proxy', () => {
  const n = createNet({ TRUST_PROXY: '1' });
  const r = (peer, headers) => ({ socket: { remoteAddress: peer }, headers });
  assert.strictEqual(n.clientIp(r('198.51.100.7', { 'x-forwarded-for': '1.2.3.4' })), '198.51.100.7', 'a direct visitor cannot choose their address');
  assert.strictEqual(n.clientIp(r('127.0.0.1', { 'x-forwarded-for': '203.0.113.9' })), '203.0.113.9', 'Caddy on the same server');
  assert.strictEqual(n.clientIp(r('::ffff:127.0.0.1', { 'x-forwarded-for': '6.6.6.6, 203.0.113.9' })), '203.0.113.9', 'what the visitor typed in front is ignored');
  assert.strictEqual(n.clientIp(r('127.0.0.1', { 'x-forwarded-for': 'not-an-address' })), '127.0.0.1');
  assert.strictEqual(createNet({}).clientIp(r('127.0.0.1', { 'x-forwarded-for': '203.0.113.9' })), '127.0.0.1', 'off unless TRUST_PROXY=1');
  assert.strictEqual(createNet({ TRUST_PROXY: '1', TRUSTED_PROXIES: '198.51.100.0/24' }).clientIp(r('198.51.100.7', { 'x-forwarded-for': '203.0.113.9' })), '203.0.113.9');
  assert.strictEqual(createNet({ TRUST_PROXY: '1', TRUSTED_PROXY_HOPS: '2' }).clientIp(r('10.0.0.1', { 'x-forwarded-for': '9.9.9.9, 203.0.113.9, 162.158.0.1' })), '203.0.113.9');
  assert.strictEqual(limitKey('2001:db8:1:2:aaaa::1'), limitKey('2001:db8:1:2:ffff:ffff:ffff:ffff'), 'one IPv6 home network is one visitor');
  assert.notStrictEqual(limitKey('2001:db8:1:2::1'), limitKey('2001:db8:1:3::1'));
});

test('a forged host header cannot change the addresses the site hands out', () => {
  const r = (peer, headers) => ({ socket: { remoteAddress: peer }, headers });
  const n = createNet({});
  assert.strictEqual(n.publicUrl(r('198.51.100.7', { host: 'pair.example', 'x-forwarded-host': 'evil.example' })), 'https://pair.example');
  assert.strictEqual(n.publicUrl(r('127.0.0.1', { host: '127.0.0.1:3000', 'x-forwarded-host': 'pair.example', 'x-forwarded-proto': 'https' })), 'https://pair.example');
  assert.strictEqual(createNet({ PUBLIC_URL: 'https://pair.example' }).publicUrl(r('198.51.100.7', { host: 'evil.example' })), 'https://pair.example');
  assert.strictEqual(n.publicUrl(r('198.51.100.7', { host: 'evil.example/<script>' })), '');
});

test('a forged X-Forwarded-For does not get round the rate limit, and another website cannot start a pairing', async () => {
  const t = await boot({ TRUST_PROXY: '1', PAIR_LIMIT: '2' });
  try {
    const pair = (headers) => t.req('POST', '/api/pair', { body: { method: 'qr' }, headers });
    // through the proxy each real visitor is counted by the address the proxy added
    assert.strictEqual((await pair({ 'x-forwarded-for': '1.1.1.1, 203.0.113.5' })).status, 200);
    assert.strictEqual((await pair({ 'x-forwarded-for': '2.2.2.2, 203.0.113.5' })).status, 200);
    assert.strictEqual((await pair({ 'x-forwarded-for': '3.3.3.3, 203.0.113.5' })).status, 429, 'changing the forged part changes nothing');
    assert.strictEqual((await pair({ 'x-forwarded-for': '203.0.113.6' })).status, 200, 'another visitor still can');
    assert.strictEqual((await pair({ origin: 'https://evil.example', 'x-forwarded-for': '203.0.113.7' })).status, 403);
    assert.strictEqual((await pair({ origin: 'http://127.0.0.1:' + t.port, 'x-forwarded-for': '203.0.113.7' })).status, 200, 'the site\'s own page still works');
  } finally { t.close(); }
});

// a stand-in for Redis that speaks its protocol and runs the same sliding window
function fakeRedis() {
  const data = new Map(); const sockets = new Set();
  const server = net.createServer((s) => {
    sockets.add(s); let buf = '';
    s.on('data', (d) => {
      buf += d;
      for (;;) {
        const lines = buf.split('\r\n'); if (lines.length < 2 || lines[0][0] !== '*') return;
        const n = Number(lines[0].slice(1)); const args = []; let i = 1;
        while (args.length < n) { if (i + 1 >= lines.length - 1) return; args.push(lines[i + 1]); i += 2; }
        // the script is multi-word but has no line breaks, so this simple reader is enough
        buf = lines.slice(i).join('\r\n');
        if (args[0] === 'EVAL') { const [, , , key, now, window, max] = args; const list = (data.get(key) || []).filter((x) => Number(now) - x < Number(window)); if (Number(max) > 0 && list.length >= Number(max)) { data.set(key, list); s.write(':1\r\n'); } else { list.push(Number(now)); data.set(key, list); s.write(':0\r\n'); } }
        else if (args[0] === 'ZCOUNT') s.write(':' + (data.get(args[1]) || []).filter((x) => x > Number(args[2].slice(1))).length + '\r\n');
        else s.write('+OK\r\n');
      }
    });
    s.on('error', () => {});
  });
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r({ url: 'redis://127.0.0.1:' + server.address().port, data, stop: () => { for (const s of sockets) s.destroy(); server.close(); } })));
}

test('two copies of the site share one rate limit through Redis, and an outage makes limits stricter, not looser', async () => {
  const redis = await fakeRedis();
  const a = createLimiter({ env: { REDIS_URL: redis.url }, log: () => {} }), b = createLimiter({ env: { REDIS_URL: redis.url }, log: () => {} });
  try {
    for (let i = 0; i < 2; i++) assert.strictEqual(await a.hit('login', '203.0.113.5', 4, 60000), false);
    for (let i = 0; i < 2; i++) assert.strictEqual(await b.hit('login', '203.0.113.5', 4, 60000), false);
    assert.strictEqual(await a.hit('login', '203.0.113.5', 4, 60000), true, 'the fifth try is refused on either copy');
    assert.strictEqual(await b.hit('login', '203.0.113.5', 4, 60000), true);
    assert.ok([...redis.data.keys()].every((k) => !k.includes('203.0.113')), 'no address is stored in Redis');
    redis.stop(); await new Promise((r) => setTimeout(r, 100));
    const results = []; for (let i = 0; i < 3; i++) results.push(await a.hit('pair', 'x', 4, 60000));
    assert.deepStrictEqual(results, [false, false, true], 'half the limit while Redis is away');
  } finally { a.close(); b.close(); redis.stop(); }
});

test('rate limit memory has a ceiling', () => {
  const l = createLimiter({ maxKeys: 100 });
  for (let i = 0; i < 1000; i++) l.hit('k', 'ip' + i, 5, 60000);
  assert.ok(l.size() <= 100);
});

test('a session ID asked for by two copies of the site at the same moment is given once', async () => {
  const dir = tmp(); const secret = 'a-long-test-secret-0123456789';
  const store = makeStore({ dir, secret });
  const script = `const { makeStore } = require(${JSON.stringify(path.join(__dirname, '../store'))});
    const s = makeStore({ dir: ${JSON.stringify(dir)}, secret: ${JSON.stringify(secret)} });
    process.stdout.write('ready'); process.stdin.once('data', (d) => { const ids = String(d).trim().split(','); let got = []; for (const id of ids) if (s.take(id)) got.push(id); process.stdout.write('|' + got.join(',')); process.exit(0); });`;
  const ids = Array.from({ length: 200 }, () => store.put({ me: { id: '1@s.whatsapp.net' } }));
  const workers = [0, 1, 2, 3].map(() => spawn(process.execPath, ['-e', script]));
  const out = workers.map((w) => { let text = ''; const ready = new Promise((r) => w.stdout.on('data', (d) => { text += d; if (text.startsWith('ready')) r(); })); return { w, ready, done: new Promise((r) => w.on('close', () => r(text.split('|')[1].split(',').filter(Boolean)))) }; });
  await Promise.all(out.map((o) => o.ready));
  for (const o of out) o.w.stdin.write(ids.join(',') + '\n');
  const got = (await Promise.all(out.map((o) => o.done))).flat();
  assert.strictEqual(got.length, ids.length, 'every ID was handed out');
  assert.strictEqual(new Set(got).size, ids.length, 'and none of them twice');
});

test('expired, revoked and tampered sessions give nothing', () => {
  const dir = tmp(); const store = makeStore({ dir, secret: 's'.repeat(32), ttlMs: 1000 });
  const old = store.put({ a: 1 }, Date.now() - 5000); assert.strictEqual(store.take(old), null);
  const gone = store.put({ a: 1 }); assert.strictEqual(store.revoke(store.fileHashOf(gone)), true); assert.strictEqual(store.take(gone), null);
  const cut = store.put({ a: 1 }); const f = path.join(dir, store.fileHashOf(cut) + '.json'); const rec = JSON.parse(fs.readFileSync(f));
  rec.tag = Buffer.from(rec.tag, 'base64').subarray(0, 4).toString('base64'); fs.writeFileSync(f, JSON.stringify(rec));
  assert.strictEqual(store.take(cut), null, 'a shortened signature is refused');
  const good = store.put({ a: 2 }); assert.deepStrictEqual(store.take(good), { a: 2 }); assert.strictEqual(store.take(good), null);
});

test('admin sign-in: wrong passwords lock, a used code cannot be used again even after a restart, old sessions end at sign-in', async () => {
  const dir = tmp(); const at = Date.now();
  let t = await boot({}, { dataDir: dir });
  const first = await t.signIn(OWNER, { at });
  assert.strictEqual(first.status, 200);
  assert.strictEqual((await t.signIn(OWNER, { at })).status, 401, 'same code again');
  t.close(); t = await boot({}, { dataDir: dir });
  try {
    assert.strictEqual((await t.signIn(OWNER, { at })).status, 401, 'same code after a restart');
    const a = await t.signIn(OWNER, { at: at + 30000 }); assert.strictEqual(a.status, 200, 'the next code works');
    const b = await t.signIn(MOD, { cookie: a.cookie }); assert.strictEqual(b.status, 200);
    assert.strictEqual((await t.req('GET', '/admin/api/me', { headers: { cookie: a.cookie } })).status, 401, 'the session the browser came with is gone');
    for (let i = 0; i < 5; i++) assert.strictEqual((await t.req('POST', '/admin/api/login', { body: { user: 'view', password: 'wrong' } })).status, 401);
    assert.strictEqual((await t.req('POST', '/admin/api/login', { body: { user: 'view', password: 'Correct-Horse-42' } })).status, 429);
  } finally { t.close(); }
});

test('moderators and viewers cannot do owner things, and changes need the CSRF token and the same site', async () => {
  const t = await boot();
  try {
    const mod = await t.signIn(MOD), view = await t.signIn(VIEW);
    const post = (who, url, body, headers = {}) => t.req('POST', '/admin/api/' + url, { body, headers: { ...who.h, ...headers } });
    for (const [url, body] of [['settings', { limits: { pair: 200 }, role: 'owner' }], ['fleet/all', { action: 'stop', reason: 'x' }], ['plugins/pause', { paused: true, user: 'own' }]]) {
      assert.strictEqual((await post(mod, url, body)).status, 403, 'moderator ' + url);
      assert.strictEqual((await post(view, url, body)).status, 403, 'viewer ' + url);
    }
    assert.strictEqual((await post(view, 'announcements/add', { text: 'hello all' })).status, 403);
    assert.strictEqual((await t.req('GET', '/admin/api/audit', { headers: mod.h })).status, 403);
    assert.strictEqual((await post(mod, 'announcements/add', { text: 'hello all' }, { 'x-csrf-token': 'forged' })).status, 403);
    assert.strictEqual((await post(mod, 'announcements/add', { text: 'hello all' }, { origin: 'https://evil.example' })).status, 403);
    assert.strictEqual((await post(mod, 'announcements/add', { text: 'hello all' })).status, 200, 'what a moderator may do still works');
  } finally { t.close(); }
});

test('broken or oversized requests are refused and never crash the site', async () => {
  const t = await boot();
  try {
    for (const url of ['/api/pair', '/api/deploy/choose', '/api/deploy/check', '/api/bot/online', '/api/fleet/stamp']) {
      for (const raw of ['null', '[1]', '"x"', '{broken']) assert.strictEqual((await t.req('POST', url, { raw })).status, 400, url + ' ' + raw);
    }
    await assert.rejects(t.req('POST', '/api/pair', { raw: 'x'.repeat(100000) }).then((r) => { if (r.status >= 400) throw new Error('refused'); }));
    for (const platform of ['__proto__', 'constructor', 'toString']) assert.strictEqual((await t.req('POST', '/api/deploy/choose', { body: { platform } })).status, 400, platform);
    assert.strictEqual((await t.req('GET', '/health')).status, 200);
  } finally { t.close(); }
});

test('refused requests cannot flood the activity log', () => {
  const ev = createEvents({ dir: tmp() });
  try {
    for (let i = 0; i < 500; i++) ev.record('pair.blocked', { client: 'abc', detail: 'visitor' });
    assert.strictEqual(ev.all().length, 60);
    for (let i = 0; i < 100; i++) ev.record('pair.start', { client: 'abc' });
    assert.strictEqual(ev.all().length, 160, 'real activity is all kept');
  } finally { ev.close(); }
});

test('security headers: HSTS only on https through the proxy', async () => {
  const t = await boot({ TRUST_PROXY: '1' });
  try {
    assert.match((await t.req('GET', '/health', { headers: { 'x-forwarded-proto': 'https' } })).headers['strict-transport-security'], /max-age/);
    const plain = await t.req('GET', '/health');
    assert.strictEqual(plain.headers['strict-transport-security'], undefined);
    assert.match(plain.headers['content-security-policy'], /base-uri 'none'; form-action 'self'/);
  } finally { t.close(); }
});
