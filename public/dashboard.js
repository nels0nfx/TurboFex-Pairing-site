/* Dashboard page (v3.39.0). Phase 1: sign in with a one-time link from your own bot, see your bots, manage your account.
   Everything shown is put on the page as text (never as HTML). The sign-in token travels after the # of the link, so it never reaches a server log. */
(function () {
  'use strict';
  var box = document.getElementById('dash'), title = document.getElementById('dh-title'), lead = document.getElementById('dh-lead');
  var tab = 'bots', data = null, timer = null, notice = null;

  function el(tag, attrs) {
    var n = document.createElement(tag), i, c;
    if (attrs) for (var k in attrs) { if (k === 'class') n.className = attrs[k]; else if (k === 'text') n.textContent = attrs[k]; else if (k.slice(0, 2) === 'on') n.addEventListener(k.slice(2), attrs[k]); else n.setAttribute(k, attrs[k]); }
    for (i = 2; i < arguments.length; i++) { c = arguments[i]; if (c == null || c === false) continue; n.appendChild(typeof c === 'string' ? document.createTextNode(c) : c); }
    return n;
  }
  function api(path, body) {
    var opts = body === undefined ? { credentials: 'same-origin' } : { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'tfx' }, body: JSON.stringify(body) };
    var f = window.TFLoad && TFLoad.fetch ? TFLoad.fetch(path, opts, 20000) : fetch(path, opts);
    return f.then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { return { ok: r.ok, status: r.status, json: j }; }); });
  }
  function ago(t, now) {
    if (!t) return 'never';
    var s = Math.max(0, Math.round(((now || Date.now()) - t) / 1000));
    if (s < 90) return 'just now';
    if (s < 3600) return Math.round(s / 60) + ' min ago';
    if (s < 86400) return Math.round(s / 3600) + ' h ago';
    return Math.round(s / 86400) + ' days ago';
  }
  function span(sec) {
    if (!sec) return '–';
    if (sec < 3600) return Math.max(1, Math.round(sec / 60)) + ' min';
    if (sec < 172800) return Math.round(sec / 3600) + ' h';
    return Math.round(sec / 86400) + ' days';
  }
  function head(t, l) { title.textContent = t; lead.textContent = l; }
  function show() { var a = [].slice.call(arguments); box.textContent = ''; a.forEach(function (n) { if (n) box.appendChild(n); }); }
  function msg(text, err) { return el('div', { class: 'dh-msg' + (err ? ' err' : ''), role: err ? 'alert' : 'status', text: text }); }

  // ---------- views ----------
  function viewClosed() {
    head('Dashboard', 'The dashboard is not open yet.');
    show(el('div', { class: 'dh-card' }, el('h2', { text: 'Not open yet' }), el('p', { text: 'The dashboard needs saved storage on this site, and the site owner has not switched it on yet. Please check again later.' })));
  }
  function viewSignedOut(problem) {
    head('Your dashboard', 'Sign in with your WhatsApp number to see your bots.');
    show(
      problem ? msg(problem, true) : null,
      el('div', { class: 'dh-card' },
        el('h2', { text: 'Get your sign-in link' }),
        el('ol', { class: 'dh-steps' },
          el('li', null, el('span', null, 'Open the chat with your own bot in WhatsApp (the number you linked).')),
          el('li', null, el('span', null, 'Send ', el('code', { text: '.dashboard' }), ' (use your own prefix if it is not a dot).')),
          el('li', null, el('span', null, 'Tap the link the bot sends back. It works once and for 5 minutes.'))
        ),
        el('p', { text: 'No link? Your bot may be older than this feature, or not linked on this site. Link your number once more and update the bot.' }),
        el('div', { class: 'dh-btns' }, el('a', { class: 'dh-btn main dh-a', href: '/pair', text: 'Link your number' }), el('a', { class: 'dh-btn dh-a', href: '/deploy', text: 'Deploy a bot' }))
      )
    );
  }
  function botCard(b, now) {
    var c = el('div', { class: 'dh-card' });
    c.appendChild(el('div', { class: 'dh-row' },
      el('div', { class: 'dh-name' }, el('span', { class: 'dh-dot' + (b.online ? ' on' : '') }), el('span', { text: b.label || 'Bot' })),
      el('span', { class: 'dh-state', text: b.online ? 'Online' : 'Offline · seen ' + ago(b.lastSeen, now) })
    ));
    c.appendChild(el('div', { class: 'dh-facts' },
      el('div', null, el('span', { text: 'Version' }), el('b', { text: b.version || 'not reported' })),
      el('div', null, el('span', { text: 'Running for' }), el('b', { text: b.online ? span(b.uptime) : '–' })),
      el('div', null, el('span', { text: 'Mode' }), el('b', { text: b.mode || '–' })),
      el('div', null, el('span', { text: 'Runs on' }), el('b', { text: b.platform || '–' }))
    ));
    var btns = el('div', { class: 'dh-btns' });
    var un = el('button', { class: 'dh-btn bad', type: 'button', text: 'Unlink' });
    un.addEventListener('click', function () {
      if (un.dataset.sure !== '1') { un.dataset.sure = '1'; un.textContent = 'Tap again to unlink'; setTimeout(function () { un.dataset.sure = ''; un.textContent = 'Unlink'; }, 5000); return; }
      un.disabled = true;
      api('/api/dash/unlink', { botId: b.id }).then(function (r) { notice = r.ok ? msg('Unlinked. The bot keeps working; it just no longer reports here. To link it again, send .dashboard or link your number once more.') : msg((r.json && r.json.error) || 'Could not unlink. Try again.', true); load(); });
    });
    btns.appendChild(un);
    c.appendChild(btns);
    return c;
  }
  function tabs() {
    var wrap = el('div', { class: 'dh-tabs', role: 'tablist' });
    [['bots', 'My bots'], ['account', 'Account']].forEach(function (t) {
      var b = el('button', { class: 'dh-tab', type: 'button', role: 'tab', 'aria-selected': tab === t[0] ? 'true' : 'false', text: t[1] });
      b.addEventListener('click', function () { tab = t[0]; render(); });
      wrap.appendChild(b);
    });
    return wrap;
  }
  function viewBots() {
    var list = data.bots, now = data.now, out = [];
    if (!list.length) out.push(el('div', { class: 'dh-card' }, el('h2', { text: 'No bots yet' }), el('p', { text: 'Bots you link on this site appear here once they report in (this takes a minute or two after the bot starts). A bot made before this feature must be updated, then linked once more.' }), el('div', { class: 'dh-btns' }, el('a', { class: 'dh-btn main dh-a', href: '/deploy', text: 'Deploy a bot' }))));
    list.forEach(function (b) { out.push(botCard(b, now)); });
    out.push(el('p', { class: 'dh-small', text: 'Bot missing? Link its number once more on the Pair page, then update the bot.' }));
    return out;
  }
  function viewAccount() {
    var a = data.account, out = [];
    out.push(el('div', { class: 'dh-card' }, el('h2', { text: 'Sign-in methods' }),
      el('ul', { class: 'dh-list' }, a.methods.map(function (m) { return el('li', null, el('b', { text: m.type === 'whatsapp' ? 'WhatsApp' : m.type }), el('span', { text: m.label })); })),
      el('p', { text: 'More ways to sign in will be added later.' })));
    out.push(el('div', { class: 'dh-card' }, el('h2', { text: 'Where you are signed in' }),
      el('ul', { class: 'dh-list' }, data.sessions.map(function (s) { return el('li', null, el('b', { text: s.device + (s.current ? ' (this one)' : '') }), el('span', { text: 'used ' + ago(s.last, data.now) })); })),
      el('div', { class: 'dh-btns' },
        el('button', { class: 'dh-btn', type: 'button', text: 'Sign out', onclick: function () { api('/api/dash/logout', {}).then(function () { notice = null; load(); }); } }),
        el('button', { class: 'dh-btn', type: 'button', text: 'Sign out everywhere', onclick: function () { api('/api/dash/logout-all', {}).then(function () { notice = null; load(); }); } }))));
    var del = el('button', { class: 'dh-btn bad', type: 'button', text: 'Delete my account' });
    del.addEventListener('click', function () {
      if (del.dataset.sure !== '1') { del.dataset.sure = '1'; del.textContent = 'Tap again to delete for good'; setTimeout(function () { del.dataset.sure = ''; del.textContent = 'Delete my account'; }, 6000); return; }
      del.disabled = true;
      api('/api/dash/delete-account', { confirm: 'delete' }).then(function (r) { notice = r.ok ? msg('Your account was deleted. Your bots keep working.') : msg('Could not delete. Try again.', true); load(); });
    });
    out.push(el('div', { class: 'dh-card' }, el('h2', { text: 'Delete account' }), el('p', { text: 'This removes your account, your bot links and every sign-in. Your bots themselves are not touched.' }), el('div', { class: 'dh-btns' }, del)));
    return out;
  }
  function render() {
    if (!data || !data.signedIn) return viewSignedOut();
    head('My bots', 'Signed in as ' + (data.account.methods[0] ? data.account.methods[0].label : 'you') + '.');
    var parts = [notice, tabs()].concat(tab === 'account' ? viewAccount() : viewBots());
    show.apply(null, parts);
  }

  // ---------- loading ----------
  function load() {
    return api('/api/dash/status').then(function (s) {
      if (!s.ok || !s.json.open) return viewClosed();
      return api('/api/dash/me').then(function (r) { data = r.ok ? r.json : { signedIn: false }; render(); });
    }).catch(function () { head('Dashboard', ''); show(msg('Could not reach the site. Check your connection and try again.', true)); });
  }
  function start() {
    var m = /^#in=([A-Za-z0-9_-]{32,64})$/.exec(location.hash || '');
    if (!m) return load();
    var token = m[1];
    history.replaceState(null, '', location.pathname);   // the token must not stay in the address bar or the history
    head('Signing you in', 'One moment…');
    api('/api/dash/redeem', { token: token }).then(function (r) {
      if (!r.ok) { data = { signedIn: false }; return api('/api/dash/status').then(function (s) { if (s.ok && s.json.open) viewSignedOut((r.json && r.json.error) || 'This link did not work.'); else viewClosed(); }); }
      return load();
    }).catch(function () { viewSignedOut('Could not reach the site. Try the link again.'); });
  }
  timer = setInterval(function () { if (!document.hidden && data && data.signedIn && tab === 'bots') api('/api/dash/me').then(function (r) { if (r.ok && r.json.signedIn) { data = r.json; render(); } }).catch(function () {}); }, 30000);
  start();
})();
