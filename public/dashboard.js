/* Dashboard page (v3.40.0). Sign in with a one-time link from your own bot, or with your number and a code your bot sends you; see your bots,
   manage one remotely (status, updates, settings, restart, activity) and manage your account.
   Everything shown is put on the page as text (never as HTML). The sign-in token travels after the # of the link, so it never reaches a server log. */
(function () {
  'use strict';
  var box = document.getElementById('dash'), title = document.getElementById('dh-title'), lead = document.getElementById('dh-lead');
  var tab = 'bots', data = null, timer = null, notice = null;
  var G = null, O = null, T = null, P = null, A = null, AD = null, helpName = '';   // group pages and the owner's settings page (dashboard-groups.js)
  var view = 'list', botId = null, bd = null, draft = {}, waitId = null, botMsg = null, busy = false;

  function el(tag, attrs) {
    var n = document.createElement(tag), i, k;
    function add(c) { var j; if (c == null || c === false) return; if (Array.isArray(c)) { for (j = 0; j < c.length; j++) add(c[j]); return; } n.appendChild(typeof c === 'string' ? document.createTextNode(c) : c); }
    if (attrs) for (k in attrs) { if (attrs[k] == null) continue; if (k === 'class') n.className = attrs[k]; else if (k === 'text') n.textContent = attrs[k]; else if (k.slice(0, 2) === 'on') n.addEventListener(k.slice(2), attrs[k]); else n.setAttribute(k, attrs[k]); }
    for (i = 2; i < arguments.length; i++) add(arguments[i]);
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
  var U = window.TFUi, shell = document.getElementById('shell'), eye = document.getElementById('dh-eye');
  function head(t, l, e) { title.textContent = t; lead.textContent = l; if (eye) eye.textContent = e || 'Dashboard'; }
  function retryNow() { if (view === 'bot') loadBot(); else if (view === 'list') load(); else location.reload(); }
  // Re-drawing the page every few seconds made it blink and threw away scroll positions, typed text and focus. So the new page is built
  // off-screen first. When it has the same shape as what is on screen, nothing is replaced: only changed words are updated in place.
  var KEEP = ['disabled', 'href', 'role', 'aria-selected', 'aria-current', 'aria-checked', 'data-i', 'type', 'class'];
  function sameShape(x, y) {
    if (x.nodeType !== y.nodeType || x.nodeName !== y.nodeName) return false;
    if (x.nodeType !== 1) return true;
    if (x.nodeName.toLowerCase() === 'svg') return x.getAttribute('data-i') === y.getAttribute('data-i');   // the icon animator adds parts inside icons; they are not page content
    for (var i = 0; i < KEEP.length; i++) if (x.getAttribute(KEEP[i]) !== y.getAttribute(KEEP[i])) return false;
    var p = x.childNodes, q = y.childNodes;
    if (p.length !== q.length) return false;
    for (var k = 0; k < p.length; k++) if (!sameShape(p[k], q[k])) return false;
    return true;
  }
  function copyText(x, y) {
    if (x.nodeType === 3) { if (x.data !== y.data) x.data = y.data; return; }
    if (x.nodeName.toLowerCase() === 'svg') return;
    for (var k = 0; k < x.childNodes.length; k++) copyText(x.childNodes[k], y.childNodes[k]);
  }
  function show() {
    var a = [].slice.call(arguments).filter(Boolean), next = document.createElement('div'), same, i, side, left = 0;
    a.forEach(function (n) { next.appendChild(n); });
    same = next.childNodes.length === box.childNodes.length;   // (a part can hold several nodes, so count what was really added)
    for (i = 0; same && i < next.childNodes.length; i++) same = sameShape(box.childNodes[i], next.childNodes[i]);
    if (same) { for (i = 0; i < box.childNodes.length; i++) copyText(box.childNodes[i], next.childNodes[i]); return paintNav(); }
    side = box.querySelector('.dh-side'); if (side) left = side.scrollLeft;
    box.textContent = '';
    while (next.firstChild) box.appendChild(next.firstChild);
    side = box.querySelector('.dh-side'); if (side && left) side.scrollLeft = left;
    paintNav();
  }
  function msg(text, err) {
    var n = el('div', { class: 'dh-msg' + (err ? ' err' : ''), role: err ? 'alert' : 'status' }, U.ico(err ? 'warn' : 'info'), el('span', { text: text }));
    if (err && /reach the site|connection/i.test(text)) n.appendChild(el('button', { class: 'tryagain', type: 'button', text: 'Try again', onclick: retryNow }));   // honest: only for a lost connection
    return n;
  }
  function fact(label, value) { return el('div', null, el('span', { text: label }), el('b', { text: value })); }
  // a button that needs a second tap
  function sure(label, again, cls, run) {
    var b = el('button', { class: 'dh-btn ' + cls, type: 'button', text: label });
    b.addEventListener('click', function () {
      if (b.dataset.sure !== '1') { b.dataset.sure = '1'; b.textContent = again; setTimeout(function () { b.dataset.sure = ''; b.textContent = label; }, 5000); return; }
      b.disabled = true; run();
    });
    return b;
  }

  // ---------- the menu: a bar on the phone, a side menu on the desktop. It only calls what the cards already call. ----------
  var NAV = [['bots', 'Bots', 'bot', 'vio'], ['groups', 'Groups', 'groups', 'cyan'], ['tools', 'Tools', 'tools', 'amber'], ['plugins', 'Plugins', 'plug', 'pink'], ['account', 'Account', 'user', 'sky']];
  function navKey() {
    if (view === 'groups' || view === 'agroups' || view === 'owner') return 'groups';
    if (view === 'tools' || view === 'admins') return 'tools';
    if (view === 'plugins') return 'plugins';
    return tab === 'account' ? 'account' : 'bots';
  }
  function paintNav() {
    var on = !!(data && data.signedIn), k = navKey();
    shell.setAttribute('data-auth', on ? 'in' : 'out');
    [].forEach.call(document.querySelectorAll('[data-nav]'), function (b) { if (b.getAttribute('data-nav') === k) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); });
  }
  function pickBot() {   // the bot the Groups, Tools and Plugins buttons work on: the open one, or the only one
    if (botId && view !== 'list') return botId;
    var l = data && data.bots ? data.bots : [];
    return l.length === 1 ? l[0].id : null;
  }
  function closeAll() { if (G) G.close(); if (O) O.close(); if (T) T.close(); if (A) A.close(); if (AD) AD.close(); if (P) P.close(); }
  function goNav(k) {
    if (!data || !data.signedIn) return;
    var X = view === 'owner' ? O : view === 'agroups' ? A : view === 'groups' ? G : null;
    if (X && X.dirty && X.dirty() && !window.confirm('Leave without saving your changes?')) return;
    if (k === 'bots' || k === 'account') { tab = k; closeAll(); view = 'list'; botId = null; bd = null; notice = null; return load(); }
    var id = pickBot(), b = null;
    (data.bots || []).forEach(function (x) { if (x.id === id) b = x; });
    if (!id || (!b && !bd)) { tab = 'bots'; closeAll(); view = 'list'; botId = null; bd = null; notice = msg(((data.bots || []).length ? 'Pick a bot first, then open ' : 'Link a bot first, then open ') + NAV.filter(function (n) { return n[0] === k; })[0][1] + '.'); return render(); }
    if (b && !b.online) { tab = 'bots'; closeAll(); view = 'list'; botId = null; bd = null; notice = msg(b.label + ' is offline, so this page is not available. Start the bot and try again.', true); return render(); }
    if (botId !== id) { botId = id; bd = null; }
    closeAll();
    if (k === 'groups') return openGroups();
    if (k === 'tools') return openTools();
    return openPlugins();
  }
  function buildNav() {
    ['ds-bar', 'ds-menu'].forEach(function (id) {
      var host = document.getElementById(id); if (!host) return;
      NAV.forEach(function (n) {
        var b = el('button', { class: (id === 'ds-bar' ? 'ds-tb' : 'ds-mi') + ' c-' + n[3], type: 'button', 'data-nav': n[0], 'aria-label': n[1] }, U.ico(n[2]), el('span', { text: n[1] }));
        b.addEventListener('click', function () { goNav(n[0]); });
        host.appendChild(b);
      });
    });
    var th = document.getElementById('ds-theme');
    if (th) th.addEventListener('click', function () { if (window.TFTheme) window.TFTheme.toggle(); });
  }

  // ---------- views ----------
  function viewClosed() {
    head('Dashboard', 'The dashboard is not open yet.');
    show(el('div', { class: 'ds-state' }, U.tile('shield', 'amber'), el('h3', { text: 'Not open yet' }), el('p', { text: 'The dashboard needs saved storage on this site, and the site owner has not switched it on yet. Please check again later.' })));
  }
  function numberCard() {
    var num = el('input', { class: 'dh-input', type: 'tel', inputmode: 'tel', autocomplete: 'tel', placeholder: '+234 801 234 5678', 'aria-label': 'Your WhatsApp number' });
    var code = el('input', { class: 'dh-input ds-code', type: 'text', inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: '6', placeholder: '6-digit code', 'aria-label': 'Your code' });
    var out = el('div'), step2 = el('div', { class: 'dh-step2' });
    var send = el('button', { class: 'dh-btn main', type: 'button', text: 'Send my code' });
    var go = el('button', { class: 'dh-btn main', type: 'button', text: 'Sign in' });
    function say(t, err) { out.textContent = ''; if (t) out.appendChild(msg(t, err)); }
    send.addEventListener('click', function () {
      if (!num.value.trim()) return say('Type your WhatsApp number first.', true);
      send.disabled = true; say('');
      api('/api/dash/code-send', { number: num.value }).then(function (r) {
        send.disabled = false;
        if (!r.ok) return say((r.json && r.json.error) || 'Could not send. Try again.', true);
        step2.className = 'dh-step2 show';
        say('If a bot is linked to this number, or you were invited as a group admin, a code is on its way to your WhatsApp now. This can take up to a minute. The code works for 10 minutes.');
        code.focus();
      }).catch(function () { send.disabled = false; say('Could not reach the site. Try again.', true); });
    });
    go.addEventListener('click', function () {
      if (!/^\d{6}$/.test(code.value.trim())) return say('The code has 6 digits.', true);
      go.disabled = true;
      api('/api/dash/code-verify', { number: num.value, code: code.value.trim() }).then(function (r) {
        go.disabled = false;
        if (!r.ok) return say((r.json && r.json.error) || 'That code did not work.', true);
        load();
      }).catch(function () { go.disabled = false; say('Could not reach the site. Try again.', true); });
    });
    step2.appendChild(code); step2.appendChild(el('div', { class: 'dh-btns' }, go));
    return el('div', { class: 'dh-card' }, el('div', { class: 'dh-row' }, U.tile('phone', 'sky'), el('div', { class: 'grow' }, el('h2', { text: 'Sign in with your number' }), el('p', { text: 'Your bot sends a code to your own WhatsApp chat. Use the number the bot runs on.' }))),
      el('div', { class: 'dh-field' }, num), el('div', { class: 'dh-btns' }, send), out, step2);
  }
  function step(icon, color, n, text) { return el('li', null, U.tile(icon, color, true), el('div', { class: 'grow' }, el('b', { text: 'Step ' + n }), text)); }
  function viewSignedOut(problem) {
    head('Welcome back', 'Sign in with your WhatsApp number. No password needed.', 'Sign in');
    show(
      problem ? msg(problem, true) : null,
      el('div', { class: 'ds-hero' },
        el('div', { class: 'ds-orb' }, U.tile('bot', 'vio')),
        el('h2', { text: 'Run your bot from anywhere' }),
        el('p', { text: 'See your bots, change their settings and look after your WhatsApp groups, all from your phone.' }),
        el('div', { class: 'ds-feat' }, U.pill('Bots', 'vio'), U.pill('Groups', 'cyan'), U.pill('Tools', 'amber'), U.pill('Plugins', 'pink'))
      ),
      el('div', { class: 'dh-card' },
        el('div', { class: 'dh-row' }, U.tile('link', 'vio'), el('div', { class: 'grow' }, el('h2', { text: 'Sign in with a link' }), el('p', { text: 'The quickest way. The link works once and for 5 minutes.' }))),
        el('ol', { class: 'ds-steps3' },
          step('phone', 'ok', 1, 'Open the chat with your own bot in WhatsApp (the number you linked).'),
          step('send', 'sky', 2, el('span', null, 'Send ', el('code', { text: '.dashboard' }), ' (use your own prefix if it is not a dot).')),
          step('link', 'vio', 3, 'Tap the link the bot sends back.')
        ),
        el('p', { class: 'ds-hint', text: 'No link? Your bot may be older than this feature, or not linked on this site. Link your number once more and update the bot.' }),
        el('div', { class: 'dh-btns' }, el('a', { class: 'dh-btn main dh-a', href: '/pair', text: 'Link your number' }), el('a', { class: 'dh-btn dh-a', href: '/deploy', text: 'Deploy a bot' }))
      ),
      el('div', { class: 'ds-or' }, el('span', { text: 'or' })),
      numberCard()
    );
  }
  function botCard(b, now) {
    var c = el('div', { class: 'dh-card' });
    c.appendChild(el('div', { class: 'dh-row' },
      U.tile('bot', b.online ? 'vio' : 'amber'),
      el('div', { class: 'dh-name' }, el('div', { class: 'nm-wrap' }, el('span', { class: 'nm', text: b.label || 'Bot' }), el('span', { class: 'st', text: (b.paused ? 'Paused · ' : '') + (b.online ? 'Online' : 'Offline · seen ' + ago(b.lastSeen, now)) }))),
      U.pill(b.online ? 'Online' : 'Offline', b.online ? 'ok' : 'amber', true)
    ));
    c.appendChild(el('div', { class: 'dh-facts' },
      fact('Version', b.version || 'not reported'), fact('Running for', b.online ? span(b.uptime) : '–'), fact('Mode', b.mode || '–'), fact('Runs on', b.platform || '–')
    ));
    var btns = el('div', { class: 'dh-btns' });
    btns.appendChild(el('button', { class: 'dh-btn main', type: 'button', text: 'Manage', onclick: function () { openBot(b.id); } }));
    var un = el('button', { class: 'dh-btn', type: 'button', text: 'Unlink' });
    un.addEventListener('click', function () {
      if (un.dataset.sure !== '1') { un.dataset.sure = '1'; un.textContent = 'Tap again to unlink'; un.classList.add('bad'); setTimeout(function () { un.dataset.sure = ''; un.textContent = 'Unlink'; un.classList.remove('bad'); }, 5000); return; }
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
    var helping = data.helping || [];
    if (!list.length && !helping.length) out.push(el('div', { class: 'ds-state' }, U.tile('bot', 'vio'), el('h3', { text: 'No bots yet' }), el('p', { text: 'Bots you link on this site appear here once they report in (this takes a minute or two after the bot starts). A bot made before this feature must be updated, then linked once more.' }), el('a', { class: 'ds-btn', href: '/deploy', text: 'Deploy a bot' })));
    list.forEach(function (b) { out.push(botCard(b, now)); });
    if (helping.length) {
      out.push(el('h2', { class: 'dh-sec', text: 'Groups you help manage' }));
      helping.forEach(function (h) {
        out.push(el('div', { class: 'dh-card' }, el('div', { class: 'dh-row' }, U.tile('groups', 'cyan'), el('div', { class: 'grow' }, el('h2', { text: 'A bot owned by ' + (h.owner || 'someone') }))),  el('small', { text: 'You were invited as a group admin' + (h.as ? ' (' + h.as + ')' : '') + '. You can change the settings of the groups where you are an admin.' }),
          el('div', { class: 'dh-btns' }, el('button', { class: 'dh-btn main', type: 'button', text: 'Open my groups', disabled: h.online ? null : 'disabled', onclick: function () { openAdminGroups(h); } })), h.online ? '' : el('small', { text: 'The bot is offline right now.' })));
      });
    }
    out.push(el('p', { class: 'dh-small', text: 'Bot missing? Link its number once more on the Pair page, then update the bot.' }));
    return out;
  }
  function viewAccount() {
    var a = data.account, out = [];
    out.push(el('div', { class: 'dh-card' }, el('h2', { text: 'Sign-in methods' }),
      el('ul', { class: 'dh-list' }, a.methods.map(function (m) { return el('li', null, U.tile(m.type === 'whatsapp' ? 'phone' : 'link', 'ok', true), el('div', { class: 'grow' }, el('b', { text: m.type === 'whatsapp' ? 'WhatsApp' : m.type }), el('span', { class: 'sm', text: m.label }))); })),
      el('p', { text: 'More ways to sign in will be added later.' })));
    out.push(el('div', { class: 'dh-card' }, el('h2', { text: 'Where you are signed in' }),
      el('ul', { class: 'dh-list' }, data.sessions.map(function (s) { return el('li', null, U.tile('phone', 'vio', true), el('div', { class: 'grow' }, el('b', { text: s.device + (s.current ? ' (this one)' : '') }), el('span', { class: 'sm', text: 'used ' + ago(s.last, data.now) }))); })),
      el('div', { class: 'dh-btns' },
        el('button', { class: 'dh-btn', type: 'button', text: 'Sign out', onclick: function () { api('/api/dash/logout', {}).then(function () { notice = null; view = 'list'; load(); }); } }),
        el('button', { class: 'dh-btn', type: 'button', text: 'Sign out everywhere', onclick: function () { api('/api/dash/logout-all', {}).then(function () { notice = null; view = 'list'; load(); }); } }))));
    var del = sure('Delete my account', 'Tap again to delete for good', 'bad', function () {
      api('/api/dash/delete-account', { confirm: 'delete' }).then(function (r) { notice = r.ok ? msg('Your account was deleted. Your bots keep working.') : msg('Could not delete. Try again.', true); view = 'list'; load(); });
    });
    out.push(el('div', { class: 'dh-card dh-danger' }, el('h2', { text: 'Delete account' }), el('p', { text: 'This removes your account, your bot links and every sign-in. Your bots themselves are not touched.' }), el('div', { class: 'dh-btns' }, del)));
    return out;
  }

  // ---------- one bot ----------
  var TYPE = { status: 'Status check', restart: 'Restart', update: 'Update', settings: 'Settings change', 'signin.code': 'Sign-in code' };
  var STATE = { queued: 'Waiting for the bot', sent: 'Running', done: 'Done', failed: 'Failed', expired: 'Not picked up', lost: 'No answer' };
  var LANG = { auto: 'Automatic', en: 'English', fr: 'French', es: 'Spanish', pt: 'Portuguese', ar: 'Arabic', id: 'Indonesian' };
  function when(t) { try { return new Date(t).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }); } catch (e) { return ''; } }
  function openBot(id) { view = 'bot'; botId = id; bd = null; draft = {}; waitId = null; botMsg = null; head('Manage bot', 'Loading…'); show(U.loading('Loading…')); loadBot(); }
  function openGroups() {
    if (!G) G = TFGroups.create({ el: el, api: api, msg: msg, fact: fact, ago: ago, box: box, redraw: renderGroups, back: function () { G.close(); view = 'bot'; loadBot(); }, signedOut: function () { G.close(); data = { signedIn: false }; view = 'list'; render(); } });
    view = 'groups'; G.open(botId); renderGroups();
  }
  // an invited group admin: the same group pages, but only the groups they admin (the site and the bot both enforce that)
  function openAdminGroups(h) {
    if (!A) A = TFGroups.create({ el: el, api: api, msg: msg, fact: fact, ago: ago, box: box, redraw: renderGroups, back: function () { A.close(); view = 'list'; botId = null; load(); }, signedOut: function () { A.close(); data = { signedIn: false }; view = 'list'; render(); } });
    botId = h.id; helpName = 'Bot of ' + (h.owner || 'someone'); view = 'agroups'; A.open(h.id); renderGroups();
  }
  function openAdmins() {
    if (!AD) AD = TFAdmins.create({ el: el, api: api, msg: msg, ago: ago, sure: sure, redraw: renderAdmins, back: function () { AD.close(); view = 'bot'; loadBot(); }, signedOut: function () { AD.close(); data = { signedIn: false }; view = 'list'; render(); } });
    view = 'admins'; AD.open(botId); renderAdmins();
  }
  function renderAdmins() {
    if (view !== 'admins' || !AD) return;
    head('Group admins', bd && bd.bot ? (bd.bot.label || 'Bot') : 'Manage');
    show.apply(null, AD.render());
  }
  function openOwner() {
    if (!O) O = TFGroups.create({ el: el, api: api, msg: msg, fact: fact, ago: ago, box: box, redraw: renderGroups, back: function () { O.close(); view = 'bot'; loadBot(); }, signedOut: function () { O.close(); data = { signedIn: false }; view = 'list'; render(); } }, { owner: true });
    view = 'owner'; O.open(botId); renderGroups();
  }
  function openTools() {
    if (!T) T = TFTools.create({ el: el, api: api, msg: msg, fact: fact, ago: ago, box: box, sure: sure, redraw: renderTools, back: function () { T.close(); view = 'bot'; loadBot(); }, signedOut: function () { T.close(); data = { signedIn: false }; view = 'list'; render(); } });
    view = 'tools'; T.open(botId); renderTools();
  }
  function openPlugins() {
    if (!P) P = TFPlugins.create({ el: el, api: api, msg: msg, fact: fact, ago: ago, box: box, sure: sure, redraw: renderPlugins, back: function () { P.close(); view = 'bot'; loadBot(); }, signedOut: function () { P.close(); data = { signedIn: false }; view = 'list'; render(); } });
    view = 'plugins'; P.open(botId); renderPlugins();
  }
  function renderPlugins() {
    if (view !== 'plugins' || !P) return;
    head('Plugins', bd && bd.bot ? (bd.bot.label || 'Bot') : 'Manage');
    show.apply(null, P.render());
  }
  function renderTools() {
    if (view !== 'tools' || !T) return;
    head('Owner tools', bd && bd.bot ? (bd.bot.label || 'Bot') : 'Manage');
    show.apply(null, T.render());
  }
  function renderGroups() {
    var X = view === 'owner' ? O : view === 'agroups' ? A : G;
    if ((view !== 'groups' && view !== 'owner' && view !== 'agroups') || !X) return;
    head(view === 'owner' ? 'Bot settings' : 'Groups', view === 'agroups' ? helpName : bd && bd.bot ? (bd.bot.label || 'Bot') : 'Manage');
    show.apply(null, X.render());
  }
  function backToList() { if (G) G.close(); if (O) O.close(); if (T) T.close(); if (A) A.close(); if (AD) AD.close(); view = 'list'; botId = null; bd = null; load(); }
  function resultText(c) {
    var r = c.res || {};
    if (c.type === 'update' && r.state === 'uptodate') return 'You are up to date' + (r.current ? ' (v' + r.current + ').' : '.');
    if (c.type === 'update' && r.state === 'available') return 'Version ' + r.latest + ' is available (you have ' + r.current + ').';
    if (c.type === 'update' && r.state === 'installing') return 'Installing version ' + r.latest + '. The bot restarts by itself.';
    if (c.type === 'restart') return 'The bot is restarting. It is back in a minute.';
    if (c.type === 'settings') return 'Saved' + (r.applied && r.applied.length ? ': ' + r.applied.join(', ') + '.' : '.');
    if (c.type === 'status') return 'Status refreshed.';
    return 'Done.';
  }
  function checkWait() {   // shows how the action the owner just sent ended
    if (!waitId || !bd) return;
    var c = null; bd.cmds.forEach(function (x) { if (x.id === waitId) c = x; });
    if (!c) return;
    if (c.st === 'done') { botMsg = msg(resultText(c)); waitId = null; }
    else if (c.st === 'failed') { botMsg = msg((c.note || 'The bot did not do it.') + ' Nothing was changed unless it says Saved.', true); waitId = null; }
    else if (c.st === 'expired' || c.st === 'lost') { botMsg = msg(c.note || 'The bot did not answer. Check that it is online and try again.', true); waitId = null; }
    else botMsg = msg((c.st === 'sent' ? 'The bot is doing it…' : 'Sent. Waiting for the bot… this can take up to a minute.'));
  }
  function loadBot() {
    if (view !== 'bot') return;
    return api('/api/dash/bot/' + botId).then(function (r) {
      if (view !== 'bot') return;
      if (r.status === 401) { data = { signedIn: false }; view = 'list'; return render(); }
      if (!r.ok) { notice = msg((r.json && r.json.error) || 'That bot was not found.', true); return backToList(); }
      bd = r.json; busy = false; checkWait(); renderBot();
    }).catch(function () { botMsg = msg('Could not reach the site. Retrying…', true); renderBot(); });
  }
  function send(type, args, confirm) {
    busy = true; botMsg = msg('Sending…'); renderBot();
    api('/api/dash/cmd', { botId: botId, type: type, args: args || {}, confirm: confirm === true }).then(function (r) {
      if (!r.ok) { botMsg = msg((r.json && r.json.error) || 'Could not send. Try again.', true); busy = false; return renderBot(); }
      waitId = r.json.id; if (type === 'settings') draft = {};
      loadBot();
    }).catch(function () { botMsg = msg('Could not reach the site. Try again.', true); busy = false; renderBot(); });
  }
  function select(key, options, current) {
    var s = el('select', { class: 'dh-input', 'aria-label': key });
    options.forEach(function (o) { var op = el('option', { value: o[0], text: o[1] }); if (String(o[0]) === String(current)) op.selected = true; s.appendChild(op); });
    s.addEventListener('change', function () { draft[key] = s.value; });
    return s;
  }
  function field(label, control, help) { return el('div', { class: 'dh-field' }, el('label', { text: label }), control, help ? el('small', { text: help }) : null); }
  function ch(icon, color, title) { return el('div', { class: 'dh-row' }, U.tile(icon, color, true), el('div', { class: 'grow' }, el('h2', { text: title }))); }
  function qt(icon, color, title, text, on, run) {   // a big square button that opens one of the bot's pages
    var b = el('button', { class: 'ds-qt c-' + color, type: 'button', disabled: on ? null : 'disabled' }, U.tile(icon, color), el('span', null, el('b', { text: title }), el('small', { text: text })), U.ico('cr', 'go'));
    b.addEventListener('click', run);
    return b;
  }
  function renderBot() {
    if (view !== 'bot' || !bd) return;
    var b = bd.bot, cfg = b.cfg || {}, can = b.online && bd.control && !b.paused && b.remote && !busy;
    head(b.label || 'Manage bot', b.online ? 'Online' : 'Offline · seen ' + ago(b.lastSeen, bd.now), 'Manage bot');
    var parts = [el('div', { class: 'dh-btns top' }, el('button', { class: 'dh-btn', type: 'button', text: '← My bots', onclick: backToList }))];
    if (!bd.control) parts.push(msg('Remote control is switched off on this site for now. You can still see your bot here.', true));
    else if (!b.online) parts.push(msg('The bot is offline, so actions are not available. Start it and this page updates by itself.', true));
    else if (b.paused) parts.push(msg('Remote control is paused for this bot. Use "Resume" in Safety below.', true));
    else if (!b.remote) parts.push(msg('Remote control is switched off on the bot itself. In WhatsApp, send ".dashboard remote on" to allow it.', true));
    if (botMsg) parts.push(botMsg);

    var health = el('div', { class: 'dh-card' }, ch('heart', b.online ? 'ok' : 'amber', 'Health'),
      el('div', { class: 'dh-facts' }, fact('Version', b.version || '–'), fact('Running for', b.online ? span(b.uptime) : '–'), fact('Mode', b.mode || '–'), fact('Runs on', b.platform || '–'),
        fact('Memory', b.mem ? b.mem + ' MB' : '–'), fact('Node', b.node || '–')),
      el('div', { class: 'dh-btns' }, el('button', { class: 'dh-btn', type: 'button', text: 'Refresh status', disabled: can ? null : 'disabled', onclick: function () { send('status'); } })));
    parts.push(health);
    parts.push(el('div', { class: 'ds-grid2' },
      qt('groups', 'cyan', 'Groups', 'Welcome, filters, spam', b.online, openGroups),
      qt('tools', 'amber', 'Owner tools', 'Broadcast, keys, backup', b.online, openTools),
      qt('plug', 'pink', 'Plugins', 'Turn on, off or add', b.online, openPlugins),
      qt('uplus', 'sky', 'Group admins', 'Invite helpers', b.online, openAdmins),
      qt('sliders', 'vio', 'Bot settings', 'Status and chatbot', b.online, openOwner)));

    var upd = el('div', { class: 'dh-card' }, ch('down', 'sky', 'Updates'), el('p', { text: 'You have version ' + (b.version || '–') + '. Check first, then install if there is a new one. The bot restarts by itself after an update.' }),
      el('div', { class: 'dh-btns' },
        el('button', { class: 'dh-btn', type: 'button', text: 'Check for updates', disabled: can ? null : 'disabled', onclick: function () { send('update', { apply: false }); } }),
        can ? sure('Update now', 'Tap again to update', 'main', function () { send('update', { apply: true }, true); }) : el('button', { class: 'dh-btn main', type: 'button', text: 'Update now', disabled: 'disabled' })));
    parts.push(upd);

    var form = el('div', { class: 'dh-card' }, ch('sliders', 'vio', 'Settings'), el('p', { text: 'Only the settings below can be changed from here. Everything else stays in WhatsApp.' }));
    var cur = function (k, d) { return draft[k] !== undefined ? draft[k] : (cfg[k] !== undefined ? cfg[k] : d); };
    form.appendChild(field('Who can use the bot', select('mode', [['private', 'Only me (private)'], ['public', 'Everyone (public)']], cur('mode', 'private'))));
    var pf = el('input', { class: 'dh-input', type: 'text', maxlength: '3', value: cur('prefix', ''), 'aria-label': 'Prefix', placeholder: '.' });
    pf.addEventListener('input', function () { draft.prefix = pf.value; });
    form.appendChild(field('Command symbol', pf, '1 to 3 symbols, no letters or numbers.'));
    form.appendChild(field('Language', select('lang', Object.keys(LANG).map(function (k) { return [k, LANG[k]]; }), cur('lang', 'auto'))));
    form.appendChild(field('Install updates by itself', select('autoupdate', [['true', 'On'], ['false', 'Off']], String(cur('autoupdate', true)))));
    form.appendChild(field('Calls to the bot', select('anticall', [['off', 'Allow'], ['reject', 'Reject'], ['block', 'Reject and block']], cur('anticall', 'off'))));
    form.appendChild(field('Link previews', select('linkpreview', [['true', 'On'], ['false', 'Off']], String(cur('linkpreview', true)))));
    form.appendChild(el('div', { class: 'dh-btns' }, el('button', { class: 'dh-btn main', type: 'button', text: 'Save changes', disabled: can ? null : 'disabled', onclick: function () {
      var out = {}, n = 0;
      Object.keys(draft).forEach(function (k) {
        var v = draft[k];
        if (k === 'autoupdate' || k === 'linkpreview') v = v === true || v === 'true';
        if (k === 'prefix' && v === '') return;
        if (JSON.stringify(v) !== JSON.stringify(cfg[k])) { out[k] = v; n++; }
      });
      if (!n) { botMsg = msg('Nothing to save: you have not changed anything.'); return renderBot(); }
      send('settings', out);
    } })));
    parts.push(form);

    parts.push(el('div', { class: 'dh-card' }, ch('power', 'bad', 'Restart'), el('p', { text: 'Restarts the bot. It is back in about a minute and tells you in WhatsApp.' }),
      el('div', { class: 'dh-btns' }, can ? sure('Restart bot', 'Tap again to restart', 'bad', function () { send('restart', {}, true); }) : el('button', { class: 'dh-btn bad', type: 'button', text: 'Restart bot', disabled: 'disabled' }))));

    parts.push(el('div', { class: 'dh-card' }, ch('shield', 'ok', 'Safety and limits'),
      el('ul', { class: 'dh-list' },
        el('li', null, el('b', { text: 'What this page can do' }), el('span', { text: 'status, update, restart and the settings above' })),
        el('li', null, el('b', { text: 'What it never does' }), el('span', { text: 'read chats, run commands as you, see your login or keys' })),
        el('li', null, el('b', { text: 'You are told' }), el('span', { text: 'the bot messages you in WhatsApp for every change' }))),
      el('p', { text: 'Every action is signed by this site and the bot checks it. You can also switch it off in WhatsApp with ".dashboard remote off".' }),
      el('div', { class: 'dh-btns' }, el('button', { class: 'dh-btn' + (b.paused ? ' main' : ' bad'), type: 'button', text: b.paused ? 'Resume remote control' : 'Pause remote control', onclick: function () {
        api('/api/dash/pause', { botId: botId, paused: !b.paused }).then(function (r) { botMsg = r.ok ? msg(b.paused ? 'Remote control is on again.' : 'Remote control is paused.') : msg('Could not change it. Try again.', true); loadBot(); });
      } }))));

    var act = el('div', { class: 'dh-card' }, ch('act', 'cyan', 'Activity'));
    if (!bd.audit.length) act.appendChild(el('p', { text: 'Nothing yet. Actions you send from here are listed here.' }));
    else act.appendChild(el('ul', { class: 'dh-list' }, bd.audit.map(function (e) {
      return el('li', null, U.tile(e.st === 'failed' || e.st === 'lost' || e.st === 'expired' ? 'warn' : e.st === 'done' ? 'check' : 'clock', e.st === 'failed' || e.st === 'lost' || e.st === 'expired' ? 'bad' : e.st === 'done' ? 'ok' : 'amber', true), el('div', { class: 'grow' }, el('b', { text: (TYPE[e.type] || e.type) + ' · ' + (STATE[e.st] || e.st) }), el('span', { class: 'sm', text: when(e.t) + (e.by ? ' · ' + e.by : '') + (e.note ? ' · ' + e.note : '') })));
    })));
    parts.push(act);
    show.apply(null, parts);
  }

  function render() {
    if (!data || !data.signedIn) return viewSignedOut();
    if (view === 'bot') return renderBot();
    if (view === 'groups' || view === 'owner' || view === 'agroups') return renderGroups();
    if (view === 'admins') return renderAdmins();
    if (view === 'tools') return renderTools();
    if (view === 'plugins') return renderPlugins();
    head(tab === 'account' ? 'Account' : 'My bots', 'Signed in as ' + (data.account.methods[0] ? data.account.methods[0].label : 'you') + '.');
    var parts = [notice, tabs()].concat(tab === 'account' ? viewAccount() : viewBots());
    show.apply(null, parts);
  }

  // ---------- loading ----------
  function load() {
    return api('/api/dash/status').then(function (s) {
      if (!s.ok || !s.json.open) return viewClosed();
      return api('/api/dash/me').then(function (r) { data = r.ok ? r.json : { signedIn: false }; render(); });
    }).catch(function () { head('Dashboard', ''); show(U.problem('Could not reach the site', 'Check your connection, then try again.', load)); });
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
  timer = setInterval(function () {
    if (document.hidden || !data || !data.signedIn) return;
    if (view === 'groups' && G) { G.tick(); return; }
    if (view === 'agroups' && A) { A.tick(); return; }
    if (view === 'admins' && AD) { AD.tick(); return; }
    if (view === 'owner' && O) { O.tick(); return; }
    if (view === 'tools' && T) { T.tick(); return; }
    if (view === 'plugins' && P) { P.tick(); return; }
    if (view === 'bot') { var a = document.activeElement; if (a && box.contains(a) && (a.tagName === 'INPUT' || a.tagName === 'SELECT')) return; loadBot(); return; }
    if (tab === 'bots') api('/api/dash/me').then(function (r) { if (r.ok && r.json.signedIn) { data = r.json; render(); } }).catch(function () {});
  }, 4000);
  buildNav();
  start();
})();
