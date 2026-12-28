'use strict';
// Who is really calling: which connections are our own reverse proxy, the visitor's address, and the address the site is reached on.
// Forwarded headers (X-Forwarded-For / -Host / -Proto) are only believed when the connection itself comes from a proxy: this machine,
// a private network, or an address listed in TRUSTED_PROXIES. Anything sent straight from the internet is ignored.
const net = require('net');

const plain = (ip) => String(ip || '').trim().replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/i, '');
const PRIVATE = ['127.0.0.0/8', '10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '169.254.0.0/16', '::1/128', 'fc00::/7', 'fe80::/10'];

function blockList(entries) {
  const list = new net.BlockList();
  for (const raw of entries) {
    const [addr, bits] = String(raw).trim().split('/');
    const type = net.isIP(addr) === 6 ? 'ipv6' : net.isIP(addr) === 4 ? 'ipv4' : '';
    if (!type) { if (raw) console.warn('TRUSTED_PROXIES: ignored an entry that is not an address: ' + String(raw).slice(0, 60)); continue; }
    try { list.addSubnet(addr, bits === undefined ? (type === 'ipv6' ? 128 : 32) : Number(bits), type); } catch (e) { console.warn('TRUSTED_PROXIES: ignored a bad range: ' + String(raw).slice(0, 60)); }
  }
  return list;
}

function createNet(env = {}) {
  const trustProxy = String(env.TRUST_PROXY || '') === '1';
  const hops = Math.max(0, Math.floor(Number(env.TRUSTED_PROXY_HOPS) || 0));
  const trusted = blockList([...PRIVATE, ...String(env.TRUSTED_PROXIES || '').split(',').map((x) => x.trim()).filter(Boolean)]);
  const isProxy = (ip) => { const s = plain(ip), v = net.isIP(s); return !!v && trusted.check(s, v === 6 ? 'ipv6' : 'ipv4'); };
  const peerOf = (req) => plain(req.socket && req.socket.remoteAddress) || 'unknown';
  const fromProxy = (req) => isProxy(peerOf(req));
  const first = (v) => String(v || '').split(',')[0].trim();

  function clientIp(req) {
    const peer = peerOf(req);
    if (!trustProxy || !isProxy(peer)) return peer;
    const list = String(req.headers['x-forwarded-for'] || '').split(',').map((x) => plain(x)).filter(Boolean);
    if (!list.length) return peer;
    let pick;
    if (hops) pick = list[list.length - hops];                        // a fixed number of proxies in front (set by the host)
    else if (env.RENDER) pick = list[0];                              // Render puts several proxies in front and writes the visitor first
    else { for (let i = list.length - 1; i >= 0; i--) { pick = list[i]; if (!isProxy(pick)) break; } }   // the last address that is not a proxy of ours
    return pick && net.isIP(pick) ? pick : peer;
  }
  const isHttps = (req) => !!(req.socket && req.socket.encrypted) || (trustProxy && fromProxy(req) && first(req.headers['x-forwarded-proto']) === 'https');

  // the address people reach this site on: PUBLIC_URL when set, else what the request says (checked, and forwarded headers only from a proxy)
  function publicUrl(req) {
    const fixed = String(env.PUBLIC_URL || '').trim().replace(/\/+$/, '');
    if (/^https?:\/\/[a-z0-9.-]+(:\d+)?$/i.test(fixed)) return fixed;
    const proxy = fromProxy(req);
    const host = first((proxy && req.headers['x-forwarded-host']) || req.headers.host);
    const proto = (proxy && first(req.headers['x-forwarded-proto'])) || (req.socket.encrypted ? 'https' : /^(localhost|127\.|\[::1\])/.test(host) ? 'http' : 'https');
    return /^[a-z0-9.-]+(:\d+)?$/i.test(host) && /^https?$/.test(proto) ? proto + '://' + host : '';
  }
  return { clientIp, isHttps, publicUrl, isProxy, fromProxy };
}

// the key a rate limit counts on. One home connection owns a whole IPv6 /64, so those are counted together.
function limitKey(ip) {
  const s = plain(ip);
  if (net.isIP(s) !== 6) return s || 'unknown';
  const [head, tail] = s.toLowerCase().split('%')[0].split('::');
  const a = head ? head.split(':') : [], b = tail !== undefined && tail ? tail.split(':') : [];
  const all = tail === undefined ? a : [...a, ...Array(Math.max(0, 8 - a.length - b.length)).fill('0'), ...b];
  return all.slice(0, 4).map((x) => parseInt(x || '0', 16).toString(16)).join(':') + '::/64';
}

module.exports = { createNet, limitKey };
