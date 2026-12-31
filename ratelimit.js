'use strict';
// Rate limits. By default they are counted in this process (right for one server, which is how the site runs). When REDIS_URL is set
// they are counted in Redis with one atomic script per hit, so several copies of the site share the same counters.
// If Redis cannot be reached the limits carry on in memory at HALF the size, so an outage never opens the door wider.
const crypto = require('crypto');
const net = require('net');
const tls = require('tls');

const MAX_KEYS = 50000, MAX_WINDOW = 60 * 60 * 1000;

function memoryStore(now, maxKeys = MAX_KEYS) {
  const map = new Map();   // key -> { list: [times], window }
  const live = (e, t) => e.list.filter((x) => t - x < e.window);
  function sweep() { const t = now(); for (const [k, e] of map) { e.list = live(e, t); if (!e.list.length) map.delete(k); } }
  function entry(key, window) {
    let e = map.get(key);
    if (e) map.delete(key);   // put back at the end: the ones not used for longest are dropped first
    else if (map.size >= maxKeys) { sweep(); for (const k of map.keys()) { if (map.size < maxKeys * 0.9) break; map.delete(k); } }
    e = e || { list: [], window };
    e.window = Math.min(window, MAX_WINDOW);
    map.set(key, e);
    e.list = live(e, now());
    return e;
  }
  return {
    hit(key, max, window) { const e = entry(key, window); if (e.list.length >= max) return true; e.list.push(now()); return false; },
    add(key, window) { const e = entry(key, window); e.list.push(now()); if (e.list.length > 1000) e.list.shift(); },
    count(key, window) { const e = map.get(key); return e ? e.list.filter((x) => now() - x < window).length : 0; },
    sweep, size: () => map.size,
  };
}

// a very small Redis client (only what is needed here, so no extra package)
function redisClient(url, { timeoutMs = 1000 } = {}) {
  const u = new URL(url);
  if (u.protocol !== 'redis:' && u.protocol !== 'rediss:') throw new Error('REDIS_URL must start with redis:// or rediss://');
  let sock = null, buf = Buffer.alloc(0), queue = [], closed = false, retryAt = 0;
  const encode = (args) => Buffer.from(`*${args.length}\r\n` + args.map((a) => `$${Buffer.byteLength(String(a))}\r\n${a}\r\n`).join(''));
  function parse(at) {
    const end = buf.indexOf('\r\n', at); if (end < 0) return null;
    const type = String.fromCharCode(buf[at]), line = buf.toString('utf8', at + 1, end), next = end + 2;
    if (type === '+') return { value: line, next };
    if (type === '-') return { value: new Error('redis: ' + line.slice(0, 80)), next };
    if (type === ':') return { value: Number(line), next };
    if (type === '$') { const n = Number(line); if (n < 0) return { value: null, next }; return buf.length < next + n + 2 ? null : { value: buf.toString('utf8', next, next + n), next: next + n + 2 }; }
    return { value: new Error('redis: unexpected reply'), next };
  }
  function fail(why) {
    const s = sock; sock = null; buf = Buffer.alloc(0); retryAt = Date.now() + 2000;
    if (s) s.destroy();
    const waiting = queue; queue = [];
    for (const q of waiting) { clearTimeout(q.timer); q.reject(new Error(why)); }
  }
  function send(args) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => fail('redis: no answer'), timeoutMs);
      queue.push({ resolve, reject, timer });
      sock.write(encode(args));
    });
  }
  function connect() {
    const port = Number(u.port) || 6379, host = u.hostname.replace(/^\[|\]$/g, '');
    sock = u.protocol === 'rediss:' ? tls.connect({ port, host, servername: net.isIP(host) ? undefined : host }) : net.connect({ port, host });
    sock.unref();
    const mine = sock;
    mine.on('data', (d) => {
      if (mine !== sock) return;
      buf = Buffer.concat([buf, d]);
      let at = 0;
      while (at < buf.length) {
        const r = parse(at); if (!r) break;
        at = r.next;
        const q = queue.shift(); if (!q) continue;
        clearTimeout(q.timer);
        if (r.value instanceof Error) q.reject(r.value); else q.resolve(r.value);
      }
      buf = buf.subarray(at);
    });
    mine.on('error', () => { if (mine === sock) fail('redis: connection error'); });
    mine.on('close', () => { if (mine === sock) fail('redis: connection closed'); });
    const hello = [];
    if (u.password) hello.push(send(u.username ? ['AUTH', decodeURIComponent(u.username), decodeURIComponent(u.password)] : ['AUTH', decodeURIComponent(u.password)]));
    if (u.pathname.length > 1) hello.push(send(['SELECT', u.pathname.slice(1)]));
    for (const p of hello) p.catch(() => fail('redis: sign-in refused'));
  }
  function call(args) {
    if (closed) return Promise.reject(new Error('redis: closed'));
    if (!sock) { if (Date.now() < retryAt) return Promise.reject(new Error('redis: waiting to reconnect')); try { connect(); } catch (e) { fail('redis: could not connect'); return Promise.reject(e); } }
    return send(args);
  }
  return { call, close() { closed = true; fail('redis: closed'); } };
}

// remove what is older than the window, refuse when full, otherwise add: all in one step inside Redis
const HIT = "local t=tonumber(ARGV[1]) local w=tonumber(ARGV[2]) redis.call('ZREMRANGEBYSCORE',KEYS[1],'-inf',t-w) if tonumber(ARGV[3])>0 and redis.call('ZCARD',KEYS[1])>=tonumber(ARGV[3]) then return 1 end redis.call('ZADD',KEYS[1],t,ARGV[4]) redis.call('PEXPIRE',KEYS[1],w) return 0";

function createLimiter({ env = {}, now = Date.now, log = (m) => console.warn(m), client = null, maxKeys } = {}) {
  const memory = memoryStore(now, maxKeys);
  let redis = client;
  if (!redis && env.REDIS_URL) {
    try { redis = redisClient(String(env.REDIS_URL).trim()); } catch (e) { log('REDIS_URL is not valid: rate limits are counted in this process only.'); }
  }
  let warnedAt = 0, failedAt = 0;
  const down = (e) => { failedAt = now(); if (now() - warnedAt > 60000) { warnedAt = now(); log('Shared rate limits are unavailable (' + String(e && e.message).slice(0, 80) + '). Counting in this process with stricter limits.'); } };
  const name = (kind, key) => 'tfx:rl:' + kind + ':' + crypto.createHash('sha256').update(String(key)).digest('hex').slice(0, 32);
  const member = () => now() + '-' + crypto.randomBytes(6).toString('hex');

  // true = over the limit. Answers at once in memory, or with a promise when Redis is used: always await it.
  function hit(kind, key, max, window) {
    const k = name(kind, key);
    if (!redis) return memory.hit(k, max, window);
    return redis.call(['EVAL', HIT, '1', k, now(), window, max, member()]).then((r) => r === 1, (e) => { down(e); return memory.hit(k, Math.max(1, Math.ceil(max / 2)), window); });
  }
  function add(kind, key, window) {
    const k = name(kind, key);
    memory.add(k, window);
    if (redis) return redis.call(['EVAL', HIT, '1', k, now(), window, 0, member()]).catch(down);
    return undefined;
  }
  function count(kind, key, window) {
    const k = name(kind, key);
    if (!redis) return memory.count(k, window);
    return redis.call(['ZCOUNT', k, '(' + (now() - window), '+inf']).then((n) => Math.max(Number(n) || 0, 0), (e) => { down(e); return memory.count(k, window) * 2; });
  }
  return { hit, add, count, degraded: () => !!redis && failedAt > 0 && now() - failedAt < 60000, shared: !!redis, sweep: memory.sweep, size: memory.size, close() { if (redis && redis.close) redis.close(); } };
}

module.exports = { createLimiter, redisClient };
