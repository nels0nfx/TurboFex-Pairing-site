'use strict';
// core/onlineping.js: tells the pairing site that this bot really is online.
// Best effort: it never throws, never delays the bot and sends no login data. It sends only the one-time token the site gave the bot when it
// collected its login, and the WhatsApp number it is online as. The site counts it only if both match the pairing it just made.
const fs = require('fs');
const path = require('path');
const { DATA } = require('./paths');

const FILE = () => path.join(DATA, 'online-token.txt');

function saveToken(token) {   // called when the login is collected (sessionid.js, or the one-file launcher)
  if (!/^[a-f0-9]{32}$/i.test(String(token || ''))) return false;
  try {
    fs.mkdirSync(DATA, { recursive: true });
    fs.writeFileSync(FILE(), String(token).toLowerCase() + '\n');
    return true;
  } catch (err) {
    return false;
  }
}

async function send(sock, config = require('../config'), fetchFn = globalThis.fetch) {
  try {
    let token = '';
    try {
      token = fs.readFileSync(FILE(), 'utf8').trim();
    } catch (err) {
      return false; // nothing to report: this login did not come from the pairing site
    }
    const jid = sock && sock.user && sock.user.id;
    if (!/^[a-f0-9]{32}$/i.test(token) || !/^\d{6,16}(:\d+)?@s\.whatsapp\.net$/.test(String(jid || ''))) return false;
    const base = String(config.pairSiteUrl || '').trim().replace(/\/+$/, '');
    if (!/^https?:\/\//i.test(base)) return false;
    const res = await fetchFn(`${base}/api/bot/online`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token, jid }), signal: AbortSignal.timeout(15000) });
    if (!res.ok) return false; // the site was asleep or refused: the token stays, and the next connection tries again
    try {
      fs.rmSync(FILE(), { force: true }); // reported once; reconnects do not repeat it
    } catch (err) {
      // not important
    }
    return true;
  } catch (err) {
    return false;
  }
}

module.exports = { send, saveToken, FILE };
