'use strict';
// The dashboard's Plugins page, v3.47.0. Used by dashctl.js.
// Reads (the installed list, the store search) are not audited; preparing an install, installing, turning on or off and removing are.
// Installing is two steps: the bot downloads the store plugin and answers with what it asks for and a short code; only a second request
// with that code and the plugin's name typed again installs it. The bot also tells the owner in WhatsApp.
const PLUGIN_CMDS = ['plugins.get', 'plugins.store', 'plugins.prepare', 'plugins.install', 'plugins.set'];
const ID_RE = /^[a-z0-9][a-z0-9-]{1,40}$/;
const CODE_RE = /^[A-Z0-9]{4}$/;
const RISKS = ['low', 'medium', 'high'];
const PREP_MS = 5 * 60 * 1000;
const txt = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f-\u009f‪-‮⁦-⁩]/g, ' ').trim().slice(0, n);
const strs = (a, n, m) => (Array.isArray(a) ? a : []).slice(0, m).map((x) => txt(x, n)).filter(Boolean);

function createPlugins(h) {
  const { now } = h;
  const snaps = new Map();   // botId -> { at, running, store, items, list, prep, last }
  const snapOf = (id) => { let s = snaps.get(id); if (!s) { s = { at: 0, running: false, store: false, items: [], list: null, listNote: '', prep: null, last: null }; snaps.set(id, s); } return s; };
  const fail = (s, c, b) => { s.last = { id: c.id, type: c.type, st: 'failed', note: txt(b.error || 'It did not work.', 160), at: now() }; };

  function onResult(rec, c, b) {
    const s = snapOf(rec.id), d = b && b.data && typeof b.data === 'object' ? b.data : {};
    if (c.type === 'plugins.get') {
      if (!b.ok) return;
      s.at = now(); s.running = d.running === true; s.store = d.store === true;
      s.items = (Array.isArray(d.items) ? d.items : []).slice(0, 80).filter((i) => i && ID_RE.test(String(i.id))).map((i) => ({
        id: i.id, name: txt(i.name, 60), version: txt(i.version, 20), on: i.on === true, reason: txt(i.reason, 80), comes: i.comes === 'activate' || i.comes === 'install' ? i.comes : null,
        store: i.store === true, running: i.running === true, about: txt(i.about, 200), commands: strs(i.commands, 30, 20), allowed: strs(i.allowed, 30, 20), groups: Number.isInteger(i.groups) ? i.groups : null }));
      return;
    }
    if (c.type === 'plugins.store') {
      if (!b.ok) { s.list = null; s.listNote = txt(b.error || 'The store did not answer.', 160); return; }
      s.listNote = '';
      s.list = (Array.isArray(d.list) ? d.list : []).slice(0, 15).filter((i) => i && ID_RE.test(String(i.id))).map((i) => ({ id: i.id, name: txt(i.name, 60), version: txt(i.version, 20), about: txt(i.about, 200), by: txt(i.by, 60), have: i.have === true }));
      return;
    }
    if (c.type === 'plugins.prepare') {
      if (b.ok && CODE_RE.test(String(d.code)) && ID_RE.test(String(d.id))) {
        s.prep = { code: d.code, id: d.id, name: txt(d.name, 60), version: txt(d.version, 20), by: txt(d.by, 60), about: txt(d.about, 300), update: d.update === true, commands: strs(d.commands, 30, 20), at: now(),
          asks: (Array.isArray(d.asks) ? d.asks : []).slice(0, 20).filter((a) => a && RISKS.includes(a.risk)).map((a) => ({ risk: a.risk, text: txt(a.text, 300) })) };
      } else { s.prep = null; fail(s, c, b); }
      return;
    }
    if (c.type === 'plugins.install') s.prep = null;
    s.last = { id: c.id, type: c.type, st: b.ok ? 'done' : 'failed', note: b.ok ? '' : txt(b.error || 'It did not work.', 160), at: now() };
    if (b.ok) s.at = 0;   // the page reads the list again
  }

  function view(rec) {
    const s = snapOf(rec.id);
    if (s.prep && now() - s.prep.at > PREP_MS) s.prep = null;
    return { at: s.at, running: s.running, store: s.store, items: s.items, list: s.list && s.list.map((i) => (i.have || s.items.some((x) => x.id === i.id) ? { ...i, have: true } : i)), listNote: s.listNote, prep: s.prep, last: s.last, now: now() };
  }
  function refresh(rec, b) {
    const s = snapOf(rec.id), t = now(), store = b && b.action === 'store';
    const key = store ? 'storeAt' : 'askAt';
    if (t - (s[key] || 0) < 1500) return { status: 200, json: { ok: true } };
    s[key] = t;
    if (h.pendingReads(rec) >= 4) return { status: 429, error: 'Wait a moment.' };
    if (store) { const q = txt(b.q, 40); s.list = null; s.listNote = ''; h.enqueue(rec, 'plugins.store', { q }, null, ''); }
    else h.enqueue(rec, 'plugins.get', {}, null, '');
    return { status: 200, json: { ok: true } };
  }
  function act(rec, acct, dev, b) {
    const s = snapOf(rec.id), a = String(b.action || ''), id = String(b.id || '');
    const send = (type, args, info) => { const r = h.sendWrite(rec, acct, dev, type, args, info, h.MIN_PLUGINS); if (r.status === 200) { s.last = { id: r.json.id, type, st: 'sent', note: '', at: now() }; s.askAt = 0; } return r; };
    if (!ID_RE.test(id)) return { status: 400, error: 'That plugin name does not look right.' };
    if (a === 'prepare') { s.prep = null; return send('plugins.prepare', { id }, `plugin install check: ${id}`); }
    if (a === 'install') {
      const code = String(b.code || '').toUpperCase();
      if (!s.prep || s.prep.code !== code || s.prep.id !== id) return { status: 409, error: 'The check ran out. Start again.' };
      if (String(b.confirm || '').trim() !== id) return { status: 400, error: 'Type the plugin name to confirm.' };
      return send('plugins.install', { code }, `plugin installed: ${id}`);
    }
    if (a === 'enable' || a === 'disable' || a === 'remove') {
      if (s.items.length && !s.items.some((i) => i.id === id)) return { status: 400, error: 'That plugin is not installed.' };
      return send('plugins.set', { id, action: a }, `plugin ${a}: ${id}`);
    }
    return { status: 400, error: 'Unknown action.' };
  }
  const forget = (id) => { snaps.delete(id); };
  return { onResult, view, refresh, act, forget, PLUGIN_CMDS };
}
module.exports = { createPlugins, PLUGIN_CMDS };
