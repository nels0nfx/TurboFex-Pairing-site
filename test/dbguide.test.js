'use strict';
// v4.7.0: the optional database step (made in the browser) and what the dashboard keeps about a bot's database.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const G = require('../public/dbguide.js');

test('a pasted link is tidied, and the password box fills in the placeholder', () => {
  assert.strictEqual(G.checkLink('  DATABASE_URL="postgresql://u:p@h:5432/db" ').link, 'postgresql://u:p@h:5432/db');
  assert.strictEqual(G.checkLink("psql 'postgresql://u:p@h/db'").link, 'postgresql://u:p@h/db');
  assert.strictEqual(G.checkLink('postgresql://u:[YOUR-PASSWORD]@h:5432/postgres').needsPassword, true);
  assert.strictEqual(G.checkLink('postgresql://u:[YOUR-PASSWORD]@h:5432/postgres', "a@b#c' $1").link, 'postgresql://u:a%40b%23c%27%20%241@h:5432/postgres');
  assert.strictEqual(G.checkLink('mongodb+srv://u:<db_password>@c.example.net/?retryWrites=true', 'pw').link, 'mongodb+srv://u:pw@c.example.net/?retryWrites=true');
});

test('wrong things are refused in plain words', () => {
  for (const bad of ['', 'https://abc.supabase.co', 'abc123', 'postgresql://u:p@h /db', 'mysql://u:p@h:3306']) assert.strictEqual(G.checkLink(bad).ok, false, bad);
});

test('separate details become one link, with symbols in the password made safe', () => {
  const r = G.buildFromParts({ type: 'mysql', host: 'db.host.net:3307', user: 'u1', password: 'p@ss/w#rd', database: 's1_bot' });
  assert.strictEqual(r.link, 'mysql://u1:p%40ss%2Fw%23rd@db.host.net:3307/s1_bot');
  assert.strictEqual(G.buildFromParts({ host: 'h', user: 'u', password: 'p', database: 'd' }).link, 'postgresql://u:p@h:5432/d');
  assert.strictEqual(G.buildFromParts({ host: 'h', user: 'u', database: 'd' }).ok, false);
});

test('each host is told where to put the link, and the screen hides the password', () => {
  const link = 'postgresql://u:s3cret@h:5432/db';
  assert.ok(!G.hide(link).includes('s3cret'));
  for (const layout of ['launcher', 'zip']) {
    for (const host of ['termux', 'vps', 'docker', 'panel', 'render', 'koyeb', 'webhost', 'web', 'desktop', 'windows']) {
      const p = G.placement(host, layout, link);
      assert.ok((p.file || p.lines.join('\n')).includes('DATABASE_URL'), layout + ' ' + host);
      assert.ok(!(G.placement(host, layout, G.hide(link)).lines || []).join('\n').includes('s3cret'));
    }
  }
  assert.match(G.placement('docker', 'launcher', 'postgresql://u:a$b@h/db').lines[1], /a\$\$b@h/);
});

test('the panel sends and stores nothing', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'public', 'dbguide.js'), 'utf8');
  assert.ok(!/fetch\(|XMLHttpRequest|sendBeacon|localStorage|sessionStorage|document\.cookie|innerHTML|console\./.test(src));
});

test('both pages load it', () => {
  const page = (f) => fs.readFileSync(path.join(__dirname, '..', 'public', f), 'utf8');
  for (const f of ['new-deploy.html', 'new-install.html']) for (const s of ['/dbguide.js', '/tf2-db.css']) assert.ok(page(f).includes(s), f + ' ' + s);
  assert.match(page('new-install.html'), /data-dbguide/);
});
