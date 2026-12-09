/* Dashboard, owner tools (v3.45.0, backup v3.46.0): broadcast, API keys, reset, backup. Loaded before dashboard.js, which passes in its helpers.
   Everything is put on the page as text. A key typed here is sent once to the site, which hands it to the bot and forgets it;
   a key that is shown stays on the page for 30 seconds. */
(function () {
  'use strict';
  var NICE = { removebg: 'remove.bg (background remover)', ocr: 'OCR (text from pictures)', musixmatch: 'Musixmatch (lyrics)', gemini: 'Google Gemini (AI and chatbot)', groq: 'Groq (AI, a second choice)', pollinations: 'Pollinations (images)', telegram: 'Telegram (sticker packs)' };

  function create(c) {
    var el = c.el, api = c.api, st = null;   // st: { botId, snap, note, edit, text, sig }

    function can() { var s = st && st.snap; return !!(s && s.supported && s.online && s.control && !s.paused && s.remote); }
    function sig(s) { var x = {}; for (var k in s) if (k !== 'now') x[k] = s[k]; return JSON.stringify(x); }
    function load() {
      if (!st) return Promise.resolve();
      return api('/api/dash/tools/' + st.botId).then(function (r) {
        if (!st) return;
        if (r.status === 401) return c.signedOut();
        if (!r.ok) { st.note = c.note((r.json && r.json.error) || 'Could not load.', true); return c.redraw(); }
        var changed = !st.snap || sig(r.json) !== st.sig; st.snap = r.json; st.sig = sig(r.json);
        if (changed) c.redraw();
      }).catch(function () {});
    }
    function ask() { if (st) api('/api/dash/tools', { botId: st.botId }).catch(function () {}); }
    function open(botId) { st = { botId: botId, snap: null, note: c.msg('Asking the bot…'), edit: null, text: '', asked: Date.now() }; c.redraw(); ask(); load(); }
    function close() { st = null; }
    function tick() {
      if (!st) return;
      var a = document.activeElement, typing = a && c.box.contains(a) && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA');
      if (Date.now() - st.asked > 6000) { st.asked = Date.now(); ask(); }
      if (typing) return;
      return load();
    }
    function act(body, ok) {
      body.botId = st.botId;
      return api('/api/dash/tools-do', body).then(function (r) {
        st.note = r.ok ? c.note(ok || 'Sent. The bot is doing it…') : c.note((r.json && r.json.error) || 'Could not do that.', true);
        c.redraw(); st.asked = 0; if (r.ok) { ask(); setTimeout(load, 800); }
      }).catch(function () { st.note = c.note('Could not reach the site. Try again.', true); c.redraw(); });
    }
    var dis = function () { return can() ? null : 'disabled'; };

    // ---------- the three cards ----------
    function broadcastCard() {
      var s = st.snap, run = s.bc, card = el('div', { class: 'dh-card' }, el('h2', { text: 'Broadcast' }), el('p', { text: 'Send one announcement to every group the bot is in. It goes out slowly, one group every few seconds, so the number stays safe. It starts as soon as you confirm here.' }));
      if (run) {
        card.appendChild(el('div', { class: 'dh-facts' }, c.fact('Sent', run.sent + ' of ' + run.total), c.fact('Failed', String(run.failed)), c.fact('State', run.stopping ? 'Stopping' : 'Sending')));
        card.appendChild(el('div', { class: 'dh-btns' }, el('button', { class: 'dh-btn bad', type: 'button', text: run.stopping ? 'Stopping…' : 'Stop', disabled: run.stopping || !can() ? 'disabled' : null, onclick: function () { act({ action: 'bc-stop' }, 'Stopping after the current group.'); } })));
        return card;
      }
      var ta = el('textarea', { class: 'dh-input dh-area', rows: '5', maxlength: '1500', 'aria-label': 'Announcement', placeholder: 'Write the announcement…', disabled: dis() }); ta.value = st.text;
      var count = el('small', { text: st.text.length + ' / 1500' });
      ta.addEventListener('input', function () { st.text = ta.value; count.textContent = ta.value.length + ' / 1500'; });
      card.appendChild(el('div', { class: 'dh-field' }, ta, count));
      card.appendChild(el('div', { class: 'dh-btns' }, c.sure('Send to all groups', 'Tap again to send now', 'main', function () {
        var t = (st.text || '').trim(); if (!t) { st.note = c.note('Write the message first.', true); return c.redraw(); }
        act({ action: 'bc-start', text: t }, 'Sending started. You will also get a message in WhatsApp.').then(function () { st.text = ''; c.redraw(); });
      })));
      return card;
    }
    function keyRow(k) {
      var s = st.snap, shown = s.reveal && s.reveal.name === k.n ? s.reveal.value : null, editing = st.edit === k.n;
      var row = el('div', { class: 'dh-keyrow' }, el('div', null, el('b', { text: NICE[k.n] || k.n }), el('small', { text: k.saved ? 'Saved: ' + k.mask : k.env ? 'Set in the server settings (cannot be shown here)' : 'Not set' })));
      if (shown) row.appendChild(el('code', { class: 'dh-code', text: shown }));
      var btns = el('div', { class: 'dh-btns' });
      if (k.saved) btns.appendChild(el('button', { class: 'dh-btn', type: 'button', text: shown ? 'Hide' : 'Show', disabled: dis(), onclick: function () { if (shown) { st.snap.reveal = null; c.redraw(); } else act({ action: 'key-reveal', name: k.n }, 'Reading the key from the bot…'); } }));
      btns.appendChild(el('button', { class: 'dh-btn', type: 'button', text: k.saved || k.env ? 'Change' : 'Add', disabled: dis(), onclick: function () { st.edit = editing ? null : k.n; c.redraw(); } }));
      if (k.saved) btns.appendChild(c.sure('Remove', 'Tap again', 'bad', function () { act({ action: 'key-remove', name: k.n }, 'Removing the key…'); }));
      row.appendChild(btns);
      if (editing) {
        var inp = el('input', { class: 'dh-input', type: 'password', autocomplete: 'off', spellcheck: 'false', 'aria-label': 'New key for ' + k.n, placeholder: 'Paste the key' });
        var save = el('button', { class: 'dh-btn main', type: 'button', text: 'Save key', onclick: function () { var v = inp.value.trim(); if (!v) return; save.disabled = true; st.edit = null; act({ action: 'key-set', name: k.n, value: v }, 'Checking and saving the key…'); inp.value = ''; } });
        row.appendChild(el('div', { class: 'dh-field' }, inp, el('small', { text: 'The bot checks the key with the service before saving it.' }), el('div', { class: 'dh-btns' }, save)));
      }
      return row;
    }
    function keysCard() {
      var s = st.snap, card = el('div', { class: 'dh-card' }, el('h2', { text: 'API keys' }), el('p', { text: 'Keys let the bot use outside services. Show reads a key back from the bot and keeps it on screen for 30 seconds.' }));
      (s.keys || []).forEach(function (k) { card.appendChild(keyRow(k)); });
      return card;
    }
    function resetCard() {
      var s = st.snap, card = el('div', { class: 'dh-card' }, el('h2', { text: 'Reset settings' }), el('p', { text: 'Puts the bot-wide settings back to the defaults after a 5 second countdown. Kept: owners, the banned list, API keys, reminders, group settings, your data and the login.' }));
      var btns = el('div', { class: 'dh-btns' });
      if (s.reset.active) { card.appendChild(c.msg('A reset is counting down…')); btns.appendChild(el('button', { class: 'dh-btn main', type: 'button', text: 'Undo (stop it)', disabled: dis(), onclick: function () { act({ action: 'reset-undo' }, 'Asked the bot to stop it.'); } })); }
      else {
        btns.appendChild(c.sure('Reset all settings', 'Tap again to start the countdown', 'bad', function () { act({ action: 'reset-start' }, 'The countdown has started. You can undo it for a few seconds.'); }));
        if (s.reset.undo) btns.appendChild(el('button', { class: 'dh-btn', type: 'button', text: 'Undo the last reset or restore', disabled: dis(), onclick: function () { act({ action: 'reset-undo' }, 'Asked the bot to bring the old settings back.'); } }));
      }
      card.appendChild(btns);
      return card;
    }

    // ---------- backup (v3.46.0) ----------
    // the settings a restore may touch; the bot checks every value again and ignores the rest
    var RESTORE_KEYS = ['mode', 'prefix', 'noPrefix', 'anticall', 'autoUpdate', 'cmdReact', 'guard', 'linkPreview', 'rate', 'region', 'restartMsg', 'sticker', 'status', 'watch', 'watermark'];
    function readBackup(file) {
      if (!file) return;
      if (file.size > 3 * 1024 * 1024) { st.note = c.note('That file is too big to be a TurboFex backup.', true); return c.redraw(); }
      var fr = new FileReader();
      fr.onload = function () {
        var j, out = { bot: {}, auto: {} }, src, k;
        try { j = JSON.parse(String(fr.result)); } catch (e) { j = null; }
        if (!j || typeof j !== 'object' || Array.isArray(j)) { st.note = c.note('That file is not a TurboFex backup.', true); return c.redraw(); }
        src = j.__bot && typeof j.__bot === 'object' ? j.__bot : j;
        for (k = 0; k < RESTORE_KEYS.length; k++) if (src[RESTORE_KEYS[k]] !== undefined) out.bot[RESTORE_KEYS[k]] = src[RESTORE_KEYS[k]];
        if (src.auto && typeof src.auto === 'object' && !Array.isArray(src.auto)) for (k in src.auto) if (k !== 'pmAllow') out.auto[k] = src.auto[k];
        var text = JSON.stringify(out);
        if (text === '{"bot":{},"auto":{}}') { st.note = c.note('There are no bot settings in that file.', true); return c.redraw(); }
        if (text.length > 3500) { st.note = c.note('The settings in that file are too big to restore from the dashboard. Restore it from WhatsApp instead.', true); return c.redraw(); }
        st.confirm = ''; act({ action: 'backup-preview', text: text }, 'Checking the backup with the bot…');
      };
      fr.onerror = function () { st.note = c.note('Could not read that file.', true); c.redraw(); };
      fr.readAsText(file);
    }
    function backupCard() {
      var s = st.snap, card = el('div', { class: 'dh-card' }, el('h2', { text: 'Backup' }),
        el('p', { text: 'Download the bot\'s saved settings as a file, or put the bot settings back from a backup. The file holds your API keys, so keep it private. A restore never replaces group settings, owners, reminders or the login, and it can be undone for 10 minutes.' }));
      if (!s.backup) { card.appendChild(c.msg('Update the bot to version 2.2.7 or newer to use backups here.', true)); return card; }
      var btns = el('div', { class: 'dh-btns' });
      if (s.file) {
        btns.appendChild(el('a', { class: 'dh-btn main', href: '/api/dash/backup/' + st.botId, download: 'turbofex-settings-backup.json', text: 'Save the backup file', onclick: function () { setTimeout(load, 1500); } }));
      } else {
        btns.appendChild(el('button', { class: 'dh-btn main', type: 'button', text: 'Download backup', disabled: dis(), onclick: function () { act({ action: 'backup-get' }, 'The bot is preparing the file…'); } }));
      }
      card.appendChild(btns);
      var pick = el('input', { class: 'dh-input', type: 'file', accept: '.json,application/json', 'aria-label': 'Choose a backup file', disabled: dis() });
      pick.addEventListener('change', function () { readBackup(pick.files && pick.files[0]); });
      card.appendChild(el('div', { class: 'dh-field' }, el('b', { text: 'Restore from a backup' }), pick));
      var pv = s.preview;
      if (pv) {
        var list = el('ul', { class: 'dh-list' });
        if (!pv.items.length) list.appendChild(el('li', { text: 'Nothing would change.' }));
        pv.items.forEach(function (i) { list.appendChild(el('li', { text: i.n + ': ' + i.c })); });
        if (pv.more) list.appendChild(el('li', { text: 'and ' + pv.more + ' more' }));
        var inp = el('input', { class: 'dh-input', type: 'text', autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Type RESTORE to confirm', placeholder: 'Type RESTORE', maxlength: '10' }); inp.value = st.confirm || '';
        inp.addEventListener('input', function () { st.confirm = inp.value; });
        card.appendChild(el('div', { class: 'dh-field' }, el('b', { text: 'This restore would change:' }), list, el('small', { text: 'Values are not shown here. Type RESTORE to go ahead. This preview runs out after a couple of minutes.' }), inp,
          el('div', { class: 'dh-btns' }, el('button', { class: 'dh-btn bad', type: 'button', 'data-k': pv.code, text: 'Restore these settings', disabled: dis(), onclick: function () {
            if ((inp.value || '').trim() !== 'RESTORE') { st.note = c.note('Type RESTORE to confirm.', true); return c.redraw(); }
            act({ action: 'backup-apply', code: pv.code, confirm: 'RESTORE' }, 'Restoring the settings…').then(function () { st.confirm = ''; });
          } }))));
      }
      return card;
    }

    function render() {
      if (!st) return [];
      var back = (c.noBack ? null : el('div', { class: 'dh-btns top' }, el('button', { class: 'dh-btn', type: 'button', text: c.backText || '← Back to the bot', onclick: c.back })));
      var s = st.snap;
      if (!s) return [back, st.note];
      if (!s.supported) return [back, c.msg('Update the bot to version 2.2.6 or newer to use the owner tools. It is on ' + (s.version || 'an unknown version') + ' now.', true)];
      var out = [back];
      if (!s.online) out.push(c.msg('The bot is offline, so nothing here can be done right now.', true));
      else if (!s.control || s.paused || !s.remote) out.push(c.msg('Remote control is off for this bot, so nothing here can be done.', true));
      if (st.note) out.push(st.note);
      if (s.last && s.last.st === 'failed') out.push(c.msg(s.last.note || 'The bot could not do that.', true));
      if (!s.at) out.push(c.msg('Waiting for the bot…'));
      else { out.push(broadcastCard()); out.push(keysCard()); out.push(backupCard()); out.push(resetCard()); }
      return out;
    }
    return { open: open, close: close, tick: tick, render: render, _: function () { return st; } };
  }
  window.TFTools = { create: create };
})();
