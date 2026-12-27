/* Dashboard, group pages (v3.41.0). Loaded before dashboard.js, which passes in its helpers (el, api, msg, ago, head, show).
   The form is built from the manifest the bot sends: the page knows no setting by name, so a new setting in the bot appears here by itself.
   Everything is put on the page as text. The page only ever knows a group's name, size and an opaque handle. */
(function () {
  'use strict';
  var DEFAULTS = { welcome: '👋 Welcome @user to *{group}*!\n👥 You are member #{count}.', goodbye: '🚪 @user has left *{group}*. Goodbye! 👋' };
  var OPT = { off: 'Off', delete: 'Delete the message', warn: 'Warn the person', kick: 'Remove the person', lock: 'Lock the group' };

  function create(c, opts) {
    var el = c.el, api = c.api, st = null, owner = !!(opts && opts.owner);   // st: { botId, snap, hd, mod, draft, note, busy, asking, lastGet }

    function ready() { return st && st.snap; }
    function manifest() { return st && st.snap && st.snap.manifest; }
    function cur() { var g = st && st.snap && st.snap.group; return g || null; }
    function dirtyKeys() {
      var g = cur(), out = [];
      if (!g) return out;
      Object.keys(st.draft).forEach(function (k) { if (JSON.stringify(st.draft[k]) !== JSON.stringify(g.values[k])) out.push(k); });
      return out;
    }
    function fieldOf(key) { var f = null; (manifest() ? manifest().modules : []).forEach(function (m) { m.fields.forEach(function (x) { if (x.key === key) f = x; }); }); return f; }
    function value(f) { var g = cur(), v = st.draft[f.key] !== undefined ? st.draft[f.key] : (g && g.values[f.key]); return v === undefined ? (f.type === 'toggle' ? false : f.type === 'words' || f.type === 'pairs' || f.type === 'list' ? [] : f.type === 'number' ? f.min : f.type === 'select' ? f.options[0] : '') : v; }

    // ---------- loading ----------
    function load() {
      if (!st) return Promise.resolve();
      return api(owner ? '/api/dash/owner/' + st.botId : '/api/dash/groups/' + st.botId + (st.hd ? '/' + st.hd : '')).then(function (r) {
        if (!st) return;
        if (r.status === 401) return c.signedOut();
        if (!r.ok) { st.note = c.note((r.json && r.json.error) || 'Could not load.', true); return c.redraw(); }
        st.snap = r.json;
        if (st.hd && !st.checked && fresh()) { st.checked = true; st.opening = false; st.note = null; }
        else if (st.opening && !st.hd && r.json.at) st.opening = false;
        settleSave(); c.redraw();
      }).catch(function () { if (st) { st.note = c.note('Could not reach the site. Retrying…', true); c.redraw(); } });
    }
    function ask(hd) {
      if (!st) return;
      st.asking = Date.now();
      var p = owner ? api('/api/dash/owner', { botId: st.botId }) : hd ? api('/api/dash/group-get', { botId: st.botId, h: hd }) : api('/api/dash/groups', { botId: st.botId });
      return p.then(function (r) {
        if (!r.ok) { st.note = c.note((r.json && r.json.error) || 'Could not ask the bot.', true); c.redraw(); }
      }).catch(function () {});
    }
    // while something is on its way from the bot the page looks every moment, not every few seconds
    var chasing = null;
    function fresh() { var s = st && st.snap; var g = s && s.group; return !!(g && g.at && s.asked && g.at >= s.asked - 100); }
    function chase() {
      clearTimeout(chasing); var tries = 0;
      (function look() {
        chasing = setTimeout(function () {
          if (!st || ++tries > 40 || (!st.saving && !st.opening && st.checked)) return;
          Promise.resolve(load()).then(look);
        }, tries < 12 ? 600 : 1500);
      })();
    }
    function settleSave() {
      if (!st.saving) return;
      var s = st.snap.set;
      if (!s || s.id !== st.saving) return;
      if (s.st === 'done') { st.note = c.note('Saved. The bot has applied it.'); st.draft = {}; st.saving = null; }
      else if (s.st === 'failed') { var part = /^Saved, but/.test(s.note || ''); st.note = c.note((s.note || 'The bot did not save it.') + (part ? '' : ' Nothing was changed.'), true); if (part) st.draft = {}; st.saving = null; }
    }
    function open(botId) { st = { opening: owner, botId: botId, snap: null, hd: owner ? 'owner' : null, mod: owner ? 'status' : 'overview', draft: {}, note: c.msg(owner ? 'Asking the bot for its settings…' : 'Asking the bot for its groups…') }; c.redraw(); Promise.resolve(ask(st.hd)).then(function () { load(); chase(); }); }
    function close() { st = null; }
    function tick() {   // called every few seconds while the page is open
      if (!st) return;
      var a = document.activeElement, typing = a && c.box.contains(a) && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || a.tagName === 'SELECT');
      if (st.hd && !st.saving && Date.now() - (st.asking || 0) > 12000) ask(st.hd);   // picks up changes made in WhatsApp
      if (typing) return;
      return load();
    }

    // ---------- pieces ----------
    function control(f) {
      // nothing can be changed until the bot has sent what is really set now, so an old value is never saved over a newer one
      var v = value(f), can = st.snap.supported && st.snap.online && st.snap.control && !st.snap.paused && st.snap.remote && !st.saving && st.checked;
      var dis = can ? null : 'disabled';
      if (f.type === 'toggle') {
        var b = el('button', { class: 'dh-switch' + (v ? ' on' : ''), type: 'button', role: 'switch', 'aria-checked': v ? 'true' : 'false', 'aria-label': f.label, disabled: dis });
        b.addEventListener('click', function () { st.draft[f.key] = !value(f); c.redraw(); });
        return b;
      }
      if (f.type === 'select') {
        var s = el('select', { class: 'dh-input', 'aria-label': f.label, disabled: dis });
        // an invited group admin cannot pick the modes that remove members or lock the group unless the owner allowed it for this group
        var noStrict = !owner && st.snap && st.snap.admin && cur() && cur().noStrict;
        f.options.forEach(function (o) { if (noStrict && (o === 'kick' || o === 'lock') && o !== v) return; var op = el('option', { value: o, text: (f.labels && f.labels[f.options.indexOf(o)]) || OPT[o] || o }); if (o === v) op.selected = true; s.appendChild(op); });
        s.addEventListener('change', function () { st.draft[f.key] = s.value; s.blur(); c.redraw(); });
        return s;
      }
      if (f.type === 'number') {
        var n = el('input', { class: 'dh-input', type: 'number', min: String(f.min), max: String(f.max), step: '1', value: String(v), 'aria-label': f.label, disabled: dis });
        n.addEventListener('input', function () { var x = n.value === '' ? NaN : Number(n.value); st.draft[f.key] = Number.isInteger(x) ? x : v; markBar(); });
        n.addEventListener('change', function () { c.redraw(); });
        return n;
      }
      if (f.type === 'text' && f.max <= 120) {   // a short value: one line
        var one = el('input', { class: 'dh-input', type: 'text', maxlength: String(f.max), 'aria-label': f.label, disabled: dis }); one.value = String(v);
        one.addEventListener('input', function () { st.draft[f.key] = one.value; markBar(); });
        return one;
      }
      if (f.type === 'text') {
        var t = el('textarea', { class: 'dh-input dh-area', rows: '4', maxlength: String(f.max), 'aria-label': f.label, disabled: dis }); t.value = String(v);
        t.addEventListener('input', function () { st.draft[f.key] = t.value; markBar(); var p = document.getElementById('dh-pv-' + f.key); if (p) p.textContent = preview(f, t.value); });
        return t;
      }
      if (f.type === 'pairs') return pairs(f, dis);
      if (f.type === 'list') return removable(f, dis);
      var w = el('textarea', { class: 'dh-input dh-area', rows: '6', 'aria-label': f.label, placeholder: f.what === 'numbers' ? 'One number per line, e.g. 2348012345678' : 'One word or phrase per line', disabled: dis }); w.value = (v || []).join('\n');
      w.addEventListener('input', function () { st.draft[f.key] = w.value.split('\n').map(function (x) { return x.trim(); }).filter(Boolean); markBar(); });
      return w;
    }
    // word and reply, one box each; the reply may have several lines
    function pairs(f, dis) {
      var rows = value(f).map(function (p) { return [p[0], p[1]]; }), box = el('div', { class: 'dh-pairs' });
      var keep = function () { st.draft[f.key] = rows; markBar(); };
      rows.forEach(function (p, i) {
        var k = el('input', { class: 'dh-input', type: 'text', maxlength: String(f.kmax), 'aria-label': f.klabel, placeholder: f.klabel, disabled: dis }); k.value = p[0];
        var v = el('textarea', { class: 'dh-input dh-area', rows: '2', maxlength: String(f.vmax), 'aria-label': f.vlabel, placeholder: f.vlabel, disabled: dis }); v.value = p[1];
        k.addEventListener('input', function () { p[0] = k.value; keep(); });
        v.addEventListener('input', function () { p[1] = v.value; keep(); });
        box.appendChild(el('div', { class: 'dh-pair' }, k, v, el('button', { class: 'dh-btn', type: 'button', text: 'Remove', disabled: dis, onclick: function () { rows.splice(i, 1); st.draft[f.key] = rows; c.redraw(); } })));
      });
      if (!rows.length) box.appendChild(el('small', { text: 'None yet.' }));
      if (rows.length < f.max) box.appendChild(el('button', { class: 'dh-btn', type: 'button', text: f.addLabel || 'Add a reply', disabled: dis, onclick: function () { rows.push(['', '']); st.draft[f.key] = rows; c.redraw(); } }));
      return box;
    }
    // what is there now, each with a Remove button; nothing goes until Save is pressed
    function removable(f, dis) {
      var gone = value(f), box = el('div', { class: 'dh-pairs' });
      (f.items || []).forEach(function (it) {
        var off = gone.indexOf(it.id) !== -1;
        box.appendChild(el('div', { class: 'dh-pair' + (off ? ' dh-gone' : '') }, el('b', { text: it.title }), el('p', { text: it.text }),
          f.readonly ? null : el('button', { class: 'dh-btn', type: 'button', text: off ? 'Keep it' : 'Remove', disabled: dis, onclick: function () { st.draft[f.key] = off ? gone.filter(function (x) { return x !== it.id; }) : gone.concat(it.id); c.redraw(); } })));
      });
      if (!(f.items || []).length) box.appendChild(el('small', { text: 'None.' }));
      return box;
    }
    // rows left completely empty are not sent
    function filled(list) { return list.filter(function (p) { return p[0].trim() || p[1].trim(); }); }
    function preview(f, text) {
      var g = cur() || {}, t = String(text || '').trim() || DEFAULTS[f.preview] || '';
      return t.replace(/@user/g, '@Ada').replace(/\{group\}/g, g.name || 'Your group').replace(/\{count\}/g, String((g.size || 0) + 1));
    }
    function fieldRow(f) {
      var row = el('div', { class: 'dh-field dh-frow' + (f.type === 'toggle' ? ' tog' : '') });
      if (f.type === 'toggle') { row.appendChild(el('div', null, el('label', { text: f.label }), f.hint ? el('small', { text: f.hint }) : null)); row.appendChild(control(f)); return row; }
      row.appendChild(el('label', { text: f.label + (f.unit ? ' (' + f.unit + ')' : '') }));
      row.appendChild(control(f));
      if (f.type === 'number') row.appendChild(el('small', { text: f.min + ' to ' + f.max }));
      if (f.type === 'words' && f.what !== 'numbers') row.appendChild(el('small', { text: 'Up to ' + f.max + ' entries, ' + f.itemMin + ' to ' + f.itemMax + ' letters each.' }));
      if (f.hint) row.appendChild(el('small', { text: f.hint }));
      if (f.preview) row.appendChild(el('div', { class: 'dh-pv' }, el('span', { text: 'Preview' }), el('p', { id: 'dh-pv-' + f.key, text: preview(f, value(f)) })));
      return row;
    }
    function markBar() { var n = dirtyKeys().length, b = document.getElementById('dh-bar'); if (b) b.className = 'dh-bar' + (n ? ' show' : ''); var t = document.getElementById('dh-bar-t'); if (t) t.textContent = n ? 'You have unsaved changes (' + n + ').' : ''; }
    // the same rules the site and the bot check, so a mistake is explained before anything is sent
    function problem(set) {
      var keys = Object.keys(set), i, f, v, j;
      for (i = 0; i < keys.length; i++) {
        f = fieldOf(keys[i]); v = set[keys[i]]; if (!f) continue;
        if (f.type === 'number' && !(Number.isInteger(v) && v >= f.min && v <= f.max)) return f.label + ' must be a whole number from ' + f.min + ' to ' + f.max + '.';
        if (f.type === 'text' && String(v).length > f.max) return f.label + ' is too long (at most ' + f.max + ' characters).';
        if (f.type === 'pairs') {
          var seen = {}, size = 0;
          for (j = 0; j < v.length; j++) {
            var k = v[j][0].trim().toLowerCase().replace(/\s+/g, ' ');
            if (!k || !v[j][1].trim()) return 'Fill both boxes of every row in "' + f.label + '", or remove the row.';
            if (seen['$' + k]) return '"' + k.slice(0, 20) + '" is there twice in "' + f.label + '".';
            seen['$' + k] = true; size += k.length + v[j][1].trim().length;
          }
          if (size > f.total) return f.label + ' is too long altogether. Make some replies shorter.';
        }
        if (f.type === 'words') {
          if (v.length > f.max) return f.label + ' can have at most ' + f.max + ' entries.';
          for (j = 0; j < v.length; j++) if (v[j].length < f.itemMin || v[j].length > f.itemMax) return 'Each entry in "' + f.label + '" must be ' + f.itemMin + ' to ' + f.itemMax + ' letters. Check "' + v[j].slice(0, 20) + '".';
        }
      }
      return '';
    }
    function saveBar() {
      var n = dirtyKeys().length;
      var save = el('button', { class: 'dh-btn main', type: 'button', text: st.saving ? 'Saving…' : 'Save changes', disabled: st.saving ? 'disabled' : null });
      save.addEventListener('click', function () {
        var set = {}; dirtyKeys().forEach(function (k) { var f = fieldOf(k); set[k] = f && f.type === 'pairs' ? filled(st.draft[k]) : st.draft[k]; });
        if (!Object.keys(set).length) return;
        var why = problem(set);
        if (why) { st.note = c.note(why, true); return c.redraw(); }
        st.note = c.note('Sent. The bot is saving it… this can take a few seconds.');
        api(owner ? '/api/dash/owner-set' : '/api/dash/group-set', owner ? { botId: st.botId, set: set } : { botId: st.botId, h: st.hd, set: set }).then(function (r) {
          if (!r.ok) { st.note = c.note((r.json && r.json.error) || 'Could not save.', true); return c.redraw(); }
          st.saving = r.json.id; c.redraw(); load(); chase();
        }).catch(function () { st.note = c.note('Could not reach the site. Try again.', true); c.redraw(); });
      });
      var undo = el('button', { class: 'dh-btn', type: 'button', text: 'Discard', onclick: function () { st.draft = {}; st.note = null; c.redraw(); } });
      return el('div', { class: 'dh-bar' + (n ? ' show' : ''), id: 'dh-bar', role: 'region', 'aria-label': 'Unsaved changes' }, el('span', { id: 'dh-bar-t', text: n ? 'You have unsaved changes (' + n + ').' : '' }), el('div', { class: 'dh-btns' }, undo, save));
    }
    var KIND = { delete: 'Message deleted', warn: 'Member warned', remove: 'Member removed', failed: 'Could not remove a member' };
    function feed() {
      var g = cur(), l = g && g.log, out = [];
      if (!l) return [c.msg('No activity has been read yet. It appears after the next refresh.')];
      var w = l.week;
      out.push(el('div', { class: 'dh-facts' }, c.fact('Deleted (7 days)', String(w.delete)), c.fact('Warned', String(w.warn)), c.fact('Removed', String(w.remove))));
      if (w.failed) out.push(c.msg('The bot could not remove someone ' + w.failed + ' time(s) this week. It usually needs to be made an admin.', true));
      out.push(el('h3', { class: 'dh-h3', text: 'Latest' }));
      out.push(l.items.length ? el('ul', { class: 'dh-list' }, l.items.map(function (e) { return el('li', null, el('span', { text: KIND[e.k] + (e.r ? ' · ' + e.r : '') }), el('small', { text: c.ago(e.t, st.snap.now) })); })) : el('p', { text: 'Nothing yet. The log starts when the bot is updated and keeps 30 days. It never stores who it was.' }));
      return out;
    }
    function overview() {
      var g = cur(), m = manifest();
      var out = [el('div', { class: 'dh-facts' }, c.fact('Members', String(g.size)), c.fact('Bot is admin', g.botAdmin ? 'Yes' : 'No'), c.fact('Last read', c.ago(g.at, st.snap.now)))];
      if (!g.botAdmin) out.push(c.msg('The bot is not an admin here. It can still send messages, but it cannot delete messages or remove people until it is made an admin.', true));
      var on = [];
      m.modules.forEach(function (mod) { mod.fields.forEach(function (f) { var v = g.values[f.key]; if ((f.type === 'select' && v && v !== 'off') || (f.type === 'toggle' && v === true)) on.push(mod.title + ': ' + f.label + (f.type === 'select' ? ' – ' + (OPT[v] || v) : '')); }); });
      out.push(el('h3', { class: 'dh-h3', text: 'Switched on' }));
      out.push(on.length ? el('ul', { class: 'dh-list' }, on.map(function (x) { return el('li', null, el('span', { text: x })); })) : el('p', { text: 'Nothing is switched on in this group yet. Pick a module on the left.' }));
      return out;
    }

    // ---------- the two screens ----------
    function picker() {
      var s = st.snap, out = [];
      if (!s) return [st.note || c.msg('Loading…')];
      if (!s.supported) return [c.msg('Update the bot to version 2.2.2 or newer to manage groups here. It is on ' + (s.version || 'an unknown version') + ' now.', true)];
      if (!s.at) out.push(c.msg('Asking the bot for its groups… this can take up to a minute.'));
      else if (!s.on) out.push(c.msg('The bot owner has hidden groups from the dashboard. In WhatsApp, send ".dashboard groups on" to show them.', true));
      else if (!s.list.length) out.push(c.msg('The bot is not in any group that can be shown here.'));
      if (st.note) out.push(st.note);
      var head = el('div', { class: 'dh-row' }, el('div', null, el('h2', { text: 'Your groups' }), el('p', { text: s.at ? 'List taken ' + c.ago(s.at, s.now) + '. WhatsApp can be slow to list groups.' : '' })),
        el('button', { class: 'dh-btn', type: 'button', text: 'Refresh', onclick: function () { st.note = null; ask(); } }));
      var card = el('div', { class: 'dh-card' }, head);
      (s.list || []).forEach(function (g) {
        card.appendChild(el('button', { class: 'dh-gitem', type: 'button', 'data-k': g.h, onclick: function () { st.hd = g.h; st.mod = 'overview'; st.draft = {}; st.note = null; st.snap.group = null; st.checked = false; st.note = c.msg('Checking what is set now…'); c.redraw(); Promise.resolve(ask(g.h)).then(function () { load(); chase(); }); } },
          el('span', { class: 'dh-gname', text: g.name }), el('span', { class: 'dh-gsize', text: g.size + ' members' })));
      });
      out.push(card);
      return out;
    }
    function groupPage() {
      var s = st.snap, g = cur(), m = manifest(), out = [];
      var listed = (s.list || []).filter(function (x) { return x.h === st.hd; })[0];
      out.push(el('div', { class: 'dh-btns top' }, el('button', { class: 'dh-btn', type: 'button', text: owner ? (c.backText || '← Back to the bot') : '← All groups', onclick: function () { if (dirtyKeys().length && !window.confirm('Leave without saving your changes?')) return; if (owner) return c.back(); st.hd = null; st.draft = {}; st.note = null; c.redraw(); load(); } })));
      if (!s.online) out.push(c.msg('The bot is offline, so changes are not possible. This page updates by itself when it is back.', true));
      else if (!s.control || s.paused || !s.remote) out.push(c.msg('Remote control is off for this bot, so changes are not possible.', true));
      if (st.note) out.push(st.note);
      if (!g || !m) { out.push(c.msg('Reading ' + (listed ? listed.name : 'the group') + ' from the bot…')); return out; }
      var side = el('div', { class: 'dh-side', role: 'tablist' });
      m.modules.forEach(function (mod) {
        var b = el('button', { class: 'dh-sidebtn', type: 'button', role: 'tab', 'aria-selected': st.mod === mod.id ? 'true' : 'false', text: mod.title });
        b.addEventListener('click', function () { st.mod = mod.id; c.redraw(); });
        side.appendChild(b);
      });
      var mod = m.modules.filter(function (x) { return x.id === st.mod; })[0] || m.modules[0];
      var body = el('div', { class: 'dh-card dh-main' }, el('h2', { text: mod.id === 'overview' ? g.name : mod.title }), el('p', { text: mod.about }));
      if (mod.id === 'overview') overview().forEach(function (n) { body.appendChild(n); });
      else if (mod.feed) feed().forEach(function (n) { body.appendChild(n); });
      else mod.fields.forEach(function (f) { var other = f.showIf && fieldOf(f.showIf[0]); if (!other || value(other) === f.showIf[1]) body.appendChild(fieldRow(f)); });
      out.push(el('div', { class: 'dh-groupwrap' }, side, body));
      out.push(el('p', { class: 'dh-small', text: 'Read ' + c.ago(g.at, s.now) + '. A change made in WhatsApp shows here within a few seconds.' }));
      out.push(saveBar());
      return out;
    }
    function render() {
      if (!st) return [];
      var back = (c.noBack ? null : el('div', { class: 'dh-btns top' }, el('button', { class: 'dh-btn', type: 'button', text: c.backText || '← Back to the bot', onclick: c.back })));
      if (st.hd && st.snap && st.snap.supported) return groupPage();
      if (owner && st.snap && !st.snap.supported) return [back, c.msg('Update the bot to version 2.2.4 or newer to change its settings here. It is on ' + (st.snap.version || 'an unknown version') + ' now.', true)];
      if (owner) return [back, st.note || c.msg('Loading…')];
      return [back].concat(picker());
    }
    return { open: open, close: close, tick: tick, render: render, active: function () { return !!st; }, _: function () { return st; } };
  }
  window.TFGroups = { create: create };
})();
