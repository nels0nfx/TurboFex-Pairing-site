// v3.40.0: the dashboard control channel (dashctl.js): poll, signed commands, results, audit, kill switches, number + code sign-in.
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createApp } = require('../server');

const CREDS = { registered: true, me: { id: '2348012345678:5@s.whatsapp.net' }, noiseKey: { private: 'x' } };
const OTHER = { registered: true, me: { id: '27821234567:1@s.whatsapp.net' } };
const CSRF = { 'X-Requested-With': 'tfx' };
const fakeEngine = () => ({ start() { return { cancel() {} }; } });

async function boot(env = {}, dataDir) {
  dataDir = dataDir || fs.mkdtempSync(path.join(os.tmpdir(), 'ctl-test-'));
  const app = createApp({ engine: fakeEngine(), dataDir, env: { DASHBOARD: 'on', PAIR_LIMIT: '50', SITE_SECRET: 'test-secret', PUBLIC_URL: 'https://tfx.test', DASH_HOLD_MS: '150', ...env } });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  return { app, dataDir, base: `http://127.0.0.1:${app.server.address().port}`, close: () => app.close() };
}
const postJ = (url, body, headers = {}) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body || {}) });
const auth = (k) => ({ Authorization: 'Bearer ' + k });
async function newBot(s, creds = CREDS) {
  const id = s.app.store.put(creds);
  return (await fetch(`${s.base}/api/session/${id}`)).headers.get('x-tfx-bot-key');
}
const STATUS = { v: '2.3.0', up: 100, plat: 'linux', mode: 'private', mem: 80, node: 'v22.1.0', remote: true, cfg: { mode: 'private', prefix: '.', lang: 'en', autoupdate: true, anticall: 'off', linkpreview: true } };
const poll = async (s, key, body = STATUS) => (await postJ(`${s.base}/api/bot/poll`, body, auth(key))).json();
async function login(s, key) {
  const l = await (await postJ(`${s.base}/api/bot/dash/link`, {}, auth(key))).json();
  const r = await postJ(`${s.base}/api/dash/redeem`, { token: /#in=(.+)$/.exec(l.url)[1] }, CSRF);
  return r.headers.get('set-cookie').split(';')[0];
}
const get = async (s, cookie, p) => (await fetch(s.base + p, { headers: { Cookie: cookie } })).json();
const cmd = (s, cookie, botId, type, extra = {}) => postJ(`${s.base}/api/dash/cmd`, { botId, type, ...extra }, { ...CSRF, Cookie: cookie });
const pubOf = (j) => crypto.createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(j.pub, 'base64')]), format: 'der', type: 'spki' });
const check = (j, c) => crypto.verify(null, Buffer.from(c.p), pubOf(j), Buffer.from(c.s, 'base64'));
// a bot, a signed-in owner and the bot's id on the site
async function setup(env) {
  const s = await boot(env), key = await newBot(s), cookie = await login(s, key);
  const first = await poll(s, key);
  const botId = (await get(s, cookie, '/api/dash/me')).bots[0].id;
  return { s, key, cookie, botId, pub: first.pub };
}

test('poll: needs the bot key, hands out the public key, and tells an idle bot to wait', async () => {
  const s = await boot();
  try {
    const key = await newBot(s);
    assert.strictEqual((await postJ(`${s.base}/api/bot/poll`, STATUS)).status, 401);
    assert.strictEqual((await postJ(`${s.base}/api/bot/poll`, STATUS, auth('a'.repeat(16) + '.' + 'b'.repeat(32)))).status, 401);
    const t0 = Date.now(), j = await poll(s, key);
    assert.ok(Date.now() - t0 >= 120, 'the answer is held a moment while there is nothing to do');
    assert.strictEqual(j.ok, true); assert.deepStrictEqual(j.cmds, []); assert.strictEqual(j.next, 1);
    assert.match(j.pub, /^[A-Za-z0-9+/]{43}=$/);
    assert.ok(Math.abs(j.t - Date.now()) < 5000);
  } finally { s.close(); }
});

test('the signing key stays the same after a restart (made from the site secret)', async () => {
  const a = await boot(), k = await newBot(a), p1 = (await poll(a, k)).pub; a.close();
  const b = await boot({}, a.dataDir); try { assert.strictEqual((await poll(b, k)).pub, p1); } finally { b.close(); }
  const c = await boot({ SITE_SECRET: 'another' }); try { assert.notStrictEqual((await poll(c, await newBot(c))).pub, p1); } finally { c.close(); }
  const d = await boot({ DASH_SIGN_KEY: 'ab'.repeat(32) }), e = await boot({ DASH_SIGN_KEY: 'ab'.repeat(32), SITE_SECRET: 'x' });
  try { assert.strictEqual((await poll(d, await newBot(d))).pub, (await poll(e, await newBot(e))).pub, 'DASH_SIGN_KEY decides when it is set'); } finally { d.close(); e.close(); }
});

test('a command from the dashboard reaches the bot signed, once, and the result shows on the page', async () => {
  const { s, key, cookie, botId, pub } = await setup();
  try {
    const r = await cmd(s, cookie, botId, 'status'); assert.strictEqual(r.status, 200);
    const id = (await r.json()).id;
    const j = await poll(s, key); assert.strictEqual(j.cmds.length, 1);
    assert.strictEqual(check({ pub }, j.cmds[0]), true, 'the signature checks with the public key');
    const p = JSON.parse(j.cmds[0].p);
    assert.deepStrictEqual([p.b, p.i, p.t, typeof p.s, p.x > Date.now(), p.x - Date.now() <= 120000], [botId, id, 'status', 'number', true, true]);
    assert.strictEqual(check({ pub }, { p: j.cmds[0].p.replace('status', 'restart'), s: j.cmds[0].s }), false, 'a changed command fails');
    assert.deepStrictEqual((await poll(s, key)).cmds, [], 'it is handed out only once');
    assert.strictEqual((await get(s, cookie, '/api/dash/bot/' + botId)).cmds[0].st, 'sent');
    const done = await postJ(`${s.base}/api/bot/result`, { id, ok: true, data: { v: '2.3.0', mem: 80, bad: { x: 1 }, 'BAD KEY': 1, t: '<b>x</b>' } }, auth(key));
    assert.strictEqual(done.status, 200);
    const d = await get(s, cookie, '/api/dash/bot/' + botId);
    assert.strictEqual(d.cmds[0].st, 'done'); assert.strictEqual(d.cmds[0].res.mem, 80); assert.strictEqual(d.cmds[0].res.bad, undefined); assert.strictEqual(d.cmds[0].res['BAD KEY'], undefined);
    assert.strictEqual(d.audit[0].type, 'status'); assert.strictEqual(d.audit[0].st, 'done');
    assert.strictEqual((await postJ(`${s.base}/api/bot/result`, { id, ok: true }, auth(key))).status, 404, 'a result counts once');
  } finally { s.close(); }
});

test('a bot that is waiting gets a new command at once; commands are numbered upwards', async () => {
  const { s, key, cookie, botId } = await setup({ DASH_HOLD_MS: '4000' });
  try {
    const waiting = poll(s, key), t0 = Date.now();
    await new Promise((r) => setTimeout(r, 100));
    await cmd(s, cookie, botId, 'status');
    const j = await waiting;
    assert.ok(Date.now() - t0 < 2000, 'woken up, not after the full wait');
    assert.strictEqual(j.cmds.length, 1); assert.strictEqual(j.next, 0);
    await cmd(s, cookie, botId, 'status'); const j2 = await poll(s, key);
    assert.ok(JSON.parse(j2.cmds[0].p).s > JSON.parse(j.cmds[0].p).s);
  } finally { s.close(); }
});

test('a watched bot is told to poll again at once', async () => {
  const { s, key, cookie, botId } = await setup();
  try {
    await get(s, cookie, '/api/dash/bot/' + botId);
    assert.strictEqual((await poll(s, key)).next, 0);
  } finally { s.close(); }
});

test('rules for sending: confirm, allowed values, online, one account only', async () => {
  const { s, key, cookie, botId } = await setup();
  try {
    const bad = async (type, extra, code) => assert.strictEqual((await cmd(s, cookie, botId, type, extra)).status, code, type + JSON.stringify(extra));
    await bad('restart', {}, 400); await bad('restart', { confirm: false }, 400);
    await bad('update', { args: { apply: true } }, 400);
    await bad('shell', { args: { x: 1 } }, 400);
    await bad('signin.code', { args: { code: '123456' } }, 400);
    for (const a of [{ mode: 'x' }, { prefix: 'ab1' }, { prefix: ' ' }, { lang: 'xx' }, { autoupdate: 'yes' }, { anticall: 'on' }, { owner: '1' }, {}, [], null]) await bad('settings', { args: a }, 400);
    await bad('status', {}, 200); await poll(s, key);
    await bad('update', { args: { apply: false } }, 200); await poll(s, key);
    await bad('settings', { args: { mode: 'public', prefix: '!', lang: 'fr', autoupdate: false, anticall: 'block', linkpreview: false } }, 200);
    const sj = await poll(s, key), sid = JSON.parse(sj.cmds[0].p).i;
    await postJ(`${s.base}/api/bot/result`, { id: sid, ok: true, data: { applied: ['mode'] } }, auth(key));
    assert.deepStrictEqual((await get(s, cookie, '/api/dash/bot/' + botId)).bot.cfg, { mode: 'public', prefix: '!', lang: 'fr', autoupdate: false, anticall: 'block', linkpreview: false }, 'the new values show at once');
    // another person cannot use or see this bot
    const k2 = await newBot(s, OTHER), c2 = await login(s, k2); await poll(s, k2);
    assert.strictEqual((await cmd(s, c2, botId, 'status')).status, 404);
    assert.strictEqual((await fetch(`${s.base}/api/dash/bot/${botId}`, { headers: { Cookie: c2 } })).status, 404);
    assert.strictEqual((await postJ(`${s.base}/api/dash/cmd`, { botId, type: 'status' }, { Cookie: cookie })).status, 400, 'needs the header');
    assert.strictEqual((await postJ(`${s.base}/api/dash/cmd`, { botId, type: 'status' }, CSRF)).status, 401, 'needs a sign-in');
  } finally { s.close(); }
});

test('limits: at most 3 waiting actions, and an offline bot or a bot with remote control off is refused', async () => {
  const { s, key, cookie, botId } = await setup();
  try {
    for (let i = 0; i < 3; i++) assert.strictEqual((await cmd(s, cookie, botId, 'status')).status, 200);
    assert.strictEqual((await cmd(s, cookie, botId, 'status')).status, 429);
    await poll(s, key);   // the bot takes them, but has not answered yet: still counted
    assert.strictEqual((await cmd(s, cookie, botId, 'status')).status, 429);
    s.app.dash._.bots.get(botId).at = Date.now() - 10 * 60 * 1000;
    assert.strictEqual((await cmd(s, cookie, botId, 'status')).status, 409);
  } finally { s.close(); }
  const t = await setup();
  try {
    await poll(t.s, t.key, { ...STATUS, remote: false });
    const r = await cmd(t.s, t.cookie, t.botId, 'status'); assert.strictEqual(r.status, 409); assert.match((await r.json()).error, /switched off on the bot/);
    assert.strictEqual((await get(t.s, t.cookie, '/api/dash/bot/' + t.botId)).bot.remote, false);
  } finally { t.s.close(); }
});

test('kill switches: pause one bot, or close remote control for the whole site', async () => {
  const { s, key, cookie, botId } = await setup();
  try {
    await cmd(s, cookie, botId, 'status');   // waiting
    assert.strictEqual((await postJ(`${s.base}/api/dash/pause`, { botId, paused: true }, { ...CSRF, Cookie: cookie })).status, 200);
    assert.deepStrictEqual((await poll(s, key)).cmds, [], 'a paused bot is not given a waiting command');
    const r = await cmd(s, cookie, botId, 'status'); assert.strictEqual(r.status, 409);
    assert.strictEqual((await get(s, cookie, '/api/dash/me')).bots[0].paused, true);
    await postJ(`${s.base}/api/dash/pause`, { botId, paused: false }, { ...CSRF, Cookie: cookie });
    assert.strictEqual((await cmd(s, cookie, botId, 'status')).status, 200);
  } finally { s.close(); }
  const t = await boot({ DASHBOARD_CONTROL: 'off' });
  try {
    const k = await newBot(t), c = await login(t, k); await poll(t, k);
    const id = (await get(t, c, '/api/dash/me')).bots[0].id;
    const r = await cmd(t, c, id, 'status'); assert.strictEqual(r.status, 403);
    assert.strictEqual((await get(t, c, '/api/dash/bot/' + id)).control, false);
  } finally { t.close(); }
});

test('an old command is never handed out: it expires, and the audit says so', async () => {
  const { s, key, cookie, botId } = await setup();
  try {
    await cmd(s, cookie, botId, 'restart', { confirm: true });
    for (const c of s.app.dash._.ctl._.cmds.values()) c.exp = Date.now() - 1;
    assert.deepStrictEqual((await poll(s, key)).cmds, []);
    const d = await get(s, cookie, '/api/dash/bot/' + botId);
    assert.strictEqual(d.audit[0].st, 'expired'); assert.strictEqual(d.cmds[0].st, 'expired');
  } finally { s.close(); }
});

test('another bot cannot answer or see this bot\'s command', async () => {
  const { s, key, cookie, botId } = await setup();
  try {
    const id = (await (await cmd(s, cookie, botId, 'status')).json()).id;
    const k2 = await newBot(s, OTHER); await poll(s, k2);
    assert.strictEqual((await postJ(`${s.base}/api/bot/result`, { id, ok: true }, auth(k2))).status, 404);
    assert.deepStrictEqual((await poll(s, k2)).cmds, []);
    assert.strictEqual((await poll(s, key)).cmds.length, 1);
  } finally { s.close(); }
});

test('the audit list keeps who, what and how it ended, survives a restart, and holds no settings values', async () => {
  const { s, key, cookie, botId } = await setup();
  await cmd(s, cookie, botId, 'settings', { args: { prefix: '!' } });
  const id = JSON.parse((await poll(s, key)).cmds[0].p).i;
  await postJ(`${s.base}/api/bot/result`, { id, ok: false, error: 'Not allowed here' }, auth(key));
  s.close();
  const t = await boot({}, s.dataDir);
  try {
    const c2 = await login(t, key);
    const d = await get(t, c2, '/api/dash/bot/' + botId);
    assert.strictEqual(d.audit.length, 1);
    assert.deepStrictEqual([d.audit[0].type, d.audit[0].st, d.audit[0].note], ['settings', 'failed', 'Not allowed here']);
    assert.ok(/·/.test(d.audit[0].by), 'the browser that asked');
    const disk = fs.readdirSync(path.join(t.dataDir, 'dash')).filter((f) => f.startsWith('au_')).map((f) => fs.readFileSync(path.join(t.dataDir, 'dash', f), 'utf8')).join('');
    assert.ok(disk.includes('settings') && !disk.includes('"!"'));
  } finally { t.close(); }
});

test('unlinking, or deleting the account, clears waiting commands and the audit', async () => {
  const { s, key, cookie, botId } = await setup();
  try {
    await cmd(s, cookie, botId, 'status');
    await postJ(`${s.base}/api/dash/unlink`, { botId }, { ...CSRF, Cookie: cookie });
    assert.strictEqual(s.app.dash._.ctl._.queue.size, 0);
    assert.strictEqual((await postJ(`${s.base}/api/bot/poll`, STATUS, auth(key))).status, 401);
    const k = await newBot(s), c = await login(s, k); await poll(s, k);
    await cmd(s, c, (await get(s, c, '/api/dash/me')).bots[0].id, 'status');
    await postJ(`${s.base}/api/dash/delete-account`, { confirm: 'delete' }, { ...CSRF, Cookie: c });
    assert.deepStrictEqual(fs.readdirSync(path.join(s.dataDir, 'dash')).filter((f) => f.startsWith('au_') || f.startsWith('bot_')), []);
  } finally { s.close(); }
});

test('sign in with a number: the same answer for any number, a code goes to the owner only through their bot', async () => {
  const s = await boot();
  try {
    const key = await newBot(s); await poll(s, key);
    const known = await postJ(`${s.base}/api/dash/code-send`, { number: '+234 801 234 5678' }, CSRF);
    const unknown = await postJ(`${s.base}/api/dash/code-send`, { number: '+1 202 555 0100' }, CSRF);
    assert.strictEqual(known.status, 200); assert.strictEqual(unknown.status, 200);
    assert.deepStrictEqual(await known.json(), await unknown.json(), 'nothing tells whether a bot exists');
    assert.strictEqual((await postJ(`${s.base}/api/dash/code-send`, { number: 'abc' }, CSRF)).status, 200);
    assert.strictEqual((await postJ(`${s.base}/api/dash/code-send`, { number: '2348012345678' })).status, 400, 'needs the header');
    const j = await poll(s, key); assert.strictEqual(j.cmds.length, 1);
    const p = JSON.parse(j.cmds[0].p); assert.strictEqual(p.t, 'signin.code'); assert.match(p.a.code, /^\d{6}$/);
    assert.strictEqual(check(j, j.cmds[0]), true);
    const verify = (code, number = '2348012345678') => postJ(`${s.base}/api/dash/code-verify`, { number, code }, CSRF);
    assert.strictEqual((await verify('000000' === p.a.code ? '111111' : '000000')).status, 400);
    assert.strictEqual((await verify(p.a.code, '+1 202 555 0100')).status, 400, 'the code belongs to one number');
    const ok = await verify(p.a.code); assert.strictEqual(ok.status, 200);
    const cookie = ok.headers.get('set-cookie').split(';')[0];
    assert.ok(/HttpOnly/.test(ok.headers.get('set-cookie')));
    assert.strictEqual((await get(s, cookie, '/api/dash/me')).signedIn, true);
    assert.strictEqual((await verify(p.a.code)).status, 400, 'a code works once');
    assert.ok(!JSON.stringify(s.app.events.all()).includes(p.a.code), 'the code is not in the activity log');
    const disk = fs.readdirSync(path.join(s.dataDir, 'dash')).map((f) => fs.readFileSync(path.join(s.dataDir, 'dash', f), 'utf8')).join('');
    assert.ok(!disk.includes(p.a.code) && !disk.includes('2348012345678'), 'nothing kept on disk');
  } finally { s.close(); }
});

test('codes are limited: 3 an hour for a number, 5 wrong tries, 10 minutes', async () => {
  const s = await boot();
  try {
    const key = await newBot(s); await poll(s, key);
    const send = () => postJ(`${s.base}/api/dash/code-send`, { number: '2348012345678' }, CSRF);
    for (let i = 0; i < 5; i++) await send();
    const j = await poll(s, key); assert.strictEqual(j.cmds.length, 3, 'only three codes were made');
    const last = JSON.parse(j.cmds[2].p).a.code;
    const verify = (code) => postJ(`${s.base}/api/dash/code-verify`, { number: '2348012345678', code }, CSRF);
    const wrong = last === '123456' ? '654321' : '123456';
    for (let i = 0; i < 5; i++) assert.strictEqual((await verify(wrong)).status, 400);
    assert.strictEqual((await verify(last)).status, 400, 'after five wrong tries the code is dead');
  } finally { s.close(); }
  const t = await boot();
  try {
    const key = await newBot(t); await poll(t, key);
    await postJ(`${t.base}/api/dash/code-send`, { number: '2348012345678' }, CSRF);
    const code = JSON.parse((await poll(t, key)).cmds[0].p).a.code;
    for (const c of t.app.dash._.ctl._.codes.values()) c.exp = Date.now() - 1;
    assert.strictEqual((await postJ(`${t.base}/api/dash/code-verify`, { number: '2348012345678', code }, CSRF)).status, 400, 'expired');
  } finally { t.close(); }
});

test('a code is still delivered when remote control is switched off (it is only a message to the owner), and not when the dashboard is closed', async () => {
  const s = await boot({ DASHBOARD_CONTROL: 'off' });
  try {
    const key = await newBot(s); await poll(s, key);
    await postJ(`${s.base}/api/dash/code-send`, { number: '2348012345678' }, CSRF);
    assert.strictEqual((await poll(s, key)).cmds.length, 1);
  } finally { s.close(); }
  const c = await boot({ DASHBOARD: '' });
  try {
    assert.strictEqual((await postJ(`${c.base}/api/dash/code-send`, { number: '2348012345678' }, CSRF)).status, 503);
    assert.strictEqual((await postJ(`${c.base}/api/bot/poll`, STATUS, auth('a'.repeat(16) + '.' + 'b'.repeat(32)))).status, 503);
  } finally { c.close(); }
});

test('poll remembers the bot status for the page: memory, node version, settings; nonsense is dropped', async () => {
  const { s, key, cookie, botId } = await setup();
  try {
    await poll(s, key, { ...STATUS, mem: -4, node: '<x>', cfg: { mode: 'evil', prefix: 'toolong', lang: 'fr', anticall: 'block', extra: 1, autoupdate: 'no' } });
    const b = (await get(s, cookie, '/api/dash/bot/' + botId)).bot;
    assert.deepStrictEqual([b.mem, b.node], [0, '']);
    assert.deepStrictEqual(b.cfg, { lang: 'fr', anticall: 'block' });
    await poll(s, key);
    assert.strictEqual((await get(s, cookie, '/api/dash/bot/' + botId)).bot.cfg.prefix, '.');
  } finally { s.close(); }
});

test('v4.7.0: the database report is kept (without anything secret) and "db.save" is only for a new enough bot', async () => {
  const { s, key, cookie, botId } = await setup();
  try {
    const old = await cmd(s, cookie, botId, 'db.save'); assert.strictEqual(old.status, 409); assert.match((await old.json()).error, /3\.0\.0/);
    const db = { set: true, ok: false, kind: 'PostgreSQL', files: 7, ago: 60, stopped: false, problem: 'bad postgresql://u:s3cret@host/db here', link: 'postgresql://u:s3cret@host/db' };
    await poll(s, key, { ...STATUS, v: '3.0.0', db });
    const d = await get(s, cookie, '/api/dash/bot/' + botId);
    assert.strictEqual(d.bot.db.kind, 'PostgreSQL'); assert.strictEqual(d.bot.db.files, 7); assert.ok(Math.abs(d.now - d.bot.db.savedAt - 60000) < 10000);
    assert.ok(!JSON.stringify(d).includes('s3cret'), 'no password reaches the page');
    assert.strictEqual((await cmd(s, cookie, botId, 'db.save')).status, 200);
    const j = await poll(s, key, { ...STATUS, v: '3.0.0', db }); assert.strictEqual(JSON.parse(j.cmds[0].p).t, 'db.save');
  } finally { s.close(); }
});

test('two requests at once from one bot: the older one is told to stay quiet, the newer one carries on', async () => {
  const s = await boot({ DASH_HOLD_MS: '400' });
  try {
    const key = await newBot(s);
    const older = poll(s, key);
    await new Promise((r) => setTimeout(r, 100));
    const newer = poll(s, key);
    assert.strictEqual((await older).next, 120);
    assert.strictEqual((await newer).next, 1);
  } finally { s.close(); }
});
