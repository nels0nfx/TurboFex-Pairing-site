// TurboFex pairing site. Visitors type their number, get a pairing code, enter it on their phone, and receive a short
// session ID. The ID is later given to the bot (SESSION_ID), which downloads the login from here.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { makeStore, normalizeId, DEFAULT_TTL_MS } = require('./store');
const qrImage = require('./qr');
const commandsnap = require('./commandsnap');
const { createEvents } = require('./events');
const { createAdmin } = require('./admin');
const { fromEnv: cloudFromEnv } = require('./cloud');
const { checkPlugin } = require('./plugin-check');
const { createRegistry } = require('./registry');
const { createDevCentre } = require('./devcentre');
const { createBotStats } = require('./botstats');
const { createFleet } = require('./botadmin');
const { createDash } = require('./dash');
const { createNextUi } = require('./nextui');
const { createNet, limitKey } = require('./netsec');
const { createLimiter } = require('./ratelimit');
const { createSecurity } = require('./security');

const PUBLIC = path.join(__dirname, 'public');
const VERSION = require('./package.json').version;
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp' };
const JOB_TTL = 10 * 60 * 1000; // a finished or failed job stays readable this long
const JOB_MAX = 4 * 60 * 1000; // a pairing attempt lasts at most 4 minutes

// The WhatsApp messages the person receives (see dmMessages for the order).
const LINKS = { whatsapp: 'https://whatsapp.com/channel/0029VbDpuKM8qIzkoQscOE2w', telegram: 'https://t.me/+7PwU2Vo9czE1NTRk' };
const dmText = () =>
  `✅ *TurboFex linked!*\n\nYour session ID is in the next message. Press and hold it, then tap *Copy*.\n\nAdd it to your bot as *SESSION_ID*, then start the bot.\nIt works once and expires in 5 minutes. Don't share it with anyone.`;
// crisp heading letters (bold sans-serif) that look sharp in WhatsApp
const bold = (s) => String(s).replace(/[A-Za-z]/g, (c) => String.fromCodePoint((c <= 'Z' ? 0x1d5d4 + c.charCodeAt(0) - 65 : 0x1d5ee + c.charCodeAt(0) - 97)));
const communityText = () =>
  `${bold('Join the TurboFex community')} 🚀\n\n📣 ${bold('WhatsApp Channel')}\n${LINKS.whatsapp}\n\n✈️ ${bold('Telegram')}\n${LINKS.telegram}`;
// Order: the community links first (one message, both links, the WhatsApp Channel's own link card), then the note, and the
// session ID LAST and alone (so it is the newest message and one long-press copies only it).
const dmMessages = (id) => [{ text: communityText(), previewOf: LINKS.whatsapp }, dmText(), id];

// Shared page pieces (icons, header, footer, phone tab bar) are written once in /partials and placed into any page that has the matching <!--tfx:...--> marker.
const PARTIALS = {};
// The bot's command numbers for the redesigned pages come from public/commands.json (made by tools/refresh-commands.js from the real bot source).
// If that file is missing or broken the page shows a dash instead of a wrong number.
function snapshotNumbers() {
  try {
    const j = commandsnap.current();
    return { commands: String(j.bot.all || j.bot.commands), categories: String(j.bot.categories), version: String(j.bot.version) };
  } catch (e) { return { commands: '-', categories: '-', version: '-' }; }
}
// The Bot page's category list is drawn here from public/commands.json (the real command list), so it can never drift from the bot.
// The three example commands per category are picked by hand, but a name is only shown if it is really in the list; otherwise the first commands are used.
const CAT_EXAMPLES = { group: ['welcome', 'warn', 'kick'], tools: ['calc', 'remind', 'timer'], lookup: ['weather', 'define', 'currency'], fun: ['joke', '8ball', 'truth'], games: ['hangman', 'connect4', 'bingo'], effect: ['bass', 'echo', 'nightcore'], media: ['sticker', 'pdf', 'removebg'], ai: ['ai', 'explain', 'summarize'], download: ['play', 'tiktok', 'ig'], general: ['menu', 'help', 'ping'], budget: ['budget', 'expense', 'income'], video: ['compress', 'gif', 'trim'], autoreply: ['filter', 'filters', 'stop'] };
const escHtml = (x) => String(x).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const shortText = (x) => { const t = String(x || '').split(/ \(|: |, /)[0].trim(); return t.length > 60 ? t.slice(0, 57).trimEnd() + '...' : t; };
// one colour family per group of command categories (same colours everywhere a category is shown)
const CAT_TONE = { group: 'vio', autoreply: 'vio', tools: 'sky', lookup: 'sky', general: 'sky', media: 'cyan', video: 'cyan', download: 'cyan', effect: 'cyan', fun: 'pink', games: 'pink', budget: 'pink', ai: 'fuc' };
function renderCats() {
  const j = commandsnap.current(); if (!j) return '<p class="note">The command list is not available right now.</p>';
  const max = Math.max(...j.categories.map((c) => c.count), 1);
  const plus = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>';
  return [...j.categories].sort((a, b) => b.count - a.count || a.title.localeCompare(b.title)).map((c) => {
    const by = new Map(c.commands.map((x) => [x.name, x]));
    const pick = (CAT_EXAMPLES[c.key] || []).filter((n) => by.has(n)).map((n) => by.get(n));
    for (const x of c.commands) { if (pick.length >= 6) break; if (!pick.includes(x)) pick.push(x); }
    const shown = pick.slice(0, 6), three = shown.slice(0, 3).map((x) => x.name).join(' \u00b7 ');
    const pct = Math.max(5, Math.min(100, Math.ceil((c.count / max) * 20) * 5));
    const more = c.count - shown.length;
    return '<details class="cat tone-' + (CAT_TONE[c.key] || 'vio') + '"' + (c.key === 'games' ? ' open' : '') + '><summary><b>' + escHtml(c.title) + '</b><span class="n">' + c.count + '</span><span class="ex">' + escHtml(three) + '</span><span class="bar"><i class="w' + pct + '"></i></span>' + plus + '</summary><ul>'
      + shown.map((x) => '<li><code>' + escHtml(x.name) + '</code><span>' + escHtml(shortText(x.description)) + '</span></li>').join('') + '</ul>'
      + (more > 0 ? '<p class="more">+ ' + more + ' more. Send .menu in WhatsApp.</p>' : '') + '</details>';
  }).join('');
}
function shellify(buf) {
  const html = buf.toString('utf8');
  if (!html.includes('<!--tfx:')) return buf;
  let nums = null;
  return Buffer.from(html.replace(/<!--tfx:(?:(sprite|head|foot|tabbar|head2|foot2)|n:(commands|categories|version)|(cats))-->/g, (m, k, n, c) => {
    if (c) return renderCats();
    if (n) { nums = nums || snapshotNumbers(); return nums[n].replace(/[^0-9A-Za-z.\-]/g, ''); }
    if (PARTIALS[k] === undefined) { try { PARTIALS[k] = fs.readFileSync(path.join(__dirname, 'partials', k + '.html'), 'utf8'); if (k === 'head2') PARTIALS[k] = PARTIALS[k].replace('<!--tfx:sprite-->', () => fs.readFileSync(path.join(__dirname, 'partials', 'sprite.html'), 'utf8')); } catch (e) { PARTIALS[k] = ''; } }
    return PARTIALS[k];
  }), 'utf8');
}

function createApp(opts = {}) {
  const env = opts.env || process.env;
  const dataDir = opts.dataDir || path.join(__dirname, 'data');
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });

  let secret = env.SITE_SECRET;
  if (!secret) {
    const f = path.join(dataDir, 'secret.key');
    // 'wx': when two copies start together only one writes the key, and both read the same one
    try { fs.writeFileSync(f, crypto.randomBytes(32).toString('hex'), { mode: 0o600, flag: 'wx' }); } catch (err) { if (err.code !== 'EEXIST') throw err; }
    secret = fs.readFileSync(f, 'utf8').trim();
    if (secret.length < 32) throw new Error('data/secret.key is damaged. Restore it, or delete it to make a new one (saved sessions and stamps then stop working).');
  } else if (String(secret).length < 16) console.warn('WARNING: SITE_SECRET is very short. Use at least 32 random characters.');
  const netsec = createNet(env);
  const limiter = opts.limiter || createLimiter({ env });
  const deployData = require('./public/deploy-data.js');
  const DOWNLOADS = opts.downloadsDir || path.join(__dirname, 'downloads');
  const picks = new Map();   // visitor:host:day -> time (so a host is counted once per visitor per day)
  const tokens = new Map();  // sha256(online token) -> { digits, jobId, at, reported }: lets a bot that collected a login say it is online
  const publicUrl = netsec.publicUrl;   // PUBLIC_URL pins it; see netsec.js
  const hostingMeta = () => { try { const m = JSON.parse(fs.readFileSync(path.join(DOWNLOADS, 'hosting.json'), 'utf8')); return m && m.sha256 && m.file && m.size ? m : null; } catch (err) { return null; } };
const store = makeStore({
    dir: path.join(dataDir, 'sessions'),
    secret,
    ttlMs: (Number(env.SESSION_TTL_SECONDS) > 0 ? Number(env.SESSION_TTL_SECONDS) * 1000 : DEFAULT_TTL_MS), // 5 minutes unless changed
    oneTime: true, // an ID can only be used once
  });
  try { store.sweep(); } catch (err) { /* clear anything that expired while the site was off */ }
  const engine = opts.engine || require('./engine');
  const pairLimit = Number(env.PAIR_LIMIT) || 10;   // a few "Try again" taps must still work
  const maxJobs = Number(env.MAX_JOBS) || 15;

  const jobs = new Map(); // id -> job
  const cloud = opts.cloud || cloudFromEnv(env);   // optional Supabase copy of the admin data (see cloud.js)
  const events = createEvents({ dir: path.join(dataDir, 'admin'), onRecord: (e) => cloud.pushEvent(e), onDaily: (d) => cloud.pushDaily && cloud.pushDaily(d) });
  if (cloud.enabled && !env.SITE_SECRET) console.warn('WARNING: SITE_SECRET is not set. Visitor and number fingerprints (and therefore blocks) are made with it; a secret that changes at every restart makes saved blocks stop matching. Set SITE_SECRET on the host.');
  const devcentre = opts.devcentre || createDevCentre({ env, dataDir, secret, cloud, fetchImpl: opts.fetchImpl });   // developer sign-in, plugin submissions and the owner's review
  const security = createSecurity({ env, dataDir, secret, cloud, netsec, limiter, fetchImpl: opts.securityFetch || globalThis.fetch, now: opts.securityNow || Date.now, ...(opts.securitySleep ? { sleep: opts.securitySleep } : {}) });   // blocking, detection, lockdown (see security.js)
  const admin = createAdmin({
    security,
    env, dataDir: path.join(dataDir, 'admin'), secret, store, events, version: VERSION, cloud, devcentre,
    jobs: () => [...jobs.values()], stopJob: (j, m) => stopJob(j, m), fleet: () => fleet,
    defaults: { pair: pairLimit, number: Number(env.NUMBER_LIMIT) || 5, maxJobs }, netsec, limiter,
  });
  const dash = opts.dash || createDash({ env, dataDir, secret, cloud, events, maskNum: admin.maskNum });   // user accounts and the dashboard (see dash.js)
  const fleet = createFleet({ dataDir, secret, cloud, dash });   // the owner's bot control (see botadmin.js)
  // with a signing key on this site the Plugins page reads the store straight from here (no GitHub, nothing to push)
  const registry = opts.registry || (devcentre.autoOn
    ? createRegistry({ env: { ...env, REGISTRY_URL: 'local:///', REGISTRY_PUBLIC_KEY: devcentre.signingPublicKey }, fetcher: async (url) => { const b = devcentre.registryFile(String(url).slice('local:///'.length)); if (!b) throw new Error('status 404'); return b; } })
    : createRegistry({ env }));   // the signed plugin list for the Plugins page
  const rids = new Map(); // "client:rid" -> { job, at }  (so a repeated request is answered with the same attempt)
  const nextUi = createNextUi({ dir: opts.nextDir || env.NEXT_UI_DIR || path.join(__dirname, 'web', 'dist'), env }); // the new interface under /next (does nothing until it is built)

  // allows `max` hits per `windowMs` for one visitor
  const botstats = opts.botstats || createBotStats({ dataDir, cloud });   // anonymous statistics from bots whose owner turned them on
  // IPv6 visitors are counted per /64. Returns true (or a promise of true) when over the limit: callers always await it.
  const limited = (kind, ip, max, windowMs) => limiter.hit(kind, limitKey(ip), max, windowMs);
  const cap = (map, max) => { for (const k of map.keys()) { if (map.size <= max) break; map.delete(k); } };   // oldest first: no list grows without end

  // page visits for the admin dashboard only: one line per visitor per 10 minutes (masked address + short fingerprint, same as the rest of the log)
  const visitSeen = new Map();
  function noteVisit(req, p) {
    try {
      if (/bot|crawl|spider|monitor|uptime|curl|wget|health/i.test(String(req.headers['user-agent'] || ''))) return;
      const client = admin.idOf('client', ipOf(req)), t = Date.now();
      if (t - (visitSeen.get(client) || 0) < 10 * 60 * 1000) return;
      visitSeen.set(client, t);
      if (visitSeen.size > 5000) for (const [k, v] of visitSeen) if (t - v > 10 * 60 * 1000) visitSeen.delete(k);
      events.record('site.visit', { client, ipm: admin.maskIp(ipOf(req)), page: p });
    } catch (err) { /* never break a page */ }
  }
  const ipOf = netsec.clientIp;

  const send = (res, status, body, type = 'application/json; charset=utf-8', csp = "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'") => {
    res.writeHead(status, {
      'Content-Type': type,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': /frame-ancestors 'self'/.test(csp) ? 'SAMEORIGIN' : 'DENY',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': csp + "; base-uri 'none'; form-action 'self'",
    });
    res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
  };

  const readBody = (req, max = 2048) => readBytes(req, max).then((b) => b.toString('utf8'));
  const readBytes = (req, max = 2048) =>
    new Promise((resolve, reject) => {
      let size = 0;
      const chunks = [];
      req.on('data', (c) => {
        size += c.length;
        if (size > max) {
          reject(new Error('too big'));
          req.destroy();
        } else chunks.push(c);
      });
      req.on('end', () => resolve(Buffer.concat(chunks)));
      req.on('error', reject);
    });

  const phone = require('./phone');
  const numberLimit = () => admin.limits().number;   // pairing attempts per phone number per 15 minutes (changeable in the dashboard)
  const hashSecret = crypto.randomBytes(8).toString('hex');

  function startJob(number, method, who = {}) {
    const id = crypto.randomBytes(16).toString('hex');
    const job = { id, number, method, dm: null, state: 'starting', code: null, qr: null, qrSvg: null, sessionId: null, error: null, createdAt: Date.now(), doneAt: 0, handle: null, client: who.client, ipm: who.ipm, numId: who.num, numberMasked: who.numm, country: who.country };
    const ev = (type, extra) => events.record(type, { client: who.client, ipm: who.ipm, num: who.num, numm: who.numm, country: who.country, method, ...extra });
    job.ev = ev;
    const done = () => {
      job.doneAt = Date.now();
      clearTimeout(job.timer);
    };
    job.handle = engine.start(number, {
      onCode: (code) => {
        if (job.state === 'starting') {
          job.state = 'code';
          job.code = code;
          ev('pair.code');
        }
      },
      onQr: (text) => {
        if (job.state === 'starting' || job.state === 'qr') {
          if (job.state !== 'qr') ev('pair.qr');
          job.state = 'qr';
          job.qr = text; // the picture is made when the page asks (see /api/job)
        }
      },
      onPairing: () => {
        if (job.state === 'code' || job.state === 'qr') {
          job.state = 'linking';
          job.qr = null;
          job.qrSvg = null;
        }
      },
      onLinked: (creds) => {
        const linkedDigits = String((creds && creds.me && creds.me.id) || '').split(/[:@]/)[0].replace(/\D/g, '');
        if (linkedDigits && fleet.numberBan(linkedDigits)) {   // a banned number gets no session ID (this is what catches the QR method)
          job.state = 'failed';
          job.error = 'This number is banned from TurboFex.';
          job.code = null;
          job.qr = null;
          ev('pair.blocked', { detail: 'banned bot' });
          done();
          return [];
        }
        try {
          job.idMadeAt = Date.now();
          job.sessionId = store.put(creds, job.idMadeAt);
          job.idExp = job.idMadeAt + store.ttlMs;
          job.state = 'linked';
          ev('pair.linked');
          job.code = null;
          job.qr = null;
        } catch (err) {
          job.state = 'failed';
          job.error = 'Linked, but the session could not be saved. Please try again.';
          done();
          throw err;
        }
        done();
        return dmMessages(job.sessionId); // the engine sends these to the person on WhatsApp
      },
      onDm: (sent) => {
        job.dm = !!sent;
      },
      onFail: (message) => {
        if (job.state === 'linked') return; // already delivered: a later close is not a failure
        job.state = 'failed';
        job.error = message;
        job.code = null;
        ev('pair.failed', { detail: String(message || '').slice(0, 120) });
        done();
      },
    }, { method, verify: String(env.VERIFY_WHATSAPP || '') === '1', customCode: String(env.CUSTOM_CODE || '') !== '0' });
    job.timer = setTimeout(() => {
      if (job.state === 'linked' || job.state === 'failed') return;
      ev('pair.failed', { detail: 'timed out' });
      stopJob(job, 'Time ran out. Start again.' + (job.method === 'code' ? ' Enter the code quickly.' : ''));
    }, JOB_MAX);
    jobs.set(id, job);
    return job;
  }

  const active = () => [...jobs.values()].filter((j) => !j.doneAt);

  // kind: why it ended when it did not link or fail ('replaced' by a new attempt, 'user' pressed cancel). Recorded so every attempt that starts is accounted for.
  function stopJob(job, message, kind) {
    const wasOpen = !job.doneAt && job.state !== 'linked' && job.state !== 'failed';
    try {
      job.handle.cancel();
    } catch (err) {
      // already stopped
    }
    clearTimeout(job.timer);
    job.state = 'failed';
    job.error = message;
    job.code = null;
    job.qr = null;
    job.doneAt = Date.now();
    if (kind && wasOpen && job.ev) job.ev('pair.cancelled', { detail: kind });
  }

  const foreignOrigin = (req) => {
    const o = req.headers.origin; if (!o) return false;
    let host; try { host = new URL(o).host; } catch (err) { return true; }
    const own = [req.headers.host, netsec.fromProxy(req) ? req.headers['x-forwarded-host'] : '', publicUrl(req).replace(/^https?:\/\//, '')];
    return !own.includes(host);
  };
  // a request body as an object. Anything that is not a JSON object is a bad request, never a crash.
  const readJson = async (req, max) => { const v = JSON.parse((await readBody(req, max)) || '{}'); if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('not an object'); return v; };

  async function handle(req, res) {
    const ip = ipOf(req);
    if (netsec.isHttps(req)) res.setHeader('Strict-Transport-Security', 'max-age=15552000');
    // the security gate runs first, on the address line exactly as it was sent (before ".." is tidied away)
    let p; try { p = new URL(req.url, 'http://x').pathname; } catch (err) { p = String(req.url).split('?')[0]; }
    if (await security.gate(req, res, { ip, path: p, isAdmin: admin.knownAdmin })) return;
    const url = new URL(req.url, 'http://x');
    // another website cannot make a visitor's browser start, cancel or report things here (bots and scripts send no Origin)
    if (req.method === 'POST' && (p === '/api/pair' || p.startsWith('/api/cancel/') || p === '/api/deploy/choose') && foreignOrigin(req)) return send(res, 403, { error: 'Blocked.' });
    if (await admin.handle(req, res, p, { ip, readBody })) return;   // the admin dashboard (answers 404 unless admin accounts are configured)

    if (req.method === 'GET' && p === '/health') return send(res, 200, { ok: true, version: VERSION, sessionMinutes: Math.round(store.ttlMs / 600) / 100 });

    // what every page asks once: is the site paused, and is there an announcement (set in the admin dashboard)
    if (req.method === 'GET' && p === '/api/status') return send(res, 200, admin.publicStatus());

    // README.md / CHANGELOG.md of a plugin version (only text that matches the signed index)
    if (req.method === 'GET' && p === '/api/plugin-doc') {
      if (await limited('plugindoc', ip, 60, 60 * 1000)) return send(res, 429, { error: 'Please wait a moment.' });
      if (devcentre.isPaused()) return send(res, 200, { paused: true });
      try {
        const u = new URL(req.url, 'http://x'); const text = await registry.doc(u.searchParams.get('id'), u.searchParams.get('v'), u.searchParams.get('f'));
        return text === null ? send(res, 404, { error: 'Not found.' }) : send(res, 200, { text });
      } catch (err) { return send(res, 503, { error: 'This could not be loaded right now.' }); }
    }

    // the logo of a plugin version (only a picture that matches the signed index)
    if (req.method === 'GET' && p === '/api/plugin-icon') {
      if (await limited('pluginicon', ip, 300, 60 * 1000)) { res.writeHead(429); return res.end(); }
      try {
        const u = new URL(req.url, 'http://x'); const png = await registry.icon(u.searchParams.get('id'), u.searchParams.get('v'));
        if (!png) { res.writeHead(404); return res.end(); }
        res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': png.length, 'Cache-Control': 'public, max-age=3600', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'" }); return res.end(png);
      } catch (err) { res.writeHead(503); return res.end(); }
    }

    // the Playground asks the same file check the Developer Centre uses (the sandbox itself runs in the visitor's browser)
    if (req.method === 'POST' && p === '/api/playground/check') {
      if (await limited('pgcheck', ip, 60, 60 * 1000)) return send(res, 429, { error: 'Please wait a moment.' });
      let b; try { b = JSON.parse(await readBody(req, 1.2 * 1024 * 1024)); } catch (err) { return send(res, 400, { error: 'Bad request.' }); }
      if (!b || typeof b.manifest !== 'string' || typeof b.code !== 'string' || b.manifest.length > 64 * 1024 || b.code.length > 1024 * 1024) return send(res, 400, { error: 'Bad request.' });
      const c = checkPlugin(b.manifest, b.code);
      return send(res, 200, c.ok ? { ok: true, manifest: c.manifest, risk: c.risk } : { ok: false, errors: c.errors.slice(0, 20) });
    }

    // a screenshot of a plugin version (only a picture that matches the signed index)
    if (req.method === 'GET' && p === '/api/plugin-shot') {
      if (await limited('pluginshot', ip, 120, 60 * 1000)) { res.writeHead(429); return res.end(); }
      try {
        const u = new URL(req.url, 'http://x'); const png = await registry.shot(u.searchParams.get('id'), u.searchParams.get('v'), u.searchParams.get('n'));
        if (!png) { res.writeHead(404); return res.end(); }
        res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': png.length, 'Cache-Control': 'public, max-age=3600', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'" }); return res.end(png);
      } catch (err) { res.writeHead(503); return res.end(); }
    }

    // the plugin list (read from the signed registry; see registry.js)
    if (req.method === 'GET' && p === '/api/plugins') {
      if (await limited('plugins', ip, 60, 60 * 1000)) return send(res, 429, { error: 'Please wait a moment.' });
      if (devcentre.isPaused()) return send(res, 200, { paused: true, total: 0, plugins: [] });
      try {
        const view = await registry.list();
        // add who sent each plugin and whether the owner verified them (kept on this site, not in the signed registry)
        const hid = devcentre.hidden();   // withdrawn by you: hidden at once, even before the withdrawal is signed
        const shown = view.plugins.filter((pl) => !hid.has(pl.id + '@' + pl.version));
        const { collections: viewCols, ...viewRest } = view; const shownIds = new Set(shown.map((x) => x.id));
        const cols = (viewCols || []).map((c) => ({ ...c, plugins: c.plugins.filter((x) => shownIds.has(x)) })).filter((c) => c.plugins.length >= 2);
        return send(res, 200, { ...viewRest, ...(cols.length ? { collections: cols } : {}), total: shown.length, plugins: shown.map((pl) => { const info = devcentre.publicInfo(pl.id, pl.version), rt = devcentre.ratingOf(pl.id); const bs = botstats.of(pl.id); return { ...pl, ...(info ? { dev: info } : {}), ...(rt ? { rating: rt } : {}), ...(bs ? { installs: bs.installs } : {}), ...(bs && bs.rc ? { botRating: { avg: bs.rs / bs.rc, count: bs.rc } } : {}), ...(devcentre.isFeatured(pl.id) ? { featured: true } : {}) }; }) });
      } catch (err) {
        return send(res, 503, { error: 'The plugin list cannot be loaded right now. Please try again in a moment.' });
      }
    }

    // the Developer Centre: GitHub sign-in, plugin submissions, and the phone command's download (see devcentre.js)
    if ((p === '/github/webhook' || p.startsWith('/auth/') || p.startsWith('/api/dev/') || p.startsWith('/api/registry/') || p.startsWith('/registry/') || p === '/api/plugin-reviews' || p === '/api/test-plugin') && await devcentre.handle(req, res, p, { ip, send, readBody, readBytes, limited, statsOf: botstats.of, listed: async (id) => { try { return (await registry.list()).plugins.some((x) => x.id === id); } catch (e) { return false; } } })) return;

    if (p.startsWith('/bot/') && await botstats.handle(req, res, p, { ip, send, readBody, limited })) return;   // bots report anonymous counts here

    // 1) start a pairing
    if (req.method === 'POST' && p === '/api/pair') {
      const who = { client: admin.idOf('client', ip), ipm: admin.maskIp(ip) };
      const maint = admin.maintenance();
      if (maint.on) { events.record('pair.maintenance', who); return send(res, 503, { error: maint.message, maintenance: true }); }
      if (admin.blocked({ client: who.client })) { events.record('pair.blocked', { ...who, detail: 'visitor' }); return send(res, 403, { error: 'Pairing is not available from this connection.' }); }
      let body;
      try {
        body = await readJson(req);
      } catch (err) {
        return send(res, 400, { error: 'Bad request.' });
      }
      // a request the page sent again (a retry after a slow network) carries the same "rid": it gets the same attempt back and is NOT counted again
      const rid = typeof body.rid === 'string' && /^[A-Za-z0-9_-]{8,48}$/.test(body.rid) ? who.client + ':' + body.rid : null;
      if (rid && rids.has(rid)) { const old = jobs.get(rids.get(rid).job); if (old) return send(res, 200, { job: old.id, repeated: true }); rids.delete(rid); }
      if (await limited('pair', ip, admin.limits().pair, 15 * 60 * 1000)) { events.record('pair.limited', { ...who, detail: 'visitor' }); return send(res, 429, { error: 'Too many tries. Please wait a few minutes.' }); }
      const method = body.method === 'qr' ? 'qr' : 'code';
      let number = '';
      if (method === 'code') {
        const v = phone.check(body.number, body.country, env);
        if (!v.ok) { events.record('pair.invalid', { ...who, detail: v.state }); return send(res, 400, { error: v.error, state: v.state }); }
        number = v.e164;
        who.num = admin.idOf('num', number); who.numm = admin.maskNum(number); who.country = v.iso;
        if (fleet.numberBan(number)) { events.record('pair.blocked', { ...who, method, detail: 'banned bot' }); return send(res, 403, { error: 'This number is banned from TurboFex.' }); }
        if (admin.blocked({ num: who.num })) { events.record('pair.blocked', { ...who, method, detail: 'number' }); return send(res, 403, { error: 'Pairing is not available for this number.' }); }
        // abuse guard: one number can only be tried so often (counted by a one-way hash, the number itself is never kept)
        if (await limited('num', phone.hashOf(number, hashSecret), numberLimit(), 15 * 60 * 1000)) { events.record('pair.limited', { ...who, method, detail: 'number' }); return send(res, 429, { error: 'Too many attempts for this number. Please wait a few minutes before trying again.' }); }
        // the same number asking again means the person started over: stop the old attempt instead of blocking them
        for (const j of active()) if (j.number === number) stopJob(j, 'Replaced by a new attempt.', 'replaced');
      }
      // with shared rate limits the checks above take a moment: the same retry may have been answered meanwhile
      if (rid && rids.has(rid) && jobs.has(rids.get(rid).job)) return send(res, 200, { job: rids.get(rid).job, repeated: true });
      if (active().length >= admin.limits().maxJobs) { events.record('pair.busy', { ...who, method }); return send(res, 503, { error: 'The site is busy. Try again in a minute.' }); }
      let job;
      try { job = startJob(number, method, who); } catch (err) { events.record('pair.failed', { ...who, method, detail: 'could not start' }); return send(res, 500, { error: 'Could not start. Please try again.' }); }
      events.record('pair.start', { ...who, method });   // only now: the attempt really exists
      if (rid) { rids.set(rid, { job: job.id, at: Date.now() }); cap(rids, 5000); }
      return send(res, 200, { job: job.id });
    }

    // 1b) "Try again" / "Start over": the page stops the attempt it no longer needs (the job id is random and only the page that started it knows it)
    if (req.method === 'POST' && p.startsWith('/api/cancel/')) {
      if (await limited('cancel', ip, 30, 15 * 60 * 1000)) return send(res, 429, { error: 'Too many tries.' });
      const job = jobs.get(p.slice('/api/cancel/'.length));
      if (job && !job.doneAt) stopJob(job, 'Replaced by a new attempt.', 'user');
      return send(res, 200, { ok: true });
    }

    // 2) the page asks how it is going
    if (req.method === 'GET' && p.startsWith('/api/job/')) {
      if (await limited('job', ip, 900, 60 * 1000)) return send(res, 429, { error: 'Too many requests.' });
      const job = jobs.get(p.slice('/api/job/'.length));
      if (!job) return send(res, 404, { error: 'Not found. Start again.' });
      let qr = null;
      if (job.state === 'qr' && job.qr) {
        if (!job.qrSvg || job.qrSvg.text !== job.qr) job.qrSvg = { text: job.qr, url: qrImage.toDataUrl(job.qr) };
        qr = job.qrSvg.url;
      }
      // a finished ID is only shown while it is still valid (the server decides, not the page)
      const idLeft = job.idExp ? Math.max(0, Math.ceil((job.idExp - Date.now()) / 1000)) : 0;
      const used = !!job.usedAt; // the bot has already logged in with this ID
      const idExpired = job.state === 'linked' && idLeft === 0 && !used;
      if (idExpired || used) job.sessionId = null;
      return send(res, 200, { state: job.state, method: job.method, dm: job.dm, qr, code: job.code, sessionId: job.sessionId, idSecondsLeft: idLeft, expired: idExpired, used, online: !!job.online, onlineAs: job.online ? job.online.as : null, error: job.error, secondsLeft: Math.max(0, Math.round((job.createdAt + JOB_MAX - Date.now()) / 1000)) });
    }

    // 2b) Deploy Centre (public): which host a visitor picked. A client-reported UI action (the server cannot verify a person's intent), counted once per
    //     visitor, host and day, and it carries no session ID. Never used as proof of anything.
    if (req.method === 'POST' && p === '/api/deploy/choose') {
      let b; try { b = await readJson(req); } catch (err) { return send(res, 400, { error: 'Bad request.' }); }
      if (typeof b.platform !== 'string' || !(Object.prototype.hasOwnProperty.call(deployData.byId, b.platform) || deployData.EXTRA_CHOICES.includes(b.platform))) return send(res, 400, { error: 'Not counted.' });
      if (await limited('choose', ip, 30, 60 * 1000)) return send(res, 429, { error: 'Too many requests.' });
      const key = admin.idOf('client', ip) + ':' + b.platform + ':' + new Date().toISOString().slice(0, 10);
      if (!picks.has(key)) { picks.set(key, Date.now()); cap(picks, 20000); events.record('deploy.platform', { client: admin.idOf('client', ip), ipm: admin.maskIp(ip), platform: b.platform }); }
      return send(res, 200, { ok: true });
    }
    // 2c) Is this session ID still alive? Answers only { valid, secondsLeft }. It never uses the ID up, never logs or records it, and is rate limited.
    if (req.method === 'POST' && p === '/api/deploy/check') {
      if (await limited('idcheck', ip, 10, 60 * 1000) || await limited('idcheck-h', ip, 60, 60 * 60 * 1000)) return send(res, 429, { error: 'Too many checks. Wait a minute.' });
      let b; try { b = await readJson(req); } catch (err) { return send(res, 400, { error: 'Bad request.' }); }
      const r = typeof b.id === 'string' ? store.peek(b.id) : null;
      return send(res, 200, r ? { valid: true, secondsLeft: r.secondsLeft } : { valid: false, secondsLeft: 0 });
    }
    // 2d) the hosting ZIP, served straight from this site (see downloads/ and tools/prepare-hosting-zip.js)
    // 2d') the one-file launcher (placeholder still in it). The page fills in the session ID in the visitor's browser, so the ID never reaches this server.
    if ((req.method === 'GET' || req.method === 'HEAD') && p === deployData.LAUNCHER_PATH) {
      let m, buf; try { m = JSON.parse(fs.readFileSync(path.join(DOWNLOADS, 'launcher.json'), 'utf8')); buf = fs.readFileSync(path.join(DOWNLOADS, 'launcher.js')); } catch (err) { buf = null; }
      if (!buf || !m || buf.length !== m.size || !buf.toString('utf8').includes(deployData.PLACEHOLDER)) return send(res, 404, { error: 'The launcher is not available right now.' });
      let text = buf.toString('utf8'), site = publicUrl(req);
      const hm = hostingMeta();
      if (site) text = text.split(deployData.SITE_PLACEHOLDER).join("'" + site + "'");
      if (hm && /^[a-f0-9]{64}$/.test(hm.sha256)) text = text.split(deployData.SHA_PLACEHOLDER).join("'" + hm.sha256 + "'");
      const out = Buffer.from(text, 'utf8');
      res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Content-Disposition': 'attachment; filename="index.js"', 'Content-Length': out.length, 'Cache-Control': 'no-store', 'Vary': 'Host, X-Forwarded-Host, X-Forwarded-Proto', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' });
      return res.end(req.method === 'HEAD' ? undefined : out);
    }
    if ((req.method === 'GET' || req.method === 'HEAD') && p === '/api/hosting') {
      const m = hostingMeta(); if (!m) return send(res, 404, { error: 'The hosting ZIP is not available.' });
      return send(res, 200, { version: m.version, file: m.file, size: m.size, sha256: m.sha256, url: deployData.ZIP_PATH });
    }
    if ((req.method === 'GET' || req.method === 'HEAD') && p === deployData.ZIP_PATH) {
      const m = hostingMeta(), zipFile = path.join(DOWNLOADS, 'TurboFex-hosting.zip');
      let st; try { st = fs.statSync(zipFile); } catch (err) { st = null; }
      if (!m || !st || st.size !== m.size) return send(res, 404, { error: 'The hosting ZIP is not available right now.' });
      const etag = '"' + m.sha256.slice(0, 32) + '"';
      const head = { 'Content-Type': 'application/zip', 'Content-Disposition': 'attachment; filename="' + m.file + '"', 'Content-Length': st.size, 'ETag': etag, 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' };
      if (req.headers['if-none-match'] === etag) { res.writeHead(304, { ETag: etag, 'Cache-Control': 'no-cache' }); return res.end(); }
      res.writeHead(200, head);
      if (req.method === 'HEAD') return res.end();
      const stream = fs.createReadStream(zipFile);
      let done = false;
      res.once('finish', () => { if (!done) { done = true; events.record('hosting.download', { client: admin.idOf('client', ip), ipm: admin.maskIp(ip), version: m.version }); } });   // counted only after the whole file was written
      stream.on('error', () => { done = true; res.destroy(); });
      return stream.pipe(res), undefined;
    }

    // 2e) A bot that collected its login says it is online. Counted only with the one-time token from ITS collection AND the same WhatsApp number that was
    //     paired. It is the bot's own report (TurboFex cannot see WhatsApp), and it is labelled that way.
    if (req.method === 'POST' && p === '/api/bot/online') {
      if (await limited('online', ip, 30, 60 * 1000)) return send(res, 429, { error: 'Too many requests.' });
      let b; try { b = await readJson(req); } catch (err) { return send(res, 400, { error: 'Bad request.' }); }
      const m = typeof b.jid === 'string' ? /^(\d{6,16})(?::\d+)?@s\.whatsapp\.net$/.exec(b.jid) : null;
      const t = typeof b.token === 'string' && /^[a-f0-9]{32}$/.test(b.token) ? tokens.get(crypto.createHash('sha256').update(b.token).digest('hex')) : null;
      if (!m || !t || !t.digits || m[1] !== t.digits) return send(res, 400, { ok: false });
      if (!t.reported) {   // first report for this collection only: reconnects do not count again
        t.reported = Date.now(); const as = admin.maskNum(t.digits), job = t.jobId ? jobs.get(t.jobId) : null;
        if (job) job.online = { at: t.reported, as };
        events.record('bot.online', { numm: as, ipm: admin.maskIp(ip) });
      }
      return send(res, 200, { ok: true });
    }

    // 3) the bot downloads its login with the session ID
    if (req.method === 'GET' && p.startsWith('/api/session/')) {
      const fwho = { client: admin.idOf('client', ip), ipm: admin.maskIp(ip) };
      if (await limited('fetch', ip, security.config().sessionPerMin, 60 * 1000)) { events.record('session.fetch', { ...fwho, ok: false, detail: 'rate_limited' }); return send(res, 429, { error: 'Too many tries.' }); }
      let id; try { id = decodeURIComponent(p.slice('/api/session/'.length)); } catch (err) { id = ''; }
      if (!normalizeId(id)) { events.record('session.fetch', { ...fwho, ok: false, detail: 'invalid_format' }); return send(res, 400, { error: 'That is not a session ID.' }); }
      const creds = store.take(id); // checks the expiry itself and marks the ID as used
      if (!creds) { events.record('session.fetch', { ...fwho, ok: false, detail: 'not_found_expired_or_used' }); return send(res, 404, { error: 'Session ID not found, expired, or already used.' }); }
      if (fleet.numberBan(String((creds.me && creds.me.id) || '').split(/[:@]/)[0].replace(/\D/g, ''))) { events.record('session.fetch', { ...fwho, ok: false, detail: 'banned' }); return send(res, 403, { error: 'This number is banned from TurboFex.' }); }
      // tell the page that waits for it: this ID has now been used by the bot
      const canon = normalizeId(id);
      const onlineToken = crypto.randomBytes(16).toString('hex'), digits = String((creds.me && creds.me.id) || '').split(/[:@]/)[0].replace(/\D/g, '');
      let jobOfId = null;
      for (const j of jobs.values()) if (j.sessionId && normalizeId(j.sessionId) === canon) { j.usedAt = Date.now(); j.sessionId = null; jobOfId = j.id; }
      tokens.set(crypto.createHash('sha256').update(onlineToken).digest('hex'), { digits, jobId: jobOfId, at: Date.now(), reported: 0 });
      cap(tokens, 20000);
      res.setHeader('X-TFX-Online-Token', onlineToken);   // the bot keeps it and uses it once, when WhatsApp really connects
      const botKey = digits ? dash.issue(digits) : null;   // the key that links this bot to the dashboard (null while the dashboard is closed)
      if (botKey) { res.setHeader('X-TFX-Bot-Key', botKey.header); if (jobOfId && jobs.get(jobOfId)) jobs.get(jobOfId).botId = botKey.id; }
      const stamp = digits ? fleet.issue(digits) : null;   // the bot keeps it (needed from bot v2.8.0)
      if (stamp) { res.setHeader('X-TFX-Stamp', stamp); res.setHeader('X-TFX-Stamp-Key', fleet.publicKey); }
      // a fetch counts as successful only once the login has been written out completely; if the connection broke first it is recorded as a failure
      let settled = false;
      res.once('finish', () => { if (!settled) { settled = true; events.record('session.fetch', { ...fwho, ok: true }); } });
      res.once('close', () => { if (!settled) { settled = true; events.record('session.fetch', { ...fwho, ok: false, detail: 'delivery_failed' }); } });
      return send(res, 200, creds);
    }

    if (p.startsWith('/api/fleet/') && await fleet.handle(req, res, p, { ip, send, readBody, limited })) return;   // stamps and bot check-ins

    // the user dashboard: bots report in here, owners sign in and manage their bots (see dash.js)
    if ((p.startsWith('/api/dash/') || p === '/api/bot/heartbeat' || p === '/api/bot/poll' || p === '/api/bot/result' || p.startsWith('/api/bot/dash/')) && await dash.handle(req, res, p, { ip, send, readBody, limited, publicUrl: () => publicUrl(req), secure: netsec.isHttps(req) || /^https:/.test(publicUrl(req)), jobBot: (jid) => { const j = jobs.get(jid); return j && j.botId && j.online ? j.botId : null; } })) return;

    if (nextUi.serve(req, res, p)) return;

    // static page
    if (req.method === 'GET') {
      // The redesigned site is the live site. The old pages stay in the project but are not served; OLD_SITE=on brings them back at their old addresses (the new pages then sit at /new/...), as a rollback.
      const oldSite = String(env.OLD_SITE || '') === 'on';
      const NEWPAGES = { home: 'new-home.html', install: 'new-install.html', deploy: 'new-deploy.html', dashboard: 'new-dashboard.html', pair: 'pair.html', about: 'new-about.html', terms: 'new-terms.html', privacy: 'new-privacy.html', rules: 'new-rules.html', support: 'new-support.html', plugins: 'new-plugins.html', developers: 'new-developers.html', playground: 'new-playground.html', docs: 'new-docs.html', 'plugin-guide': 'new-docs.html' };
      const OLDFILES = ['home.html', 'index.html', 'about.html', 'terms.html', 'privacy.html', 'plugins.html', 'developers.html', 'plugin-guide.html', 'rules.html', 'playground.html', 'community.html', 'support.html'];
      const PAGES = {};
      if (!oldSite) {
        for (const k of Object.keys(NEWPAGES)) if (k !== 'home') { PAGES['/' + k] = NEWPAGES[k]; PAGES['/' + k + '/'] = NEWPAGES[k]; }
        // old preview addresses still work for anyone who saved them: they go to the real address
        const m = /^\/new(?:\/([a-z-]+))?\/?$/.exec(p);
        if (m && (!m[1] || NEWPAGES[m[1]])) { res.writeHead(301, { Location: !m[1] || m[1] === 'home' ? '/' : '/' + m[1], 'Cache-Control': 'no-store' }); return res.end(); }
      } else {
        Object.assign(PAGES, { '/pair': 'pair.html', '/pair-classic': 'index.html', '/pair-classic/': 'index.html', '/about': 'about.html', '/terms': 'terms.html', '/privacy': 'privacy.html', '/plugins': 'plugins.html', '/developers': 'developers.html', '/plugin-guide': 'plugin-guide.html', '/rules': 'rules.html', '/playground': 'playground.html', '/community': 'community.html', '/support': 'support.html', '/new': 'new-home.html', '/new/': 'new-home.html' });
        for (const k of Object.keys(NEWPAGES)) if (k !== 'home' && k !== 'plugin-guide') { PAGES['/new/' + k] = NEWPAGES[k]; PAGES['/new/' + k + '/'] = NEWPAGES[k]; }
      }
      const name = p === '/' ? (oldSite ? 'home.html' : 'new-home.html') : PAGES[p] || p.slice(1);
      const hiddenFile = oldSite ? false : (OLDFILES.includes(name) || (/^new-/.test(name) && p !== '/' && name !== PAGES[p]));
      if (/^[a-z0-9._-]+$/i.test(name) && TYPES[path.extname(name)] && name !== 'admin.html' && !hiddenFile) {
        try {
          let body = fs.readFileSync(path.join(PUBLIC, name));
          if (path.extname(name) === '.html') body = shellify(body);
          if (path.extname(name) === '.html' && name !== 'smoketest.html') noteVisit(req, p);
          // the Playground page and its sandbox are the ONLY files allowed to start WebAssembly (the engine that runs plugin code); every other page keeps the strict rule
          const wasm = name === 'playground.html' || name === 'new-playground.html' || name === 'playground-sandbox.js';
          // the owner's automatic test run (smoketest.html) runs the same sandbox, inside a hidden frame of the admin page only (same origin)
          if (name === 'smoketest.html') return send(res, 200, body, TYPES[path.extname(name)], "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; img-src 'self' data:; frame-ancestors 'self'");
          return send(res, 200, body, TYPES[path.extname(name)], wasm ? "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; img-src 'self' data:; frame-ancestors 'none'" : undefined);
        } catch (err) {
          // fall through
        }
      }
    }
    return send(res, 404, { error: 'Not found.' });
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch(() => {
      if (!res.headersSent) send(res, 500, { error: 'Something went wrong.' });
    });
  });

  const sweeper = setInterval(() => {
    const now = Date.now();
    for (const [id, j] of jobs) if (j.doneAt && now - j.doneAt > JOB_TTL) jobs.delete(id);
    for (const [k, r] of rids) if (now - r.at > JOB_TTL) rids.delete(k);
    for (const [k, t] of picks) if (now - t > 26 * 3600 * 1000) picks.delete(k);
    for (const [k, t] of tokens) if (now - t.at > 7 * 24 * 3600 * 1000) tokens.delete(k);
    limiter.sweep();
    try {
      store.sweep();
    } catch (err) {
      // not important
    }
  }, 30 * 1000);
  sweeper.unref();
  // a client that sends its request very slowly is cut off (the bot's long wait is on the answer side and is not affected)
  server.headersTimeout = 20 * 1000;
  server.requestTimeout = 60 * 1000;

  return { server, security, store, jobs, events, admin, cloud, devcentre, dash, fleet, limiter, close: () => { clearInterval(sweeper); security.close(); limiter.close(); dash.close(); admin.close(); events.close(); cloud.close().catch(() => {}); for (const j of jobs.values()) { clearTimeout(j.timer); try { j.handle.cancel(); } catch (e) {} } server.close(); } };
}

module.exports = { createApp, dmText, dmMessages, bold };

if (require.main === module) {
  process.on('unhandledRejection', (e) => console.error('Unhandled:', e));
  process.on('uncaughtException', (e) => console.error('Crash prevented:', e));
  (async () => {
    const cloud = cloudFromEnv(process.env);
    const dataDir = path.join(__dirname, 'data');
    if (cloud.enabled) {   // bring the saved admin data back before the site reads its files; a slow or sleeping Supabase gets a few more tries
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      for (const pause of [0, 2000, 5000, 10000]) {
        if (pause) await wait(pause);
        const a = await cloud.restore(path.join(dataDir, 'admin'));
        const b = await cloud.restoreKv('dc:', path.join(dataDir, 'devcentre'));
        await cloud.restoreKv('fl:', path.join(dataDir, 'fleet'));   // bot control: bans, pauses and history
        await cloud.restoreKv('sc:', path.join(dataDir, 'security'));   // blocks, lockdown, settings and incidents
        await cloud.restoreKv('da:', path.join(dataDir, 'dash'));   // accounts, bot records and browser sessions of the dashboard
        if (a && !cloud.status().held) break;
      }
    }
    const app = createApp({ cloud, dataDir });
    commandsnap.start();   // the home page numbers follow the bot's latest release
    const port = Number(process.env.PORT) || 3000;
    app.server.listen(port, () => console.log(`TurboFex pairing site running on port ${port}` + (cloud.enabled ? ' (Supabase storage on)' : '')));
    // the host stops the site with SIGTERM on every restart or deploy: send the last changes to Supabase first, so nothing saved in the last seconds is lost
    let bye = false;
    const stop = (sig) => { if (bye) return; bye = true; console.log(sig + ': saving the last changes before stopping'); app.security.flush(true); Promise.race([cloud.close(), new Promise((r) => setTimeout(r, 6000))]).then(() => process.exit(0), () => process.exit(0)); };
    process.on('SIGTERM', () => stop('SIGTERM')); process.on('SIGINT', () => stop('SIGINT'));
  })();
}
