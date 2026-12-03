// v3.41.0: the dashboard group pages (dashgroups.js, public/dashboard-groups.js).
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createApp } = require('../server');
const { cleanManifest, cleanValue } = require('../dashgroups');

const CREDS = { registered: true, me: { id: '2348012345678:5@s.whatsapp.net' }, noiseKey: { private: 'x' } };
const OTHER = { registered: true, me: { id: '27821234567:1@s.whatsapp.net' } };
const CSRF = { 'X-Requested-With': 'tfx' };
const fakeEngine = () => ({ start() { return { cancel() {} }; } });
async function boot(env = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'grp-test-'));
  const app = createApp({ engine: fakeEngine(), dataDir, env: { DASHBOARD: 'on', PAIR_LIMIT: '50', SITE_SECRET: 'test-secret', PUBLIC_URL: 'https://tfx.test', DASH_HOLD_MS: '100', ...env } });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  return { app, dataDir, base: `http://127.0.0.1:${app.server.address().port}`, close: () => app.close() };
}
const postJ = (url, body, headers = {}) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body || {}) });
const auth = (k) => ({ Authorization: 'Bearer ' + k });
async function newBot(s, creds = CREDS) { const id = s.app.store.put(creds); return (await fetch(`${s.base}/api/session/${id}`)).headers.get('x-tfx-bot-key'); }
const STATUS = (v = '2.2.2') => ({ v, up: 100, plat: 'linux', mode: 'private', mem: 80, node: 'v22.1.0', remote: true, cfg: { mode: 'private', prefix: '.', lang: 'en', autoupdate: true, anticall: 'off', linkpreview: true } });
const poll = async (s, key, body) => (await postJ(`${s.base}/api/bot/poll`, body || STATUS(), auth(key))).json();
async function login(s, key) {
  const l = await (await postJ(`${s.base}/api/bot/dash/link`, {}, auth(key))).json();
  const r = await postJ(`${s.base}/api/dash/redeem`, { token: /#in=(.+)$/.exec(l.url)[1] }, CSRF);
  return r.headers.get('set-cookie').split(';')[0];
}
const get = async (s, cookie, p) => { const r = await fetch(s.base + p, { headers: { Cookie: cookie } }); return { status: r.status, json: await r.json() }; };
const post = (s, cookie, p, body) => postJ(s.base + p, body, { ...CSRF, Cookie: cookie });
async function setup(env, version) {
  const s = await boot(env), key = await newBot(s), cookie = await login(s, key);
  await poll(s, key, STATUS(version));
  const botId = (await get(s, cookie, '/api/dash/me')).json.bots[0].id;
  return { s, key, cookie, botId };
}

const MANIFEST = { v: 1, modules: [
  { id: 'overview', title: 'Overview', about: 'At a glance', fields: [] },
  { id: 'filters', title: 'Filters', about: 'x', fields: [
    { key: 'antilinkMode', type: 'select', label: 'Links', options: ['off', 'delete', 'warn', 'kick'] },
    { key: 'welcome', type: 'toggle', label: 'Welcome' },
    { key: 'welcomeText', type: 'text', label: 'Text', max: 100, preview: 'welcome' },
    { key: 'antispamLimit', type: 'number', label: 'Limit', min: 2, max: 30, unit: 'messages' },
    { key: 'badWords', type: 'words', label: 'Words', max: 5, itemMin: 2, itemMax: 10 },
  ] },
] };
const LIST = [{ h: '0123456789abcdef', name: 'Family', size: 4 }, { h: 'fedcba9876543210', name: 'Work', size: 9 }];
const VALUES = { antilinkMode: 'off', welcome: false, welcomeText: '', antispamLimit: 6, badWords: [] };

// a fake bot: takes the commands the site hands out (checking the signature) and answers like the real one
async function botRound(s, key, answer, version) {
  const j = await poll(s, key, STATUS(version));
  const pub = crypto.createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(j.pub, 'base64')]), format: 'der', type: 'spki' });
  const seen = [];
  for (const c of j.cmds) {
    assert.ok(crypto.verify(null, Buffer.from(c.p), pub, Buffer.from(c.s, 'base64')), 'signed');
    const p = JSON.parse(c.p); seen.push(p);
    const out = answer(p);
    await postJ(`${s.base}/api/bot/result`, { id: p.i, ...out }, auth(key));
  }
  return seen;
}
const standard = (state) => (p) => {
  if (p.t === 'groups') return { ok: true, data: { on: true, manifest: MANIFEST, list: LIST, at: 1 } };
  if (p.t === 'group.get') return { ok: true, data: { h: p.a.h, name: 'Family', size: 4, botAdmin: true, values: state.values } };
  if (p.t === 'group.set') { Object.assign(state.values, p.a.set); return { ok: true, data: { h: p.a.h, applied: Object.keys(p.a.set), values: state.values } }; }
  return { ok: false, error: 'unknown' };
};
const H = LIST[0].h;

test('the page asks, the bot answers: groups appear with the manifest, only handles and names', async () => {
  const { s, key, cookie, botId } = await setup();
  try {
    assert.strictEqual((await post(s, cookie, '/api/dash/groups', { botId })).status, 200);
    const seen = await botRound(s, key, standard({ values: { ...VALUES } }));
    assert.deepStrictEqual(seen.map((x) => x.t), ['groups']);
    const v = (await get(s, cookie, `/api/dash/groups/${botId}`)).json;
    assert.strictEqual(v.supported, true);
    assert.deepStrictEqual(v.list.map((g) => g.name), ['Family', 'Work']);
    assert.strictEqual(v.manifest.modules.length, 2);
    assert.ok(v.at > 0);
    assert.ok(!JSON.stringify(v).includes('@g.us'));
  } finally { s.close(); }
});

test('opening a group reads its values; saving sends a signed group.set the bot applies', async () => {
  const state = { values: { ...VALUES } };
  const { s, key, cookie, botId } = await setup();
  try {
    await post(s, cookie, '/api/dash/groups', { botId }); await botRound(s, key, standard(state));
    assert.strictEqual((await post(s, cookie, '/api/dash/group-get', { botId, h: H })).status, 200);
    await botRound(s, key, standard(state));
    let v = (await get(s, cookie, `/api/dash/groups/${botId}/${H}`)).json;
    assert.strictEqual(v.group.name, 'Family'); assert.strictEqual(v.group.botAdmin, true); assert.strictEqual(v.group.values.antilinkMode, 'off');
    const r = await post(s, cookie, '/api/dash/group-set', { botId, h: H, set: { antilinkMode: 'delete', badWords: ['Spam', 'spam'] } });
    assert.strictEqual(r.status, 200);
    v = (await get(s, cookie, `/api/dash/groups/${botId}/${H}`)).json;
    assert.strictEqual(v.set.st, 'sent');
    const seen = await botRound(s, key, standard(state));
    assert.strictEqual(seen[0].t, 'group.set'); assert.deepStrictEqual(seen[0].a.set, { antilinkMode: 'delete', badWords: ['spam'] }); assert.strictEqual(seen[0].a.h, H);
    v = (await get(s, cookie, `/api/dash/groups/${botId}/${H}`)).json;
    assert.strictEqual(v.set.st, 'done'); assert.strictEqual(v.group.values.antilinkMode, 'delete'); assert.deepStrictEqual(v.group.values.badWords, ['spam']);
    // a change made in WhatsApp shows on the page after the next read
    state.values.welcome = true;
    await new Promise((r) => setTimeout(r, 1600));   // the site does not ask for the same group more than once every 1.5 s
    await post(s, cookie, '/api/dash/group-get', { botId, h: H }); await botRound(s, key, standard(state));
    assert.strictEqual((await get(s, cookie, `/api/dash/groups/${botId}/${H}`)).json.group.values.welcome, true);
  } finally { s.close(); }
});

test('values the manifest does not allow are refused on the site; nothing is sent', async () => {
  const state = { values: { ...VALUES } };
  const { s, key, cookie, botId } = await setup();
  try {
    await post(s, cookie, '/api/dash/groups', { botId }); await botRound(s, key, standard(state));
    const bad = [{ antilinkMode: 'ban' }, { antispamLimit: 99 }, { antispamLimit: '5' }, { antispamLimit: 5.5 }, { welcome: 'yes' }, { welcomeText: 'x'.repeat(101) }, { badWords: ['a'] }, { badWords: ['abcdefghijk'] },
      { badWords: ['aa', 'bb', 'cc', 'dd', 'ee', 'ff'] }, { rank: true }, { constructor: 1 }, { __proto__: { x: 1 }, nothing: 1 }, {}];
    for (const set of bad) assert.strictEqual((await post(s, cookie, '/api/dash/group-set', { botId, h: H, set })).status, 400, JSON.stringify(set));
    assert.strictEqual((await post(s, cookie, '/api/dash/group-set', { botId, h: 'nothex', set: { welcome: true } })).status, 400);
    assert.strictEqual((await post(s, cookie, '/api/dash/group-set', { botId, h: H, set: [1] })).status, 400);
    assert.deepStrictEqual(await botRound(s, key, standard(state)), []);
  } finally { s.close(); }
});

test('a save is in the audit list with the group name and keys; reads are not', async () => {
  const state = { values: { ...VALUES } };
  const { s, key, cookie, botId } = await setup();
  try {
    await post(s, cookie, '/api/dash/groups', { botId }); await botRound(s, key, standard(state));
    await post(s, cookie, '/api/dash/group-get', { botId, h: H }); await botRound(s, key, standard(state));
    await post(s, cookie, '/api/dash/group-set', { botId, h: H, set: { welcome: true } }); await botRound(s, key, standard(state));
    const d = (await get(s, cookie, `/api/dash/bot/${botId}`)).json;
    assert.deepStrictEqual(d.audit.map((e) => e.type), ['group.set']);
    assert.ok(d.audit[0].note.includes('Family') && d.audit[0].note.includes('welcome'));
    assert.strictEqual(d.audit[0].st, 'done');
  } finally { s.close(); }
});

test('the bot refusing a change shows its reason and keeps the old values', async () => {
  const state = { values: { ...VALUES } };
  const { s, key, cookie, botId } = await setup();
  try {
    await post(s, cookie, '/api/dash/groups', { botId }); await botRound(s, key, standard(state));
    await post(s, cookie, '/api/dash/group-get', { botId, h: H }); await botRound(s, key, standard(state));
    await post(s, cookie, '/api/dash/group-set', { botId, h: H, set: { welcome: true } });
    await botRound(s, key, () => ({ ok: false, error: 'That group is not available.' }));
    const v = (await get(s, cookie, `/api/dash/groups/${botId}/${H}`)).json;
    assert.strictEqual(v.set.st, 'failed'); assert.ok(v.set.note.includes('not available')); assert.strictEqual(v.group.values.welcome, false);
  } finally { s.close(); }
});

test('an older bot, a paused bot, a bot that is off and a bot of another account are all refused', async () => {
  const old = await setup({}, '2.2.1');
  try {
    const r = await post(old.s, old.cookie, '/api/dash/groups', { botId: old.botId });
    assert.strictEqual(r.status, 409); assert.ok((await r.json()).error.includes('2.2.2'));
    assert.strictEqual((await get(old.s, old.cookie, `/api/dash/groups/${old.botId}`)).json.supported, false);
  } finally { old.s.close(); }
  const { s, key, cookie, botId } = await setup();
  try {
    await post(s, cookie, '/api/dash/pause', { botId, paused: true });
    assert.strictEqual((await post(s, cookie, '/api/dash/groups', { botId })).status, 409);
    assert.strictEqual((await post(s, cookie, '/api/dash/group-set', { botId, h: H, set: { welcome: true } })).status, 400);   // nothing was read yet
    await post(s, cookie, '/api/dash/pause', { botId, paused: false });
    const other = await newBot(s, OTHER), cookie2 = await login(s, other); await poll(s, other);
    assert.strictEqual((await get(s, cookie2, `/api/dash/groups/${botId}`)).status, 404);
    assert.strictEqual((await post(s, cookie2, '/api/dash/groups', { botId })).status, 404);
    assert.strictEqual((await get(s, '', `/api/dash/groups/${botId}`)).status, 401);
    assert.strictEqual((await postJ(`${s.base}/api/dash/groups`, { botId }, { Cookie: cookie })).status, 400);   // no CSRF header
  } finally { s.close(); }
});

test('DASHBOARD_CONTROL=off closes group changes too', async () => {
  const { s, cookie, botId } = await setup({ DASHBOARD_CONTROL: 'off' });
  try { assert.strictEqual((await post(s, cookie, '/api/dash/groups', { botId })).status, 403); } finally { s.close(); }
});

test('the manifest from a bot is rebuilt: odd types, keys and sizes are dropped', () => {
  assert.strictEqual(cleanManifest(null), null);
  assert.strictEqual(cleanManifest({ v: 2, modules: [] }), null);
  const m = cleanManifest({ v: 1, modules: [
    { id: 'Bad Id', title: 'x', fields: [] },
    { id: 'ok', title: '<img src=x onerror=1>' + 'x'.repeat(100), about: 'a', fields: [
      { key: 'good', type: 'toggle', label: 'Good', evil: '<script>' },
      { key: 'bad key', type: 'toggle', label: 'x' }, { key: 'html', type: 'html', label: 'x' }, { key: 'sel', type: 'select', label: 'x', options: ['only'] },
      { key: 'num', type: 'number', label: 'x', min: 5, max: 2 }, { key: 'big', type: 'text', label: 'x', max: 99999 }, { key: 'nolabel', type: 'toggle', label: '' },
    ] },
  ] });
  assert.strictEqual(m.modules.length, 1);
  assert.deepStrictEqual(m.modules[0].fields.map((f) => f.key), ['good']);
  assert.strictEqual(m.modules[0].fields[0].evil, undefined);
  assert.ok(m.modules[0].title.length <= 40);
  assert.ok(cleanValue({ type: 'words', max: 2, itemMin: 2, itemMax: 5 }, ['aa', 'bb']).length === 2);
  assert.strictEqual(cleanValue({ type: 'words', max: 2, itemMin: 2, itemMax: 5 }, ['aa', 'bb', 'cc']), undefined);
});

test('the bad handles and names from a bot are cleaned', async () => {
  const { s, key, cookie, botId } = await setup();
  try {
    await post(s, cookie, '/api/dash/groups', { botId });
    await botRound(s, key, () => ({ ok: true, data: { on: true, manifest: MANIFEST, list: [{ h: '120363@g.us', name: 'x', size: 1 }, { h: H, name: 'Fam\u0000ily\n' + 'z'.repeat(200), size: -5 }] } }));
    const v = (await get(s, cookie, `/api/dash/groups/${botId}`)).json;
    assert.strictEqual(v.list.length, 1); assert.ok(v.list[0].name.length <= 100 && !/[\u0000\n]/.test(v.list[0].name)); assert.strictEqual(v.list[0].size, 0);
  } finally { s.close(); }
});

test('the group page script is served, built from text only, and listed in the page', async () => {
  const s = await boot();
  try {
    const html = await (await fetch(s.base + '/dashboard')).text();
    assert.ok(html.includes('/dashboard-groups.js') && html.indexOf('/dashboard-groups.js') < html.indexOf('/dashboard.js'));
    const r = await fetch(s.base + '/dashboard-groups.js'); assert.strictEqual(r.status, 200);
    const js = await r.text();
    assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|\.style\./.test(js));
    assert.ok(!/style=/.test(js));
    assert.ok(js.includes('manifest'));
  } finally { s.close(); }
});

test('a bot in 200 groups with a big manifest can report them (answer well over 8 KB)', async () => {
  const { s, key, cookie, botId } = await setup();
  try {
    const list = Array.from({ length: 200 }, (_, i) => ({ h: crypto.createHash('sha256').update('g' + i).digest('hex').slice(0, 16), name: 'Group number ' + i + ' ' + 'x'.repeat(60), size: i }));
    await post(s, cookie, '/api/dash/groups', { botId });
    await botRound(s, key, () => ({ ok: true, data: { on: true, manifest: MANIFEST, list } }));
    const v = (await get(s, cookie, `/api/dash/groups/${botId}`)).json;
    assert.strictEqual(v.list.length, 200);
  } finally { s.close(); }
});

test('long rules text (2000 characters) can be saved when the manifest allows it', async () => {
  const man = JSON.parse(JSON.stringify(MANIFEST)); man.modules[1].fields.push({ key: 'rules', type: 'text', label: 'Rules', max: 2000 });
  const state = { values: { ...VALUES, rules: '' } };
  const { s, key, cookie, botId } = await setup();
  try {
    const ans = (p) => p.t === 'groups' ? { ok: true, data: { on: true, manifest: man, list: LIST } } : standard(state)(p);
    await post(s, cookie, '/api/dash/groups', { botId }); await botRound(s, key, ans);
    await post(s, cookie, '/api/dash/group-get', { botId, h: H }); await botRound(s, key, ans);
    assert.strictEqual((await post(s, cookie, '/api/dash/group-set', { botId, h: H, set: { rules: 'r'.repeat(2000) } })).status, 200);
    assert.strictEqual((await post(s, cookie, '/api/dash/group-set', { botId, h: H, set: { rules: 'r'.repeat(2001) } })).status, 400);
    const seen = await botRound(s, key, ans);
    assert.strictEqual(seen[0].a.set.rules.length, 2000);
  } finally { s.close(); }
});

// ---------- v3.43.0: the owner's own settings page ----------
const OMAN = { v: 1, modules: [
  { id: 'status', title: 'Status', about: 'x', fields: [
    { key: 'statusView', type: 'toggle', label: 'View statuses' },
    { key: 'statusLimit', type: 'number', label: 'Likes', min: 0, max: 5000, unit: 'likes' },
    { key: 'statusEmojis', type: 'words', label: 'Emojis', max: 30, itemMin: 1, itemMax: 16 },
  ] },
  { id: 'behaviour', title: 'Behaviour', about: 'y', fields: [{ key: 'cmdReact', type: 'select', label: 'Reactions', options: ['on', 'smart', 'clean', 'off'] }] },
] };
const ovals = () => ({ statusView: false, statusLimit: 200, statusEmojis: [], cmdReact: 'on' });
const oans = (state) => (p) => {
  if (p.t === 'owner.get') return { ok: true, data: { manifest: OMAN, values: state } };
  if (p.t === 'owner.set') { Object.assign(state, p.a.set); return { ok: true, data: { applied: Object.keys(p.a.set), values: state } }; }
  return { ok: false, error: 'unknown' };
};

test('owner settings: read, save through a signed owner.set, audit, and the page shape', async () => {
  const state = ovals();
  const { s, key, cookie, botId } = await setup({}, '2.2.4');
  try {
    assert.strictEqual((await post(s, cookie, '/api/dash/owner', { botId })).status, 200);
    assert.deepStrictEqual((await botRound(s, key, oans(state), '2.2.4')).map((x) => x.t), ['owner.get']);
    let v = (await get(s, cookie, `/api/dash/owner/${botId}`)).json;
    assert.strictEqual(v.supported, true); assert.strictEqual(v.group.name, 'Bot settings'); assert.strictEqual(v.group.values.statusLimit, 200); assert.strictEqual(v.manifest.modules.length, 2);
    assert.strictEqual((await post(s, cookie, '/api/dash/owner-set', { botId, set: { statusView: true, cmdReact: 'smart', statusEmojis: ['🔥'] } })).status, 200);
    const seen = await botRound(s, key, oans(state), '2.2.4');
    assert.strictEqual(seen[0].t, 'owner.set'); assert.deepStrictEqual(seen[0].a.set, { statusView: true, cmdReact: 'smart', statusEmojis: ['🔥'] });
    v = (await get(s, cookie, `/api/dash/owner/${botId}`)).json;
    assert.strictEqual(v.set.st, 'done'); assert.strictEqual(v.group.values.cmdReact, 'smart'); assert.strictEqual(v.group.values.statusView, true);
    const d = (await get(s, cookie, `/api/dash/bot/${botId}`)).json;
    assert.deepStrictEqual(d.audit.map((e) => e.type), ['owner.set']); assert.ok(d.audit[0].note.includes('bot settings'));
  } finally { s.close(); }
});

test('owner settings: bad values, other accounts, old bots and the paused state are refused', async () => {
  const state = ovals();
  const { s, key, cookie, botId } = await setup({}, '2.2.4');
  try {
    await post(s, cookie, '/api/dash/owner', { botId }); await botRound(s, key, oans(state), '2.2.4');
    for (const set of [{ cmdReact: 'loud' }, { statusLimit: 5001 }, { statusLimit: '5' }, { statusView: 'yes' }, { prefix: '!' }, { apikeys: 'x' }, { statusEmojis: ['x'.repeat(17)] }, {}]) assert.strictEqual((await post(s, cookie, '/api/dash/owner-set', { botId, set })).status, 400, JSON.stringify(set));
    assert.strictEqual((await post(s, cookie, '/api/dash/owner-set', { botId, set: [1] })).status, 400);
    assert.deepStrictEqual(await botRound(s, key, oans(state), '2.2.4'), []);
    const other = await newBot(s, OTHER), cookie2 = await login(s, other); await poll(s, other, STATUS('2.2.4'));
    assert.strictEqual((await get(s, cookie2, `/api/dash/owner/${botId}`)).status, 404);
    assert.strictEqual((await post(s, cookie2, '/api/dash/owner-set', { botId, set: { statusView: true } })).status, 404);
    assert.strictEqual((await get(s, '', `/api/dash/owner/${botId}`)).status, 401);
    await post(s, cookie, '/api/dash/pause', { botId, paused: true });
    assert.strictEqual((await post(s, cookie, '/api/dash/owner', { botId })).status, 409);
  } finally { s.close(); }
  const old = await setup({}, '2.2.3');
  try {
    const r = await post(old.s, old.cookie, '/api/dash/owner', { botId: old.botId });
    assert.strictEqual(r.status, 409); assert.ok((await r.json()).error.includes('2.2.4'));
    assert.strictEqual((await get(old.s, old.cookie, `/api/dash/owner/${old.botId}`)).json.supported, false);
  } finally { old.s.close(); }
});

test('the front end has the owner mode and the Bot settings card', () => {
  const g = fs.readFileSync(path.join(__dirname, '../public/dashboard-groups.js'), 'utf8'), d = fs.readFileSync(path.join(__dirname, '../public/dashboard.js'), 'utf8');
  assert.ok(g.includes('/api/dash/owner-set') && g.includes('owner: true') === false && g.includes('opts.owner'));
  assert.ok(d.includes("text: 'Bot settings'") && d.includes('owner: true'));
  assert.ok(!/innerHTML/.test(g + d));
});

// ---------- v3.44.0: the anonymous activity log ----------
test('the activity tab: the log comes with group.get, is cleaned, and has no member data', async () => {
  const man = JSON.parse(JSON.stringify(MANIFEST)); man.modules.push({ id: 'activity', title: 'Activity', about: 'x', fields: [], feed: true });
  const state = { values: { ...VALUES } };
  const { s, key, cookie, botId } = await setup();
  try {
    const log = { items: [{ t: 1700000000000, k: 'warn', r: 'sending a link' }, { t: 1, k: 'evil', r: 'x' }, { t: 'no', k: 'warn', r: 'y' }, { t: 1700000001000, k: 'remove', r: 'z'.repeat(200), member: '+2347012345678' }], week: { delete: 3, warn: 'x', remove: 1, failed: -1 } };
    const ans = (p) => p.t === 'groups' ? { ok: true, data: { on: true, manifest: man, list: LIST } } : p.t === 'group.get' ? { ok: true, data: { h: p.a.h, name: 'Family', size: 4, botAdmin: true, values: state.values, log } } : standard(state)(p);
    await post(s, cookie, '/api/dash/groups', { botId }); await botRound(s, key, ans);
    await post(s, cookie, '/api/dash/group-get', { botId, h: H }); await botRound(s, key, ans);
    const v = (await get(s, cookie, `/api/dash/groups/${botId}/${H}`)).json;
    assert.ok(v.manifest.modules.find((m) => m.id === 'activity' && m.feed === true));
    assert.deepStrictEqual(v.group.log.items.map((e) => e.k), ['warn', 'remove']);
    assert.ok(v.group.log.items[1].r.length <= 60);
    assert.deepStrictEqual(v.group.log.week, { delete: 3, warn: 0, remove: 1, failed: 0 });
    assert.ok(!JSON.stringify(v.group.log).includes('2347'));
    // a later save keeps the log that was read
    await post(s, cookie, '/api/dash/group-set', { botId, h: H, set: { welcome: true } }); await botRound(s, key, ans);
    assert.strictEqual((await get(s, cookie, `/api/dash/groups/${botId}/${H}`)).json.group.log.items.length, 2);
  } finally { s.close(); }
});

test('only the activity module can be a feed', () => {
  const m = cleanManifest({ v: 1, modules: [{ id: 'other', title: 'x', about: '', feed: true, fields: [{ key: 'a', type: 'toggle', label: 'A' }] }, { id: 'activity', title: 'Activity', about: '', feed: true, fields: [] }] });
  assert.strictEqual(m.modules[0].feed, undefined); assert.strictEqual(m.modules[1].feed, true);
});

// ---------- v3.45.0: owner tools (broadcast, keys, reset) ----------
const TKEYS = [{ n: 'gemini', saved: true, env: false, mask: 'AIza••••456' }, { n: 'groq', saved: false, env: false, mask: 'not set' }, { n: 'ocr', saved: false, env: true, mask: 'abcd••••xyz' }];
const tstate = () => ({ bc: null, keys: TKEYS.map((k) => ({ ...k })), reset: { active: false, undo: false } });
const SECRET = 'AIzaSyABCDEFGHIJKLMNOP123456';
const tans = (st) => (p) => {
  if (p.t === 'tools.get') return { ok: true, data: { ...st, at: 1 } };
  if (p.t === 'keys.reveal') return { ok: true, data: { name: p.a.name, value: SECRET } };
  if (p.t === 'bc.start') { st.bc = { total: 3, sent: 0, failed: 0, stopping: false }; return { ok: true, data: { total: 3 } }; }
  if (p.t === 'bc.stop') { st.bc = null; return { ok: true, data: {} }; }
  if (p.t === 'reset.start') { st.reset.active = true; return { ok: true, data: {} }; }
  return { ok: true, data: {} };
};
const tget = async (s, cookie, botId) => (await get(s, cookie, `/api/dash/tools/${botId}`)).json;
const tdo = (s, cookie, botId, body) => post(s, cookie, '/api/dash/tools-do', { botId, ...body });
async function tsetup(version = '2.2.6') { const x = await setup({}, version); const st = tstate(); await post(x.s, x.cookie, '/api/dash/tools', { botId: x.botId }); await botRound(x.s, x.key, tans(st), version); return { ...x, st }; }

test('owner tools: read, broadcast start and stop, and the page shape', async () => {
  const { s, key, cookie, botId, st } = await tsetup();
  try {
    let v = await tget(s, cookie, botId);
    assert.strictEqual(v.supported, true); assert.deepStrictEqual(v.keys.map((k) => k.n), ['gemini', 'groq', 'ocr']); assert.strictEqual(v.bc, null);
    assert.ok(!JSON.stringify(v).includes('ABCDEFGHIJKLMNOP'));
    assert.strictEqual((await tdo(s, cookie, botId, { action: 'bc-start', text: 'Maintenance tonight' })).status, 200);
    const seen = await botRound(s, key, tans(st), '2.2.6');
    assert.strictEqual(seen[0].t, 'bc.start'); assert.strictEqual(seen[0].a.text, 'Maintenance tonight');
    await post(s, cookie, '/api/dash/tools', { botId }); await botRound(s, key, tans(st), '2.2.6');
    v = await tget(s, cookie, botId); assert.strictEqual(v.bc.total, 3); assert.strictEqual(v.last.st, 'done');
    assert.strictEqual((await tdo(s, cookie, botId, { action: 'bc-start', text: 'second' })).status, 409);
    assert.strictEqual((await tdo(s, cookie, botId, { action: 'bc-stop' })).status, 200);
    assert.strictEqual((await botRound(s, key, tans(st), '2.2.6'))[0].t, 'bc.stop');
    const d = (await get(s, cookie, `/api/dash/bot/${botId}`)).json;
    assert.deepStrictEqual(d.audit.map((e) => e.type), ['bc.stop', 'bc.start']);
    assert.ok(d.audit[1].note.includes('broadcast') && !d.audit[1].note.includes('Maintenance'));
  } finally { s.close(); }
});

test('owner tools: a key is shown, saved and removed; the value is never stored or audited', async () => {
  const { s, key, cookie, botId, st } = await tsetup();
  try {
    assert.strictEqual((await tdo(s, cookie, botId, { action: 'key-reveal', name: 'gemini' })).status, 200);
    await botRound(s, key, tans(st), '2.2.6');
    let v = await tget(s, cookie, botId);
    assert.deepStrictEqual(v.reveal && { n: v.reveal.name, v: v.reveal.value }, { n: 'gemini', v: SECRET });
    const NEW = 'gsk_NEWKEYVALUE1234567890abcdef';
    assert.strictEqual((await tdo(s, cookie, botId, { action: 'key-set', name: 'groq', value: NEW })).status, 200);
    const seen = await botRound(s, key, tans(st), '2.2.6');
    assert.strictEqual(seen[0].t, 'keys.set'); assert.deepStrictEqual(seen[0].a, { name: 'groq', value: NEW });
    // nothing on the site keeps the new value any more
    const d = (await get(s, cookie, `/api/dash/bot/${botId}`)).json;
    assert.ok(!JSON.stringify(d).includes('NEWKEYVALUE'));
    assert.ok(d.audit.some((e) => e.note.includes('key saved: groq')));
    assert.ok(!fs.readdirSync(s.dataDir, { recursive: true }).some((f) => { try { return fs.readFileSync(path.join(s.dataDir, f), 'utf8').includes('NEWKEYVALUE'); } catch (err) { return false; } }), 'not on disk');
    assert.strictEqual((await tdo(s, cookie, botId, { action: 'key-remove', name: 'gemini' })).status, 200);
    await botRound(s, key, tans(st), '2.2.6');
    assert.strictEqual((await tget(s, cookie, botId)).reveal, null);
  } finally { s.close(); }
});

test('owner tools: a revealed key disappears from the site after 30 seconds', () => {
  const { createTools } = require('../dashtools');
  let t = 1000; const sent = [];
  const tl = createTools({ now: () => t, enqueue: () => ({}), pendingReads: () => 0, sendWrite: () => ({ status: 200, json: { id: 'x' } }), MIN_TOOLS: 1 });
  const rec = { id: 'abcdef0123456789' };
  tl.onResult(rec, { type: 'keys.reveal', id: 'x' }, { ok: true, data: { name: 'gemini', value: SECRET } });
  assert.strictEqual(tl.view(rec).reveal.value, SECRET);
  t += 29000; assert.ok(tl.view(rec).reveal);
  t += 2000; assert.strictEqual(tl.view(rec).reveal, null);
  tl.onResult(rec, { type: 'keys.reveal', id: 'y' }, { ok: true, data: { name: 'gemini', value: 'has a space' } });
  assert.strictEqual(tl.view(rec).reveal, null, 'a value that does not look like a key is not kept');
});

test('owner tools: reset starts and can be undone; bad actions and values are refused', async () => {
  const { s, key, cookie, botId, st } = await tsetup();
  try {
    assert.strictEqual((await tdo(s, cookie, botId, { action: 'reset-start' })).status, 200);
    assert.strictEqual((await botRound(s, key, tans(st), '2.2.6'))[0].t, 'reset.start');
    await post(s, cookie, '/api/dash/tools', { botId }); await botRound(s, key, tans(st), '2.2.6');
    assert.strictEqual((await tget(s, cookie, botId)).reset.active, true);
    assert.strictEqual((await tdo(s, cookie, botId, { action: 'reset-start' })).status, 409);
    assert.strictEqual((await tdo(s, cookie, botId, { action: 'reset-undo' })).status, 200);
    await botRound(s, key, tans(st), '2.2.6');
    for (const b of [{ action: 'nope' }, { action: 'bc-start', text: '   ' }, { action: 'bc-start', text: 'x'.repeat(1501) }, { action: 'bc-start', text: 5 }, { action: 'key-set', name: 'groq', value: 'short' }, { action: 'key-set', name: 'groq', value: 'has space inside the key' }, { action: 'key-set', name: 'nope', value: 'x'.repeat(20) }, { action: 'key-reveal', name: '../x' }, { action: 'key-remove', name: 'UPPER' }, {}]) {
      assert.strictEqual((await tdo(s, cookie, botId, b)).status, 400, JSON.stringify(b));
    }
    assert.deepStrictEqual(await botRound(s, key, tans(st), '2.2.6'), []);
  } finally { s.close(); }
});

test('owner tools: old bots, other accounts, a paused bot and a signed-out page are refused', async () => {
  const old = await setup({}, '2.2.5');
  try {
    const r = await post(old.s, old.cookie, '/api/dash/tools', { botId: old.botId });
    assert.strictEqual(r.status, 409); assert.ok((await r.json()).error.includes('2.2.6'));
    assert.strictEqual((await tdo(old.s, old.cookie, old.botId, { action: 'bc-stop' })).status, 409);
    assert.strictEqual((await tget(old.s, old.cookie, old.botId)).supported, false);
  } finally { old.s.close(); }
  const { s, cookie, botId } = await tsetup();
  try {
    const other = await newBot(s, OTHER), cookie2 = await login(s, other); await poll(s, other, STATUS('2.2.6'));
    assert.strictEqual((await get(s, cookie2, `/api/dash/tools/${botId}`)).status, 404);
    assert.strictEqual((await tdo(s, cookie2, botId, { action: 'bc-stop' })).status, 404);
    assert.strictEqual((await get(s, '', `/api/dash/tools/${botId}`)).status, 401);
    assert.strictEqual((await postJ(`${s.base}/api/dash/tools-do`, { botId, action: 'bc-stop' }, { Cookie: cookie })).status, 400);
    await post(s, cookie, '/api/dash/pause', { botId, paused: true });
    assert.strictEqual((await tdo(s, cookie, botId, { action: 'bc-stop' })).status, 409);
  } finally { s.close(); }
});

test('the owner tools script is served, text only, and listed in the page', async () => {
  const s = await boot();
  try {
    const html = await (await fetch(s.base + '/dashboard')).text();
    assert.ok(html.includes('/dashboard-tools.js') && html.indexOf('/dashboard-tools.js') < html.indexOf('/dashboard.js'));
    const js = await (await fetch(s.base + '/dashboard-tools.js')).text();
    assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|style=/.test(js));
    assert.ok(js.includes("type: 'password'"), 'a key is typed into a password field');
  } finally { s.close(); }
});

// ---------- v3.46.0: backup (download, restore preview and confirm) ----------
const zlib = require('zlib');
const BFILE = JSON.stringify({ __bot: { mode: 'public', auto: { apikeys: { gemini: SECRET } } } });
const bans = (st) => (p) => {
  if (p.t === 'tools.get') return { ok: true, data: { ...st, at: 1 } };
  if (p.t === 'backup.get') return { ok: true, data: { name: 'x.json', size: BFILE.length, b64: zlib.gzipSync(Buffer.from(BFILE)).toString('base64') } };
  if (p.t === 'backup.preview') { st.sawText = p.a.text; return { ok: true, data: { code: 'a1b2c3', items: [{ n: 'mode', c: 'changed' }, { n: 'key gemini', c: 'added' }, { n: '<b>x</b>', c: 'evil' }], more: 0, keys: 1, secs: 120 } }; }
  if (p.t === 'backup.apply') { st.applied = p.a.code; return { ok: true, data: {} }; }
  return { ok: true, data: {} };
};
test('backup: the file reaches the browser once, as a download, and is not kept', async () => {
  const { s, key, cookie, botId, st } = await tsetup('2.2.7');
  try {
    assert.strictEqual((await tget(s, cookie, botId)).backup, true);
    assert.strictEqual((await fetch(`${s.base}/api/dash/backup/${botId}`, { headers: { Cookie: cookie } })).status, 404, 'nothing yet');
    assert.strictEqual((await tdo(s, cookie, botId, { action: 'backup-get' })).status, 200);
    const seen = await botRound(s, key, bans(st), '2.2.7'); assert.strictEqual(seen[0].t, 'backup.get');
    let v = await tget(s, cookie, botId); assert.ok(v.file && !JSON.stringify(v).includes('H4sI'), 'the page only learns that a file waits');
    const r = await fetch(`${s.base}/api/dash/backup/${botId}`, { headers: { Cookie: cookie } });
    assert.strictEqual(r.status, 200); assert.ok(r.headers.get('content-disposition').includes('attachment')); assert.strictEqual(r.headers.get('cache-control'), 'no-store');
    assert.strictEqual(await r.text(), BFILE);
    assert.strictEqual((await fetch(`${s.base}/api/dash/backup/${botId}`, { headers: { Cookie: cookie } })).status, 404, 'only once');
    assert.strictEqual((await tget(s, cookie, botId)).file, null);
    assert.strictEqual((await fetch(`${s.base}/api/dash/backup/${botId}`)).status, 401);
    const d = (await get(s, cookie, `/api/dash/bot/${botId}`)).json;
    assert.ok(d.audit.some((e) => e.type === 'backup.get') && !JSON.stringify(d).includes('AIzaSy'));
  } finally { s.close(); }
});

test('backup: restore needs the preview, its code and the word RESTORE; the text is not kept', async () => {
  const { s, key, cookie, botId, st } = await tsetup('2.2.7');
  try {
    const text = JSON.stringify({ bot: { mode: 'public' }, auto: { apikeys: { gemini: SECRET } } });
    assert.strictEqual((await tdo(s, cookie, botId, { action: 'backup-apply', code: 'a1b2c3', confirm: 'RESTORE' })).status, 409, 'no preview yet');
    assert.strictEqual((await tdo(s, cookie, botId, { action: 'backup-preview', text: '' })).status, 400);
    assert.strictEqual((await tdo(s, cookie, botId, { action: 'backup-preview', text: 'x'.repeat(3501) })).status, 400);
    assert.strictEqual((await tdo(s, cookie, botId, { action: 'backup-preview', text })).status, 200);
    const seen = await botRound(s, key, bans(st), '2.2.7'); assert.strictEqual(seen[0].a.text, text);
    const d = (await get(s, cookie, `/api/dash/bot/${botId}`)).json;
    assert.ok(!JSON.stringify(d).includes('AIzaSy'), 'not in the audit list');
    const v = await tget(s, cookie, botId);
    assert.deepStrictEqual(v.preview.items, [{ n: 'mode', c: 'changed' }, { n: 'key gemini', c: 'added' }], 'odd entries dropped');
    assert.ok(!JSON.stringify(v).includes('AIzaSy'));
    assert.strictEqual((await tdo(s, cookie, botId, { action: 'backup-apply', code: 'a1b2c3', confirm: 'restore' })).status, 400);
    assert.strictEqual((await tdo(s, cookie, botId, { action: 'backup-apply', code: 'ffffff', confirm: 'RESTORE' })).status, 409);
    assert.strictEqual((await tdo(s, cookie, botId, { action: 'backup-apply', code: 'a1b2c3', confirm: 'RESTORE' })).status, 200);
    assert.strictEqual((await botRound(s, key, bans(st), '2.2.7'))[0].t, 'backup.apply'); assert.strictEqual(st.applied, 'a1b2c3');
    assert.strictEqual((await tget(s, cookie, botId)).preview, null);
    assert.ok(!fs.readdirSync(s.dataDir, { recursive: true }).some((f) => { try { return fs.readFileSync(path.join(s.dataDir, f), 'utf8').includes('AIzaSyABCDEF'); } catch (err) { return false; } }), 'not on disk');
  } finally { s.close(); }
});

test('backup: older bots, other accounts and the paused state are refused', async () => {
  const old = await tsetup('2.2.6');
  try {
    assert.strictEqual((await tget(old.s, old.cookie, old.botId)).backup, false);
    assert.strictEqual((await tdo(old.s, old.cookie, old.botId, { action: 'backup-get' })).status, 409);
  } finally { old.s.close(); }
  const { s, cookie, botId } = await tsetup('2.2.7');
  try {
    const key2 = await newBot(s, OTHER), cookie2 = await login(s, key2);
    assert.strictEqual((await fetch(`${s.base}/api/dash/backup/${botId}`, { headers: { Cookie: cookie2 } })).status, 404);
    assert.strictEqual((await tdo(s, cookie2, botId, { action: 'backup-get' })).status, 404);
    await post(s, cookie, '/api/dash/pause', { botId, paused: true });
    assert.strictEqual((await tdo(s, cookie, botId, { action: 'backup-get' })).status, 409);
  } finally { s.close(); }
});

test('backup: the file in the page script and the card exist', async () => {
  const s = await boot();
  try {
    const js = await (await fetch(s.base + '/dashboard-tools.js')).text();
    assert.ok(js.includes('backupCard') && js.includes('RESTORE') && !js.includes('innerHTML'));
  } finally { s.close(); }
});

// ---------- v3.47.0: plugins page ----------
const pans = (st) => (p) => {
  if (p.t === 'plugins.get') return { ok: true, data: { running: true, store: true, items: [{ id: 'plug-one', name: 'Hello', version: '1.0.0', on: true, reason: '', comes: null, store: true, running: true, about: 'Says hello', commands: ['hi'], allowed: ['chat.send'], groups: null }, { id: 'BAD ID', name: 'x' }] } };
  if (p.t === 'plugins.store') { st.q = p.a.q; return { ok: true, data: { list: [{ id: 'zzz-new', name: 'New', version: '2.0.0', about: 'About', by: 'Dev', have: false }] } }; }
  if (p.t === 'plugins.prepare') return { ok: true, data: { code: 'AB3Z', id: p.a.id, name: 'New', version: '2.0.0', by: 'Dev', about: 'About', update: false, commands: ['hi'], asks: [{ risk: 'low', text: 'Send messages' }, { risk: 'purple', text: 'x' }, { risk: 'high', text: 'Remove members' }] } };
  if (p.t === 'plugins.install') { st.installed = p.a.code; return { ok: true, data: { id: 'zzz-new' } }; }
  if (p.t === 'plugins.set') { st.set = p.a; return { ok: true, data: {} }; }
  return { ok: true, data: {} };
};
const pget = async (s, cookie, botId) => (await get(s, cookie, `/api/dash/plugins/${botId}`)).json;
const pdo = (s, cookie, botId, b) => post(s, cookie, '/api/dash/plugins-do', { botId, ...b });
test('plugins: the list and the store come from the bot and are cleaned', async () => {
  const { s, key, cookie, botId, st } = await tsetup('2.2.8');
  try {
    assert.strictEqual((await post(s, cookie, '/api/dash/plugins', { botId, action: 'list' })).status, 200);
    assert.strictEqual((await botRound(s, key, pans(st), '2.2.8'))[0].t, 'plugins.get');
    let v = await pget(s, cookie, botId);
    assert.strictEqual(v.supported, true); assert.deepStrictEqual(v.items.map((i) => i.id), ['plug-one'], 'a bad id is dropped');
    assert.strictEqual(v.items[0].allowed[0], 'chat.send');
    assert.strictEqual((await post(s, cookie, '/api/dash/plugins', { botId, action: 'store', q: 'new' })).status, 200);
    const seen = await botRound(s, key, pans(st), '2.2.8'); assert.deepStrictEqual([seen[0].t, seen[0].a.q], ['plugins.store', 'new']);
    v = await pget(s, cookie, botId); assert.strictEqual(v.list[0].id, 'zzz-new');
    const d = (await get(s, cookie, `/api/dash/bot/${botId}`)).json;
    assert.ok(!d.audit.some((e) => e.type === 'plugins.get' || e.type === 'plugins.store'), 'reads are not in the audit list');
  } finally { s.close(); }
});
test('plugins: install needs the check, its code and the plugin name typed again', async () => {
  const { s, key, cookie, botId, st } = await tsetup('2.2.8');
  try {
    assert.strictEqual((await pdo(s, cookie, botId, { action: 'install', id: 'zzz-new', code: 'AB3Z', confirm: 'zzz-new' })).status, 409, 'no check yet');
    assert.strictEqual((await pdo(s, cookie, botId, { action: 'prepare', id: 'Bad Id' })).status, 400);
    assert.strictEqual((await pdo(s, cookie, botId, { action: 'prepare', id: 'zzz-new' })).status, 200);
    assert.strictEqual((await botRound(s, key, pans(st), '2.2.8'))[0].t, 'plugins.prepare');
    const v = await pget(s, cookie, botId);
    assert.deepStrictEqual(v.prep.asks, [{ risk: 'low', text: 'Send messages' }, { risk: 'high', text: 'Remove members' }]);
    assert.strictEqual((await pdo(s, cookie, botId, { action: 'install', id: 'zzz-new', code: 'AB3Z', confirm: 'nope' })).status, 400);
    assert.strictEqual((await pdo(s, cookie, botId, { action: 'install', id: 'zzz-new', code: 'XXXX', confirm: 'zzz-new' })).status, 409);
    assert.strictEqual((await pdo(s, cookie, botId, { action: 'install', id: 'other-one', code: 'AB3Z', confirm: 'other-one' })).status, 409);
    assert.strictEqual((await pdo(s, cookie, botId, { action: 'install', id: 'zzz-new', code: 'ab3z', confirm: 'zzz-new' })).status, 200);
    assert.strictEqual((await botRound(s, key, pans(st), '2.2.8'))[0].a.code, 'AB3Z'); assert.strictEqual(st.installed, 'AB3Z');
    assert.strictEqual((await pget(s, cookie, botId)).prep, null);
    const d = (await get(s, cookie, `/api/dash/bot/${botId}`)).json;
    assert.ok(d.audit.some((e) => e.type === 'plugins.install') && d.audit.some((e) => e.type === 'plugins.prepare'));
  } finally { s.close(); }
});
test('plugins: turn on or off and remove; unknown actions, old bots and other accounts are refused', async () => {
  const { s, key, cookie, botId, st } = await tsetup('2.2.8');
  try {
    await post(s, cookie, '/api/dash/plugins', { botId, action: 'list' }); await botRound(s, key, pans(st), '2.2.8');
    assert.strictEqual((await pdo(s, cookie, botId, { action: 'remove', id: 'ghost-one' })).status, 400, 'not in the list');
    assert.strictEqual((await pdo(s, cookie, botId, { action: 'explode', id: 'plug-one' })).status, 400);
    assert.strictEqual((await pdo(s, cookie, botId, { action: 'disable', id: 'plug-one' })).status, 200);
    assert.deepStrictEqual((await botRound(s, key, pans(st), '2.2.8'))[0].a, { id: 'plug-one', action: 'disable' });
    const key2 = await newBot(s, OTHER), cookie2 = await login(s, key2);
    assert.strictEqual((await pdo(s, cookie2, botId, { action: 'disable', id: 'plug-one' })).status, 404);
    assert.strictEqual((await fetch(`${s.base}/api/dash/plugins/${botId}`, { headers: { Cookie: cookie2 } })).status, 404);
  } finally { s.close(); }
  const old = await tsetup('2.2.7');
  try {
    assert.strictEqual((await pget(old.s, old.cookie, old.botId)).supported, false);
    assert.strictEqual((await pdo(old.s, old.cookie, old.botId, { action: 'prepare', id: 'zzz-new' })).status, 409);
  } finally { old.s.close(); }
});
test('plugins: the page script exists', async () => {
  const s = await boot();
  try {
    const js = await (await fetch(s.base + '/dashboard-plugins.js')).text(), html = await (await fetch(s.base + '/dashboard')).text();
    assert.ok(js.includes('TFPlugins') && !js.includes('innerHTML')); assert.ok(html.includes('dashboard-plugins.js'));
  } finally { s.close(); }
});

// ---------- v3.48.0: group admins ----------
const GA_ID = 'a1b2c3d4', SAM_NUM = '2348011111111';
const AMAN = { v: 1, modules: [...MANIFEST.modules, { id: 'admins', title: 'Group admins', about: 'x', ownerOnly: true, fields: [{ key: 'adminStrict', type: 'toggle', label: 'Strict modes' }] }] };
const AVALUES = { antilinkMode: 'off', welcome: false, welcomeText: '', antispamLimit: 6, badWords: [], adminStrict: false };
const gaans = (st) => (p) => {
  if (p.t === 'groups') return { ok: true, data: { on: true, manifest: AMAN, list: [{ h: LIST[0].h, name: 'Family', size: 4, adm: st.adm ? [GA_ID] : [] }, { h: LIST[1].h, name: 'Work', size: 9, adm: [] }], at: 1 } };
  if (p.t === 'group.get') { st.gets.push(p.a); return { ok: true, data: { h: p.a.h, name: 'Family', size: 4, botAdmin: true, values: p.a.by ? { ...AVALUES, adminStrict: undefined } : AVALUES, noStrict: true } }; }
  if (p.t === 'group.set') { st.sets.push(p.a); return { ok: true, data: { applied: Object.keys(p.a.set) } }; }
  if (p.t === 'admins.add') { st.added = p.a; return { ok: true, data: { id: GA_ID } }; }
  if (p.t === 'admins.remove') { st.removed = p.a; return { ok: true, data: {} }; }
  if (p.t === 'signin.code') { st.code = p.a; return { ok: true, data: {} }; }
  return { ok: true, data: {} };
};
async function gasetup() {
  const x = await setup({}, '2.2.9'); const st = { adm: true, gets: [], sets: [] };
  const r = await post(x.s, x.cookie, '/api/dash/admins-do', { botId: x.botId, action: 'add', number: '+' + SAM_NUM, label: 'Sam' });
  assert.strictEqual(r.status, 200);
  await botRound(x.s, x.key, gaans(st), '2.2.9');
  await post(x.s, x.cookie, '/api/dash/groups', { botId: x.botId }); await botRound(x.s, x.key, gaans(st), '2.2.9');
  return { ...x, st };
}
async function gaLogin(x) {
  assert.strictEqual((await postJ(`${x.s.base}/api/dash/code-send`, { number: SAM_NUM }, CSRF)).status, 200);
  await botRound(x.s, x.key, gaans(x.st), '2.2.9');
  assert.ok(x.st.code && /^\d{6}$/.test(x.st.code.code) && x.st.code.to === SAM_NUM);
  const r = await postJ(`${x.s.base}/api/dash/code-verify`, { number: SAM_NUM, code: x.st.code.code }, CSRF);
  assert.strictEqual(r.status, 200); return r.headers.get('set-cookie').split(';')[0];
}
test('group admins: the owner invites by number, only a masked label is kept', async () => {
  const x = await gasetup();
  try {
    assert.deepStrictEqual(x.st.added, { label: 'Sam', number: SAM_NUM }, 'the bot gets the number');
    const v = (await get(x.s, x.cookie, `/api/dash/admins/${x.botId}`)).json;
    assert.deepStrictEqual(v.admins.map((a) => [a.id, a.label]), [[GA_ID, 'Sam']]);
    assert.ok(!JSON.stringify(v).includes(SAM_NUM.slice(2, 9)), 'no number on the page');
    const d = (await get(x.s, x.cookie, `/api/dash/bot/${x.botId}`)).json;
    assert.ok(d.audit.some((e) => e.type === 'admins.add') && !JSON.stringify(d).includes(SAM_NUM));
    assert.ok(!fs.readdirSync(x.s.dataDir, { recursive: true }).some((f) => { try { return fs.readFileSync(path.join(x.s.dataDir, f), 'utf8').includes(SAM_NUM); } catch (err) { return false; } }), 'the number is not on disk');
    assert.strictEqual((await post(x.s, x.cookie, '/api/dash/admins-do', { botId: x.botId, action: 'add', number: SAM_NUM, label: 'Again' })).status, 409);
    assert.strictEqual((await post(x.s, x.cookie, '/api/dash/admins-do', { botId: x.botId, action: 'add', number: '12', label: 'x' })).status, 400);
  } finally { x.s.close(); }
});
test('group admins: an invited number signs in with a code from the bot and sees only its groups', async () => {
  const x = await gasetup();
  try {
    assert.strictEqual((await postJ(`${x.s.base}/api/dash/code-send`, { number: '2348099999999' }, CSRF)).status, 200);
    assert.strictEqual((await botRound(x.s, x.key, gaans(x.st), '2.2.9')).length, 0, 'no code for a stranger');
    const ck = await gaLogin(x);
    const me = (await get(x.s, ck, '/api/dash/me')).json;
    assert.deepStrictEqual(me.bots, []); assert.deepStrictEqual(me.helping.map((h) => [h.id, h.as]), [[x.botId, 'Sam']]);
    const v = (await get(x.s, ck, `/api/dash/groups/${x.botId}`)).json;
    assert.strictEqual(v.admin, true); assert.deepStrictEqual(v.list.map((g) => g.name), ['Family']);
    assert.ok(!v.manifest.modules.some((m) => m.id === 'admins') && !JSON.stringify(v).includes('"adm"'));
    assert.strictEqual((await post(x.s, ck, '/api/dash/group-get', { botId: x.botId, h: LIST[1].h })).status, 403, 'not their group');
    assert.strictEqual((await post(x.s, ck, '/api/dash/group-get', { botId: x.botId, h: LIST[0].h })).status, 200);
    assert.deepStrictEqual((await botRound(x.s, x.key, gaans(x.st), '2.2.9'))[0].a, { h: LIST[0].h, by: GA_ID });
    const g = (await get(x.s, ck, `/api/dash/groups/${x.botId}/${LIST[0].h}`)).json.group;
    assert.strictEqual(g.noStrict, true); assert.ok(!('adminStrict' in g.values));
    // the owner still sees the owner-only value
    const ov = (await get(x.s, x.cookie, `/api/dash/groups/${x.botId}/${LIST[0].h}`)).json;
    assert.strictEqual(ov.admin, undefined); assert.ok(ov.manifest.modules.some((m) => m.id === 'admins'));
  } finally { x.s.close(); }
});
test('group admins: changes go to the bot with their id, are audited for the owner, and stay inside the group modules', async () => {
  const x = await gasetup();
  try {
    const ck = await gaLogin(x);
    await post(x.s, ck, '/api/dash/group-get', { botId: x.botId, h: LIST[0].h }); await botRound(x.s, x.key, gaans(x.st), '2.2.9');
    assert.strictEqual((await post(x.s, ck, '/api/dash/group-set', { botId: x.botId, h: LIST[0].h, set: { adminStrict: true } })).status, 400, 'owner-only value');
    assert.strictEqual((await post(x.s, ck, '/api/dash/group-set', { botId: x.botId, h: LIST[1].h, set: { welcome: true } })).status, 403, 'not their group');
    assert.strictEqual((await post(x.s, ck, '/api/dash/group-set', { botId: x.botId, h: LIST[0].h, set: { welcome: true } })).status, 200);
    await botRound(x.s, x.key, gaans(x.st), '2.2.9'); assert.deepStrictEqual(x.st.sets[0], { h: LIST[0].h, set: { welcome: true }, by: GA_ID });
    const d = (await get(x.s, x.cookie, `/api/dash/bot/${x.botId}`)).json;
    const e = d.audit.find((y) => y.type === 'group.set'); assert.ok(e && JSON.stringify(e).includes('Sam (group admin)'), 'the owner sees who did it');
    // an owner change carries no admin id
    await post(x.s, x.cookie, '/api/dash/group-set', { botId: x.botId, h: LIST[0].h, set: { adminStrict: true } }); await botRound(x.s, x.key, gaans(x.st), '2.2.9');
    assert.deepStrictEqual(x.st.sets[1], { h: LIST[0].h, set: { adminStrict: true } });
  } finally { x.s.close(); }
});
test('group admins: nothing else on the bot is reachable, and revoking works at once', async () => {
  const x = await gasetup();
  try {
    const ck = await gaLogin(x), b = x.botId;
    for (const p of [`/api/dash/bot/${b}`, `/api/dash/owner/${b}`, `/api/dash/tools/${b}`, `/api/dash/plugins/${b}`, `/api/dash/admins/${b}`, `/api/dash/backup/${b}`]) assert.strictEqual((await get(x.s, ck, p).catch(() => ({ status: 404 }))).status, 404, p);
    for (const [p, body] of [['/api/dash/owner', {}], ['/api/dash/owner-set', { set: { a: 1 } }], ['/api/dash/tools', {}], ['/api/dash/tools-do', { action: 'reset-start' }], ['/api/dash/plugins-do', { action: 'prepare', id: 'abc-def' }], ['/api/dash/admins-do', { action: 'add', number: '2348077777777', label: 'Me' }]])
      assert.strictEqual((await post(x.s, ck, p, { botId: b, ...body })).status, 404, p);
    assert.strictEqual((await get(x.s, ck, `/api/dash/groups/${b}`)).status, 200);
    const r = await post(x.s, x.cookie, '/api/dash/admins-do', { botId: b, action: 'remove', id: GA_ID }); assert.strictEqual(r.status, 200);
    assert.strictEqual((await get(x.s, ck, `/api/dash/groups/${b}`)).status, 404, 'access ends at once');
    assert.strictEqual((await post(x.s, ck, '/api/dash/group-set', { botId: b, h: LIST[0].h, set: { welcome: true } })).status, 404);
    await botRound(x.s, x.key, gaans(x.st), '2.2.9'); assert.deepStrictEqual(x.st.removed, { id: GA_ID });
    x.st.code = null; await postJ(`${x.s.base}/api/dash/code-send`, { number: SAM_NUM }, CSRF); await botRound(x.s, x.key, gaans(x.st), '2.2.9'); assert.strictEqual(x.st.code, null, 'no new code');
    assert.strictEqual((await post(x.s, x.cookie, '/api/dash/admins-do', { botId: b, action: 'remove', id: GA_ID })).status, 404);
  } finally { x.s.close(); }
});
test('group admins: an older bot cannot add them, and other accounts cannot manage them', async () => {
  const old = await setup({}, '2.2.8');
  try { assert.strictEqual((await post(old.s, old.cookie, '/api/dash/admins-do', { botId: old.botId, action: 'add', number: SAM_NUM, label: 'Sam' })).status, 409); } finally { old.s.close(); }
  const x = await gasetup();
  try {
    const key2 = await newBot(x.s, OTHER), c2 = await login(x.s, key2);
    assert.strictEqual((await post(x.s, c2, '/api/dash/admins-do', { botId: x.botId, action: 'remove', id: GA_ID })).status, 404);
    assert.strictEqual((await get(x.s, c2, `/api/dash/admins/${x.botId}`)).status, 404);
    assert.strictEqual((await get(x.s, c2, `/api/dash/groups/${x.botId}`)).status, 404);
  } finally { x.s.close(); }
});

