/* Dashboard, Plugins page (v3.47.0): the installed plugins, the store, installing after a permission check. Loaded before dashboard.js,
   which passes in its helpers. Everything is put on the page as text. */
(function () {
  'use strict';
  var RISK = { low: 'Low', medium: 'Medium', high: 'High' };

  function create(c) {
    var el = c.el, api = c.api, st = null;   // st: { botId, snap, note, asked, q, confirm, sig }

    function can() { var s = st && st.snap; return !!(s && s.supported && s.online && s.control && !s.paused && s.remote); }
    function sig(s) { var x = {}; for (var k in s) if (k !== 'now') x[k] = s[k]; return JSON.stringify(x); }
    function load() {
      if (!st) return Promise.resolve();
      return api('/api/dash/plugins/' + st.botId).then(function (r) {
        if (!st) return;
        if (r.status === 401) return c.signedOut();
        if (!r.ok) { st.note = c.note((r.json && r.json.error) || 'Could not load.', true); return c.redraw(); }
        var changed = !st.snap || sig(r.json) !== st.sig; st.snap = r.json; st.sig = sig(r.json);
        if (changed) c.redraw();
      }).catch(function () {});
    }
    function ask() { if (st) api('/api/dash/plugins', { botId: st.botId, action: 'list' }).catch(function () {}); }
    function open(botId) { st = { botId: botId, snap: null, note: c.msg('Asking the bot…'), asked: Date.now(), q: '', confirm: '' }; c.redraw(); ask(); load(); }
    function close() { st = null; }
    function tick() {
      if (!st) return;
      var a = document.activeElement, typing = a && c.box.contains(a) && a.tagName === 'INPUT';
      if (Date.now() - st.asked > 6000) { st.asked = Date.now(); ask(); }
      if (typing) return;
      return load();
    }
    function act(body, ok) {
      body.botId = st.botId;
      return api('/api/dash/plugins-do', body).then(function (r) {
        st.note = r.ok ? c.note(ok || 'Sent. The bot is doing it…') : c.note((r.json && r.json.error) || 'Could not do that.', true);
        c.redraw(); st.asked = 0; if (r.ok) { ask(); setTimeout(load, 800); setTimeout(load, 2500); }
      }).catch(function () { st.note = c.note('Could not reach the site. Try again.', true); c.redraw(); });
    }
    function searchStore() {
      api('/api/dash/plugins', { botId: st.botId, action: 'store', q: st.q || '' }).then(function (r) {
        st.note = r.ok ? c.note('Asking the store…') : c.note((r.json && r.json.error) || 'Could not do that.', true); c.redraw();
        if (r.ok) { setTimeout(load, 900); setTimeout(load, 2500); setTimeout(load, 5000); }
      }).catch(function () { st.note = c.note('Could not reach the site. Try again.', true); c.redraw(); });
    }
    var dis = function () { return can() ? null : 'disabled'; };

    function installedCard() {
      var s = st.snap, card = el('div', { class: 'dh-card' }, el('h2', { text: 'Installed plugins' }));
      if (!s.running) card.appendChild(c.msg('Plugins are not running on this bot right now.', true));
      if (!s.items.length) { card.appendChild(el('p', { text: 'No plugins are installed yet. Look in the store below.' })); return card; }
      s.items.forEach(function (p) {
        var row = el('div', { class: 'dh-field', 'data-k': p.id }, el('b', { text: p.name + ' ' + p.version }));
        row.appendChild(el('small', { text: (p.on ? 'On' : 'Off' + (p.reason ? ' (' + p.reason + ')' : '')) + (p.comes ? ' · comes with the bot' : '') + (p.store ? ' · from the store' : '') }));
        if (p.about) row.appendChild(el('p', { text: p.about }));
        if (p.commands.length) row.appendChild(el('small', { text: 'Commands: ' + p.commands.join(', ') }));
        row.appendChild(el('small', { text: 'Allowed to: ' + (p.allowed.length ? p.allowed.join(', ') : 'nothing special') }));
        var btns = el('div', { class: 'dh-btns' });
        if (p.on) btns.appendChild(el('button', { class: 'dh-btn', type: 'button', text: 'Turn off', disabled: dis(), onclick: function () { act({ action: 'disable', id: p.id }, 'Turning it off…'); } }));
        else btns.appendChild(el('button', { class: 'dh-btn main', type: 'button', text: 'Turn on', disabled: dis(), onclick: function () { act({ action: 'enable', id: p.id }, 'Turning it on…'); } }));
        if (!p.comes) btns.appendChild(c.sure('Remove', 'Tap again to remove', 'bad', function () { act({ action: 'remove', id: p.id }, 'Removing it…'); }));
        row.appendChild(btns); card.appendChild(row);
      });
      return card;
    }
    function prepCard() {
      var p = st.snap.prep; if (!p) return null;
      var card = el('div', { class: 'dh-card' }, el('h2', { text: (p.update ? 'Update ' : 'Install ') + p.name + ' ' + p.version + '?' }));
      if (p.by) card.appendChild(el('small', { text: 'By ' + p.by }));
      if (p.about) card.appendChild(el('p', { text: p.about }));
      if (p.commands.length) card.appendChild(el('small', { text: 'Commands: ' + p.commands.join(', ') }));
      card.appendChild(el('b', { text: 'It asks to:' }));
      var ul = el('ul', { class: 'dh-list' });
      p.asks.forEach(function (a) { ul.appendChild(el('li', { class: 'dh-risk-' + a.risk, text: RISK[a.risk] + ': ' + a.text })); });
      card.appendChild(ul);
      card.appendChild(el('small', { text: 'A plugin runs inside the bot with only these permissions. Type its name to confirm. This check runs out after a few minutes, and the bot will tell you in WhatsApp.' }));
      var inp = el('input', { class: 'dh-input', type: 'text', autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Type the plugin name to confirm', placeholder: p.id, maxlength: '41' }); inp.value = st.confirm || '';
      inp.addEventListener('input', function () { st.confirm = inp.value; });
      card.appendChild(inp);
      card.appendChild(el('div', { class: 'dh-btns' }, el('button', { class: 'dh-btn main', type: 'button', 'data-k': p.id + ' ' + p.code, text: p.update ? 'Update' : 'Install', disabled: dis(), onclick: function () {
        if ((inp.value || '').trim() !== p.id) { st.note = c.note('Type the plugin name (' + p.id + ') to confirm.', true); return c.redraw(); }
        act({ action: 'install', id: p.id, code: p.code, confirm: inp.value.trim() }, 'Installing…').then(function () { st.confirm = ''; });
      } })));
      return card;
    }
    function storeCard() {
      var s = st.snap, card = el('div', { class: 'dh-card' }, el('h2', { text: 'Plugin store' }), el('p', { text: 'Plugins from the TurboFex store are checked and signed. You see what a plugin asks for before anything is installed.' }));
      if (!s.store) { card.appendChild(c.msg('The plugin store is not open for this bot yet.', true)); return card; }
      var q = el('input', { class: 'dh-input', type: 'text', autocomplete: 'off', 'aria-label': 'Search the store', placeholder: 'Search by name (leave empty to see all)', maxlength: '40' }); q.value = st.q || '';
      q.addEventListener('input', function () { st.q = q.value; });
      q.addEventListener('keydown', function (e) { if (e.key === 'Enter') searchStore(); });
      card.appendChild(q);
      card.appendChild(el('div', { class: 'dh-btns' }, el('button', { class: 'dh-btn main', type: 'button', text: 'Search the store', disabled: dis(), onclick: searchStore })));
      if (s.listNote) card.appendChild(c.msg(s.listNote, true));
      (s.list || []).forEach(function (p) {
        var row = el('div', { class: 'dh-field', 'data-k': p.id }, el('b', { text: p.name + ' ' + p.version }), el('small', { text: p.by ? 'By ' + p.by : '' }), el('p', { text: p.about }));
        row.appendChild(el('div', { class: 'dh-btns' }, p.have ? el('small', { text: 'Installed' }) : el('button', { class: 'dh-btn', type: 'button', text: 'See what it asks for', disabled: dis(), onclick: function () { st.confirm = ''; act({ action: 'prepare', id: p.id }, 'The bot is checking the plugin…'); } })));
        card.appendChild(row);
      });
      return card;
    }

    function render() {
      if (!st) return [];
      var back = (c.noBack ? null : el('div', { class: 'dh-btns top' }, el('button', { class: 'dh-btn', type: 'button', text: c.backText || '← Back to the bot', onclick: c.back })));
      var s = st.snap;
      if (!s) return [back, st.note];
      if (!s.supported) return [back, c.msg('Update the bot to version 2.2.8 or newer to manage plugins here. It is on ' + (s.version || 'an unknown version') + ' now.', true)];
      var out = [back];
      if (!s.online) out.push(c.msg('The bot is offline, so nothing here can be done right now.', true));
      else if (!s.control || s.paused || !s.remote) out.push(c.msg('Remote control is off for this bot, so nothing here can be done.', true));
      if (st.note) out.push(st.note);
      if (s.last && s.last.st === 'failed') out.push(c.msg(s.last.note || 'The bot could not do that.', true));
      if (!s.at) out.push(c.msg('Waiting for the bot…'));
      else { var p = prepCard(); if (p) out.push(p); out.push(installedCard()); out.push(storeCard()); }
      return out;
    }
    return { open: open, close: close, tick: tick, render: render };
  }
  window.TFPlugins = { create: create };
})();
