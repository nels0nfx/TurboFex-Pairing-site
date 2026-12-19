const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createFleet } = require('../botadmin');

const mk = (extra = {}) => { let t = 1000000; const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tfx-fl-')); const opts = { dataDir, secret: 's'.repeat(32), maskNum: (n) => '+' + n.slice(0, 3) + '•••' + n.slice(-2), now: () => t, ...extra }; return { f: createFleet(opts), opts, step: (ms) => { t += ms; } }; };
const verify = (pub, json) => crypto.verify(null, Buffer.from(json.p), crypto.createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(pub, 'base64')]), format: 'der', type: 'spki' }), Buffer.from(json.s, 'base64'));
const ask = (f, stamp, more = {}) => { const r = f.check({ stamp, nonce: 'nonce-12345', v: '2.8.0', ...more }); assert.strictEqual(r.status, 200); assert.ok(verify(f.publicKey, r.json), 'answer is signed'); return JSON.parse(r.json.p); };

test('stamp: given, checked, forged ones refused', () => {
  const { f } = mk(); const stamp = f.issue('2348012345621');
  assert.ok(f.readStamp(stamp));
  const [p, s] = stamp.split('.');
  assert.strictEqual(f.readStamp(Buffer.from('{"k":"stamp","n":"' + 'a'.repeat(64) + '"}').toString('base64url') + '.' + s), null);
  assert.strictEqual(f.check({ stamp: p + '.' + 'A'.repeat(86), nonce: 'nonce-12345' }).status, 401);
  assert.strictEqual(ask(f, stamp).state, 'ok');
  assert.ok(JSON.stringify(f.list()).includes('2348012345621'), 'the admin Bots page shows the full number, at the owner\'s request');
});

test('pause, resume, log out (a new pairing clears it), stop all', () => {
  const { f, step } = mk(); const stamp = f.issue('2348012345621'); ask(f, stamp);
  const id = f.list().bots[0].id;
  assert.strictEqual(f.action({ id, action: 'pause' }, 'own').status, 400, 'a reason is needed');
  f.action({ id, action: 'pause', reason: 'spam' }, 'own'); assert.deepStrictEqual([ask(f, stamp).state, ask(f, stamp).reason], ['paused', 'spam']);
  f.action({ id, action: 'resume' }, 'own'); assert.strictEqual(ask(f, stamp).state, 'ok');
  step(10); f.action({ id, action: 'logout', reason: 'x' }, 'own'); assert.strictEqual(ask(f, stamp).state, 'logout');
  step(10); assert.strictEqual(ask(f, f.issue('2348012345621')).state, 'ok');
  f.all({ action: 'stop', reason: 'emergency' }, 'own'); assert.strictEqual(ask(f, stamp).state === 'ok', false);
  f.all({ action: 'resume' }, 'own');
});

test('ban: 1 day ends by itself, forever stays after a restart, no new stamp while banned', () => {
  const { f, opts, step } = mk(); const stamp = f.issue('2348012345621'); ask(f, stamp);
  const id = f.list().bots[0].id;
  assert.strictEqual(f.action({ id, action: 'ban', days: 3, reason: 'x' }, 'own').status, 400);
  f.action({ id, action: 'ban', days: 1, reason: 'abuse' }, 'own');
  assert.strictEqual(ask(f, stamp).state, 'banned'); assert.ok(f.numberBan('+234 801 234 5621')); assert.strictEqual(f.issue('2348012345621'), null);
  step(86400001); assert.strictEqual(ask(f, stamp).state, 'ok');
  f.action({ id, action: 'ban', days: 0, reason: 'abuse' }, 'own'); step(400 * 86400000);
  assert.strictEqual(ask(createFleet(opts), stamp).state, 'banned');
});

test('messages and jobs stay until the bot says it did them', () => {
  const { f } = mk(); const stamp = f.issue('2348012345621'); ask(f, stamp); const id = f.list().bots[0].id;
  f.action({ id, action: 'message', text: 'hello' }, 'own'); f.action({ id, action: 'restart' }, 'own');
  const a = ask(f, stamp); assert.deepStrictEqual([a.msgs[0].text, a.cmds[0].type], ['hello', 'restart']);
  const b = ask(f, stamp, { done: [a.msgs[0].id, a.cmds[0].id] }); assert.deepStrictEqual([b.msgs, b.cmds], [[], []]);
  assert.strictEqual(f.all({ action: 'message', text: 'all' }, 'own').json.sent, 1);
});

test('the bot\'s own WhatsApp display name is kept and shown, when it sends one', () => {
  const { f } = mk(); const stamp = f.issue('2348012345621');
  let row = f.list().bots[0]; assert.strictEqual(row.name, '');
  ask(f, stamp, { name: 'Chidi\'s Shop' });
  row = f.list().bots[0]; assert.strictEqual(row.name, "Chidi's Shop");
  ask(f, stamp, {}); // a check-in with no name does not erase the one already known
  row = f.list().bots[0]; assert.strictEqual(row.name, "Chidi's Shop");
});

test('/api/fleet/stamp (an already-connected bot): sending its own number upgrades the old masked label to the full number', async () => {
  const digits = '2348099998888';
  const secret = 's'.repeat(32);
  const nh = crypto.createHmac('sha256', secret).update('wa:' + digits).digest('hex'); // the same hash botadmin.js computes internally
  const { f } = mk({ secret, dash: { _: { bots: new Map(), botAuth: (auth) => (auth === 'Bearer thekey' ? { nh, l: '+233•••88' } : null) } } });
  const ctx = (body) => {
    let out = null;
    return { ip: '1.2.3.4', send: (res, status, json) => { out = { status, json }; }, readBody: async () => JSON.stringify(body), limited: () => false, get: () => out };
  };
  const c1 = ctx({}); // no number sent: keeps the old masked label
  await f.handle({ method: 'POST', headers: { authorization: 'Bearer thekey' } }, {}, '/api/fleet/stamp', c1);
  assert.strictEqual(JSON.stringify(f.list()).includes('233•••88'), true, 'label unchanged without a number');
  const c2 = ctx({ number: digits }); // the bot now also sends its own number: the label is upgraded to the full one
  await f.handle({ method: 'POST', headers: { authorization: 'Bearer thekey' } }, {}, '/api/fleet/stamp', c2);
  assert.ok(JSON.stringify(f.list()).includes(digits), 'label upgraded to the full number');
  const c3 = ctx({ number: '19999999999' }); // a number that does not hash to THIS bot's id is ignored: it never swaps in somebody else's number, and never regresses the label already upgraded
  await f.handle({ method: 'POST', headers: { authorization: 'Bearer thekey' } }, {}, '/api/fleet/stamp', c3);
  assert.ok(JSON.stringify(f.list()).includes(digits) && !JSON.stringify(f.list()).includes('19999999999'));
  const c4 = ctx({}); // a later call with no number at all also never regresses an already-known full number back to the stale masked one
  await f.handle({ method: 'POST', headers: { authorization: 'Bearer thekey' } }, {}, '/api/fleet/stamp', c4);
  assert.ok(JSON.stringify(f.list()).includes(digits));
});

test('an old bot (dashboard only) is counted and can only be banned', () => {
  const nh = 'b'.repeat(64);
  const { f } = mk({ dash: { _: { bots: new Map([['x', { nh, l: '+233•••07', at: 999000, v: '2.7.0', created: 1 }]]), botAuth: () => null } } });
  const l = f.list(); assert.strictEqual(l.totals.deployed, 1); assert.strictEqual(l.bots[0].stamped, false);
  assert.strictEqual(f.action({ id: l.bots[0].id, action: 'pause', reason: 'x' }, 'own').status, 409);
  assert.strictEqual(f.action({ id: l.bots[0].id, action: 'ban', days: 7, reason: 'x' }, 'own').status, 200);
  assert.strictEqual(f.list().totals.banned, 1);
});

test('admin routes: owner only, CSRF needed, and a banned number cannot pair', async () => {
  const { createApp } = require('../server');
  const { hashPassword, newTotpSecret, totpCode } = require('../admin');
  const accts = ['own:owner', 'mod:moderator'].map((x) => { const [user, role] = x.split(':'); return { user, role, hash: hashPassword('Correct-Horse-42'), totp: newTotpSecret() }; });
  const engine = { start: () => ({ cancel() {} }) };
  const app = createApp({ engine, dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'tfx-fla-')), env: { ADMIN_ACCOUNTS: JSON.stringify(accts) } });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + app.server.address().port;
  const call = async (method, url, body, headers = {}) => { const r = await fetch(base + url, { method, headers: { 'content-type': 'application/json', ...headers }, body: body && JSON.stringify(body) }); return { status: r.status, json: await r.json().catch(() => null), cookie: (r.headers.get('set-cookie') || '').split(';')[0] }; };
  const login = async (a) => { const t = await call('POST', '/admin/api/login', { user: a.user, password: 'Correct-Horse-42' }); const s = await call('POST', '/admin/api/2fa', { ticket: t.json.ticket, code: totpCode(a.totp) }); const me = await call('GET', '/admin/api/me', null, { cookie: s.cookie }); return { cookie: s.cookie, csrf: me.json.csrf }; };
  try {
    assert.strictEqual((await call('GET', '/admin/api/fleet')).status, 401);
    const own = await login(accts[0]), mod = await login(accts[1]);
    assert.strictEqual((await call('GET', '/admin/api/fleet', null, { cookie: mod.cookie })).status, 403);
    const stamp = app.fleet.issue('2348012345678');
    const chk = await call('POST', '/api/fleet/check', { stamp, nonce: 'nonce-12345', v: '2.8.0' }); assert.strictEqual(chk.status, 200);
    const list = await call('GET', '/admin/api/fleet', null, { cookie: own.cookie }); assert.strictEqual(list.json.totals.online, 1);
    const ban = { id: list.json.bots[0].id, action: 'ban', days: 0, reason: 'abuse' };
    assert.strictEqual((await call('POST', '/admin/api/fleet/action', ban, { cookie: own.cookie })).status, 403, 'no CSRF token');
    assert.strictEqual((await call('POST', '/admin/api/fleet/action', ban, { cookie: own.cookie, 'x-csrf-token': own.csrf })).status, 200);
    assert.strictEqual((await call('POST', '/api/pair', { method: 'code', number: '8012345678', country: 'NG' })).status, 403);
    assert.strictEqual((await call('GET', '/api/fleet/key')).json.key, app.fleet.publicKey);
    assert.strictEqual((await call('POST', '/api/fleet/stamp', {})).status, 401);
  } finally { app.close(); }
});
