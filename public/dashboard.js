/* Dashboard page (v3.40.0). Sign in with a one-time link from your own bot, or with your number and a code your bot sends you; see your bots,
   manage one remotely (status, updates, settings, restart, activity) and manage your account.
   Everything shown is put on the page as text (never as HTML). The sign-in token travels after the # of the link, so it never reaches a server log. */
(function () {
  'use strict';
  var box = document.getElementById('dash'), title = document.getElementById('dh-title'), lead = document.getElementById('dh-lead');
  var tab = 'bots', data = null, timer = null, notice = null;
  var G = null, O = null, T = null, P = null, A = null, AD = null, helpName = '';   // group pages and the owner's settings page (dashboard-groups.js)
  var view = 'list', botId = null, bd = null, draft = {}, waitId = null, botMsg = null, busy = false;
  var cur = null, gate = null, gateSec = 'home', focusH2 = null, app = null, navEl = null, subbar = null, content = null;   // v3.49.0: the new layout (bottom bar on phones, side menu on computers)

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

  // small icons, drawn from fixed shapes (never from text the user typed). Same drawings as the rest of the site, so their motion matches.
  var ICONS = {
    home: 'p:M4 11l8-7 8 7|p:M6 10v10h12V10|p:M10 20v-5h4v5', groups: 'c:9,8,3.2|p:M3 20c0-3.3 2.7-6 6-6s6 2.7 6 6|c:17,9,2.5|p:M17 14c2.5 0 4 2 4 5',
    tools: 'p:M14.7 6.3a4 4 0 0 0-5.4 5.4L3.5 17.5a1.8 1.8 0 0 0 2.5 2.5l5.8-5.8a4 4 0 0 0 5.4-5.4l-2.6 2.6-2.4-.6-.6-2.4z', plug: 'p:M12 22v-5M9 8V2M15 8V2M18 8v5a6 6 0 0 1-12 0V8z',
    user: 'c:12,8,4|p:M4 21c0-4.4 3.6-8 8-8s8 3.6 8 8', bot: 'r:4,8,16,12,3|p:M12 8V5M9 13v1.5M15 13v1.5|c:12,3.8,1', chevD: 'p:m6 9 6 6 6-6', chevR: 'p:m9 18 6-6-6-6',
    send: 'p:M21 3 10 14M21 3l-7 18-4-7-7-4z', key: 'c:8,15,4|p:m11 12 9-9M16 7l3 3', archive: 'r:3,4,18,5,1|p:M5 9v10h14V9M10 13h4', reset: 'p:M4 12a8 8 0 1 0 2.6-5.9M4 4v5h5',
    sliders: 'p:M4 7h10M18 7h2M4 17h2M10 17h10|c:16,7,2|c:8,17,2', uplus: 'c:9,8,3.5|p:M3 20c0-3.5 2.7-6 6-6s6 2.5 6 6M19 8v6M16 11h6', refresh: 'p:M20 12a8 8 0 1 1-2.6-5.9M20 4v5h-5', down: 'p:M12 4v11M7 11l5 5 5-5M5 20h14',
    power: 'p:M12 3v9M6.3 6.8a8 8 0 1 0 11.4 0', check: 'p:M5 12.5l4.5 4.5L19 7.5', warn: 'p:M12 4 21 20H3z|p:M12 10v4M12 17v.1', info: 'c:12,12,9|p:M12 11v5.5M12 7.5v.1', link: 'p:M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7',
    phone: 'r:7,2.5,10,19,2.5|p:M11 18h2', out: 'p:M10 4H5v16h5M16 8l4 4-4 4M20 12H9', trash: 'p:M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13', shield: 'p:M12 3l7 2.8v5.5c0 4.2-2.8 7.8-7 9.2-4.2-1.4-7-5-7-9.2V5.8z|p:M8.5 12l2.5 2.5 4.5-5'
  };
  function ico(name, cls) {
    var NS = 'http://www.w3.org/2000/svg', sv = document.createElementNS(NS, 'svg');
    sv.setAttribute('viewBox', '0 0 24 24'); sv.setAttribute('fill', 'none'); sv.setAttribute('stroke', 'currentColor'); sv.setAttribute('stroke-width', '1.8'); sv.setAttribute('stroke-linecap', 'round'); sv.setAttribute('stroke-linejoin', 'round'); sv.setAttribute('aria-hidden', 'true');
    if (cls) sv.setAttribute('class', cls);
    String(ICONS[name] || '').split('|').forEach(function (part) {
      var kind = part.slice(0, 1), v = part.slice(2), n;
      if (kind === 'p') { n = document.createElementNS(NS, 'path'); n.setAttribute('d', v); }
      else if (kind === 'c') { var c = v.split(','); n = document.createElementNS(NS, 'circle'); n.setAttribute('cx', c[0]); n.setAttribute('cy', c[1]); n.setAttribute('r', c[2]); }
      else { var r = v.split(','); n = document.createElementNS(NS, 'rect'); n.setAttribute('x', r[0]); n.setAttribute('y', r[1]); n.setAttribute('width', r[2]); n.setAttribute('height', r[3]); n.setAttribute('rx', r[4]); }
      sv.appendChild(n);
    });
    return sv;
  }
  var NAV = [['home', 'Home', 'home', 'vio'], ['groups', 'Groups', 'groups', 'cyan'], ['tools', 'Tools', 'tools', 'amber'], ['plugins', 'Plugins', 'plug', 'pink'], ['account', 'Account', 'user', 'sky']];
  function botById(id) { var o = null; ((data && data.bots) || []).forEach(function (b) { if (b.id === id) o = b; }); return o; }
  function pickBot() {   // the bot the Groups, Tools and Plugins sections work on: the last one opened, else the first one that is online
    var list = (data && data.bots) || [];
    if (cur && botById(cur)) return cur;
    var o = list.filter(function (b) { return b.online; })[0] || list[0] || null;
    cur = o ? o.id : null; return cur;
  }
  function secOf() {
    if (view === 'list') return tab === 'account' ? 'account' : 'home';
    if (view === 'groups') return 'groups';
    if (view === 'owner' || view === 'admins' || view === 'tools' || view === 'toolshub') return 'tools';
    if (view === 'plugins') return 'plugins';
    if (view === 'gate') return gateSec;
    return 'home';   // a bot's own page and the groups of a bot you were invited to
  }
  function head(t, l) { title.textContent = t; lead.textContent = l; }
  function buildApp() {
    box.textContent = '';
    app = el('div', { class: 'dh-app' });
    navEl = el('nav', { class: 'dh-nav', 'aria-label': 'Dashboard sections' });
    NAV.forEach(function (n) {
      navEl.appendChild(el('button', { class: 'dh-navbtn c-' + n[3], type: 'button', 'data-sec': n[0], onclick: function () { goSec(n[0]); } }, ico(n[2]), el('span', { text: n[1] })));
    });
    subbar = el('div', { class: 'dh-sub' }); content = el('div', { class: 'dh-content' });
    app.appendChild(navEl); app.appendChild(el('div', { class: 'dh-col2' }, subbar, content)); box.appendChild(app);
  }
  // v4.0.2: the page checks the bot every few seconds. It only redraws what really changed, so nothing blinks and a swiped row stays put.
  var pageKey = '';
  function stamp(n) {   // what a piece looks like right now. Drawings are skipped: tf2-icons.js adds to them after they are drawn.
    if (n.nodeType === 3) return n.nodeValue;
    if (n.nodeName.toLowerCase() === 'svg') return '<svg>';
    if (n.nodeName === 'DIV' && n.className === 'dh-scene') return '<scene>';   // the 3D picture is moved in after drawing
    var s = '<' + n.nodeName, i;
    for (i = 0; i < n.attributes.length; i++) s += ' ' + n.attributes[i].name + '=' + n.attributes[i].value;
    if (/^(INPUT|SELECT|TEXTAREA)$/.test(n.nodeName)) s += ' now=' + n.value;
    s += '>';
    for (i = 0; i < n.childNodes.length; i++) s += stamp(n.childNodes[i]);
    return s + '</>';
  }
  function same(parent, nodes) {
    var a = [].map.call(parent.childNodes, stamp), b = nodes.map(stamp);
    return JSON.stringify(a) === JSON.stringify(b);
  }
  function put(parent, nodes) { if (same(parent, nodes)) return false; parent.textContent = ''; nodes.forEach(function (n) { parent.appendChild(n); }); return true; }
  function paintShell() {
    var s = secOf(); app.setAttribute('data-sec', s);
    [].forEach.call(navEl.children, function (b) { if (b.getAttribute('data-sec') === s) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); });
    var withBot = ['bot', 'groups', 'owner', 'tools', 'toolshub', 'admins', 'plugins', 'gate'].indexOf(view) >= 0 && data.bots && data.bots.length;
    if (!withBot) return put(subbar, []);
    var b = botById(view === 'bot' ? botId : (botId || cur)) || botById(pickBot()), many = data.bots.length > 1;
    put(subbar, [el('button', { class: 'dh-chip' + (many ? '' : ' one'), type: 'button', 'aria-label': many ? 'Choose a bot. Now: ' + (b ? b.label : '') : 'Bot: ' + (b ? b.label : ''), onclick: many ? chooseBot : null },
      el('i', { class: 'dh-dot' + (b && b.online ? ' on' : '') }), el('span', { text: b ? (b.label || 'Bot') : 'Bot' }), many ? ico('chevD') : null)]);
  }
  function show() {
    var nodes = [].slice.call(arguments);
    if (!(data && data.signedIn)) {
      app = null; box.textContent = ''; nodes.forEach(function (n) { if (n) box.appendChild(n); });
      var auth = !!box.querySelector('.dh-authhero'); document.body.classList.toggle('dh-home', auth);
      var sc = box.querySelector('[data-scene=auth]'); if (sc && window.TFBot) TFBot.mount(sc, 'auth');
      return;
    }
    if (!app || app.parentNode !== box) buildApp();
    paintShell();
    document.body.classList.toggle('dh-home', nodes.some(function (n) { return n && n.className === 'dh-hero'; }));
    var key = [view, tab, botId, gateSec].join('|'), fresh = key !== pageKey, side = content.querySelector('.dh-side'), x = side ? side.scrollLeft : 0;
    var next = nodes.filter(Boolean);
    if (!fresh && same(content, next)) return;
    pageKey = key; content.className = 'dh-content' + (fresh ? ' dh-fresh' : '');   // the slide-in is only for a newly opened page
    content.textContent = ''; next.forEach(function (n) { content.appendChild(n); });
    var side2 = content.querySelector('.dh-side'); if (side2 && !fresh) side2.scrollLeft = x;   // keep the swiped row where you left it
    var scene = content.querySelector('.dh-scene'); if (scene && window.TFBot) TFBot.mount(scene, 'home');
  }
  // a bottom sheet to choose the bot (only when there is more than one)
  var sheetEl = null;
  function closeSheet() { if (sheetEl && sheetEl.parentNode) sheetEl.parentNode.removeChild(sheetEl); sheetEl = null; document.removeEventListener('keydown', sheetKey); }
  function sheetKey(e) { if (e.key === 'Escape') closeSheet(); }
  function chooseBot() {
    closeSheet();
    var list = el('div', { class: 'dh-sheetlist' });
    data.bots.forEach(function (b) {
      list.appendChild(el('button', { class: 'dh-sheetbtn' + (b.id === (botId || cur) ? ' on' : ''), type: 'button', onclick: function () { closeSheet(); switchBot(b.id); } },
        el('i', { class: 'dh-dot' + (b.online ? ' on' : '') }), el('span', { class: 'dh-grow', text: b.label || 'Bot' }), el('small', { text: b.online ? 'Online' : 'Offline' })));
    });
    sheetEl = el('div', { class: 'dh-sheetbg', onclick: function (e) { if (e.target === sheetEl) closeSheet(); } },
      el('div', { class: 'dh-sheet', role: 'dialog', 'aria-label': 'Choose a bot' }, el('div', { class: 'dh-grab' }), el('h2', { text: 'Choose a bot' }), list, el('button', { class: 'dh-btn', type: 'button', text: 'Close', onclick: closeSheet })));
    document.body.appendChild(sheetEl); document.addEventListener('keydown', sheetKey);
    var f = sheetEl.querySelector('button'); if (f) f.focus();
  }
  function switchBot(id) { cur = id; if (view === 'bot') return openBot(id); if (view === 'list') return render(); goSec(secOf()); }

  // action results ("Saved", "Could not send") pop up under the header so they are always seen, wherever the page is scrolled
  var toastEl = null, toastT = 0, toastTxt = '';
  function hideToast() { clearTimeout(toastT); if (toastEl && toastEl.parentNode) toastEl.parentNode.removeChild(toastEl); toastEl = null; toastTxt = ''; }
  function note(text, err) {
    if (!text) return null;
    if (toastEl && toastTxt === text && toastEl.parentNode) { clearTimeout(toastT); toastT = setTimeout(hideToast, err ? 8000 : 6000); return null; }
    hideToast();
    var kind = err ? 'bad' : /(Saved|saved|Done|applied|Unlinked|deleted|up to date|restarting|refreshed|on again|paused|started|Stopping|Asked|Installing|Removing|Turning)/.test(text) ? 'ok' : 'info';
    toastEl = el('div', { class: 'dh-toast ' + kind, role: err ? 'alert' : 'status', onclick: hideToast }, el('i', { class: 'dh-tdot' }), el('span', { text: text }));
    toastTxt = text; document.body.appendChild(toastEl); toastT = setTimeout(hideToast, err ? 8000 : 6000);
    return null;
  }
  function msg(text, err) { return el('div', { class: 'dh-msg' + (err ? ' err' : ''), role: err ? 'alert' : 'status', text: text }); }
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

  // ---------- views ----------
  function viewClosed() {
    head('Dashboard', 'The dashboard is not open yet.');
    show(el('div', { class: 'dh-card' }, el('h2', { text: 'Not open yet' }), el('p', { text: 'The dashboard needs saved storage on this site, and the site owner has not switched it on yet. Please check again later.' })));
  }
  // ---------- sign-in (v4.2.0): a 3D picture, then one choice: your number or a link ----------
  function numberPanel() {
    var num = el('input', { class: 'dh-input', type: 'tel', inputmode: 'tel', autocomplete: 'tel', placeholder: '+234 801 234 5678', 'aria-label': 'Your WhatsApp number' });
    var code = el('input', { class: 'dh-input dh-code6', type: 'text', inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: '6', placeholder: '000000', 'aria-label': 'Your 6-digit code' });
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
    step2.appendChild(el('div', { class: 'dh-field' }, code)); step2.appendChild(el('div', { class: 'dh-btns' }, go));
    return el('div', null, el('p', { class: 'dh-small', text: 'Your bot sends a code to your own WhatsApp chat. Use the number the bot runs on.' }), el('div', { class: 'dh-field' }, num), el('div', { class: 'dh-btns' }, send), out, step2);
  }
  function linkPanel() {
    return el('div', null,
      el('ol', { class: 'dh-steps' },
        el('li', null, el('span', null, 'Open the chat with your own bot in WhatsApp (the number you linked).')),
        el('li', null, el('span', null, 'Send ', el('code', { text: '.dashboard' }), ' (use your own prefix if it is not a dot).')),
        el('li', null, el('span', null, 'Tap the link the bot sends back. It works once and for 5 minutes.'))),
      el('p', { class: 'dh-small', text: 'No link? Your bot may be older than this feature, or not linked on this site. Link your number once more and update the bot.' }));
  }
  function viewSignedOut(problem) {
    head('Welcome back', 'Sign in to your bot');
    var p1 = el('div', { class: 'dh-panel' }, numberPanel()), p2 = el('div', { class: 'dh-panel', hidden: 'hidden' }, linkPanel());
    var t1 = el('button', { class: 'dh-tab', type: 'button', role: 'tab', 'aria-selected': 'true', text: 'With my number' });
    var t2 = el('button', { class: 'dh-tab', type: 'button', role: 'tab', 'aria-selected': 'false', text: 'With a link' });
    function pick(n) { t1.setAttribute('aria-selected', String(n === 1)); t2.setAttribute('aria-selected', String(n === 2)); p1.hidden = n !== 1; p2.hidden = n !== 2; }
    t1.addEventListener('click', function () { pick(1); }); t2.addEventListener('click', function () { pick(2); });
    show(el('div', { class: 'dh-auth' },
      el('div', { class: 'dh-authhero' }, el('div', { class: 'dh-scene2', 'data-scene': 'auth', 'aria-hidden': 'true' }), el('h1', { text: 'Welcome back' }), el('p', { text: 'Sign in to your bot' })),
      problem ? msg(problem, true) : null,
      el('div', { class: 'dh-tabs', role: 'tablist' }, t1, t2), p1, p2,
      el('p', { class: 'dh-after' }, 'No bot yet? ', el('a', { href: '/pair', text: 'Link your number' }), ' or ', el('a', { href: '/deploy', text: 'Deploy a bot' }))));
  }
  // ---------- Home (v4.1.0): a greeting over the 3D bot, four boxes, then the logs ----------
  function greeting() { var h = new Date().getHours(); return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening'; }
  function cap(t) { return t ? t.charAt(0).toUpperCase() + t.slice(1) : '–'; }
  function stat(label, value, icon, color) { return el('div', { class: 'dh-stat c-' + color }, ico(icon), el('span', { text: label }), el('b', { text: value })); }
  function botMenu(b) {   // the three dots: unlink lives here, away from Manage
    closeSheet();
    var un = sure('Unlink this bot', 'Tap again to unlink', 'bad', function () {
      closeSheet();
      api('/api/dash/unlink', { botId: b.id }).then(function (r) { notice = r.ok ? note('Unlinked. The bot keeps working; it just no longer reports here. To link it again, send .dashboard or link your number once more.') : note((r.json && r.json.error) || 'Could not unlink. Try again.', true); load(); });
    });
    sheetEl = el('div', { class: 'dh-sheetbg', onclick: function (e) { if (e.target === sheetEl) closeSheet(); } },
      el('div', { class: 'dh-sheet', role: 'dialog', 'aria-label': 'Bot options' }, el('div', { class: 'dh-grab' }), el('h2', { text: b.label || 'Bot' }), un, el('button', { class: 'dh-btn', type: 'button', text: 'Close', onclick: closeSheet })));
    document.body.appendChild(sheetEl); document.addEventListener('keydown', sheetKey);
    var f = sheetEl.querySelector('button'); if (f) f.focus();
  }
  function homeTop(b, now) {
    var name = data.account.name || '', many = data.bots.length > 1;
    var state = b.paused ? 'Your bot is paused' : b.online ? 'Your bot is online' : 'Your bot is offline · seen ' + ago(b.lastSeen, now);
    return el('div', { class: 'dh-hero' },
      el('div', { class: 'dh-scene', 'aria-hidden': 'true' }),
      el('div', { class: 'dh-hi' },
        el('div', { class: 'dh-grow' },
          el('h1', null, el('small', { text: greeting() + (name ? ',' : '') }), name ? el('span', { text: name }) : null),
          el('p', { class: 'dh-live' + (b.online && !b.paused ? ' on' : ''), text: state }),
          name ? null : el('button', { class: 'dh-link', type: 'button', text: 'Add your name', onclick: function () { goSec('account'); } }))),
      many ? el('button', { class: 'dh-chip', type: 'button', 'aria-label': 'Choose a bot. Now: ' + (b.label || 'Bot'), onclick: chooseBot }, el('i', { class: 'dh-dot' + (b.online ? ' on' : '') }), el('span', { text: b.label || 'Bot' }), ico('chevD')) : null,
      el('div', { class: 'dh-stats' },
        stat('Version', b.version || '–', 'archive', 'vio'), stat('Running for', b.online ? span(b.uptime) : '–', 'refresh', 'cyan'),
        stat('Mode', cap(b.mode), 'shield', 'pink'), stat('Runs on', cap(b.platform), 'phone', 'sky')),
      el('div', { class: 'dh-manage' },
        el('button', { class: 'dh-btn main', type: 'button', 'data-k': b.id, text: 'Manage bot', onclick: function () { openBot(b.id); } }),
        el('button', { class: 'dh-btn dh-more', type: 'button', 'data-k': b.id, 'aria-label': 'Bot options', text: '⋯', onclick: function () { botMenu(b); } })));
  }
  function homeLogs(b) {
    var l = b.log || [];
    return el('div', { class: 'dh-logs' }, el('h2', { class: 'dh-sec', text: 'Logs' }),
      el('div', { class: 'dh-card' }, l.length ? el('ul', { class: 'dh-list' }, l.map(function (e) {
        return el('li', null, el('div', null, el('b', { text: TYPE[e.type] || e.type }), el('em', { class: e.st === 'done' ? 'ok' : e.st === 'queued' || e.st === 'sent' ? 'wait' : 'bad', text: STATE[e.st] || e.st })), el('span', { text: when(e.t) }));
      })) : el('p', { text: 'Nothing yet. What you do from this dashboard is listed here.' })));
  }
  function viewBots() {
    var list = data.bots, now = data.now, out = [];
    var helping = data.helping || [];
    if (!list.length && !helping.length) out.push(el('div', { class: 'dh-card' }, el('h2', { text: 'No bots yet' }), el('p', { text: 'Bots you link on this site appear here once they report in (this takes a minute or two after the bot starts). A bot made before this feature must be updated, then linked once more.' }), el('div', { class: 'dh-btns' }, el('a', { class: 'dh-btn main dh-a', href: '/deploy', text: 'Deploy a bot' }))));
    if (list.length) { var b = botById(pickBot()); out.push(homeTop(b, now)); out.push(homeLogs(b)); }
    if (helping.length) {
      out.push(el('h2', { class: 'dh-sec', text: 'Groups you help manage' }));
      helping.forEach(function (h) {
        out.push(el('div', { class: 'dh-card' }, el('h2', { text: 'A bot owned by ' + (h.owner || 'someone') }), el('small', { text: 'You were invited as a group admin' + (h.as ? ' (' + h.as + ')' : '') + '. You can change the settings of the groups where you are an admin.' }),
          el('div', { class: 'dh-btns' }, el('button', { class: 'dh-btn main', type: 'button', 'data-k': h.id, text: 'Open my groups', disabled: h.online ? null : 'disabled', onclick: function () { openAdminGroups(h); } })), h.online ? '' : el('small', { text: 'The bot is offline right now.' })));
      });
    }
    out.push(el('p', { class: 'dh-small', text: 'Bot missing? Link its number once more on the Pair page, then update the bot.' }));
    return out;
  }
  function nameCard() {
    var inp = el('input', { class: 'dh-input', type: 'text', maxlength: '30', autocomplete: 'given-name', placeholder: 'Your name', 'aria-label': 'Your name' });
    inp.value = data.account.name || '';
    var out = el('div');
    var save = el('button', { class: 'dh-btn main', type: 'button', text: 'Save name', onclick: function () {
      save.disabled = true;
      api('/api/dash/name', { name: inp.value }).then(function (r) {
        save.disabled = false; out.textContent = '';
        if (!r.ok) return out.appendChild(msg((r.json && r.json.error) || 'Could not save. Try again.', true));
        data.account.name = r.json.name; inp.value = r.json.name; out.appendChild(msg('Saved.'));
      }).catch(function () { save.disabled = false; out.textContent = ''; out.appendChild(msg('Could not reach the site. Try again.', true)); });
    } });
    return el('div', { class: 'dh-card' }, el('h2', { text: 'Your name' }), el('p', { text: 'Home greets you with it. Leave it empty to remove it.' }), el('div', { class: 'dh-field' }, inp), el('div', { class: 'dh-btns' }, save), out);
  }
  function appearanceCard() {   // dark, light or follow the phone (the choice itself is made by tf2-theme.js and kept on this device)
    var mode = window.TFTheme ? TFTheme.mode() : 'system', seg = el('div', { class: 'dh-seg', role: 'group', 'aria-label': 'Appearance' });
    [['dark', 'Dark'], ['light', 'Light'], ['system', 'System']].forEach(function (o) {
      seg.appendChild(el('button', { class: 'dh-segbtn', type: 'button', 'aria-pressed': String(mode === o[0]), text: o[1], onclick: function () { if (window.TFTheme) TFTheme.set(o[0]); render(); } }));
    });
    return el('div', { class: 'dh-card' }, el('h2', { text: 'Appearance' }), el('p', { text: 'System follows your phone.' }), seg);
  }
  function viewAccount() {
    var a = data.account, out = [nameCard(), appearanceCard()];
    out.push(el('div', { class: 'dh-card' }, el('h2', { text: 'Sign-in methods' }),
      el('ul', { class: 'dh-list' }, a.methods.map(function (m) { return el('li', null, el('b', { text: m.type === 'whatsapp' ? 'WhatsApp' : m.type }), el('span', { text: m.label })); })),
      el('p', { text: 'More ways to sign in will be added later.' })));
    out.push(el('div', { class: 'dh-card' }, el('h2', { text: 'Where you are signed in' }),
      el('ul', { class: 'dh-list' }, data.sessions.map(function (s) { return el('li', null, el('b', { text: s.device + (s.current ? ' (this one)' : '') }), el('span', { text: 'used ' + ago(s.last, data.now) })); })),
      el('div', { class: 'dh-btns' },
        el('button', { class: 'dh-btn', type: 'button', text: 'Sign out', onclick: function () { api('/api/dash/logout', {}).then(function () { notice = null; view = 'list'; load(); }); } }),
        el('button', { class: 'dh-btn', type: 'button', text: 'Sign out everywhere', onclick: function () { api('/api/dash/logout-all', {}).then(function () { notice = null; view = 'list'; load(); }); } }))));
    var del = sure('Delete my account', 'Tap again to delete for good', 'bad', function () {
      api('/api/dash/delete-account', { confirm: 'delete' }).then(function (r) { notice = r.ok ? note('Your account was deleted. Your bots keep working.') : note('Could not delete. Try again.', true); view = 'list'; load(); });
    });
    out.push(el('div', { class: 'dh-card' }, el('h2', { text: 'Delete account' }), el('p', { text: 'This removes your account, your bot links and every sign-in. Your bots themselves are not touched.' }), el('div', { class: 'dh-btns' }, del)));
    return out;
  }

  // ---------- one bot ----------
  var TYPE = { 'db.save': 'Database save', status: 'Status check', restart: 'Restart', update: 'Update', settings: 'Settings change', 'signin.code': 'Sign-in code', 'group.set': 'Group settings', 'owner.set': 'Bot settings', 'bc.start': 'Broadcast', 'bc.stop': 'Broadcast stop', 'keys.set': 'API key saved', 'keys.remove': 'API key removed', 'keys.reveal': 'API key shown', 'reset.start': 'Reset settings', 'reset.undo': 'Undo reset', 'backup.get': 'Backup download', 'backup.preview': 'Backup check', 'backup.apply': 'Backup restore', 'plugins.prepare': 'Plugin check', 'plugins.install': 'Plugin install', 'plugins.set': 'Plugin change', 'admins.add': 'Admin invited', 'admins.remove': 'Admin removed' };
  var STATE = { queued: 'Waiting for the bot', sent: 'Running', done: 'Done', failed: 'Failed', expired: 'Not picked up', lost: 'No answer' };
  var LANG = { auto: 'Automatic', en: 'English', fr: 'French', es: 'Spanish', pt: 'Portuguese', ar: 'Arabic', id: 'Indonesian' };
  function when(t) { try { return new Date(t).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }); } catch (e) { return ''; } }
  function openBot(id) { view = 'bot'; botId = id; cur = id; bd = null; draft = {}; waitId = null; botMsg = null; head('Manage bot', 'Loading…'); show(note('Loading…')); loadBot(); }
  function backToTools(X) { return function () { X.close(); view = 'toolshub'; render(); }; }
  function openGroups() {
    if (!G) G = TFGroups.create({ el: el, api: api, msg: msg, note: note, fact: fact, ago: ago, box: box, redraw: renderGroups, noBack: true, back: function () { G.close(); goSec('home'); }, signedOut: function () { G.close(); data = { signedIn: false }; view = 'list'; render(); } });
    view = 'groups'; G.open(botId); renderGroups();
  }
  // an invited group admin: the same group pages, but only the groups they admin (the site and the bot both enforce that)
  function openAdminGroups(h) {
    if (!A) A = TFGroups.create({ el: el, api: api, msg: msg, note: note, fact: fact, ago: ago, box: box, redraw: renderGroups, backText: '← Home', back: function () { A.close(); view = 'list'; botId = null; load(); }, signedOut: function () { A.close(); data = { signedIn: false }; view = 'list'; render(); } });
    botId = h.id; helpName = 'Bot of ' + (h.owner || 'someone'); view = 'agroups'; A.open(h.id); renderGroups();
  }
  function openAdmins() {
    if (!AD) AD = TFAdmins.create({ el: el, api: api, msg: msg, note: note, ago: ago, sure: sure, redraw: renderAdmins, backText: '← Tools', back: function () { backToTools(AD)(); }, signedOut: function () { AD.close(); data = { signedIn: false }; view = 'list'; render(); } });
    view = 'admins'; AD.open(botId); renderAdmins();
  }
  function renderAdmins() {
    if (view !== 'admins' || !AD) return;
    var b = botById(botId); head('Group admins', b ? (b.label || 'Bot') : 'Manage');
    show.apply(null, AD.render());
  }
  function openOwner() {
    if (!O) O = TFGroups.create({ el: el, api: api, msg: msg, note: note, fact: fact, ago: ago, box: box, redraw: renderGroups, backText: '← Tools', back: function () { backToTools(O)(); }, signedOut: function () { O.close(); data = { signedIn: false }; view = 'list'; render(); } }, { owner: true });
    view = 'owner'; O.open(botId); renderGroups();
  }
  function openTools(focus) {
    if (!T) T = TFTools.create({ el: el, api: api, msg: msg, note: note, fact: fact, ago: ago, box: box, sure: sure, redraw: renderTools, backText: '← Tools', back: function () { backToTools(T)(); }, signedOut: function () { T.close(); data = { signedIn: false }; view = 'list'; render(); } });
    focusH2 = focus || null; view = 'tools'; T.open(botId); renderTools();
  }
  function openPlugins() {
    if (!P) P = TFPlugins.create({ el: el, api: api, msg: msg, note: note, fact: fact, ago: ago, box: box, sure: sure, redraw: renderPlugins, noBack: true, back: function () { P.close(); goSec('home'); }, signedOut: function () { P.close(); data = { signedIn: false }; view = 'list'; render(); } });
    view = 'plugins'; P.open(botId); renderPlugins();
  }
  function renderPlugins() {
    if (view !== 'plugins' || !P) return;
    var b = botById(botId); head('Plugins', b ? (b.label || 'Bot') : 'Manage');
    show.apply(null, P.render());
  }
  function renderTools() {
    if (view !== 'tools' || !T) return;
    var b = botById(botId);
    head('Owner tools', b ? (b.label || 'Bot') : 'Manage');
    show.apply(null, T.render());
    if (focusH2) { var hs = content.querySelectorAll('h2'), k; for (k = 0; k < hs.length; k++) if (hs[k].textContent === focusH2) { hs[k].scrollIntoView({ block: 'start' }); focusH2 = null; break; } }
  }
  function renderGroups() {
    var X = view === 'owner' ? O : view === 'agroups' ? A : G;
    if ((view !== 'groups' && view !== 'owner' && view !== 'agroups') || !X) return;
    var b = botById(botId); head(view === 'owner' ? 'Bot settings' : 'Groups', view === 'agroups' ? helpName : b ? (b.label || 'Bot') : 'Manage');
    show.apply(null, X.render());
  }
  function backToList() { if (G) G.close(); if (O) O.close(); if (T) T.close(); if (A) A.close(); if (AD) AD.close(); if (P) P.close(); view = 'list'; botId = null; bd = null; load(); }
  function resultText(c) {
    var r = c.res || {};
    if (c.type === 'update' && r.state === 'uptodate') return 'You are up to date' + (r.current ? ' (v' + r.current + ').' : '.');
    if (c.type === 'update' && r.state === 'available') return 'Version ' + r.latest + ' is available (you have ' + r.current + ').';
    if (c.type === 'update' && r.state === 'installing') return 'Installing version ' + r.latest + '. The bot restarts by itself.';
    if (c.type === 'restart') return 'The bot is restarting. It is back in a minute.';
    if (c.type === 'settings') return 'Saved' + (r.applied && r.applied.length ? ': ' + r.applied.join(', ') + '.' : '.');
    if (c.type === 'status') return 'Status refreshed.';
    if (c.type === 'db.save') return 'Saved to your database.';
    return 'Done.';
  }
  function checkWait() {   // shows how the action the owner just sent ended
    if (!waitId || !bd) return;
    var c = null; bd.cmds.forEach(function (x) { if (x.id === waitId) c = x; });
    if (!c) return;
    if (c.st === 'done') { botMsg = note(resultText(c)); waitId = null; }
    else if (c.st === 'failed') { botMsg = note((c.note || 'The bot did not do it.') + (c.type === 'db.save' ? '' : ' Nothing was changed unless it says Saved.'), true); waitId = null; }
    else if (c.st === 'expired' || c.st === 'lost') { botMsg = note(c.note || 'The bot did not answer. Check that it is online and try again.', true); waitId = null; }
    else botMsg = note((c.st === 'sent' ? 'The bot is doing it…' : 'Sent. Waiting for the bot… this can take up to a minute.'));
  }
  function loadBot() {
    if (view !== 'bot') return;
    return api('/api/dash/bot/' + botId).then(function (r) {
      if (view !== 'bot') return;
      if (r.status === 401) { data = { signedIn: false }; view = 'list'; return render(); }
      if (!r.ok) { notice = note((r.json && r.json.error) || 'That bot was not found.', true); return backToList(); }
      bd = r.json; busy = false; checkWait(); renderBot();
    }).catch(function () { botMsg = note('Could not reach the site. Retrying…', true); renderBot(); });
  }
  function send(type, args, confirm) {
    busy = true; botMsg = note('Sending…'); renderBot();
    api('/api/dash/cmd', { botId: botId, type: type, args: args || {}, confirm: confirm === true }).then(function (r) {
      if (!r.ok) { botMsg = note((r.json && r.json.error) || 'Could not send. Try again.', true); busy = false; return renderBot(); }
      waitId = r.json.id; if (type === 'settings') draft = {};
      loadBot();
    }).catch(function () { botMsg = note('Could not reach the site. Try again.', true); busy = false; renderBot(); });
  }
  function select(key, options, current) {
    var s = el('select', { class: 'dh-input', 'aria-label': key });
    options.forEach(function (o) { var op = el('option', { value: o[0], text: o[1] }); if (String(o[0]) === String(current)) op.selected = true; s.appendChild(op); });
    s.addEventListener('change', function () { draft[key] = s.value; });
    return s;
  }
  function field(label, control, help) { return el('div', { class: 'dh-field' }, el('label', { text: label }), control, help ? el('small', { text: help }) : null); }
  function tile(title, sub, icon, color, fn, off) {
    return el('button', { class: 'dh-tile c-' + color, type: 'button', disabled: off ? 'disabled' : null, onclick: fn }, el('span', { class: 'dh-tilei' }, ico(icon)), el('b', { text: title }), el('small', { text: sub }), ico('chevR', 'dh-go'));
  }
  // how the bot's own database is doing. The link is never typed or shown here: it holds a password and stays on the bot's host.
  function dbCard(b, can) {
    var d = b.db, card = el('div', { class: 'dh-card' }, el('h2', { text: 'Database' }));
    var guide = function (text, main) { return el('div', { class: 'dh-btns' }, el('a', { class: 'dh-btn' + (main ? ' main' : ''), href: '/deploy#database', text: text })); };
    var p = String(b.version || '').split('.'), old = b.version && Number(p[0]) < 3;
    if (!d) {
      card.appendChild(el('p', { text: old ? 'Update your bot to version 3.0.0 or newer to see its database here.' : 'Waiting for your bot to report.' }));
      card.appendChild(guide('How to add a database'));
      return card;
    }
    if (!d.set) {
      card.appendChild(el('p', { text: 'Not set up. A database keeps your settings and login safe if your host deletes the bot\'s files. It is optional.' }));
      card.appendChild(el('ul', { class: 'dh-list' },
        el('li', null, el('b', { text: '1. Get a database link' }), el('span', { text: 'from Supabase, Neon, MongoDB or your host' })),
        el('li', null, el('b', { text: '2. Add it on your host' }), el('span', { text: 'as DATABASE_URL, or in a file called config.env' })),
        el('li', null, el('b', { text: '3. Restart the bot' }), el('span', { text: 'it tells you in WhatsApp when it is connected' }))));
      card.appendChild(guide('Set up a database', true));
      return card;
    }
    card.appendChild(el('div', { class: 'dh-facts' },
      fact('Status', d.problem ? 'Problem' : d.ok ? 'Saving' : 'Connecting'), fact('Kind', d.kind || '–'),
      fact('Files saved', d.files ? String(d.files) : '–'), fact('Last saved', d.savedAt ? ago(d.savedAt, bd.now) : 'Not yet')));
    if (d.problem) card.appendChild(msg(d.problem + (d.stopped ? ' Nothing is being saved. Fix it on your host, then restart the bot.' : ''), true));
    if (!b.online) card.appendChild(el('p', { text: 'This is from the last time the bot was online.' }));
    card.appendChild(el('p', { text: 'Your database link is never typed here and never leaves your bot.' }));
    card.appendChild(el('div', { class: 'dh-btns' },
      el('button', { class: 'dh-btn', type: 'button', text: 'Save now', disabled: can && !d.stopped ? null : 'disabled', onclick: function () { send('db.save'); } }),
      d.problem ? el('a', { class: 'dh-btn', href: '/deploy#database', text: 'Setup help' }) : null));
    return card;
  }
  function renderBot() {
    if (view !== 'bot' || !bd) return;
    var b = bd.bot, cfg = b.cfg || {}, can = b.online && bd.control && !b.paused && b.remote && !busy;
    head(b.label || 'Manage bot', b.online ? 'Online' : 'Offline · seen ' + ago(b.lastSeen, bd.now));
    var parts = [el('div', { class: 'dh-btns top' }, el('button', { class: 'dh-btn', type: 'button', text: '← My bots', onclick: backToList }))];
    if (!bd.control) parts.push(msg('Remote control is switched off on this site for now. You can still see your bot here.', true));
    else if (!b.online) parts.push(msg('The bot is offline, so actions are not available. Start it and this page updates by itself.', true));
    else if (b.paused) parts.push(msg('Remote control is paused for this bot. Use "Resume" in Safety below.', true));
    else if (!b.remote) parts.push(msg('Remote control is switched off on the bot itself. In WhatsApp, send ".dashboard remote on" to allow it.', true));
    if (botMsg) parts.push(botMsg);

    var health = el('div', { class: 'dh-card' }, el('h2', { text: 'Health' }),
      el('div', { class: 'dh-facts' }, fact('Version', b.version || '–'), fact('Running for', b.online ? span(b.uptime) : '–'), fact('Mode', b.mode || '–'), fact('Runs on', b.platform || '–'),
        fact('Memory', b.mem ? b.mem + ' MB' : '–'), fact('Node', b.node || '–')),
      el('div', { class: 'dh-btns' }, el('button', { class: 'dh-btn', type: 'button', text: 'Refresh status', disabled: can ? null : 'disabled', onclick: function () { send('status'); } })));
    parts.push(health);
    parts.push(el('div', { class: 'dh-tiles four' },
      tile('Groups', 'Welcome, filters, spam', 'groups', 'cyan', function () { goSec('groups'); }, !b.online),
      tile('Plugins', 'Turn on, off or add', 'plug', 'pink', function () { goSec('plugins'); }, !b.online),
      tile('Owner tools', 'Broadcast, keys, backup', 'tools', 'amber', function () { goSec('tools'); }, !b.online),
      tile('Bot settings', 'Privacy, replies and more', 'sliders', 'vio', openOwner, !b.online)));

    var upd = el('div', { class: 'dh-card' }, el('h2', { text: 'Updates' }), el('p', { text: 'You have version ' + (b.version || '–') + '. Check first, then install if there is a new one. The bot restarts by itself after an update.' }),
      el('div', { class: 'dh-btns' },
        el('button', { class: 'dh-btn', type: 'button', text: 'Check for updates', disabled: can ? null : 'disabled', onclick: function () { send('update', { apply: false }); } }),
        can ? sure('Update now', 'Tap again to update', 'main', function () { send('update', { apply: true }, true); }) : el('button', { class: 'dh-btn main', type: 'button', text: 'Update now', disabled: 'disabled' })));
    parts.push(upd);
    parts.push(dbCard(b, can));

    var form = el('div', { class: 'dh-card' }, el('h2', { text: 'Settings' }), el('p', { text: 'Only the settings below can be changed from here. Everything else stays in WhatsApp.' }));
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
      if (!n) { botMsg = note('Nothing to save: you have not changed anything.'); return renderBot(); }
      send('settings', out);
    } })));
    parts.push(form);

    parts.push(el('div', { class: 'dh-card' }, el('h2', { text: 'Restart' }), el('p', { text: 'Restarts the bot. It is back in about a minute and tells you in WhatsApp.' }),
      el('div', { class: 'dh-btns' }, can ? sure('Restart bot', 'Tap again to restart', 'bad', function () { send('restart', {}, true); }) : el('button', { class: 'dh-btn bad', type: 'button', text: 'Restart bot', disabled: 'disabled' }))));

    parts.push(el('div', { class: 'dh-card' }, el('h2', { text: 'Safety and limits' }),
      el('ul', { class: 'dh-list' },
        el('li', null, el('b', { text: 'What this page can do' }), el('span', { text: 'status, update, restart, database save and the settings above' })),
        el('li', null, el('b', { text: 'What it never does' }), el('span', { text: 'read chats, run commands as you, see your login or keys' })),
        el('li', null, el('b', { text: 'You are told' }), el('span', { text: 'the bot messages you in WhatsApp for every change' }))),
      el('p', { text: 'Every action is signed by this site and the bot checks it. You can also switch it off in WhatsApp with ".dashboard remote off".' }),
      el('div', { class: 'dh-btns' }, el('button', { class: 'dh-btn' + (b.paused ? ' main' : ' bad'), type: 'button', text: b.paused ? 'Resume remote control' : 'Pause remote control', onclick: function () {
        api('/api/dash/pause', { botId: botId, paused: !b.paused }).then(function (r) { botMsg = r.ok ? note(b.paused ? 'Remote control is on again.' : 'Remote control is paused.') : note('Could not change it. Try again.', true); loadBot(); });
      } }))));

    var act = el('div', { class: 'dh-card' }, el('h2', { text: 'Activity' }));
    if (!bd.audit.length) act.appendChild(el('p', { text: 'Nothing yet. Actions you send from here are listed here.' }));
    else act.appendChild(el('ul', { class: 'dh-list' }, bd.audit.map(function (e) {
      return el('li', null, el('b', { text: (TYPE[e.type] || e.type) + ' · ' + (STATE[e.st] || e.st) }), el('span', { text: when(e.t) + (e.by ? ' · ' + e.by : '') + (e.note ? ' · ' + e.note : '') }));
    })));
    parts.push(act);
    show.apply(null, parts);
  }

  function renderToolsHub() {
    var b = botById(botId); head('Tools', b ? (b.label || 'Bot') : 'Manage');
    var grid = el('div', { class: 'dh-tiles' });
    [['Broadcast', 'Message every group', 'send', 'amber', function () { openTools('Broadcast'); }], ['API keys', 'See and change keys', 'key', 'cyan', function () { openTools('API keys'); }],
     ['Backup', 'Save or restore settings', 'archive', 'sky', function () { openTools('Backup'); }], ['Reset settings', 'Back to the defaults', 'reset', 'bad', function () { openTools('Reset settings'); }],
     ['Bot settings', 'Privacy, replies and more', 'sliders', 'vio', openOwner], ['Group admins', 'Invite helpers', 'uplus', 'pink', openAdmins]].forEach(function (t) { grid.appendChild(tile(t[0], t[1], t[2], t[3], t[4], false)); });
    show(el('p', { class: 'dh-small dh-note', text: 'Owner tools. Each change is announced to you in WhatsApp.' }), grid);
  }
  function renderGate() {
    var what = { groups: 'Groups', tools: 'Tools', plugins: 'Plugins' }[gateSec] || 'This page';
    if (gate && gate.kind === 'offline' && gate.bot) {
      var b = gate.bot; head(what, b.label || 'Bot');
      return show(el('div', { class: 'dh-empty' }, el('span', { class: 'dh-tilei c-amber' }, ico('warn')), el('h3', { text: (b.label || 'The bot') + ' is offline' }),
        el('p', { text: what + ' need the bot online. Last seen ' + ago(b.lastSeen, data.now) + '. This page updates by itself when it is back.' }),
        el('div', { class: 'dh-btns' }, el('button', { class: 'dh-btn', type: 'button', text: 'Check again', onclick: function () { goSec(gateSec); } }))));
    }
    head(what, 'No bot yet');
    show(el('div', { class: 'dh-empty' }, el('span', { class: 'dh-tilei c-vio' }, ico('bot')), el('h3', { text: 'No bot linked yet' }),
      el('p', { text: 'Link your number on the Pair page. Your bot appears here a minute or two after it starts.' }),
      el('div', { class: 'dh-btns' }, el('a', { class: 'dh-btn main dh-a', href: '/pair', text: 'Link your number' }), el('a', { class: 'dh-btn dh-a', href: '/deploy', text: 'Deploy a bot' }))));
  }
  // the five sections of the bottom bar (side menu on a computer)
  function goSec(sec) {
    closeSheet(); hideToast(); notice = null; bd = null; waitId = null; botMsg = null;
    if (G) G.close(); if (O) O.close(); if (T) T.close(); if (A) A.close(); if (AD) AD.close(); if (P) P.close();
    if (sec === 'home') { view = 'list'; tab = 'bots'; botId = null; if (data && data.signedIn) render(); return load(); }   // show the page at once, refresh behind it
    if (sec === 'account') { view = 'list'; tab = 'account'; botId = null; return render(); }
    if (data && data.signedIn) { api('/api/dash/me').then(function (r) { if (r.ok && r.json.signedIn) data = r.json; }); return enter(sec); }   // no waiting: the list is already here, refresh behind it
    return api('/api/dash/me').then(function (r) {
      if (!r.ok || !r.json.signedIn) { data = { signedIn: false }; view = 'list'; return render(); }
      data = r.json; return enter(sec);
    }).catch(function () { head('Dashboard', ''); show(msg('Could not reach the site. Check your connection and try again.', true)); });
  }
  function enter(sec) {
    var id = pickBot();
    if (!id) { gateSec = sec; gate = { kind: 'nobot' }; view = 'gate'; return render(); }
    botId = id; var b = botById(id);
    if (!b.online) { gateSec = sec; gate = { kind: 'offline', bot: b }; view = 'gate'; return render(); }
    if (sec === 'groups') return openGroups();
    if (sec === 'plugins') return openPlugins();
    view = 'toolshub'; render();
  }
  function render() {
    if (!data || !data.signedIn) return viewSignedOut();
    if (view === 'bot') return renderBot();
    if (view === 'groups' || view === 'owner' || view === 'agroups') return renderGroups();
    if (view === 'admins') return renderAdmins();
    if (view === 'tools') return renderTools();
    if (view === 'plugins') return renderPlugins();
    if (view === 'toolshub') return renderToolsHub();
    if (view === 'gate') return renderGate();
    var who = data.account.methods[0] ? data.account.methods[0].label : 'you';
    if (tab === 'account') { head('Account', 'Signed in as ' + who + '.'); return show.apply(null, [notice].concat(viewAccount())); }
    head('Your bots', 'Signed in as ' + who + '.');   // hidden when the greeting is shown
    show.apply(null, [notice].concat(viewBots()));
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
  timer = setInterval(function () {
    if (document.hidden || !data || !data.signedIn) return;
    if (view === 'groups' && G) { G.tick(); return; }
    if (view === 'agroups' && A) { A.tick(); return; }
    if (view === 'admins' && AD) { AD.tick(); return; }
    if (view === 'owner' && O) { O.tick(); return; }
    if (view === 'tools' && T) { T.tick(); return; }
    if (view === 'plugins' && P) { P.tick(); return; }
    if (view === 'toolshub') return;
    if (view === 'gate') { api('/api/dash/me').then(function (r) { if (r.ok && r.json.signedIn) { data = r.json; var b = botById(botId); if (b && b.online) goSec(gateSec); } }).catch(function () {}); return; }
    if (view === 'bot') { var a = document.activeElement; if (a && box.contains(a) && (a.tagName === 'INPUT' || a.tagName === 'SELECT')) return; loadBot(); return; }
    if (tab === 'bots') api('/api/dash/me').then(function (r) { if (r.ok && r.json.signedIn) { data = r.json; render(); } }).catch(function () {});
  }, 4000);
  start();
})();
