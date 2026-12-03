'use strict';
// The dashboard's owner tools, v3.45.0: broadcast, API keys, settings reset. Used by dashctl.js.
// The owner chose that these work straight from the dashboard. Every action is signed, audited and announced to the owner in WhatsApp
// by the bot. A key value is only ever held in memory: it is wiped from the queue as soon as it has been signed for the bot, it is never
// in the audit list, and a revealed key is dropped from memory after 30 seconds.
const TOOLS_CMDS = ['tools.get', 'bc.start', 'bc.stop', 'keys.reveal', 'keys.set', 'keys.remove', 'reset.start', 'reset.undo', 'backup.get', 'backup.preview', 'backup.apply'];
const SECRET_CMDS = ['keys.set', 'backup.preview'];
const FILE_MS = 60 * 1000;          // a downloaded backup waits this long for the browser, once, in memory only
const CHANGES = ['changed', 'added', 'removed', 'back to default'];
const KEY_RE = /^[A-Za-z0-9_:.\-]{8,200}$/;
const NAME_RE = /^[a-z]{3,20}$/;
const txt = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f-\u009f‪-‮⁦-⁩]/g, ' ').trim().slice(0, n);
const int = (v) => (Number.isInteger(v) && v >= 0 && v < 1e7 ? v : 0);
const REVEAL_MS = 30 * 1000;

function createTools(h) {
  const { now } = h;
  const snaps = new Map();   // botId -> { at, bc, keys, reset, reveal, last, file, preview }
  const snapOf = (id) => { let s = snaps.get(id); if (!s) { s = { at: 0, bc: null, keys: [], reset: { active: false, undo: false }, reveal: null, last: null }; snaps.set(id, s); } return s; };

  function onResult(rec, c, b) {
    const s = snapOf(rec.id), d = b && b.data && typeof b.data === 'object' ? b.data : {};
    if (c.type === 'tools.get') {
      if (!b.ok) return;
      s.at = now();
      s.bc = d.bc && typeof d.bc === 'object' ? { total: int(d.bc.total), sent: int(d.bc.sent), failed: int(d.bc.failed), stopping: d.bc.stopping === true } : null;
      s.keys = (Array.isArray(d.keys) ? d.keys : []).slice(0, 20).filter((k) => k && NAME_RE.test(String(k.n))).map((k) => ({ n: k.n, saved: k.saved === true, env: k.env === true, mask: txt(k.mask, 20) }));
      s.reset = { active: !!(d.reset && d.reset.active), undo: !!(d.reset && d.reset.undo) };
      return;
    }
    if (c.type === 'backup.get') {
      const ok = b.ok && typeof d.b64 === 'string' && d.b64.length < 262144 && /^[A-Za-z0-9+/=]+$/.test(d.b64);
      if (ok) s.file = { name: 'turbofex-settings-backup.json', b64: d.b64, size: int(d.size), at: now() };
      else s.last = { id: c.id, type: c.type, st: 'failed', note: txt(b.error || 'It did not work.', 120), at: now() };
      return;
    }
    if (c.type === 'backup.preview') {
      if (b.ok && typeof d.code === 'string' && /^[0-9a-f]{6}$/.test(d.code)) {
        s.preview = { code: d.code, at: now(), secs: Math.min(int(d.secs) || 120, 300), more: int(d.more), keys: d.keys == null ? null : int(d.keys),
          items: (Array.isArray(d.items) ? d.items : []).slice(0, 60).filter((i) => i && CHANGES.includes(i.c)).map((i) => ({ n: txt(i.n, 30), c: i.c })) };
      } else { s.preview = null; s.last = { id: c.id, type: c.type, st: 'failed', note: txt(b.error || 'It did not work.', 120), at: now() }; }
      return;
    }
    if (c.type === 'backup.apply') s.preview = null;
    if (c.type === 'keys.reveal') {
      if (b.ok && typeof d.value === 'string' && KEY_RE.test(d.value) && NAME_RE.test(String(d.name))) s.reveal = { name: d.name, value: d.value, at: now() };
      else s.last = { id: c.id, type: c.type, st: 'failed', note: txt(b.error || 'It did not work.', 120), at: now() };
      return;
    }
    s.last = { id: c.id, type: c.type, st: b.ok ? 'done' : 'failed', note: b.ok ? '' : txt(b.error || 'It did not work.', 120), at: now() };
    if (b.ok && c.type === 'keys.remove') s.reveal = null;
  }

  function view(rec) {
    const s = snapOf(rec.id);
    if (s.reveal && now() - s.reveal.at > REVEAL_MS) s.reveal = null;
    if (s.file && now() - s.file.at > FILE_MS) s.file = null;
    if (s.preview && now() - s.preview.at > s.preview.secs * 1000) s.preview = null;
    return { at: s.at, bc: s.bc, keys: s.keys, reset: s.reset, reveal: s.reveal, last: s.last, file: s.file ? { size: s.file.size } : null, preview: s.preview, now: now() };
  }
  function refresh(rec) {
    const s = snapOf(rec.id), t = now();
    if (t - (s.askAt || 0) < 1500) return { status: 200, json: { ok: true } };
    s.askAt = t;
    if (h.pendingReads(rec) >= 4) return { status: 429, error: 'Wait a moment.' };
    h.enqueue(rec, 'tools.get', {}, null, '');
    return { status: 200, json: { ok: true } };
  }

  // one action from the page; the body is checked here and again by the bot
  function act(rec, acct, dev, b) {
    const s = snapOf(rec.id), a = String(b.action || '');
    const send = (type, args, info) => { const r = h.sendWrite(rec, acct, dev, type, args, info, type.startsWith('backup.') ? h.MIN_BACKUP : h.MIN_TOOLS); if (r.status === 200) { s.last = { id: r.json.id, type, st: 'sent', note: '', at: now() }; s.askAt = 0; } return r; };
    if (a === 'bc-start') {
      const text = typeof b.text === 'string' ? b.text.replace(/\r/g, '').trim() : '';
      if (!text) return { status: 400, error: 'Write the message first.' };
      if (text.length > 1500) return { status: 400, error: 'Keep the message under 1500 characters.' };
      if (s.bc) return { status: 409, error: 'A broadcast is already running.' };
      return send('bc.start', { text }, `broadcast to all groups (${text.length} characters)`);
    }
    if (a === 'backup-get') { s.file = null; return send('backup.get', {}, 'backup download'); }
    if (a === 'backup-preview') {
      const text = typeof b.text === 'string' ? b.text : '';
      if (!text.trim()) return { status: 400, error: 'Choose a backup file first.' };
      if (text.length > 3500) return { status: 400, error: 'This backup is too big to restore from the dashboard. Restore it from WhatsApp instead.' };
      s.preview = null;
      return send('backup.preview', { text }, 'backup restore preview');
    }
    if (a === 'backup-apply') {
      const code = String(b.code || '');
      if (!s.preview || s.preview.code !== code) return { status: 409, error: 'The preview ran out. Choose the file again.' };
      if (b.confirm !== 'RESTORE') return { status: 400, error: 'Type RESTORE to confirm.' };
      return send('backup.apply', { code }, 'backup restored');
    }
    if (a === 'bc-stop') return send('bc.stop', {}, 'broadcast stop');
    if (a === 'reset-start') { if (s.reset.active) return { status: 409, error: 'A reset is already counting down.' }; return send('reset.start', {}, 'reset all settings'); }
    if (a === 'reset-undo') return send('reset.undo', {}, 'reset undo');
    if (a === 'key-set' || a === 'key-reveal' || a === 'key-remove') {
      const name = String(b.name || '');
      if (!NAME_RE.test(name) || (s.keys.length && !s.keys.some((k) => k.n === name))) return { status: 400, error: 'Unknown key.' };
      if (a === 'key-reveal') return send('keys.reveal', { name }, `key shown: ${name}`);
      if (a === 'key-remove') return send('keys.remove', { name }, `key removed: ${name}`);
      const value = typeof b.value === 'string' ? b.value.trim() : '';
      if (!KEY_RE.test(value)) return { status: 400, error: 'That does not look like a key. Copy it again, without spaces.' };
      return send('keys.set', { name, value }, `key saved: ${name}`);
    }
    return { status: 400, error: 'Unknown action.' };
  }
  const forget = (id) => { snaps.delete(id); };
  // the packed file, once: it is dropped from memory as soon as the browser has it
  const takeFile = (rec) => { const s = snapOf(rec.id), f = s.file; s.file = null; return f && now() - f.at <= FILE_MS ? f : null; };
  return { onResult, view, refresh, act, forget, takeFile, TOOLS_CMDS, SECRET_CMDS, _: { snaps } };
}
module.exports = { createTools, TOOLS_CMDS, SECRET_CMDS };
