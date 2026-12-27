'use strict';
// The dashboard's group pages, Phase 3 (v3.41.0). Used by dashctl.js.
//
// The bot decides what can be changed: it sends a MANIFEST (modules and fields). The site builds the form from it, checks every value
// against it, and the bot checks everything once more. The site only ever holds a group's handle (an opaque 16-letter code), its name and
// size, never a group id, a member list or a member number. What it holds is kept in memory only: after a restart of the site the page
// simply asks the bot again. Every snapshot carries the time it was taken, and the page shows it.
const TYPES = ['toggle', 'select', 'number', 'text', 'words', 'pairs', 'list'];
const MAX_SET = 7500;   // a signed command to a bot is at most 8000 characters
const GROUP_CMDS = ['groups', 'group.get', 'group.set', 'owner.get', 'owner.set'];
const reH = /^[0-9a-f]{16}$/;
const txt = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f-\u009f‪-‮⁦-⁩]/g, ' ').trim().slice(0, n);

// the same, but new lines are kept
const lines = (v, n) => String(v == null ? '' : v).split('\n').map((x) => txt(x, n)).join('\n').slice(0, n);

// a manifest from the bot, rebuilt piece by piece: only these shapes and sizes get through
function cleanManifest(m) {
  if (!m || typeof m !== 'object' || m.v !== 1 || !Array.isArray(m.modules)) return null;
  const mods = [];
  for (const x of m.modules.slice(0, 20)) {
    if (!x || typeof x.id !== 'string' || !/^[a-z]{1,16}$/.test(x.id)) continue;
    const fields = [];
    for (const f of (Array.isArray(x.fields) ? x.fields : []).slice(0, 20)) {
      if (!f || !/^[A-Za-z]{1,24}$/.test(String(f.key)) || !TYPES.includes(f.type)) continue;
      const o = { key: f.key, type: f.type, label: txt(f.label, 40) };
      if (f.hint) o.hint = txt(f.hint, 140);
      if (f.type === 'select') {
        const raw = Array.isArray(f.options) ? f.options.slice(0, 30) : [], names = Array.isArray(f.labels) ? f.labels : [];
        o.options = []; const labels = [];
        raw.forEach((s, i) => { if (typeof s === 'string' && /^[a-z0-9]{1,16}$/.test(s)) { o.options.push(s); labels.push(txt(names[i], 60)); } });
        if (o.options.length < 2) continue;
        if (labels.every(Boolean)) o.labels = labels;
      }
      if (f.type === 'pairs') {
        const int = (x, top) => Number.isInteger(x) && x >= 1 && x <= top;
        if (!int(f.max, 50) || !int(f.kmax, 60) || !int(f.vmax, 1000) || !int(f.total, 5000)) continue;
        o.max = f.max; o.kmax = f.kmax; o.vmax = f.vmax; o.total = f.total; o.klabel = txt(f.klabel, 30) || 'Word'; if (f.addLabel) o.addLabel = txt(f.addLabel, 30); o.vlabel = txt(f.vlabel, 30) || 'Reply';
      }
      if (f.type === 'list') {   // things the owner may remove (scheduled messages, reminders)
        if (!Number.isInteger(f.max) || f.max < 1 || f.max > 50 || !Array.isArray(f.items)) continue;
        o.max = f.max; o.items = f.items.slice(0, f.max).filter((i) => i && /^[a-z0-9]{1,16}$/.test(String(i.id))).map((i) => ({ id: String(i.id), title: txt(i.title, 100), text: lines(i.text, 200) }));
        if (f.readonly === true) o.readonly = true;
      }
      if (f.type === 'number') { if (!Number.isInteger(f.min) || !Number.isInteger(f.max) || f.min >= f.max || Math.abs(f.max) > 1e6 || Math.abs(f.min) > 1e6) continue; o.min = f.min; o.max = f.max; o.unit = txt(f.unit, 16); }
      if (f.type === 'text') { if (!Number.isInteger(f.max) || f.max < 1 || f.max > 5000) continue; o.max = f.max; if (f.preview === 'welcome' || f.preview === 'goodbye') o.preview = f.preview; }
      if (f.type === 'words') { if (!Number.isInteger(f.max) || f.max < 1 || f.max > 100 || !Number.isInteger(f.itemMin) || !Number.isInteger(f.itemMax) || f.itemMin < 1 || f.itemMax > 60) continue; o.max = f.max; o.itemMin = f.itemMin; o.itemMax = f.itemMax; if (f.what === 'numbers') o.what = 'numbers'; }
      if (!o.label) continue;
      if (Array.isArray(f.showIf) && /^[A-Za-z]{1,24}$/.test(String(f.showIf[0])) && /^[a-z0-9]{1,16}$/.test(String(f.showIf[1]))) o.showIf = [f.showIf[0], f.showIf[1]];   // shown only when another field has this choice
      fields.push(o);
    }
    const mod = { id: x.id, title: txt(x.title, 40) || x.id, about: txt(x.about, 140), fields };
    if (x.feed === true && x.id === 'activity') mod.feed = true;
    if (x.ownerOnly === true) mod.ownerOnly = true;   // only the owner sees it; an invited group admin does not
    mods.push(mod);
  }
  return mods.length ? { v: 1, modules: mods } : null;
}
const fieldMap = (man, forAdmin) => { const out = {}; for (const m of man.modules) if (!(forAdmin && m.ownerOnly)) for (const f of m.fields) out[f.key] = f; return out; };
const reAdm = /^[0-9a-f]{8}$/;

// one value against its field; undefined when it is not allowed
function cleanValue(f, v) {
  if (f.type === 'toggle') return typeof v === 'boolean' ? v : undefined;
  if (f.type === 'select') return typeof v === 'string' && f.options.includes(v) ? v : undefined;
  if (f.type === 'number') return Number.isInteger(v) && v >= f.min && v <= f.max ? v : undefined;
  if (f.type === 'text') { if (typeof v !== 'string') return undefined; const t = v.replace(/\r/g, '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim(); return t.length <= f.max ? t : undefined; }
  if (f.type === 'pairs') {
    if (!Array.isArray(v) || v.length > f.max) return undefined;
    const out = [], seen = new Set(); let size = 0;
    for (const p of v) {
      if (!Array.isArray(p) || typeof p[0] !== 'string' || typeof p[1] !== 'string') return undefined;
      const k = p[0].toLowerCase().replace(/\s+/g, ' ').trim(), t = p[1].replace(/\r/g, '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim();
      if (!k || k.length > f.kmax || !t || t.length > f.vmax || k === '__proto__' || seen.has(k)) return undefined;
      seen.add(k); size += k.length + t.length; out.push([k, t]);
    }
    return size <= f.total ? out : undefined;
  }
  if (f.type === 'list') return Array.isArray(v) && v.length <= f.max && v.every((x) => typeof x === 'string' && /^[a-z0-9]{1,16}$/.test(x)) ? [...new Set(v)] : undefined;
  if (f.type === 'words') {
    if (!Array.isArray(v) || v.length > f.max) return undefined;
    const out = [];
    for (const w of v) { if (typeof w !== 'string') return undefined; const t = w.toLowerCase().replace(/\s+/g, ' ').trim(); if (t.length < f.itemMin || t.length > f.itemMax) return undefined; if (!out.includes(t)) out.push(t); }
    return out;
  }
  return undefined;
}
function cleanValues(man, vals) {
  const out = {}, fm = fieldMap(man);
  if (vals && typeof vals === 'object') for (const k of Object.keys(fm)) { if (!Object.prototype.hasOwnProperty.call(vals, k)) continue; const v = cleanValue(fm[k], vals[k]); if (v !== undefined) out[k] = v; }
  return out;
}

const LOG_KINDS = ['delete', 'warn', 'remove', 'failed'];
// the anonymous activity log of a group: only a time, a kind and a short rule name
function cleanLog(l) {
  if (!l || typeof l !== 'object') return null;
  const items = (Array.isArray(l.items) ? l.items : []).slice(0, 30).filter((e) => e && LOG_KINDS.includes(e.k) && Number.isFinite(e.t) && e.t > 0).map((e) => ({ t: Math.floor(e.t), k: e.k, r: txt(e.r, 60) }));
  const week = {};
  for (const k of LOG_KINDS) { const n = l.week && l.week[k]; week[k] = Number.isInteger(n) && n >= 0 && n < 1e6 ? n : 0; }
  return { items, week };
}

function createGroups(h) {
  const { now } = h;
  const snaps = new Map();   // botId -> { at, on, manifest, list: [{h,name,size}], groups: Map(handle -> { at, name, size, botAdmin, values }), set: Map(handle -> { id, st, note, at }) }
  const snapOf = (botId) => { let s = snaps.get(botId); if (!s) { s = { at: 0, on: true, manifest: null, list: [], groups: new Map(), set: new Map(), asked: 0, owner: { at: 0, manifest: null, values: {}, set: null } }; snaps.set(botId, s); } return s; };

  // the bot answered a group command
  function onResult(rec, c, b) {
    const s = snapOf(rec.id), d = b && b.data && typeof b.data === 'object' ? b.data : {};
    if (c.type === 'owner.get' || c.type === 'owner.set') {
      const o = s.owner;
      if (!b.ok) { if (c.type === 'owner.set') o.set = { id: c.id, st: 'failed', note: txt(b.error || 'It did not work.', 120), at: now() }; return; }
      const man = cleanManifest(d.manifest); if (man) o.manifest = man;
      if (o.manifest && d.values) o.values = cleanValues(o.manifest, d.values);
      o.at = now(); if (c.type === 'owner.set') o.set = { id: c.id, st: 'done', note: '', at: now() };
      return;
    }
    if (!b.ok) { if (c.type === 'group.set' && c.args && reH.test(String(c.args.h))) s.set.set(c.args.h, { id: c.id, st: 'failed', note: txt(b.error || 'It did not work.', 120), at: now() }); return; }
    if (c.type === 'groups') {
      const man = cleanManifest(d.manifest); if (man) s.manifest = man;
      s.on = d.on !== false; s.at = now();
      s.list = (Array.isArray(d.list) ? d.list : []).slice(0, 200).filter((g) => g && reH.test(String(g.h))).map((g) => ({ h: g.h, name: txt(g.name, 100) || '(no name)', size: Number.isInteger(g.size) && g.size >= 0 && g.size < 1e6 ? g.size : 0, adm: (Array.isArray(g.adm) ? g.adm : []).filter((a) => reAdm.test(String(a))).slice(0, 10) }));
      const keep = new Set(s.list.map((g) => g.h)); for (const k of [...s.groups.keys()]) if (!keep.has(k)) { s.groups.delete(k); s.set.delete(k); }
    } else if ((c.type === 'group.get' || c.type === 'group.set') && s.manifest && reH.test(String(d.h || (c.args && c.args.h)))) {
      const hd = String(d.h || c.args.h), old = s.groups.get(hd) || {};
      const values = d.values ? { ...(old.values || {}), ...cleanValues(s.manifest, d.values) } : old.values || {};   // a group admin's answer has no owner-only values: the old ones stay
      s.groups.set(hd, { at: now(), name: d.name !== undefined ? txt(d.name, 100) : old.name || '', size: Number.isInteger(d.size) ? d.size : old.size || 0, botAdmin: d.botAdmin !== undefined ? !!d.botAdmin : !!old.botAdmin, noStrict: d.noStrict !== undefined ? d.noStrict === true : !!old.noStrict, values, log: d.log !== undefined ? cleanLog(d.log) : old.log || null });
      if (c.type === 'group.set') s.set.set(hd, { id: c.id, st: 'done', note: '', at: now() });
    }
  }

  // what the page shows
  // adm: the id of an invited group admin, or null for the owner. An admin sees only the groups they admin and no owner-only module or value.
  function view(rec, hd, adm) {
    const s = snapOf(rec.id), out = { at: s.at, on: s.on, manifest: s.manifest, list: s.list, now: now(), asked: s.asked };
    if (adm) {
      out.admin = true;
      out.list = s.list.filter((g) => g.adm.includes(adm)).map((g) => ({ h: g.h, name: g.name, size: g.size }));
      if (s.manifest) out.manifest = { ...s.manifest, modules: s.manifest.modules.filter((m) => !m.ownerOnly) };
    }
    if (hd && reH.test(hd)) {
      if (adm && !out.list.some((g) => g.h === hd)) { out.group = null; out.set = null; return out; }
      const g = s.groups.get(hd);
      if (g && adm) { const { values, ...rest } = g, fm = s.manifest ? fieldMap(s.manifest, true) : {}; out.group = { h: hd, ...rest, values: Object.fromEntries(Object.entries(values || {}).filter(([k]) => fm[k])) }; }
      else out.group = g ? { h: hd, ...g } : null;
      const st = s.set.get(hd); out.set = st || null;
    }
    return out;
  }
  // ask the bot (reads are not written to the audit list: they change nothing)
  function ask(rec, type, args) { s_ask(rec); return h.enqueue(rec, type, args, null, ''); }
  function s_ask(rec) { snapOf(rec.id).asked = now(); }

  function refresh(rec, hd, adm) {
    const s = snapOf(rec.id), t = now();
    if (t - (s.refreshAt || 0) < 2000) return { status: 200, json: { ok: true } };   // already asked a moment ago
    s.refreshAt = t;
    const l = h.pendingReads(rec); if (l >= 4) return { status: 429, error: 'Wait a moment.' };
    ask(rec, 'groups', {});
    if (hd !== undefined) { if (!reH.test(String(hd))) return { status: 400, error: 'Bad group.' }; ask(rec, 'group.get', adm ? { h: hd, by: adm } : { h: hd }); }
    return { status: 200, json: { ok: true } };
  }
  function get(rec, hd, adm) {
    if (!reH.test(String(hd))) return { status: 400, error: 'Bad group.' };
    const s = snapOf(rec.id), t = now();
    if (adm && !s.list.some((g) => g.h === hd && g.adm.includes(adm))) return { status: 403, error: 'You are not an admin of that group.' };
    if (t - (s.getAt || 0) < 1500) return { status: 200, json: { ok: true } };
    s.getAt = t;
    if (h.pendingReads(rec) >= 4) return { status: 429, error: 'Wait a moment.' };
    ask(rec, 'group.get', adm ? { h: hd, by: adm } : { h: hd });
    return { status: 200, json: { ok: true } };
  }
  function set(rec, acct, dev, hd, values, adm, who) {
    const s = snapOf(rec.id);
    if (adm && !s.list.some((g) => g.h === hd && g.adm.includes(adm))) return { status: 403, error: 'You are not an admin of that group.' };
    if (!reH.test(String(hd)) || !s.manifest) return { status: 400, error: 'Open the group again first.' };
    if (!values || typeof values !== 'object' || Array.isArray(values)) return { status: 400, error: 'Nothing to save.' };
    const fm = fieldMap(s.manifest, !!adm), keys = Object.keys(values), clean = {};
    if (!keys.length || keys.length > 20) return { status: 400, error: 'Nothing to save.' };
    for (const k of keys) { const f = Object.prototype.hasOwnProperty.call(fm, k) ? fm[k] : null; const v = f ? cleanValue(f, values[k]) : undefined; if (v === undefined) return { status: 400, error: 'One of the values is not allowed. Nothing was saved.' }; clean[k] = v; }
    const g = s.groups.get(hd), name = g ? g.name : '';
    const r = h.sendWrite(rec, acct, dev, 'group.set', adm ? { h: hd, set: clean, by: adm } : { h: hd, set: clean }, `${name || 'a group'}: ${Object.keys(clean).join(', ')}`.slice(0, 120));
    if (r.status === 200) s.set.set(hd, { id: r.json.id, st: 'sent', note: '', at: now() });
    return r;
  }
  // the owner's own settings page uses the same form, shaped like a group with one fixed handle
  function ownerView(rec) {
    const s = snapOf(rec.id), o = s.owner;
    return { at: o.at, on: true, manifest: o.manifest, list: [], now: now(), asked: s.asked, group: o.at && o.manifest ? { h: 'owner', name: 'Bot settings', size: 0, botAdmin: true, at: o.at, values: o.values } : null, set: o.set };
  }
  function ownerRefresh(rec) {
    const s = snapOf(rec.id), t = now();
    if (t - (s.ownerAt || 0) < 1500) return { status: 200, json: { ok: true } };
    s.ownerAt = t;
    if (h.pendingReads(rec) >= 4) return { status: 429, error: 'Wait a moment.' };
    ask(rec, 'owner.get', {});
    return { status: 200, json: { ok: true } };
  }
  function ownerSet(rec, acct, dev, values) {
    const o = snapOf(rec.id).owner;
    if (!o.manifest) return { status: 400, error: 'Open the page again first.' };
    if (!values || typeof values !== 'object' || Array.isArray(values)) return { status: 400, error: 'Nothing to save.' };
    const fm = fieldMap(o.manifest), keys = Object.keys(values), clean = {};
    if (!keys.length || keys.length > 20) return { status: 400, error: 'Nothing to save.' };
    for (const k of keys) { const f = Object.prototype.hasOwnProperty.call(fm, k) ? fm[k] : null; const v = f ? cleanValue(f, values[k]) : undefined; if (v === undefined) return { status: 400, error: 'One of the values is not allowed. Nothing was saved.' }; clean[k] = v; }
    if (JSON.stringify(clean).length > MAX_SET) return { status: 400, error: 'That is too much to save at once. Make it shorter, or save one section at a time.' };
    const r = h.sendWrite(rec, acct, dev, 'owner.set', { set: clean }, `bot settings: ${keys.join(', ')}`.slice(0, 120));
    if (r.status === 200) o.set = { id: r.json.id, st: 'sent', note: '', at: now() };
    return r;
  }
  const forget = (botId) => { snaps.delete(botId); };
  return { onResult, view, refresh, get, set, ownerView, ownerRefresh, ownerSet, forget, GROUP_CMDS, _: { snaps } };
}

module.exports = { createGroups, cleanLog, cleanManifest, cleanValue, cleanValues, GROUP_CMDS };
