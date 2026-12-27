'use strict';
const test = require('node:test');
const assert = require('node:assert');
const snap = require('../public/commands.json');
const cs = require('../commandsnap');

const reply = (j) => async () => ({ ok: true, text: async () => JSON.stringify(j) });
const bump = () => { const j = JSON.parse(JSON.stringify(snap)); j.bot.version = '99.0.0'; j.bot.all += 5; return j; };

test('command numbers follow a newer file from GitHub', async () => {
  cs.reset();
  assert.strictEqual(cs.current().bot.version, snap.bot.version);
  assert.strictEqual(await cs.refresh(reply(bump())), true);
  assert.strictEqual(cs.current().bot.all, snap.bot.all + 5);
  cs.reset();
});

test('an older, broken or unreachable file never replaces the shipped one', async () => {
  cs.reset();
  const old = bump(); old.bot.version = '1.0.0';
  for (const f of [reply(old), reply({ bot: {} }), reply('<html>'), async () => ({ ok: false }), async () => { throw new Error('offline'); }]) {
    assert.strictEqual(await cs.refresh(f), false);
  }
  assert.strictEqual(cs.current().bot.version, snap.bot.version);
});
