/* Dashboard, Group admins page (v3.48.0): the owner invites people by WhatsApp number and can remove them at any time.
   Loaded before dashboard.js, which passes in its helpers. Everything is put on the page as text. The page never shows a number back. */
(function () {
  'use strict';
  function create(c) {
    var el = c.el, api = c.api, st = null;   // st: { botId, snap, note, asked, label, number }
    function can() { var s = st && st.snap; return !!(s && s.supported && s.online && s.control && !s.paused && s.remote); }
    function load() {
      if (!st) return Promise.resolve();
      return api('/api/dash/admins/' + st.botId).then(function (r) {
        if (!st) return;
        if (r.status === 401) return c.signedOut();
        if (!r.ok) { st.note = c.note((r.json && r.json.error) || 'Could not load.', true); return c.redraw(); }
        var key = JSON.stringify(r.json.admins) + r.json.online + r.json.supported + r.json.control + r.json.paused + r.json.remote;
        var changed = !st.snap || key !== st.key; st.snap = r.json; st.key = key;
        if (changed) c.redraw();
      }).catch(function () {});
    }
    function open(botId) { st = { botId: botId, snap: null, note: null, label: '', number: '' }; c.redraw(); load(); }
    function close() { st = null; }
    function tick() { if (!st) return; var a = document.activeElement; if (a && a.tagName === 'INPUT') return; return load(); }
    function act(body, ok) {
      body.botId = st.botId;
      return api('/api/dash/admins-do', body).then(function (r) {
        st.note = r.ok ? c.note((r.json && r.json.note) || ok || 'Sent. The bot is doing it…') : c.note((r.json && r.json.error) || 'Could not do that.', true);
        c.redraw(); if (r.ok) { setTimeout(load, 900); setTimeout(load, 2500); setTimeout(load, 6000); }
        return r;
      }).catch(function () { st.note = c.note('Could not reach the site. Try again.', true); c.redraw(); });
    }
    function render() {
      if (!st) return [];
      var back = (c.noBack ? null : el('div', { class: 'dh-btns top' }, el('button', { class: 'dh-btn', type: 'button', text: c.backText || '← Back to the bot', onclick: c.back })));
      var s = st.snap;
      if (!s) return [back, st.note || c.msg('Loading…')];
      if (!s.supported) return [back, c.msg('Update the bot to version 2.2.9 or newer to use group admins. It is on ' + (s.version || 'an unknown version') + ' now.', true)];
      var out = [back];
      if (!s.online) out.push(c.msg('The bot is offline, so nothing here can be done right now.', true));
      else if (!s.control || s.paused || !s.remote) out.push(c.msg('Remote control is off for this bot, so nothing here can be done.', true));
      if (st.note) out.push(st.note);
      var dis = can() ? null : 'disabled';
      var card = el('div', { class: 'dh-card' }, el('h2', { text: 'Group admins' }), el('p', { text: 'A group admin signs in on this page with their own WhatsApp number (the code is sent to them by your bot). They see only the groups where they are an admin, and only the group settings: no owner tools, keys, backup, plugins or bot settings. Kick and lock modes need your permission per group (in the group\'s "Group admins" settings). You are told in WhatsApp about every change, and each change shows in the activity list with their name.' }));
      if (!s.admins.length) card.appendChild(el('p', { text: 'No group admins yet.' }));
      s.admins.forEach(function (a) {
        var row = el('div', { class: 'dh-field', 'data-k': a.id }, el('b', { text: a.label }), el('small', { text: a.l + ' · invited ' + c.ago(a.at) }));
        row.appendChild(el('div', { class: 'dh-btns' }, c.sure('Remove', 'Tap again to remove', 'bad', function () { act({ action: 'remove', id: a.id }, 'Removing…'); })));
        card.appendChild(row);
      });
      out.push(card);
      var add = el('div', { class: 'dh-card' }, el('h2', { text: 'Invite a group admin' }), el('p', { text: 'The bot sends them a message on WhatsApp, so use their full number with the country code.' }));
      var nm = el('input', { class: 'dh-input', type: 'text', autocomplete: 'off', 'aria-label': 'Name', placeholder: 'Name (so you recognise them)', maxlength: '30' }); nm.value = st.label || '';
      nm.addEventListener('input', function () { st.label = nm.value; });
      var nu = el('input', { class: 'dh-input', type: 'tel', autocomplete: 'off', 'aria-label': 'WhatsApp number', placeholder: 'WhatsApp number, e.g. 2348012345678', maxlength: '20' }); nu.value = st.number || '';
      nu.addEventListener('input', function () { st.number = nu.value; });
      add.appendChild(nm); add.appendChild(nu);
      add.appendChild(el('div', { class: 'dh-btns' }, el('button', { class: 'dh-btn main', type: 'button', text: 'Invite', disabled: dis, onclick: function () {
        if (!(st.label || '').trim()) { st.note = c.note('Give this admin a short name.', true); return c.redraw(); }
        if (!/^\+?[\d\s\-().]{7,22}$/.test(st.number || '')) { st.note = c.note('That does not look like a WhatsApp number.', true); return c.redraw(); }
        act({ action: 'add', label: st.label, number: st.number }, 'The bot is messaging them…').then(function (r) { if (r && r.ok) { st.label = ''; st.number = ''; c.redraw(); } });
      } })));
      out.push(add);
      return out;
    }
    return { open: open, close: close, tick: tick, render: render };
  }
  window.TFAdmins = { create: create };
})();
