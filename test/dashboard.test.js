// v3.39.0: the user dashboard (dash.js): bot keys, heartbeats, one-time sign-in links, accounts, browser sessions, privacy.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createApp } = require('../server');

const DIGITS = '2348012345678';
const CREDS = { registered: true, me: { id: DIGITS + ':5@s.whatsapp.net' }, noiseKey: { private: 'x' } };
const PUB = path.join(__dirname, '..', 'public');
const fakeEngine = () => ({
  start(number, hooks) {
    setTimeout(() => { hooks.onCode('ABCD-EFGH'); setTimeout(() => { hooks.onPairing(); setTimeout(() => { try { const t = hooks.onLinked(CREDS); if (hooks.onDm) hooks.onDm(!!t); } catch (e) { /* shut down */ } }, 20); }, 20); }, 10);
    return { cancel() {} };
  },
});

async function boot(env = { DASHBOARD: 'on' }, dataDir) {
  dataDir = dataDir || fs.mkdtempSync(path.join(os.tmpdir(), 'dash-test-'));
  const app = createApp({ engine: fakeEngine(), dataDir, env: { PAIR_LIMIT: '50', SITE_SECRET: 'test-secret', PUBLIC_URL: 'https://tfx.test', ...env } });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  return { app, base, dataDir, close: () => { app.close(); } };
}
const CSRF = { 'X-Requested-With': 'tfx' };
const postJ = (url, body, headers = {}) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body || {}) });
// a bot collecting its login: returns the bot key it was given (or null)
async function collect(s, creds = CREDS) {
  const id = s.app.store.put(creds);
  const r = await fetch(`${s.base}/api/session/${id}`);
  assert.strictEqual(r.status, 200);
  return r.headers.get('x-tfx-bot-key');
}
const auth = (key) => ({ Authorization: 'Bearer ' + key });
const beat = (s, key, body = { v: '2.1.0', up: 120, plat: 'linux', mode: 'private' }) => postJ(`${s.base}/api/bot/heartbeat`, body, auth(key));
async function signIn(s, key) {
  const l = await (await postJ(`${s.base}/api/bot/dash/link`, {}, auth(key))).json();
  const token = /#in=(.+)$/.exec(l.url)[1];
  const r = await postJ(`${s.base}/api/dash/redeem`, { token }, CSRF);
  return { r, token, cookie: (r.headers.get('set-cookie') || '').split(';')[0], link: l };
}
const me = async (s, cookie) => (await fetch(`${s.base}/api/dash/me`, { headers: { Cookie: cookie } })).json();

test('closed: without storage the dashboard is shut, no key is handed out and bots get a clear answer', async () => {
  const s = await boot({});
  try {
    assert.deepStrictEqual(await (await fetch(`${s.base}/api/dash/status`)).json(), { open: false });
    assert.strictEqual(await collect(s), null, 'no key while closed');
    assert.strictEqual((await beat(s, 'a'.repeat(16) + '.' + 'b'.repeat(32))).status, 503);
    assert.strictEqual((await postJ(`${s.base}/api/dash/redeem`, { token: 'x'.repeat(32) }, CSRF)).status, 503);
  } finally { s.close(); }
});

test('open: a bot gets its key when it collects the login; the key works, a wrong one does not', async () => {
  const s = await boot();
  try {
    assert.deepStrictEqual(await (await fetch(`${s.base}/api/dash/status`)).json(), { open: true });
    const key = await collect(s);
    assert.match(key, /^[0-9a-f]{16}\.[0-9a-f]{32}$/);
    const ok = await beat(s, key);
    assert.strictEqual(ok.status, 200);
    assert.deepStrictEqual(await ok.json(), { ok: true, next: 120 });
    assert.strictEqual((await beat(s, key.slice(0, -1) + (key.endsWith('0') ? '1' : '0'))).status, 401, 'wrong key');
    assert.strictEqual((await postJ(`${s.base}/api/bot/heartbeat`, {})).status, 401, 'no key');
    assert.strictEqual((await beat(s, key)).status, 429, 'reporting too often is slowed down');
  } finally { s.close(); }
});

test('heartbeat refuses nonsense and keeps only clean values', async () => {
  const s = await boot();
  try {
    const key = await collect(s);
    const { cookie } = await signIn(s, key);
    const v = await me(s, cookie);
    assert.strictEqual(v.bots.length, 1);
    assert.strictEqual(v.bots[0].online, false, 'no clean report yet');
    // only the real version shape, a short platform name and one of two modes are kept
    const s2 = await boot(); try {
      const k2 = await collect(s2);
      await beat(s2, k2, { v: '<script>', up: -5, plat: 'x'.repeat(50), mode: 'hacked' });
      const c2 = (await signIn(s2, k2)).cookie, b = (await me(s2, c2)).bots[0];
      assert.deepStrictEqual([b.version, b.uptime, b.platform, b.mode], ['', 0, '', '']);
    } finally { s2.close(); }
  } finally { s.close(); }
});

test('sign-in: the bot asks for a link, the link works once, the page cookie is HttpOnly, the account shows the bot', async () => {
  const s = await boot();
  try {
    const key = await collect(s);
    await beat(s, key);
    const { r, token, link, cookie } = await signIn(s, key);
    assert.strictEqual(r.status, 200);
    assert.ok(link.url.startsWith('https://tfx.test/dashboard#in='), 'the token is after the #, so it never reaches a log');
    assert.strictEqual(link.path.startsWith('/dashboard#in='), true);
    assert.strictEqual(link.minutes, 5);
    const sc = r.headers.get('set-cookie');
    assert.ok(/HttpOnly/.test(sc) && /SameSite=Lax/.test(sc) && /Secure/.test(sc) && /Max-Age=2592000/.test(sc));
    assert.strictEqual((await postJ(`${s.base}/api/dash/redeem`, { token }, CSRF)).status, 400, 'a link works once');
    const v = await me(s, cookie);
    assert.strictEqual(v.signedIn, true);
    assert.strictEqual(v.bots.length, 1);
    assert.strictEqual(v.bots[0].online, true);
    assert.strictEqual(v.bots[0].version, '2.1.0');
    assert.strictEqual(v.account.methods[0].type, 'whatsapp');
    assert.ok(!JSON.stringify(v).includes(DIGITS), 'the full number is never sent to the page');
    assert.ok(/•/.test(v.bots[0].label), 'only a masked number');
    assert.deepStrictEqual(await me(s, ''), { signedIn: false });
  } finally { s.close(); }
});

test('sign-in links: a made-up or expired token fails, and a request from another site (no header) is refused', async () => {
  const s = await boot();
  try {
    const key = await collect(s);
    assert.strictEqual((await postJ(`${s.base}/api/dash/redeem`, { token: 'A'.repeat(32) }, CSRF)).status, 400);
    assert.strictEqual((await postJ(`${s.base}/api/dash/redeem`, { token: 'short' }, CSRF)).status, 400);
    const l = await (await postJ(`${s.base}/api/bot/dash/link`, {}, auth(key))).json();
    const token = /#in=(.+)$/.exec(l.url)[1];
    assert.strictEqual((await postJ(`${s.base}/api/dash/redeem`, { token })).status, 400, 'no X-Requested-With header');
    for (const x of s.app.dash._.links.values()) x.exp = Date.now() - 1;   // the 5 minutes ran out
    assert.strictEqual((await postJ(`${s.base}/api/dash/redeem`, { token }, CSRF)).status, 400, 'expired');
    assert.strictEqual((await postJ(`${s.base}/api/bot/dash/link`, {})).status, 401, 'only a bot with a key can ask for a link');
  } finally { s.close(); }
});

test('one person, two bots: the second bot of the same number joins the same account at once', async () => {
  const s = await boot();
  try {
    const k1 = await collect(s);
    const { cookie } = await signIn(s, k1);
    const k2 = await collect(s);   // paired again later (a second server, or a re-pair)
    await beat(s, k2, { v: '2.1.0', up: 5, plat: 'win32', mode: 'public' });
    const v = await me(s, cookie);
    assert.strictEqual(v.bots.length, 2);
    assert.strictEqual(s.app.dash.stats().accounts, 1);
    // another number is another account
    const other = await collect(s, { registered: true, me: { id: '27821234567:1@s.whatsapp.net' } });
    const o = await signIn(s, other);
    assert.strictEqual((await me(s, o.cookie)).bots.length, 1);
    assert.strictEqual(s.app.dash.stats().accounts, 2);
  } finally { s.close(); }
});

test('unlink: the owner removes a bot and the bot is told (its key stops working); .dashboard off from the bot does the same', async () => {
  const s = await boot();
  try {
    const k1 = await collect(s), { cookie } = await signIn(s, k1);
    const botId = (await me(s, cookie)).bots[0].id;
    assert.strictEqual((await postJ(`${s.base}/api/dash/unlink`, { botId })).status, 400, 'needs the header');
    assert.strictEqual((await postJ(`${s.base}/api/dash/unlink`, { botId: 'f'.repeat(16) }, { ...CSRF, Cookie: cookie })).status, 404, 'not your bot');
    assert.strictEqual((await postJ(`${s.base}/api/dash/unlink`, { botId }, { ...CSRF, Cookie: cookie })).status, 200);
    assert.strictEqual((await beat(s, k1)).status, 401, 'the bot learns it was unlinked');
    assert.strictEqual((await me(s, cookie)).bots.length, 0);
    const k2 = await collect(s);
    assert.strictEqual((await postJ(`${s.base}/api/bot/dash/unlink`, {}, auth(k2))).status, 200);
    assert.strictEqual((await beat(s, k2)).status, 401);
  } finally { s.close(); }
});

test('someone else cannot touch another account: bots and sessions are checked against the signed-in account', async () => {
  const s = await boot();
  try {
    const a = await collect(s), A = await signIn(s, a);
    const b = await collect(s, { registered: true, me: { id: '27821234567:1@s.whatsapp.net' } }), B = await signIn(s, b);
    const botOfA = (await me(s, A.cookie)).bots[0].id;
    assert.strictEqual((await postJ(`${s.base}/api/dash/unlink`, { botId: botOfA }, { ...CSRF, Cookie: B.cookie })).status, 404);
    assert.strictEqual((await me(s, A.cookie)).bots.length, 1);
  } finally { s.close(); }
});

test('sessions: sign out, sign out everywhere, and a forged cookie', async () => {
  const s = await boot();
  try {
    const key = await collect(s);
    const one = await signIn(s, key), two = await signIn(s, key);
    assert.strictEqual((await me(s, one.cookie)).sessions.length, 2);
    assert.strictEqual((await me(s, one.cookie)).sessions.filter((x) => x.current).length, 1);
    assert.strictEqual((await me(s, one.cookie.slice(0, -2) + 'aa')).signedIn, false, 'wrong secret');
    assert.strictEqual((await postJ(`${s.base}/api/dash/logout`, {}, { ...CSRF, Cookie: one.cookie })).status, 200);
    assert.strictEqual((await me(s, one.cookie)).signedIn, false);
    assert.strictEqual((await me(s, two.cookie)).signedIn, true);
    assert.strictEqual((await postJ(`${s.base}/api/dash/logout-all`, {}, { ...CSRF, Cookie: two.cookie })).status, 200);
    assert.strictEqual((await me(s, two.cookie)).signedIn, false);
    assert.strictEqual((await postJ(`${s.base}/api/dash/logout`, {}, CSRF)).status, 401, 'not signed in');
  } finally { s.close(); }
});

test('delete account: the account, its sessions and its bot links all go; the bot is told', async () => {
  const s = await boot();
  try {
    const key = await collect(s), { cookie } = await signIn(s, key);
    assert.strictEqual((await postJ(`${s.base}/api/dash/delete-account`, {}, { ...CSRF, Cookie: cookie })).status, 400, 'needs confirm');
    assert.strictEqual((await postJ(`${s.base}/api/dash/delete-account`, { confirm: 'delete' }, { ...CSRF, Cookie: cookie })).status, 200);
    assert.deepStrictEqual(s.app.dash.stats(), { open: true, accounts: 0, bots: 0, sessions: 0 });
    assert.strictEqual((await beat(s, key)).status, 401);
    assert.deepStrictEqual(fs.readdirSync(path.join(s.dataDir, 'dash')), []);
  } finally { s.close(); }
});

test('accounts survive a restart; a session cookie still works afterwards', async () => {
  const s = await boot();
  const key = await collect(s), { cookie } = await signIn(s, key);
  await beat(s, key);
  s.close();
  const t = await boot({ DASHBOARD: 'on' }, s.dataDir);
  try {
    const v = await me(t, cookie);
    assert.strictEqual(v.signedIn, true);
    assert.strictEqual(v.bots.length, 1);
    assert.strictEqual((await postJ(`${t.base}/api/bot/dash/link`, {}, auth(key))).status, 200, 'the bot key still works');
  } finally { t.close(); }
});

test('privacy: nothing on disk holds the full number, a key, a cookie secret or a link token', async () => {
  const s = await boot();
  try {
    const key = await collect(s), { token, cookie } = await signIn(s, key);
    await beat(s, key);
    const dir = path.join(s.dataDir, 'dash');
    const all = fs.readdirSync(dir).map((f) => fs.readFileSync(path.join(dir, f), 'utf8')).join('\n');
    assert.ok(all.length > 50);
    for (const secret of [DIGITS, key.split('.')[1], cookie.split('=')[1].split('.')[1], token]) assert.ok(!all.includes(secret), 'must not be stored: ' + secret.slice(0, 6));
    const log = JSON.stringify(s.app.events.all());
    assert.ok(!log.includes(DIGITS) && !log.includes(token) && !log.includes(key.split('.')[1]), 'the activity log is clean too');
    assert.ok(s.app.events.all().some((e) => e.type === 'dash.account.created'));
  } finally { s.close(); }
});

test('Open dashboard after pairing: works once the bot reported online, not before, and only for that pairing', async () => {
  const s = await boot();
  try {
    const { job } = await (await postJ(`${s.base}/api/pair`, { number: '+234 801 234 5678' })).json();
    const done = await (async () => { for (let i = 0; i < 100; i++) { const j = await (await fetch(`${s.base}/api/job/${job}`)).json(); if (j.state === 'linked' && j.sessionId) return j; await new Promise((r) => setTimeout(r, 20)); } throw new Error('timeout'); })();
    const res = await fetch(`${s.base}/api/session/${done.sessionId}`);
    assert.strictEqual(res.status, 200);
    const online = res.headers.get('x-tfx-online-token');
    assert.strictEqual((await postJ(`${s.base}/api/dash/job-login`, { jobId: job }, CSRF)).status, 400, 'the bot has not reported yet');
    assert.strictEqual((await postJ(`${s.base}/api/bot/online`, { token: online, jid: DIGITS + ':5@s.whatsapp.net' })).status, 200);
    const r = await postJ(`${s.base}/api/dash/job-login`, { jobId: job }, CSRF);
    assert.strictEqual(r.status, 200);
    assert.ok(/tfx_acct=/.test(r.headers.get('set-cookie')));
    assert.strictEqual((await postJ(`${s.base}/api/dash/job-login`, { jobId: 'f'.repeat(32) }, CSRF)).status, 400, 'another job id');
  } finally { s.close(); }
});

test('the page: served at /dashboard, listed in the menu, no inline script or style, text only', async () => {
  const s = await boot();
  try {
    const r = await fetch(`${s.base}/dashboard`);
    assert.strictEqual(r.status, 200);
    const html = await r.text();
    assert.ok(html.includes('/dashboard.js') && html.includes('/dashboard.css'));
    assert.ok(!/<script(?![^>]*\bsrc=)[^>]*>[^<]/i.test(html) && !/\sstyle=/i.test(html), 'no inline script or style');
    assert.ok(/href="\/dashboard"/.test(html), 'in the menu');
    assert.ok(/default-src 'self'/.test(r.headers.get('content-security-policy')));
    const js = fs.readFileSync(path.join(PUB, 'dashboard.js'), 'utf8');
    assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|localStorage/.test(js), 'the page only writes text');
    assert.ok(/Array\.isArray\(c\)/.test(js), 'el() accepts a list of children (the Account tab passes lists)');
    assert.ok(/history\.replaceState/.test(js), 'the token is removed from the address bar');
    assert.ok(!/\bstyle\b/.test(js), 'no inline style (the site blocks it)');
    assert.strictEqual((await fetch(`${s.base}/dashboard.js`)).status, 200);
  } finally { s.close(); }
});

test('v3.49.0 look: own shell (phone bar, side menu, theme switch), no footer, shared scripts only, all pieces served', async () => {
  const s = await boot();
  try {
    const html = await (await fetch(`${s.base}/dashboard`)).text();
    assert.ok(/id="ds-bar"/.test(html) && /id="ds-menu"/.test(html), 'the phone bar and the desktop side menu');
    assert.ok(/id="ds-theme"/.test(html) && html.includes('/tf2-theme.js'), 'the shared theme switch');
    assert.ok(!/<footer|class="foot|class="tabbar|tfx:foot/.test(html), 'no footer on this page');
    assert.ok(!html.includes('/tf2.css'), 'the dashboard has its own stylesheet');
    for (const f of ['dashboard-ui.js', 'dashboard.css', 'dashboard.js', 'tf2-icons.js']) assert.strictEqual((await fetch(`${s.base}/${f}`)).status, 200, f);
    const css = fs.readFileSync(path.join(PUB, 'dashboard.css'), 'utf8');
    assert.ok(/data-theme="light"/.test(css) && /@media \(min-width: 900px\)/.test(css) && /prefers-reduced-motion: no-preference/.test(css), 'light theme, desktop layout, motion only when allowed');
    assert.ok(!/#(?:d4af37|c9a227|e6c200)\b/i.test(css), 'no gold');
    assert.ok(/svg\[data-i\]:not\(\[data-ic\]\)/.test(css) && /@keyframes dsWrench/.test(css), 'every icon the site animator does not know has its own move');
    const dj = fs.readFileSync(path.join(PUB, 'dashboard.js'), 'utf8');
    assert.ok(/function sameShape/.test(dj) && /function copyText/.test(dj), 'a refresh that changed nothing must not redraw the page (no blinking, scroll and typing stay)');
    assert.ok(!/scroll-snap-type[^;]*mandatory/.test(css) && !/#dash > \* \{ animation/.test(css), 'no forced snapping, no replaying entry animation');
    const ui = fs.readFileSync(path.join(PUB, 'dashboard-ui.js'), 'utf8');
    assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|\bstyle\b/.test(ui), 'the shared pieces only build nodes');
  } finally { s.close(); }
});
