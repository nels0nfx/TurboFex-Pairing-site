// TurboFex admin dashboard (browser side). It only DISPLAYS what the server returns and sends requests back; the server decides who may do what.
// Everything from the server is written with textContent (never innerHTML), so nothing a visitor typed can run as code.
(function () {
  'use strict';
  var root = document.documentElement, $ = function (id) { return document.getElementById(id); };
  var SVGNS = 'http://www.w3.org/2000/svg';
  var me = null, csrf = '', tab = 'overview', timer = 0, ticket = '', busy = false;

  // ---------- tiny DOM helper ----------
  function h(tag, attrs) {
    var el = document.createElement(tag);
    if (attrs) for (var k in attrs) { var v = attrs[k]; if (v === null || v === undefined || v === false) continue; if (k === 'class') el.className = v; else if (k === 'text') el.textContent = v; else if (k.slice(0, 2) === 'on') el.addEventListener(k.slice(2), v); else el.setAttribute(k, v === true ? '' : v); }
    for (var i = 2; i < arguments.length; i++) add(el, arguments[i]);
    return el;
  }
  function add(el, c) { if (c === null || c === undefined || c === false) return; if (Array.isArray(c)) c.forEach(function (x) { add(el, x); }); else el.appendChild(typeof c === 'object' ? c : document.createTextNode(String(c))); }
  function svg(tag, attrs) { var el = document.createElementNS(SVGNS, tag); for (var k in attrs) el.setAttribute(k, attrs[k]); for (var i = 2; i < arguments.length; i++) if (arguments[i]) el.appendChild(arguments[i]); return el; }
  function clear(el) { while (el.firstChild) el.removeChild(el.firstChild); return el; }

  // ---------- formatting ----------
  function ago(t) { var s = Math.max(0, Math.round((Date.now() - t) / 1000)); if (s < 5) return 'just now'; if (s < 60) return s + 's ago'; if (s < 3600) return Math.round(s / 60) + 'm ago'; if (s < 86400) return Math.round(s / 3600) + 'h ago'; return Math.round(s / 86400) + 'd ago'; }
  function when(t) { try { return new Date(t).toLocaleString([], { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit' }); } catch (e) { return String(t); } }
  function dur(s) { s = Math.round(s); var d = Math.floor(s / 86400), hh = Math.floor(s % 86400 / 3600), m = Math.floor(s % 3600 / 60); return d ? d + 'd ' + hh + 'h' : hh ? hh + 'h ' + m + 'm' : m ? m + 'm ' + (s % 60) + 's' : s + 's'; }
  function mb(b) { return b >= 1073741824 ? (b / 1073741824).toFixed(2) + ' GB' : (b / 1048576).toFixed(b >= 104857600 ? 0 : 1) + ' MB'; }
  function pct(n) { return (Math.round(n * 10) / 10) + '%'; }
  var NAMES = { 'pair.start': 'Pairing started', 'pair.code': 'Code shown', 'pair.qr': 'QR shown', 'pair.linked': 'Linked', 'pair.failed': 'Failed', 'pair.limited': 'Rate limited', 'pair.blocked': 'Blocked', 'pair.invalid': 'Invalid number', 'pair.maintenance': 'Paused (maintenance)', 'pair.stopped': 'Stopped by admin', 'session.fetch': 'Session ID used', 'session.revoked': 'ID revoked' };

  // ---------- talking to the server ----------
  function api(method, url, body) {
    var o = { method: method, credentials: 'same-origin', headers: {}, cache: 'no-store' };
    if (method !== 'GET') { o.headers['content-type'] = 'application/json'; o.headers['x-csrf-token'] = csrf; o.body = JSON.stringify(body || {}); }
    return TFLoad.fetch('/admin/api/' + url, o, 20000).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (r.status === 401 && url !== 'login' && url !== '2fa') { showLogin(me ? 'Your session ended. Please sign in again.' : ''); throw new Error('signed out'); }
        if (!r.ok) { var e = new Error(j.error || 'Something went wrong.'); e.status = r.status; throw e; }
        if (j && j.durable === false && j.warning) pendingWarn = j.warning;   // the change was applied but is NOT safely stored: never shown as a plain success
        return j;
      });
    });
  }
  var toastT = 0, pendingWarn = '';
  function toast(msg, bad) { var t = $('toast'); var long = false; if (pendingWarn) { msg = (bad ? msg : 'Applied.') + ' Warning: ' + pendingWarn; bad = true; pendingWarn = ''; long = true; } t.textContent = msg; t.className = 'toast' + (bad ? ' bad' : ''); t.hidden = false; clearTimeout(toastT); toastT = setTimeout(function () { t.hidden = true; }, long ? 12000 : 3800); }
  function fail(e) { if (e && e.message !== 'signed out') toast(e.message || 'Something went wrong.', true); }
  function can(p) { return !!me && me.perms.indexOf(p) >= 0; }
  function act(btn, fn, okMsg, after) {
    // the button shows a clear busy label and ignores a second press; success is shown only after the server said yes
    var tx = (btn.textContent || '').trim(), lab = /^(save|apply|update)/i.test(tx) ? 'Saving…' : /^(restart)/i.test(tx) ? 'Restarting…' : /^(refresh|reload)/i.test(tx) ? 'Refreshing…' : /^(publish|approve)/i.test(tx) ? 'Publishing…' : /^(delete|remove|revoke)/i.test(tx) ? 'Removing…' : 'Working…';
    var done = TFLoad.busy(btn, lab); if (!done) return;
    fn().then(function () { if (okMsg) toast(okMsg); if (after) after(); }, function (e) { fail(e && e.timeout ? new Error('This is taking too long. Please try again.') : e); }).then(done);
  }

  // ---------- sign in ----------
  function showLogin(msg) {
    me = null; csrf = ''; ticket = ''; clearInterval(timer);
    $('app').hidden = true; $('login').hidden = false;
    $('p').value = ''; $('c').value = ''; $('lg-err').textContent = msg || '';
    setTimeout(function () { $('u').focus(); }, 50);
  }
  function finishLogin() {
    // send the form once for real into a hidden frame: that is what makes phone browsers offer to save the password
    var f = $('f-login'), fr = $('tfxframe'), done = false;
    function go() { if (done) return; done = true; $('p').value = ''; $('c').value = ''; start().catch(function () {}); }
    fr.addEventListener('load', go, { once: true }); setTimeout(go, 900);
    try { f.submit(); } catch (e) { go(); }
  }
  $('f-login').addEventListener('submit', function (e) {
    e.preventDefault(); var b = $('b-login'), bdone = TFLoad.busy(b, 'Signing in…'); if (!bdone) return; $('lg-err').textContent = '';
    var code = $('c').value.replace(/\s/g, '');
    api('POST', 'login', { user: $('u').value, password: $('p').value }).then(function (j) {
      if (j.trusted) return finishLogin();
      if (!code) { ticket = j.ticket; $('lg-err').textContent = 'Enter the 6-digit code from your authenticator app, then press Sign in again.'; $('c').focus(); return null; }
      return api('POST', '2fa', { ticket: j.ticket, code: code, trust: $('trust').checked }).then(function () { finishLogin(); });
    }).catch(function (er) { $('lg-err').textContent = er.message; if (/code is not right/.test(er.message)) { $('c').value = ''; $('c').focus(); } }).then(bdone);
  });
  $('out').addEventListener('click', function () { confirmThen('Sign out of the admin dashboard?', function () { api('POST', 'logout').then(function () { showLogin('You are signed out.'); }, function () { showLogin(); }); }, 'Sign out'); });

  // ---------- theme button ----------
  $('theme').addEventListener('click', function () { if (window.TFTheme) window.TFTheme.toggle(); });

  // ---------- navigation ----------
  var ICON = {
    soc: 'M12 3l7 3v5c0 4.500-3 8-7 10-4-2-7-5.500-7-10V6zM12 9v4M12 16h.01',
    bots: 'M7 8h10a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2zM12 4v4M9 13h.01M15 13h.01',
    overview: 'M4 13h6V4H4zM14 20h6V4h-6zM4 20h6v-3H4z', pairing: 'M10 14a4 4 0 0 0 5.700 0l3-3a4 4 0 0 0-5.700-5.700l-1 1M14 10a4 4 0 0 0-5.700 0l-3 3a4 4 0 0 0 5.700 5.700l1-1',
    visitors: 'M16 11a4 4 0 1 0-8 0 4 4 0 0 0 8 0zM4 20c1-4 4-5 8-5s7 1 8 5', security: 'M12 3l7 3v5c0 4.500-3 8-7 10-4-2-7-5.500-7-10V6z', server: 'M4 5h16v6H4zM4 13h16v6H4zM8 8h.01M8 16h.01',
    activity: 'M3 12h4l3-8 4 16 3-8h4', audit: 'M7 3h7l4 4v14H7zM14 3v4h4M10 12h5M10 16h5', announce: 'M4 10v4h3l7 4V6L7 10zM17 9a4 4 0 0 1 0 6', plugins: 'M9 3v3M15 3v3M8 6h8a1 1 0 0 1 1 1v4a5 5 0 0 1-10 0V7a1 1 0 0 1 1-1zM12 16v5', more: 'M5 12h.01M12 12h.01M19 12h.01', chev: 'M9 6l6 6-6 6', plus: 'M12 5v14M5 12h14', settings: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19 12l2-1-2-4-2 1-2-1-1-2h-4l-1 2-2 1-2-1-2 4 2 1v2l-2 1 2 4 2-1 2 1 1 2h4l1-2 2-1 2 1 2-4-2-1z' };
  var TABS = [
    ['overview', 'Dashboard', null, 'Main'], ['bots', 'Bots', 'bots.manage'], ['pairing', 'Pairing', null], ['visitors', 'Visitors', null],
    ['plugins', 'Plugins and reviews', 'plugins.review', 'Marketplace'],
    ['security', 'Security', null, 'Safety'], ['activity', 'Activity', null], ['audit', 'Audit log', 'audit.view'],
    ['soc', 'Security Centre', 'security.view'],
    ['server', 'Server', null, 'System'], ['announce', 'Announcements', null], ['settings', 'Settings', null],
  ];
  var alertCount = 0;
  // the sections people see: the Safety item holds Alerts, Activity and Audit log as small tabs (each is still its own page below)
  var NAVS = [
    ['overview', 'Home', 'Overview', null, ['overview']], ['bots', 'Bots', 'Operate', 'bots.manage', ['bots']], ['pairing', 'Pairing', 'Operate', null, ['pairing']], ['visitors', 'People', 'Operate', null, ['visitors']], ['announce', 'Announcements', 'Operate', null, ['announce']],
    ['plugins', 'Plugins', 'Marketplace', 'plugins.review', ['plugins']], ['soc', 'Security Centre', 'Protect', 'security.view', ['soc']], ['security', 'Safety', 'Protect', null, ['security', 'activity', 'audit']],
    ['server', 'Server', 'System', null, ['server']], ['settings', 'Settings', 'System', null, ['settings']],
  ];
  var SAFETY = ['security', 'activity', 'audit'];
  function drawNav() {
    drawBar();
    $('app').setAttribute('data-tab', tab);
    var nav = clear($('nav')), grp = '';
    NAVS.forEach(function (n) {
      if (n[3] && !can(n[3])) return;
      if (n[2] !== grp) { grp = n[2]; nav.appendChild(h('span', { class: 'ng', 'aria-hidden': 'true', text: grp })); }
      nav.appendChild(h('button', { type: 'button', role: 'tab', id: 'tab-' + n[0], 'aria-selected': n[4].indexOf(tab) >= 0 ? 'true' : 'false', onclick: function () { go(n[0]); } },
        svg('svg', { viewBox: '0 0 24 24', width: 18, height: 18, 'aria-hidden': 'true' }, svg('path', { d: ICON[n[0]], fill: 'none', stroke: 'currentColor', 'stroke-width': 1.7, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' })),
        n[1], n[0] === 'security' && alertCount ? h('span', { class: 'n', text: alertCount }) : null));
    });
    drawTabbar();
  }
  // phones: bottom bar (Home, Plugins, quick actions, Safety, More). Without the plugin permission, Pairing takes the Plugins place.
  function drawTabbar() {
    var bar = clear($('tabbar')), seeP = can('plugins.review'), more = ['soc', 'bots', 'visitors', 'announce', 'server', 'settings'].concat(seeP ? ['pairing'] : []);
    function tb(target, label, on, badge) { return h('button', { type: 'button', class: 'tb' + (on ? ' on' : ''), 'aria-current': on ? 'page' : 'false', onclick: function () { go(target); } }, icon(target, 24), h('span', { text: label }), badge ? h('i', { class: 'n', text: badge }) : null); }
    bar.appendChild(tb('overview', 'Home', tab === 'overview'));
    bar.appendChild(seeP ? tb('plugins', 'Plugins', tab === 'plugins') : tb('pairing', 'Pairing', tab === 'pairing'));
    bar.appendChild(h('button', { type: 'button', class: 'tb plus', id: 'quick', 'aria-label': 'Quick actions', onclick: openQuick }, icon('plus', 26)));
    bar.appendChild(tb('security', 'Safety', SAFETY.indexOf(tab) >= 0, alertCount));
    bar.appendChild(h('button', { type: 'button', class: 'tb' + (more.indexOf(tab) >= 0 ? ' on' : ''), id: 'more', 'aria-label': 'More', onclick: openMenu }, icon('more', 24), h('span', { text: 'More' })));
  }
  // the three Safety pages as small tabs under the page title
  function subnav() {
    if (SAFETY.indexOf(tab) < 0) return null;
    var w = h('div', { class: 'subtabs', role: 'tablist', 'aria-label': 'Safety' });
    [['security', 'Alerts', null], ['activity', 'Activity', null], ['audit', 'Audit log', 'audit.view']].forEach(function (x) {
      if (x[2] && !can(x[2])) return;
      w.appendChild(h('button', { type: 'button', role: 'tab', 'aria-selected': x[0] === tab ? 'true' : 'false', onclick: function () { go(x[0]); } }, x[1], x[0] === 'security' && alertCount ? h('i', { class: 'n', text: alertCount }) : null));
    });
    return w;
  }
  function icon(name, size) { return svg('svg', { viewBox: '0 0 24 24', width: size || 22, height: size || 22, 'aria-hidden': 'true' }, svg('path', { d: ICON[name], fill: 'none', stroke: 'currentColor', 'stroke-width': 1.7, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' })); }
  function drawBar() { var n = $('menu-n'); n.hidden = !alertCount; n.textContent = alertCount ? String(alertCount) : ''; }
  // a slide-up sheet (phones) used by More and by the + button
  function sheet(title, body) {
    var prev = document.activeElement;
    var bg = h('div', { class: 'modal-bg sheet-bg' }, h('div', { class: 'asheet', role: 'dialog', 'aria-modal': 'true', 'aria-label': title }, h('span', { class: 'agrab', 'aria-hidden': 'true' }), h('h2', { text: title }), body));
    function close() { bg.remove(); document.removeEventListener('keydown', key); try { if (prev && prev.focus) prev.focus(); } catch (e) { /* fine */ } }
    function key(e) { if (e.key === 'Escape') close(); }
    bg.addEventListener('click', function (e) { if (e.target === bg) close(); });
    document.addEventListener('keydown', key); document.body.appendChild(bg);
    var f = bg.querySelector('button, a'); if (f) f.focus();
    return close;
  }
  function srow(id, ico, label, sub, fn) { return h('button', { type: 'button', class: 'srow', id: id, onclick: fn }, h('span', { class: 'si' }, ico), h('span', { class: 'st2' }, h('b', { text: label }), sub ? h('small', { text: sub }) : null), icon('chev', 18)); }
  function focusLater(id) { return function () { var e = $(id); if (e) { try { e.scrollIntoView({ block: 'center' }); e.focus(); } catch (x) { /* fine */ } } }; }
  // the + button: shortcuts only. Each one opens the page that already holds the real form, so nothing new is sent from here.
  function openQuick() {
    var list = h('div', { class: 'slist' }), close;
    function item(id, target, label, sub, after) { list.appendChild(srow(id, icon(target, 20), label, sub, function () { close(); go(target, after); })); }
    if (can('bots.manage')) item('q-bots', 'bots', 'Manage bots', 'Pause, ban or message');
    if (can('blocks.manage')) item('q-block', 'visitors', 'Block a number', 'Keep a number out', focusLater('bk-num'));
    if (can('announce.manage')) item('q-ann', 'announce', 'New announcement', 'A banner on the site', focusLater('an-t'));
    if (can('settings.manage')) item('q-maint', 'settings', 'Maintenance mode', 'Pause pairing for everyone');
    if (can('sessions.revoke')) item('q-sess', 'pairing', 'End a session', 'Live IDs and running attempts');
    if (!list.firstChild) list.appendChild(h('p', { class: 'empty', text: 'Your role can look but not change things. There are no quick actions.' }));
    close = sheet('Quick actions', list);
  }
  function openMenu() {
    var list = h('div', { class: 'slist' }), close, seeP = can('plugins.review');
    function item(target, label, sub) { var r = srow('m-' + target, icon(target, 20), label, sub, function () { close(); go(target); }); if (target === tab) r.setAttribute('aria-current', 'page'); list.appendChild(r); }
    list.appendChild(h('span', { class: 'amenu-h', text: 'Manage' }));
    if (can('security.view')) item('soc', 'Security Centre', 'Attacks, blocked addresses, lockdown');
    if (can('bots.manage')) item('bots', 'Bots', 'Deployed bots: pause, ban, message');
    if (seeP) item('pairing', 'Pairing', 'Live IDs and running attempts');
    item('visitors', 'People', 'Visitors, numbers and blocks'); item('announce', 'Announcements', 'A banner on the site');
    list.appendChild(h('span', { class: 'amenu-h', text: 'System' }));
    item('server', 'Server', 'CPU, memory and health'); item('settings', 'Settings', 'Maintenance, limits, devices and account');
    list.appendChild(h('span', { class: 'amenu-h', text: 'TurboFex site' }));
    [['Pairing page', '/pair'], ['Marketplace', '/plugins'], ['Developer Centre', '/developers'], ['Plugin guide', '/plugin-guide'], ['Playground', '/playground']].forEach(function (l) { list.appendChild(h('a', { class: 'slink', href: l[1], text: l[0] })); });
    list.appendChild(h('button', { type: 'button', class: 'btn danger full', onclick: function () { close(); $('out').click(); } }, 'Sign out'));
    close = sheet('More', list);
  }
  $('menu').addEventListener('click', openMenu);
  function go(t, after) {
    if (!VIEWS[t]) return;
    tab = t; try { history.replaceState(null, '', '#' + t); } catch (e) { /* fine */ }
    drawNav(); var p = load(true); if (after) p.then(after); window.scrollTo(0, 0);
    var sel = $('tab-' + t); if (sel && sel.scrollIntoView) sel.scrollIntoView({ block: 'nearest', inline: 'center' });
  }
  window.addEventListener('hashchange', function () { var t = location.hash.slice(1); if (me && t !== tab && VIEWS[t]) go(t); });
  function vSoc() { return window.TFSecurity({ h: h, svg: svg, clear: clear, api: api, act: act, can: can, head: head, stat: stat, panel: panel, tabs: tabs, dlg: dlg, confirm: confirmThen, go: go, reload: function (first) { load(!!first); }, when: when, ago: ago }); }
  var VIEWS = { soc: vSoc, bots: vBots, overview: vOverview, pairing: vPairing, visitors: vVisitors, security: vSecurity, server: vServer, activity: vActivity, audit: vAudit, announce: vAnnounce, plugins: vPlugins, settings: vSettings };
  var REFRESH = { soc: 0, bots: 15000, overview: 15000, pairing: 5000, visitors: 20000, security: 15000, server: 5000, activity: 8000, audit: 0, announce: 0, plugins: 0, settings: 0 };
  var state = { bots: { q: '', f: 'all', open: '' }, visitors: { days: 1, kind: 'clients' }, activity: { type: '' }, plug: { open: '', tab: 'queue', q: '', f: 'all' }, set: { tab: 'site' } };

  var lastLoad = 0;
  function skeleton() { return h('div', { class: 'askel', 'aria-label': 'Loading' }, h('i', { class: 'sk t' }), h('i', { class: 'sk s' }), h('div', { class: 'sk-g' }, h('i', { class: 'sk k' }), h('i', { class: 'sk k' }), h('i', { class: 'sk k' }), h('i', { class: 'sk k' })), h('i', { class: 'sk p' })); }
  function load(first) {
    var v = $('view'), t = tab;
    if (first) { clear(v); v.appendChild(skeleton()); }
    return VIEWS[t]().then(function (node) {
      if (t !== tab) return;
      if (!node) { lastLoad = Date.now(); return; }   // nothing changed: the page stays as it is
      lastLoad = Date.now(); var keep = window.scrollY; var sn = subnav(); if (sn) node.insertBefore(sn, node.children[1] || null); clear(v); node.classList.add(first ? 'enter' : 'same'); v.appendChild(node); if (!first) window.scrollTo(0, keep);
    }, function (e) { if (t === tab && first) { clear(v); TFLoad.state(v, { kind: 'error', title: 'This could not be loaded', text: TFLoad.why(e, (e && e.message) || 'Could not load.'), retry: function () { return load(true); } }); } fail(e); });
  }
  function schedule() {
    clearInterval(timer);
    timer = setInterval(function () {
      if (document.hidden || !me) return;
      var ae = document.activeElement;
      if (ae && /^(INPUT|TEXTAREA|SELECT)$/.test(ae.tagName) && $('view').contains(ae)) return;   // never redraw while someone is typing
      if (REFRESH[tab]) load(false);
      pollAlerts();
    }, 5000);
  }
  // an alert counts as unread until the Security tab has shown it; it becomes unread again if more events join it
  function seenMap() { try { return JSON.parse(localStorage.getItem('tfx-adm-seen') || '{}') || {}; } catch (e) { return {}; } }
  function setAlerts(list, markSeen) {
    var m = seenMap(), unread = 0;
    if (markSeen) { m = {}; list.forEach(function (a) { m[a.id] = a.count; }); try { localStorage.setItem('tfx-adm-seen', JSON.stringify(m)); } catch (e) { /* not saved */ } }
    else list.forEach(function (a) { if (!(m[a.id] >= a.count)) unread++; });
    if (unread !== alertCount) { alertCount = unread; drawNav(); }
  }
  function pollAlerts() { api('GET', 'security').then(function (j) { setAlerts(j.alerts, tab === 'security'); }, function () {}); }

  // ---------- pieces ----------
  function head(title, sub, right) { return h('div', { class: 'vh' }, h('span', { class: 'vico', 'aria-hidden': 'true' }, ICON[tab] ? icon(tab, 24) : null), h('div', { class: 'vt' }, h('h2', { text: title }), sub ? h('div', { class: 'sub', text: sub }) : null), h('div', { class: 'avr' }, right || null)); }
  function stat(label, value, note, cls) { return h('div', { class: 'kpi ' + (cls || '') }, h('small', { text: label }), h('b', { text: value }), note ? h('em', { text: note }) : null); }
  function ctl(title, text, body) { return h('div', { class: 'ctl' }, h('b', { text: title }), h('p', { class: 'muted', text: text }), body); }
  function panel(title, small) { var p = h('section', { class: 'pnl' }); if (title) p.appendChild(h('h3', null, title, small ? h('small', { text: small }) : null)); for (var i = 2; i < arguments.length; i++) add(p, arguments[i]); return p; }
  function table(cols, rows, empty, widths) {
    if (!rows.length) return h('p', { class: 'empty', text: empty });
    var style = widths; // grid columns, set through a class list below (no inline styles allowed): rows use the --cols custom property via CSS rule
    var t = h('div', { class: 'tbl', role: 'table' });
    var hd = h('div', { class: 'th', role: 'row' }); cols.forEach(function (c) { hd.appendChild(h('div', { role: 'columnheader', text: c })); }); t.appendChild(hd);
    rows.forEach(function (r) { t.appendChild(r); });
    t.classList.add('c' + cols.length); void style;
    if (rows.length < 7) return t;
    // long lists get a quick search that hides rows that do not match
    var q = h('input', { type: 'search', class: 'tq', placeholder: 'Search this list', 'aria-label': 'Search this list', autocomplete: 'off', spellcheck: 'false', maxlength: 60 }), none = h('p', { class: 'empty', text: 'Nothing matches.', hidden: true });
    q.addEventListener('input', function () { var v = q.value.toLowerCase(), shown = 0; rows.forEach(function (r) { var ok = !v || r.textContent.toLowerCase().indexOf(v) >= 0; r.hidden = !ok; if (ok) shown++; }); none.hidden = shown > 0; });
    return h('div', null, h('div', { class: 'tools' }, h('label', { class: 'tsearch' }, svg('svg', { viewBox: '0 0 24 24', width: 18, height: 18, 'aria-hidden': 'true' }, svg('path', { d: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20 20l-4-4', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.8, 'stroke-linecap': 'round' })), q)), t, none);
  }
  function row(cells, actions) {
    var r = h('div', { class: 'tr', role: 'row' });
    cells.forEach(function (c, i) {
      var st = i > 0 && c.node && /^(Status|State|Event|Action)$/.test(c.l);                       // shown in the card's corner on phones
      var zero = i > 0 && !c.node && /^(0|—|-|0 \/ 0|)$/.test(String(c.v == null ? '' : c.v).trim());   // nothing to say: hidden on phones
      r.appendChild(h('div', { class: 'td' + (c.mono ? ' mono' : '') + (st ? ' st' : '') + (zero ? ' z' : ''), 'data-l': c.l, role: 'cell' }, c.node || c.v));
    });
    r.appendChild(h('div', { class: 'td act' }, actions || null));
    return r;
  }
  function meter(label, value, text, max) { var p = Math.max(0, Math.min(100, max ? value / max * 100 : value)); return h('div', { class: 'meter' }, h('div', { class: 'mh' }, h('span', { text: label }), h('span', { text: text })), svg('svg', { viewBox: '0 0 100 10', preserveAspectRatio: 'none', role: 'img', 'aria-label': label + ' ' + text }, svg('rect', { class: 'track', x: 0, y: 0, width: 100, height: 10, rx: 5 }), svg('rect', { class: 'fill' + (p > 85 ? ' high' : ''), x: 0, y: 0, width: Math.max(1.5, p), height: 10, rx: 5 }))); }
  // round gauge: ring + percent in the middle + a line of plain numbers under it
  function gauge(label, ratio, caption, shared) {
    var p = Math.max(0, Math.min(100, ratio * 100)), R = 38, C = 2 * Math.PI * R, lvl = p >= 90 ? 'bad' : p >= 70 ? 'warn' : 'ok';
    if (shared && p < 97) lvl = 'ok';   // the machine is shared with other programs: its fullness is not an alarm for this site
    var ring = svg('svg', { viewBox: '0 0 100 100', class: 'gring', role: 'img', 'aria-label': label + ' ' + Math.round(p) + ' percent' },
      svg('circle', { class: 'rt', cx: 50, cy: 50, r: R, fill: 'none', 'stroke-width': 10 }),
      svg('circle', { class: 'rf ' + lvl, cx: 50, cy: 50, r: R, fill: 'none', 'stroke-width': 10, 'stroke-linecap': 'round', 'stroke-dasharray': (C * p / 100).toFixed(1) + ' ' + C.toFixed(1), transform: 'rotate(-90 50 50)' }));
    return h('div', { class: 'gauge' }, h('div', { class: 'gr' }, ring, h('b', { class: 'gpv', text: (p < 10 ? p.toFixed(1) : String(Math.round(p))) + '%' })), h('div', { class: 'gl', text: label }), h('div', { class: 'gc', text: caption }));
  }
  function bars(series, a, b, daily) {
    if (!series.some(function (x) { return x[a] || x[b]; })) return h('p', { class: 'empty', text: 'No pairing attempts in this period.' });
    var W = 320, H = 110, pad = 16, max = Math.max.apply(null, series.map(function (s) { return Math.max(s[a], s[b]); }).concat([1]));
    var g = svg('svg', { viewBox: '0 0 ' + W + ' ' + (H + 16), class: 'chart', role: 'img', 'aria-label': 'Pairing attempts and linked accounts per hour, last 24 hours' });
    var bw = (W - pad) / series.length;
    g.appendChild(svg('line', { class: 'axis', x1: 0, y1: H, x2: W, y2: H }));
    series.forEach(function (s, i) {
      var x = pad / 2 + i * bw, ha = s[a] / max * (H - 8), hb = s[b] / max * (H - 8);
      if (s[a]) g.appendChild(svg('rect', { class: 'abar', x: x + 1, y: H - ha, width: Math.max(2, bw - 3), height: ha, rx: 2 }));
      if (s[b]) g.appendChild(svg('rect', { class: 'bar2', x: x + 1, y: H - hb, width: Math.max(2, bw - 3), height: hb, rx: 2 }));
      if (i % (daily ? Math.ceil(series.length / 4) : 6) === 0) { var d = new Date(s.t); var tx = svg('text', { class: 'lbl', x: x, y: H + 12 }); tx.textContent = daily ? d.toISOString().slice(5, 10) : String(d.getUTCHours()).padStart(2, '0') + ':00'; g.appendChild(tx); }
    });
    return g;
  }
  function spark(values, label) {
    var W = 320, H = 70, max = Math.max.apply(null, values.concat([1])), n = values.length;
    var pts = values.map(function (v, i) { return [n > 1 ? i / (n - 1) * W : W, H - 4 - v / max * (H - 10)]; });
    var d = pts.map(function (p, i) { return (i ? 'L' : 'M') + p[0].toFixed(1) + ' ' + p[1].toFixed(1); }).join(' ');
    return svg('svg', { viewBox: '0 0 ' + W + ' ' + H, class: 'chart', role: 'img', 'aria-label': label }, svg('path', { class: 'area', d: d + ' L' + W + ' ' + H + ' L0 ' + H + ' Z' }), svg('path', { class: 'line', d: d }));
  }
  // our own pop-up (the phone's built-in boxes look foreign): dlg({title, text, fields, ok, danger}, function (values) {...})
  function dlg(o, done) {
    var prev = document.activeElement, inputs = {};
    var card = h('form', { class: 'dlg', role: 'dialog', 'aria-modal': 'true', 'aria-label': o.title, novalidate: 'novalidate' }, h('h2', { text: o.title }), o.text ? h('p', { text: o.text }) : null);
    (o.fields || []).forEach(function (f) {
      var inp = h('input', { id: 'dlg-' + f.name, type: f.type || 'text', value: f.value == null ? '' : f.value, placeholder: f.placeholder || '', autocomplete: 'off', inputmode: f.type === 'number' ? 'numeric' : null, min: f.type === 'number' ? '0' : null, maxlength: '120' });
      inputs[f.name] = inp; card.appendChild(h('div', { class: 'fld' }, h('label', { for: 'dlg-' + f.name, text: f.label }), inp));
    });
    var bg = h('div', { class: 'modal-bg' }, card);
    function close() { bg.remove(); document.removeEventListener('keydown', key); try { if (prev && prev.focus) prev.focus(); } catch (e) { /* fine */ } }
    function key(e) { if (e.key === 'Escape') close(); }
    card.appendChild(h('div', { class: 'dlg-b' }, h('button', { class: 'btn', type: 'button', onclick: close }, 'Cancel'), h('button', { class: 'btn solid' + (o.danger ? ' danger' : ''), type: 'submit' }, o.ok || 'OK')));
    card.addEventListener('submit', function (e) { e.preventDefault(); var v = {}; Object.keys(inputs).forEach(function (k) { v[k] = inputs[k].value; }); close(); done(v); });
    bg.addEventListener('click', function (e) { if (e.target === bg) close(); });
    document.addEventListener('keydown', key); document.body.appendChild(bg);
    var first = card.querySelector('input'); (first || card.querySelector('button[type=submit]')).focus();
  }
  function confirmThen(msg, fn, okLabel) { dlg({ title: 'Please confirm', text: msg, ok: okLabel || 'Yes, do it', danger: true }, fn); }

  // ---------- Overview ----------
  var ovDays = 1;   // 1 = last 24 hours (whole UTC hours); 7, 30, 90 = that many UTC days, from the permanent daily totals
  function vOverview() {
    return Promise.all([api('GET', 'overview' + (ovDays > 1 ? '?days=' + ovDays : '')), api('GET', 'settings'), api('GET', 'announcements')]).then(function (r) {
      var o = r[0], s = r[1], an = r[2].announcements.filter(function (a) { return a.active && (!a.endsAt || a.endsAt > Date.now()); });
      var t = o.totals; pollAlerts();
      var n = h('div');
      n.appendChild(head('Home', 'Welcome back, ' + me.user + ' · ' + (ovDays > 1 ? 'last ' + ovDays + ' days' : 'last 24 hours') + ' (UTC)' + (o.since ? ' · activity recorded since ' + when(o.since) : ''), [h('span', { class: 'tag ' + (o.now.maintenance ? 'bad' : 'ok'), text: o.now.maintenance ? 'Maintenance ON' : 'Site live' }),
        can('blocks.manage') ? h('button', { type: 'button', class: 'btn sm dq', onclick: function () { go('visitors', focusLater('bk-num')); } }, 'Block a number') : null,
        can('announce.manage') ? h('button', { type: 'button', class: 'btn sm dq', onclick: function () { go('announce', focusLater('an-t')); } }, 'New announcement') : null]));
      n.appendChild(tabs([['1', '24 hours'], ['7', '7 days'], ['30', '30 days'], ['90', '90 days']], String(ovDays), function (v) { ovDays = Number(v); load(true); }));
      if (o.now.maintenance) n.appendChild(h('div', { class: 'banner' }, 'Pairing is paused for everyone (maintenance mode).'));
      // what needs a look right now: each chip opens the tab that deals with it
      var items = [];
      if (o.alerts) items.push(['Security alerts', o.alerts, 'security', 'bad']);
      if (o.now.activeAttempts) items.push(['Pairings running', o.now.activeAttempts, 'pairing', '']);
      if (o.now.liveSessionIds) items.push(['Session IDs waiting', o.now.liveSessionIds, 'pairing', '']);
      if (o.now.blocks) items.push(['Active blocks', o.now.blocks, 'visitors', '']);
      var att = h('section', { class: 'attn' }, h('div', { class: 'at' }, h('b', { text: items.length ? 'Right now' : 'All quiet' }), h('small', { text: items.length ? 'Tap one to look' : 'Nothing needs your attention' })));
      if (items.length) att.appendChild(h('div', { class: 'ac' }, items.map(function (i) { return h('button', { type: 'button', class: 'chipb ' + i[3], onclick: function () { go(i[2]); } }, h('b', { text: String(i[1]) }), h('span', { text: i[0] })); })));
      n.appendChild(att);
      n.appendChild(h('div', { class: 'ahero' },
        stat('Visitors', String(t.visitors), t.visits + ' page visits' + (o.range && o.range.visitorsAreDailySums ? ' · visitors summed per day' : '')),
        stat('Pairing attempts', String(t.attempts), t.codes + ' codes · ' + t.qrs + ' QR · ' + t.cancelled + ' cancelled'),
        stat('Linked', String(t.linked), 'accounts linked', 'good'),
        stat('Success rate', o.successRate === null ? '—' : pct(o.successRate), o.successRate === null ? 'no finished attempts yet' : 'linked ÷ finished')));
      n.appendChild(h('div', { class: 'mini' },
        h('div', null, h('b', { text: String(t.failed) }), h('span', { text: 'Failed' })),
        h('div', null, h('b', { text: String(t.invalid) }), h('span', { text: 'Invalid numbers' })),
        h('div', null, h('b', { text: String(t.limited) }), h('span', { text: 'Rate limited' })),
        h('div', null, h('b', { text: String(t.blocked) }), h('span', { text: 'Blocked tries' }))));
      n.appendChild(panel(ovDays > 1 ? 'Attempts per day' : 'Attempts per hour', ovDays > 1 ? ovDays + ' days · UTC' : '24 h · UTC', bars(o.series, 'attempts', 'linked', ovDays > 1), h('div', { class: 'legend' }, h('span', null, h('i'), 'Attempts'), h('span', null, h('i', { class: 'g' }), 'Linked'))));
      n.appendChild(h('div', { class: 'cols' },
        panel('Method', null, h('div', { class: 'kv' }, h('div', null, h('span', { text: 'Pairing code' }), h('b', { text: String(o.methods.code) })), h('div', null, h('span', { text: 'QR code' }), h('b', { text: String(o.methods.qr) })), h('div', null, h('span', { text: 'Session IDs fetched by the bot' }), h('b', { text: t.sessionFetchOk + ' ok · ' + t.sessionFetchBad + ' wrong' })), h('div', null, h('span', { text: 'Deploy Centre: bots online (own report) · ZIP downloads · hosts chosen' }), h('b', { text: String(t.online || 0) + ' · ' + String(t.downloads || 0) + ' · ' + String(t.deploy || 0) + ((o.deployPlatforms || []).length ? ' · ' + o.deployPlatforms.slice(0, 3).map(function (x) { return x.platform + ' ' + x.n; }).join(', ') : '') })))),
        panel('Top countries', null, o.countries.length ? h('div', { class: 'kv' }, o.countries.map(function (c) { return h('div', null, h('span', { text: c.country || '—' }), h('b', { text: String(c.n) })); })) : h('p', { class: 'empty', text: 'No pairing attempts yet.' }))));
      n.appendChild(h('div', { class: 'cols' },
        panel('Site', null, h('div', { class: 'kv' }, h('div', null, h('span', { text: 'Version' }), h('b', { text: o.version })), h('div', null, h('span', { text: 'Uptime' }), h('b', { text: dur(o.uptimeSec) })), h('div', null, h('span', { text: 'Limits (per 15 min)' }), h('b', { text: s.limits.pair + ' per visitor · ' + s.limits.number + ' per number' })))),
        panel('Announcement', null, an.length ? h('p', { text: an[0].text }) : h('p', { class: 'empty', text: 'No announcement is showing.' }))));
      return n;
    });
  }

  // ---------- Pairing sessions ----------
  function vPairing() {
    return api('GET', 'sessions').then(function (j) {
      var n = h('div');
      n.appendChild(head('Pairing sessions', 'Live session IDs and running attempts', null));
      n.appendChild(h('p', { class: 'note', text: 'Session IDs and logins are never shown here. Each one is a one-time ID that expires after ' + Math.round(j.ttlSeconds / 60) + ' minutes. Revoking removes it so the bot can no longer use it.' }));
      var rows = j.sessions.map(function (s) {
        return row([{ l: 'Ref', v: s.ref.slice(0, 8), mono: true }, { l: 'Method', v: s.method || '—' }, { l: 'Number', v: s.number || '—', mono: true }, { l: 'Country', v: s.country || '—' }, { l: 'Created', v: ago(s.createdAt) }, { l: 'Expires in', v: dur(s.secondsLeft) }],
          can('sessions.revoke') ? h('button', { class: 'btn sm danger', type: 'button', onclick: function (e) { var b = e.currentTarget; confirmThen('Revoke this session ID? The bot will no longer be able to use it.', function () { act(b, function () { return api('POST', 'sessions/revoke', { ref: s.ref }); }, 'Session ID revoked', function () { load(false); }); }); } }, 'Revoke') : null);
      });
      n.appendChild(panel('Live session IDs', String(j.sessions.length), table(['Ref', 'Method', 'Number', 'Country', 'Created', 'Expires in', ''], rows, 'No live session IDs right now.')));
      var jr = j.attempts.map(function (a) {
        return row([{ l: 'State', node: h('span', { class: 'tag ' + (a.state === 'linking' ? 'ok' : 'warn'), text: a.state }) }, { l: 'Method', v: a.method }, { l: 'Number', v: a.number || '—', mono: true }, { l: 'Country', v: a.country || '—' }, { l: 'Visitor', v: a.client || '—', mono: true }, { l: 'Running', v: dur(a.ageSec) }],
          can('sessions.revoke') ? h('button', { class: 'btn sm danger', type: 'button', onclick: function (e) { var b = e.currentTarget; confirmThen('Stop this pairing attempt?', function () { act(b, function () { return api('POST', 'attempts/stop', { ref: a.ref }); }, 'Attempt stopped', function () { load(false); }); }); } }, 'Stop') : null);
      });
      n.appendChild(panel('Running attempts', String(j.attempts.length), table(['State', 'Method', 'Number', 'Country', 'Visitor', 'Running', ''], jr, 'No pairing attempts are running.')));
      return n;
    });
  }

  // ---------- Visitors and blocks ----------
  function vVisitors() {
    var st = state.visitors;
    return api('GET', 'visitors?days=' + st.days).then(function (j) {
      var n = h('div');
      n.appendChild(head('Visitors', 'Everyone who opened the site or tried to pair. There are no user accounts: visitors are shown as short fingerprints (one per internet address), numbers are masked.', null));
      var seg = h('div', { class: 'seg', role: 'group', 'aria-label': 'Show' },
        h('button', { type: 'button', 'aria-pressed': st.kind === 'clients' ? 'true' : 'false', onclick: function () { st.kind = 'clients'; load(false); } }, 'Visitors'),
        h('button', { type: 'button', 'aria-pressed': st.kind === 'numbers' ? 'true' : 'false', onclick: function () { st.kind = 'numbers'; load(false); } }, 'Numbers'));
      var sel = h('select', { 'aria-label': 'Time window', onchange: function (e) { st.days = Number(e.target.value); load(false); } }, [1, 3, 7].map(function (d) { return h('option', { value: d, selected: d === st.days }, d === 1 ? 'Last 24 hours' : 'Last ' + d + ' days'); }));
      n.appendChild(h('div', { class: 'vh' }, seg, h('div', { class: 'fld' }, sel)));
      var rows;
      function blockBtn(kind, id, isBlocked, label) {
        if (!can('blocks.manage')) return null;
        if (isBlocked) return h('button', { class: 'btn sm', type: 'button', onclick: function (e) { var b = e.currentTarget; act(b, function () { return api('POST', 'blocks/remove', { kind: kind, id: id }); }, 'Unblocked', function () { load(false); }); } }, 'Unblock');
        return h('button', { class: 'btn sm danger', type: 'button', onclick: function (e) { var b = e.currentTarget; askBlock(label, function (hours, reason) { act(b, function () { return api('POST', 'blocks/add', { kind: kind, id: id, hours: hours, reason: reason, label: label }); }, 'Blocked', function () { load(false); }); }); } }, 'Block');
      }
      if (st.kind === 'clients') {
        rows = j.clients.map(function (c) {
          return row([{ l: 'Visitor', v: c.id, mono: true }, { l: 'Address', v: c.ip || '—', mono: true }, { l: 'Attempts', v: String(c.attempts) }, { l: 'Linked / failed', v: c.linked + ' / ' + c.failed }, { l: 'Page visits', v: String(c.visits) }, { l: 'Numbers', v: String(c.numbers) }, { l: 'Last seen', v: ago(c.lastSeen) }, { l: 'Status', node: h('span', { class: 'tag ' + (c.blocked ? 'bad' : 'ok'), text: c.isMe ? 'this is you' : c.blocked ? 'blocked' : 'ok' }) }], c.isMe ? null : blockBtn('client', c.id, c.blocked, 'visitor ' + c.id));
        });
        n.appendChild(panel('Visitors', String(j.clients.length), table(['Visitor', 'Address', 'Attempts', 'Linked / failed', 'Page visits', 'Numbers', 'Last seen', 'Status', ''], rows, 'No visitors in this period.')));
      } else {
        rows = j.numbers.map(function (x) {
          return row([{ l: 'Number', v: x.number || '—', mono: true }, { l: 'Fingerprint', v: x.id, mono: true }, { l: 'Attempts', v: String(x.attempts) }, { l: 'Linked / failed', v: x.linked + ' / ' + x.failed }, { l: 'Visitors', v: String(x.clients) }, { l: 'Last seen', v: ago(x.lastSeen) }, { l: 'Status', node: h('span', { class: 'tag ' + (x.blocked ? 'bad' : 'ok'), text: x.blocked ? 'blocked' : 'ok' }) }], blockBtn('number', x.id, x.blocked, 'number ' + x.number));
        });
        n.appendChild(panel('Numbers', String(j.numbers.length), table(['Number', 'Fingerprint', 'Attempts', 'Linked / failed', 'Visitors', 'Last seen', 'Status', ''], rows, 'No numbers in this period.')));
      }
      // blocks
      var br = j.blocks.map(function (b) {
        return row([{ l: 'Type', v: b.kind === 'number' ? 'Number' : 'Visitor' }, { l: 'Who', v: b.label || b.id, mono: true }, { l: 'Reason', v: b.reason || '—' }, { l: 'By', v: b.by }, { l: 'Until', v: b.until ? when(b.until) : 'Permanent' }],
          can('blocks.manage') ? h('button', { class: 'btn sm', type: 'button', onclick: function (e) { var el = e.currentTarget; act(el, function () { return api('POST', 'blocks/remove', { kind: b.kind, id: b.id }); }, 'Unblocked', function () { load(false); }); } }, 'Unblock') : null);
      });
      n.appendChild(panel('Active blocks', String(j.blocks.length), table(['Type', 'Who', 'Reason', 'By', 'Until', ''], br, 'Nothing is blocked.')));
      if (can('blocks.manage')) {
        var num = h('input', { id: 'bk-num', type: 'tel', inputmode: 'tel', placeholder: '801 234 5678', autocomplete: 'off' }), cc = h('input', { id: 'bk-cc', type: 'text', placeholder: 'NG', maxlength: 2, autocapitalize: 'characters' }), rs = h('input', { id: 'bk-rs', type: 'text', placeholder: 'Reason (optional)', maxlength: 120 });
        var hr = h('select', { id: 'bk-hr' }, [['0', 'Permanent'], ['1', '1 hour'], ['24', '24 hours'], ['168', '7 days']].map(function (o) { return h('option', { value: o[0], text: o[1] }); }));
        n.appendChild(panel('Block a phone number', null, h('p', { class: 'muted', text: 'Type the number and its 2-letter country code. Only a one-way fingerprint is saved, never the number.' }),
          h('div', { class: 'frow c2' }, h('div', { class: 'fld' }, h('label', { for: 'bk-num', text: 'Number (without country code)' }), num), h('div', { class: 'fld' }, h('label', { for: 'bk-cc', text: 'Country code (e.g. NG, GB, US)' }), cc)),
          h('div', { class: 'frow c2' }, h('div', { class: 'fld' }, h('label', { for: 'bk-rs', text: 'Reason' }), rs), h('div', { class: 'fld' }, h('label', { for: 'bk-hr', text: 'For' }), hr)),
          h('button', { class: 'btn solid', type: 'button', onclick: function (e) { var b = e.currentTarget; act(b, function () { return api('POST', 'blocks/add', { kind: 'number', number: num.value, country: cc.value.toUpperCase(), reason: rs.value, hours: Number(hr.value) }); }, 'Number blocked', function () { num.value = ''; rs.value = ''; load(false); }); } }, 'Block number')));
      }
      return n;
    });
  }
  function askBlock(label, done) {
    dlg({ title: 'Block ' + label, text: 'They will not be able to start a pairing until the block ends.', ok: 'Block', danger: true, fields: [{ name: 'hours', label: 'For how many hours? (0 = permanent)', type: 'number', value: '24' }, { name: 'reason', label: 'Reason (optional, shown in the audit log)', value: '' }] }, function (v) {
      var n = Number(v.hours); if (v.hours === '' || !isFinite(n) || n < 0) { toast('Enter a number of hours.', true); return; }
      done(n, v.reason || '');
    });
  }

  // ---------- Security ----------
  function vSecurity() {
    return api('GET', 'security').then(function (j) {
      setAlerts(j.alerts, true);
      var n = h('div'); n.appendChild(head('Security alerts', 'Worked out from real activity: rate limits, guessing, floods and admin sign-in failures', null));
      if (!j.alerts.length) n.appendChild(h('div', { class: 'note' }, 'No suspicious activity found in the last 24 hours.'));
      j.alerts.forEach(function (a) {
        var el = h('div', { class: 'alert ' + a.severity }, h('h4', null, h('span', { class: 'tag ' + a.severity, text: a.severity }), a.title), h('p', { text: a.detail }), h('div', { class: 'meta', text: a.count + ' events · first ' + ago(a.firstSeen) + ' · last ' + ago(a.lastSeen) + (a.subject ? ' · ' + a.subject.kind + ' ' + a.subject.id : '') }));
        if (a.subject && can('blocks.manage')) el.appendChild(h('div', null, h('button', { class: 'btn sm danger', type: 'button', onclick: function (e) { var b = e.currentTarget; askBlock(a.subject.kind + ' ' + a.subject.id, function (hours, reason) { act(b, function () { return api('POST', 'blocks/add', { kind: a.subject.kind, id: a.subject.id, hours: hours, reason: reason || a.title }); }, 'Blocked', function () { load(false); }); }); } }, 'Block this ' + a.subject.kind)));
        n.appendChild(el);
      });
      return n;
    });
  }

  // ---------- Server ----------
  function vServer() {
    return api('GET', 'health').then(function (x) {
      var n = h('div'); n.appendChild(head('Server health', 'Live numbers from the running server (updated every few seconds)', null));
      n.appendChild(h('div', { class: 'grid' }, stat('Uptime', dur(x.uptimeSec), 'since ' + when(x.startedAt)), stat('Version', x.version, 'Node ' + x.node)));
      var m = x.memory, used = m.containerUsed || m.rss, disk = x.storage.disk;
      var mine = [gauge('Site CPU', Math.min(100, x.cpu.process) / 100, 'of one core'),
        gauge(m.containerLimit ? 'Site memory' : 'Site memory (no limit known)', m.containerLimit ? used / m.containerLimit : 0, m.containerLimit ? mb(used) + ' of ' + mb(m.containerLimit) : mb(used) + ' in use'),
        gauge('Heap (JavaScript)', m.heapUsed / m.heapLimit, mb(m.heapUsed) + ' of ' + mb(m.heapLimit))];
      var host = [gauge('Machine CPU', x.cpu.system / 100, 'all programs on it', true), gauge('Machine memory', (m.systemTotal - m.systemFree) / m.systemTotal, mb(m.systemTotal - m.systemFree) + ' of ' + mb(m.systemTotal), true)];
      if (disk) host.push(gauge('Machine disk', (disk.total - disk.free) / disk.total, mb(disk.total - disk.free) + ' of ' + mb(disk.total), true));
      var memBars = h('div', null, h('div', { class: 'gh', text: 'This site' }), h('div', { class: 'gg' }, mine), h('div', { class: 'gh', text: 'The whole machine (shared with other programs, for your information)' }), h('div', { class: 'gg' }, host));
      n.appendChild(panel('Usage', 'live', memBars));
      n.appendChild(h('div', { class: 'cols' },
        panel('Details', null, h('div', { class: 'kv' },
          h('div', null, h('span', { text: 'Platform' }), h('b', { text: x.platform + ' · ' + x.cores + ' cores' })),
          h('div', null, h('span', { text: 'Load average (1 / 5 / 15 min)' }), h('b', { text: x.cpu.load.join(' / ') })),
          h('div', null, h('span', { text: 'Event-loop delay' }), h('b', { text: x.eventLoopLagMs + ' ms' })),
          h('div', null, h('span', { text: 'Data folder size' }), h('b', { text: mb(x.storage.data) })),
          h('div', null, h('span', { text: 'Permanent storage (Supabase)' }), h('b', { text: !x.storage.cloud.enabled ? 'Not set up' : x.storage.cloud.ok === false ? 'Problem: ' + x.storage.cloud.lastError : x.storage.cloud.ok ? 'Connected' + (x.storage.cloud.queued ? ' · ' + x.storage.cloud.queued + ' waiting to send' : '') : 'Starting…' })),
          h('div', null, h('span', { text: 'Live session IDs' }), h('b', { text: String(x.pairing.liveSessionIds) })),
          h('div', null, h('span', { text: 'Running attempts' }), h('b', { text: String(x.pairing.activeJobs) }))))));
      n.appendChild(h('div', { class: 'cols' }, panel('CPU of the site', 'last ' + Math.round(x.series.length * 5 / 60) + ' min', spark(x.series.map(function (s) { return s.cpu; }), 'CPU history')), panel('Memory of the site', null, spark(x.series.map(function (s) { return s.rss; }), 'Memory history'))));
      if (!x.storage.cloud.enabled && (!x.storage.disk || !m.containerLimit)) n.appendChild(h('p', { class: 'note', text: 'Free hosting plans do not keep files between deploys: the activity log, blocks and settings saved on the server are lost when the site is redeployed unless a persistent disk is attached or Supabase storage is set up.' }));
      return n;
    });
  }

  // ---------- Activity ----------
  function vActivity() {
    var st = state.activity;
    return api('GET', 'activity?limit=150' + (st.type ? '&type=' + encodeURIComponent(st.type) : '')).then(function (j) {
      var n = h('div'); n.appendChild(head('Activity', 'Newest first · kept for 7 days · ' + j.total + ' events', null));
      var types = [['', 'Everything'], ['pair.start', 'Pairing started'], ['pair.linked', 'Linked'], ['pair.failed', 'Failed'], ['pair.limited', 'Rate limited'], ['pair.blocked', 'Blocked'], ['pair.invalid', 'Invalid number'], ['session', 'Session IDs']];
      n.appendChild(h('div', { class: 'fld' }, h('label', { for: 'ac-t', text: 'Show' }), h('select', { id: 'ac-t', onchange: function (e) { st.type = e.target.value; load(false); } }, types.map(function (t) { return h('option', { value: t[0], selected: t[0] === st.type, text: t[1] }); }))));
      var rows = j.events.map(function (e) {
        var detail = [e.method, e.country, e.number, e.ok === null ? '' : (e.ok ? 'ok' : 'wrong ID'), e.detail].filter(Boolean).join(' · ');
        return row([{ l: 'Time', v: when(e.t) }, { l: 'Event', node: h('span', { class: 'tag ' + (/failed|blocked|limited/.test(e.type) ? 'warn' : /linked/.test(e.type) ? 'ok' : ''), text: NAMES[e.type] || e.type }) }, { l: 'Details', v: detail || '—' }, { l: 'Visitor', v: e.client || '—', mono: true }], null);
      });
      n.appendChild(panel(null, null, table(['Time', 'Event', 'Details', 'Visitor', ''], rows, 'Nothing recorded yet.')));
      return n;
    });
  }

  // ---------- Audit ----------
  function vAudit() {
    return api('GET', 'audit?limit=200').then(function (j) {
      var n = h('div'); n.appendChild(head('Audit log', 'Every administrator action · ' + j.total + ' entries', h('span', { class: 'tag ' + (j.chainOk ? 'ok' : 'bad'), text: j.chainOk ? 'Chain intact' : 'Chain BROKEN' })));
      if (!j.chainOk) n.appendChild(h('div', { class: 'banner' }, 'The audit file was edited or damaged: some earlier entries cannot be trusted.'));
      else n.appendChild(h('p', { class: 'note', text: 'Each entry is chained to the one before it, so changing or deleting a line is detected.' }));
      var rows = j.entries.map(function (e) { return row([{ l: 'Time', v: when(e.t) }, { l: 'Admin', v: e.actor + (e.role ? ' (' + e.role + ')' : '') }, { l: 'Action', node: h('span', { class: 'tag ' + (/denied|failed/.test(e.action) ? 'bad' : ''), text: e.action }) }, { l: 'Target', v: e.target || '—', mono: true }, { l: 'Details', v: e.detail || '—' }, { l: 'Visitor', v: e.client || '—', mono: true }], null); });
      n.appendChild(panel(null, null, table(['Time', 'Admin', 'Action', 'Target', 'Details', 'Visitor', ''], rows, 'No entries yet.')));
      return n;
    });
  }

  // ---------- Announcements ----------
  function vAnnounce() {
    return api('GET', 'announcements').then(function (j) {
      var n = h('div'); n.appendChild(head('Announcements', 'A banner shown at the top of every public page. Only the newest active one is shown.', null));
      if (can('announce.manage')) {
        var tx = h('textarea', { id: 'an-t', maxlength: 240, placeholder: 'e.g. Pairing may be slow tonight while WhatsApp is updating.' }), lv = h('select', { id: 'an-l' }, [['info', 'Information'], ['warning', 'Warning'], ['critical', 'Critical']].map(function (o) { return h('option', { value: o[0], text: o[1] }); })), hr = h('select', { id: 'an-h' }, [['0', 'Until I hide it'], ['1', '1 hour'], ['6', '6 hours'], ['24', '24 hours'], ['168', '7 days']].map(function (o) { return h('option', { value: o[0], text: o[1] }); }));
        n.appendChild(panel('New announcement', null, h('div', { class: 'fld' }, h('label', { for: 'an-t', text: 'Message (plain text, up to 240 characters)' }), tx), h('div', { class: 'frow c2' }, h('div', { class: 'fld' }, h('label', { for: 'an-l', text: 'Style' }), lv), h('div', { class: 'fld' }, h('label', { for: 'an-h', text: 'Show for' }), hr)),
          h('button', { class: 'btn solid', type: 'button', onclick: function (e) { var b = e.currentTarget; act(b, function () { return api('POST', 'announcements/add', { text: tx.value, level: lv.value, hours: Number(hr.value) }); }, 'Announcement is live', function () { tx.value = ''; load(false); }); } }, 'Publish')));
      }
      var rows = j.announcements.map(function (a) {
        var live = a.active && (!a.endsAt || a.endsAt > Date.now());
        return row([{ l: 'Status', node: h('span', { class: 'tag ' + (live ? 'ok' : ''), text: live ? 'showing' : (a.active ? 'expired' : 'hidden') }) }, { l: 'Style', v: a.level }, { l: 'Message', v: a.text }, { l: 'By', v: a.by }, { l: 'Until', v: a.endsAt ? when(a.endsAt) : 'Until hidden' }],
          can('announce.manage') ? [h('button', { class: 'btn sm', type: 'button', onclick: function (e) { var b = e.currentTarget; act(b, function () { return api('POST', 'announcements/toggle', { id: a.id }); }, a.active ? 'Hidden' : 'Showing', function () { load(false); }); } }, a.active ? 'Hide' : 'Show'), ' ', h('button', { class: 'btn sm danger', type: 'button', onclick: function (e) { var b = e.currentTarget; confirmThen('Delete this announcement?', function () { act(b, function () { return api('POST', 'announcements/delete', { id: a.id }); }, 'Deleted', function () { load(false); }); }); } }, 'Delete')] : null);
      });
      n.appendChild(panel('All announcements', String(j.announcements.length), table(['Status', 'Style', 'Message', 'By', 'Until', ''], rows, 'No announcements yet.')));
      return n;
    });
  }

  // ---------- Bots (the owner's bot control) ----------
  function botSend(url, body, ok) { return api('POST', url, body).then(function () { toast(ok); load(false); }, fail); }
  function botAsk(title, text, field, label, ok, danger, fn) {
    dlg({ title: title, text: text, fields: [{ name: field, label: label }], ok: ok, danger: danger }, fn);
  }
  function banSheet(b) {
    var days = 7, close;
    var why = h('input', { type: 'text', id: 'ban-why', maxlength: 200, autocomplete: 'off', placeholder: 'Reason the owner will see' });
    var pick = h('div', { class: 'bot-days', role: 'group', 'aria-label': 'How long' });
    function draw() { clear(pick); [[1, '1 day'], [7, '7 days'], [0, 'Forever']].forEach(function (d) { pick.appendChild(h('button', { type: 'button', class: 'btn', 'aria-pressed': days === d[0] ? 'true' : 'false', onclick: function () { days = d[0]; draw(); } }, d[1])); }); }
    draw();
    close = sheet('Ban ' + b.label, h('div', { class: 'bot-ban' }, pick, why, h('button', { type: 'button', class: 'btn solid danger full', onclick: function () {
      if (!why.value.trim()) { why.focus(); toast('Write the reason the owner will see.', true); return; }
      close(); botSend('fleet/action', { id: b.id, action: 'ban', days: days, reason: why.value }, 'Banned');
    } }, 'Ban bot')));
  }
  // small bv2-scoped search + segmented filter, local to the Bots page only (same callback contract as toolbar())
  function bv2Toolbar(o) {
    var box = h('div', { class: 'bv2-toolbar' });
    var q = h('input', { type: 'search', class: 'bv2-input', placeholder: o.placeholder || 'Search', 'aria-label': o.placeholder || 'Search', value: o.q || '', autocomplete: 'off', spellcheck: 'false', maxlength: 60 });
    q.addEventListener('input', function () { o.onQ(q.value); });
    box.appendChild(h('div', { class: 'bv2-search' }, svg('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true' }, svg('path', { d: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20 20l-4-4', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.8, 'stroke-linecap': 'round' })), q));
    if (o.chips) {
      var cw = h('div', { class: 'bv2-seg', role: 'group', 'aria-label': 'Filter' });
      var draw = function (cur) { clear(cw); o.chips.forEach(function (c) { cw.appendChild(h('button', { type: 'button', class: 'bv2-segbtn', 'aria-pressed': c[0] === cur ? 'true' : 'false', onclick: function () { o.onChip(c[0]); draw(c[0]); } }, c[1] + ' (' + c[2] + ')')); }); };
      draw(o.chip); box.appendChild(cw);
    }
    return box;
  }
  function botSub(b) {
    var sub = b.banned ? 'Reason: ' + b.banned.reason + ' · ' + (b.banned.until ? 'ends ' + when(b.banned.until) : 'forever')
      : (b.v ? 'v' + b.v : 'version unknown') + ' · ' + (b.at ? 'seen ' + ago(b.at) : 'not seen yet');
    return (b.name ? b.label + ' · ' : '') + sub;
  }
  // a colour for each kind of history line
  function histKind(what) {
    var kinds = [['Update', 'vio'], ['Restart', 'sky'], ['Message', 'cyan'], ['Pause', 'amber'], ['Resume', 'ok'], ['Logged out', 'pink'], ['Banned', 'bad'], ['Unbanned', 'ok']];
    for (var i = 0; i < kinds.length; i++) if (String(what).indexOf(kinds[i][0]) === 0) return kinds[i][1];
    return 'vio';
  }
  function botCard(b) {
    var B = state.bots, open = B.open === b.id;
    var st = b.banned ? ['Banned', 'bad'] : b.paused !== null ? ['Paused', 'warn'] : b.online ? ['Online', ''] : ['Offline', 'off'];
    var tileCls = b.banned ? 'c-bad' : b.paused !== null ? 'c-amber' : b.online ? 'c-vio' : 'c-cyan';
    var card = h('div', { class: 'bv2-card' + (open ? ' open' : ''), 'data-bot': b.id },
      h('button', { type: 'button', class: 'bv2-head-row', 'aria-expanded': open ? 'true' : 'false', onclick: function () { B.open = open ? '' : b.id; load(false); } },
        h('span', { class: 'bv2-tilei ' + tileCls }, icon('bots', 20)),
        h('span', { class: 'bv2-grow' }, h('span', { class: 'bv2-name', text: b.name || b.label }), h('span', { class: 'bv2-state', text: botSub(b) })),
        h('span', { class: 'bv2-pill' + (st[1] ? ' ' + st[1] : ''), text: st[0] }, h('i', { class: 'bv2-dot' + (st[0] === 'Online' ? ' on' : '') }))));
    if (!open) return card;
    var body = h('div', { class: 'bv2-body' });
    function btn(label, fn, cls, off) { return h('button', { type: 'button', class: 'bv2-btn' + (cls ? ' ' + cls : ''), disabled: off, onclick: fn }, label); }
    var old = !b.stamped;
    function reasonFor(action, title, text, ok) { botAsk(title, text, 'reason', 'Reason the owner will see', ok, action === 'logout', function (v) { botSend('fleet/action', { id: b.id, action: action, reason: v.reason }, 'Done'); }); }
    body.appendChild(h('div', { class: 'bv2-facts' },
      h('div', null, h('span', { text: 'Since' }), h('b', { text: when(b.since) })),
      h('div', null, h('span', { text: 'Platform' }), h('b', { text: b.platform || '—' })),
      h('div', null, h('span', { text: 'Mode' }), h('b', { text: b.mode || '—' })),
      b.paused ? h('div', null, h('span', { text: 'Paused' }), h('b', { text: b.paused })) : null,
      b.waiting ? h('div', null, h('span', { text: 'Waiting' }), h('b', { text: b.waiting + ' to reach the bot' })) : null));
    if (old) body.appendChild(h('p', { class: 'bv2-note warn', text: 'This bot is on an old version. You can ban its number now. The other buttons work after it updates to 2.8.0.' }));
    body.appendChild(h('div', { class: 'bv2-acts' },
      b.paused !== null ? btn('Resume', function () { botSend('fleet/action', { id: b.id, action: 'resume' }, 'Resumed'); }, 'main', old) : btn('Pause', function () { reasonFor('pause', 'Pause ' + b.label, 'The bot stops replying until you resume it.', 'Pause'); }, '', old),
      btn('Log out', function () { reasonFor('logout', 'Log out ' + b.label, 'The bot disconnects from WhatsApp. The owner must pair again.', 'Log out'); }, '', old),
      btn('Restart', function () { botSend('fleet/action', { id: b.id, action: 'restart' }, 'Restart sent'); }, '', old),
      btn('Update', function () { botSend('fleet/action', { id: b.id, action: 'update' }, 'Update sent'); }, '', old),
      btn('Message', function () { botAsk('Message ' + b.label, 'The owner gets this in WhatsApp.', 'text', 'Message', 'Send', false, function (v) { botSend('fleet/action', { id: b.id, action: 'message', text: v.text }, 'Message queued'); }); }, '', old),
      b.banned ? btn('Unban', function () { botSend('fleet/action', { id: b.id, action: 'unban' }, 'Unbanned'); }) : btn('Ban', function () { banSheet(b); }, 'bad')));
    if (b.history.length) body.appendChild(h('div', { class: 'bv2-hist' }, h('small', { text: 'History' }), b.history.map(function (e) { return h('div', { class: 'h-' + histKind(e.what) }, h('b', { text: e.what }), h('em', { text: ago(e.t), 'data-t': e.t })); })));
    card.appendChild(body);
    return card;
  }
  function vBots() {
    return api('GET', 'fleet').then(function (j) {
      var B = state.bots;
      // online bots first, then the newest: the order must not jump around each time a bot checks in
      j.bots.sort(function (a, b) { return (b.online - a.online) || (b.since - a.since) || (a.id < b.id ? -1 : 1); });
      // The page is only drawn again when something really changed (redrawing it every 15 s made it blink).
      // Otherwise just the "seen … ago" times are brought up to date.
      var sig = JSON.stringify([B.open, j.stopAll, j.totals, j.bots.map(function (b) { var c = {}; for (var k in b) if (k !== 'at') c[k] = b[k]; return c; })]);
      var live = $('view').querySelector('.bv2[data-live]');
      if (live && B.sig === sig) {
        var at = {}; j.bots.forEach(function (b) { at[b.id] = b.at; });
        B.rows.forEach(function (b) { b.at = at[b.id]; });
        B.rows.forEach(function (b) { var el = live.querySelector('[data-bot="' + b.id + '"] .bv2-state'); if (el) el.textContent = botSub(b); });
        [].forEach.call(live.querySelectorAll('em[data-t]'), function (el) { el.textContent = ago(Number(el.getAttribute('data-t'))); });
        return null;
      }
      B.sig = sig; B.rows = j.bots;
      var n = h('div', { class: 'bv2', 'data-live': '1' });
      n.appendChild(h('div', { class: 'bv2-head' }, h('div', { class: 'bv2-eyebrow', text: 'Operate' }), h('h1', { class: 'bv2-h1', text: 'Bots' }), h('p', { class: 'bv2-lead', text: 'Deployed means seen in the last 30 days.' })));
      if (j.stopAll) n.appendChild(h('div', { class: 'bv2-banner' }, 'All bots are paused. Reason: ' + j.stopAll.reason));
      var paused = j.bots.filter(function (b) { return b.paused !== null; }).length, banned = j.bots.filter(function (b) { return b.banned; }).length;
      n.appendChild(h('div', { class: 'bv2-stats' },
        h('div', { class: 'bv2-stat c-vio' }, icon('bots', 20), h('span', { text: 'Deployed' }), h('b', { text: String(j.totals.deployed) })),
        h('div', { class: 'bv2-stat c-cyan' }, icon('bots', 20), h('span', { text: 'Online now' }), h('b', { text: String(j.totals.online) })),
        h('div', { class: 'bv2-stat c-amber' }, icon('bots', 20), h('span', { text: 'Paused' }), h('b', { text: String(paused) })),
        h('div', { class: 'bv2-stat c-bad' }, icon('bots', 20), h('span', { text: 'Banned' }), h('b', { text: String(banned) }))));
      n.appendChild(h('div', { class: 'bv2-btns' },
        h('button', { type: 'button', class: 'bv2-btn', onclick: function () { botAsk('Message all owners', 'Every bot on version 2.8.0 or newer gets this in WhatsApp.', 'text', 'Message', 'Send', false, function (v) { botSend('fleet/all', { action: 'message', text: v.text }, 'Message queued'); }); } }, 'Message all'),
        j.stopAll ? h('button', { type: 'button', class: 'bv2-btn main', onclick: function () { botSend('fleet/all', { action: 'resume' }, 'Bots resumed'); } }, 'Resume all')
          : h('button', { type: 'button', class: 'bv2-btn bad', onclick: function () { botAsk('Stop all bots', 'Every bot on version 2.8.0 or newer is paused until you press Resume all.', 'reason', 'Reason owners will see', 'Stop all', true, function (v) { botSend('fleet/all', { action: 'stop', reason: v.reason }, 'All bots paused'); }); } }, 'Stop all')));
      var list = h('div', { class: 'bv2-list' });
      var F = { all: function () { return true; }, online: function (b) { return b.online && !b.banned; }, offline: function (b) { return !b.online && !b.banned; }, paused: function (b) { return b.paused !== null; }, banned: function (b) { return !!b.banned; } };
      function fill() {
        clear(list);
        var rows = j.bots.filter(function (b) { return F[B.f](b) && hit(b.label + ' ' + (b.name || '') + ' v' + b.v + ' ' + b.platform, B.q); });
        rows.slice(0, 100).forEach(function (b) { list.appendChild(botCard(b)); });
        if (!rows.length) list.appendChild(h('p', { class: 'bv2-empty', text: j.bots.length ? 'Nothing matches.' : 'No bots yet. They appear after they connect.' }));
        if (rows.length > 100) list.appendChild(h('p', { class: 'bv2-more', text: 'Showing 100 of ' + rows.length + '. Search to narrow it down.' }));
      }
      n.appendChild(bv2Toolbar({ placeholder: 'Search number or version', q: B.q, chip: B.f, onQ: function (v) { B.q = v; fill(); }, onChip: function (v) { B.f = v; fill(); },
        chips: [['all', 'All'], ['online', 'Online'], ['offline', 'Offline'], ['paused', 'Paused'], ['banned', 'Banned']].map(function (c) { return [c[0], c[1], j.bots.filter(F[c[0]]).length]; }) }));
      fill(); n.appendChild(list);
      return n;
    });
  }

  // ---------- Plugins (submissions from the Developer Centre) ----------
  var PSTAT = { revoked: ['Withdrawn', 'bad'], pending: ['Waiting', 'warn'], approved: ['Approved', 'ok'], published: ['Published', 'ok'], rejected: ['Rejected', 'bad'], changes: ['Changes asked', 'warn'], withdrawn: ['Withdrawn', ''] };
  function pstat(st) { var x = PSTAT[st] || [st, '']; return h('span', { class: 'tag ' + x[1], text: x[0] }); }
  function vPlugins() { return state.plug.open ? vPluginOne(state.plug.open) : vPluginList(); }
  function colDlg(c) {
    dlg({ title: c ? 'Edit collection' : 'New collection', text: 'A ready-made set of 2 to 8 published plugins. Bot owners install the whole set with one command.', fields: [
      { name: 'id', label: 'Short id (like starter-set)', value: c ? c.id : '' }, { name: 'name', label: 'Name', value: c ? c.name : '' },
      { name: 'description', label: 'One line about it', value: c ? c.description : '' }, { name: 'plugins', label: 'Plugin ids, separated by commas', value: c ? c.plugins.join(', ') : '' }], ok: 'Save' }, function (v) {
      api('POST', 'plugins/collections', { save: { id: v.id, name: v.name, description: v.description, plugins: v.plugins } }).then(function () { toast('Collection saved'); load(false); }, fail);
    });
  }
  // ----- shared bits for the new section layouts -----
  function tabs(items, cur, pick) {
    var bar = h('div', { class: 'stabs', role: 'tablist' });
    items.forEach(function (t) {
      bar.appendChild(h('button', { type: 'button', role: 'tab', class: 'stab', 'aria-selected': t[0] === cur ? 'true' : 'false', onclick: function () { pick(t[0]); } }, t[1], t[2] ? h('i', { class: 'sn' + (t[3] ? ' hot' : ''), text: String(t[2]) }) : null));
    });
    return bar;
  }
  function initial(name) { return String(name || '?').trim().charAt(0).toUpperCase() || '?'; }
  function agoShort(t) { return t ? ago(t) : ''; }
  // search box + filter chips; draws nothing itself, calls back so the list can redraw in place
  function toolbar(o) {
    var box = h('div', { class: 'tools' });
    var q = h('input', { type: 'search', class: 'tq', placeholder: o.placeholder || 'Search', 'aria-label': o.placeholder || 'Search', value: o.q || '', autocomplete: 'off', spellcheck: 'false', maxlength: 60 });
    q.addEventListener('input', function () { o.onQ(q.value); });
    box.appendChild(h('label', { class: 'tsearch' }, svg('svg', { viewBox: '0 0 24 24', width: 18, height: 18, 'aria-hidden': 'true' }, svg('path', { d: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20 20l-4-4', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.8, 'stroke-linecap': 'round' })), q));
    if (o.chips) {
      var cw = h('div', { class: 'tchips', role: 'group', 'aria-label': 'Filter' });
      var draw = function (cur) { clear(cw); o.chips.forEach(function (c) { cw.appendChild(h('button', { type: 'button', class: 'tchip', 'aria-pressed': c[0] === cur ? 'true' : 'false', onclick: function () { o.onChip(c[0]); draw(c[0]); } }, c[1], h('i', { text: String(c[2]) }))); }); };
      draw(o.chip); box.appendChild(cw);
    }
    return box;
  }
  function hit(hay, q) { return !q || String(hay).toLowerCase().indexOf(q.toLowerCase()) >= 0; }

  function vPluginList() {
    return api('GET', 'plugins/submissions').then(function (j) {
      var P = state.plug, n = h('div'), iv = j.invites || { on: false, logins: [] }, cols = j.collections || [];
      n.appendChild(head('Plugins and reviews', j.autoOn ? 'Plugins that developers sent in. Approving publishes a plugin straight away, and withdrawing removes it from bots within about 10 minutes: nothing to run on your phone.' : 'Plugins that developers sent in. Nothing is published from here: approved plugins wait for your phone command.', h('span', { class: 'tag ' + (j.paused ? 'bad' : 'ok'), text: j.paused ? 'Store paused' : 'Store open' })));
      if (!j.configured) n.appendChild(h('p', { class: 'note warn', text: 'GitHub sign-in is not set up yet (GITHUB_CLIENT_ID, GITHUB_CLIENT_SECRET and SITE_URL are missing on the server), so developers cannot send plugins.' }));
      if (j.autoOn) n.appendChild(h('p', { class: 'note', text: 'Automatic publishing is ON (the site signs the store itself).' }));
      else if (!j.pullOn) n.appendChild(h('p', { class: 'note warn', text: 'Automatic publishing is off (REGISTRY_SIGNING_KEY is not set) and the phone command is not set up yet (REGISTRY_PULL_TOKEN is missing or shorter than 24 characters), so approved plugins cannot be collected.' }));
      n.appendChild(h('div', { class: 'grid' }, stat('Waiting', String(j.counts.pending), 'for your review', j.counts.pending ? 'warn' : ''), stat('Approved', String(j.counts.approved), j.autoOn ? 'published at once' : 'wait for the phone command', j.counts.approved ? 'good' : ''), stat('Published', String(j.counts.published), 'in the registry', ''), stat('Rejected', String(j.counts.rejected), '', '')));
      var body = h('div', { class: 'tabbody' });
      n.appendChild(tabs([['queue', 'Review queue', j.counts.pending, true], ['devs', 'Developers'], ['reviews', 'Ratings'], ['reports', 'Reports'], ['collections', 'Collections', cols.length], ['preinstall', 'Preinstalled', Object.keys(j.preinstall || {}).length], ['store', 'Store and access']], P.tab, function (t) { P.tab = t; P.q = ''; P.f = 'all'; load(true); }));
      n.appendChild(body);
      if (P.tab === 'queue') {
        var list = h('div', { class: 'pgrid' });
        var matchF = function (x, f) { return f === 'all' || (f === 'other' ? ['pending', 'approved', 'published', 'rejected'].indexOf(x.status) < 0 : x.status === f); };
        var plugOf = function (rows) { var seen = {}; return rows.filter(function (x) { if (seen[x.pluginId]) return false; seen[x.pluginId] = 1; return true; }); };
        var chips = [['all', 'All', plugOf(j.submissions).length]].concat([['pending', 'Waiting'], ['approved', 'Approved'], ['published', 'Published'], ['rejected', 'Rejected'], ['other', 'Other']].map(function (c) { return [c[0], c[1], plugOf(j.submissions.filter(function (x) { return matchF(x, c[0]); })).length]; })).filter(function (c) { return c[0] === 'all' || c[2]; });
        var drawList = function () {
          clear(list);
          var rows = j.submissions.filter(function (x) { return (P.f === 'all' || (P.f === 'other' ? ['pending', 'approved', 'published', 'rejected'].indexOf(x.status) < 0 : x.status === P.f)) && hit(x.name + ' ' + x.pluginId + ' ' + x.login, P.q); });
          if (!j.submissions.length) { list.appendChild(h('p', { class: 'empty', text: 'Nobody has sent a plugin yet.' })); return; }
          if (!rows.length) { list.appendChild(h('p', { class: 'empty', text: 'Nothing matches. Clear the search or pick another filter.' })); return; }
          // one card per plugin: its newest version on top, older versions folded under it
          function vn(v) { var q = String(v).split('.').map(Number); return (q[0] || 0) * 1e8 + (q[1] || 0) * 1e4 + (q[2] || 0); }
          var groups = {}, order = [];
          rows.forEach(function (x) { if (!groups[x.pluginId]) { groups[x.pluginId] = []; order.push(x.pluginId); } groups[x.pluginId].push(x); });
          order.forEach(function (pid) {
            var all = groups[pid].slice().sort(function (a, b) { return vn(b.version) - vn(a.version) || b.createdAt - a.createdAt; });
            var x = all[0], older = all.slice(1);
            var card = h('button', { type: 'button', class: 'pcard2 ' + x.status, onclick: function () { P.open = x.id; load(true); } },
              h('span', { class: 'pav', 'aria-hidden': 'true', text: initial(x.name) }),
              h('span', { class: 'pmain' }, h('b', { text: x.name }), h('small', { text: x.pluginId + ' · v' + x.version }), h('span', { class: 'pmeta' }, 'by ' + x.login + (x.verified ? ' ✓' : '') + ' · ' + agoShort(x.createdAt))),
              h('span', { class: 'ptags' }, pstat(x.status), x.updateOf ? h('span', { class: 'tag ok', text: 'Update of v' + x.updateOf }) : null, h('span', { class: 'tag ' + x.risk, text: x.risk + (x.flags ? ' · ' + x.flags + ' flag' + (x.flags > 1 ? 's' : '') : '') })));
            if (!older.length) { list.appendChild(card); return; }
            var det = h('details', { class: 'polder' }, h('summary', { text: 'Earlier versions (' + older.length + ')' }));
            older.forEach(function (o) { det.appendChild(h('button', { type: 'button', class: 'polder-row', onclick: function () { P.open = o.id; load(true); } }, 'v' + o.version + ' · ' + o.status + ' · ' + agoShort(o.createdAt))); });
            list.appendChild(h('div', { class: 'pgroup' }, card, det));
          });
        };
        body.appendChild(toolbar({ placeholder: 'Search plugin or developer', q: P.q, onQ: function (v) { P.q = v; drawList(); }, chips: chips, chip: P.f, onChip: function (c) { P.f = c; drawList(); } }));
        drawList(); body.appendChild(list);
        return n;
      }
      if (P.tab === 'collections') {
        body.appendChild(h('div', { class: 'tools' }, h('p', { class: 'muted grow', text: 'Ready-made sets of 2 to 8 published plugins that bot owners install with one command.' }), h('button', { class: 'btn solid', type: 'button', onclick: function () { colDlg(null); } }, '+ New collection')));
        body.appendChild(cols.length ? h('div', { class: 'clist' }, cols.map(function (c) {
          return h('div', { class: 'citem' }, h('div', { class: 'cinfo' }, h('b', { text: c.name }), h('span', { class: 'muted', text: ' ' + c.id }), h('div', { class: 'cchips' }, c.plugins.map(function (p) { return h('span', { class: 'cchip', text: p }); }))),
            h('div', { class: 'cact' }, h('button', { class: 'btn sm', type: 'button', onclick: function () { colDlg(c); } }, 'Edit'),
              h('button', { class: 'btn sm danger', type: 'button', onclick: function (e) { var b = e.currentTarget; dlg({ title: 'Delete the collection ' + c.name + '?', text: j.autoOn ? 'It disappears from bots and the Plugins page within a few minutes.' : 'It disappears from bots and the Plugins page after your next phone command (pull, push the registry).', ok: 'Delete', danger: true }, function () { act(b, function () { return api('POST', 'plugins/collections', { remove: c.id }); }, 'Collection deleted', function () { load(false); }); }); } }, 'Delete')));
        })) : h('p', { class: 'empty', text: 'No collections yet.' }));
        body.appendChild(h('p', { class: 'note', text: j.autoOn ? 'Changes to collections reach bots by themselves within a few minutes.' : 'Changes to collections reach bots after you run the phone command (pull) and push the registry, like plugins.' }));
        return n;
      }
      if (P.tab === 'preinstall') {
        var pre = j.preinstall || {}, seenP = {}, pubs = j.submissions.filter(function (x) { if (x.status !== 'published' || seenP[x.pluginId]) return false; seenP[x.pluginId] = 1; return true; });
        body.appendChild(h('p', { class: 'muted', text: 'Pick published plugins that every bot gets by itself: new bots at once, existing bots the next time they check (about 10 minutes). Bot owners cannot remove them. Setting a plugin back to Off removes it from every bot and stops sending it; it stays in the store for manual install.' }));
        body.appendChild(pubs.length ? h('div', { class: 'clist' }, pubs.map(function (x) {
          var sel = h('select', { class: 'sel', 'aria-label': 'Preinstall mode for ' + x.name, onchange: function (e) {
            var el = e.currentTarget, mode = el.value, go = function () { act(el, function () { return api('POST', 'plugins/preinstall', { id: x.pluginId, mode: mode }); }, mode === 'off' ? 'Removed from every bot' : 'Saved', function () { load(false); }); };
            if (mode === 'off' && pre[x.pluginId]) { el.value = pre[x.pluginId]; dlg({ title: 'Remove ' + x.name + ' from every bot?', text: 'Every bot that has it as a preinstalled plugin will remove it within about 10 minutes, and new bots will not get it. People can still install it from the store.', ok: 'Remove from all bots', danger: true }, function () { el.value = 'off'; go(); }); } else go();
          } }, [['off', 'Off'], ['install', 'Install only (owner switches it on)'], ['activate', 'Install and activate']].map(function (o) { var op = h('option', { value: o[0], text: o[1] }); if ((pre[x.pluginId] || 'off') === o[0]) op.selected = true; return op; }));
          return h('div', { class: 'citem' }, h('div', { class: 'cinfo' }, h('b', { text: x.name }), h('span', { class: 'muted', text: ' ' + x.pluginId + ' · v' + x.version }), h('div', { class: 'cchips' }, (x.permissions || []).map(function (p2) { return h('span', { class: 'cchip', text: p2 }); }))), h('div', { class: 'cact' }, sel));
        })) : h('p', { class: 'empty', text: 'No published plugins yet.' }));
        body.appendChild(h('p', { class: 'note', text: j.autoOn ? 'Preinstalled plugins get their permissions without the owner pressing confirm, so only choose plugins you fully trust.' : 'Preinstalling needs automatic publishing (REGISTRY_SIGNING_KEY). Without it, nothing is sent to bots.' }));
        return n;
      }
      if (P.tab === 'store') {
        var pbox = h('div', { class: 'avr' }, h('span', { class: 'tag ' + (j.paused ? 'bad' : 'ok'), text: j.paused ? 'Store paused' : 'Store open' }), h('button', { class: 'btn' + (j.paused ? '' : ' danger'), type: 'button', onclick: function (e) { var b = e.currentTarget, go = function () { act(b, function () { return api('POST', 'plugins/pause', { paused: !j.paused }); }, j.paused ? 'Store opened' : 'Store paused', function () { load(false); }); }; if (j.paused) go(); else confirmThen('Pause the plugin store? The Plugins page shows nothing and nobody can send, rate or report plugins. Bots and already installed plugins are not affected.', go, 'Pause'); } }, j.paused ? 'Open the store again' : 'Pause the store'));
        var ibox = h('div', { class: 'avr' }, h('span', { class: 'tag ' + (iv.on ? 'warn' : 'ok'), text: iv.on ? 'Invite-only beta: ON' : 'Open to every developer' }),
          h('button', { class: 'btn', type: 'button', onclick: function (e) { var b = e.currentTarget; act(b, function () { return api('POST', 'plugins/invites', { on: !iv.on }); }, iv.on ? 'Open to everyone' : 'Invite-only is on', function () { load(false); }); } }, iv.on ? 'Open to everyone' : 'Turn on invite-only'),
          h('button', { class: 'btn', type: 'button', onclick: function () { dlg({ title: 'Invite a developer', text: 'Their GitHub username. While invite-only is on, only listed people can send plugins.', fields: [{ name: 'login', label: 'GitHub username' }], ok: 'Add' }, function (v) { api('POST', 'plugins/invites', { add: v.login }).then(function () { load(false); }, function () { load(false); }); }); } }, 'Invite someone'));
        body.appendChild(h('div', { class: 'ctls' },
          ctl('Store status', j.paused ? 'The store is closed: nothing is shown and nobody can send, rate or report.' : 'The store is open to visitors and developers.', pbox),
          ctl('Developer access', iv.on ? 'Only invited people can send plugins right now.' : 'Any developer who signs in can send plugins.', ibox),
          ctl('Backup', 'Download everything the store keeps (submissions, ratings, reports) as one file.', h('div', { class: 'avr' }, h('a', { class: 'btn', href: '/admin/api/plugins/export', download: 'turbofex-plugin-store-backup.json' }, 'Download backup')))));
        if (iv.logins.length) body.appendChild(panel('Invited developers', String(iv.logins.length), h('div', { class: 'cchips' }, iv.logins.map(function (l) { return h('button', { class: 'btn sm', type: 'button', title: 'Remove ' + l, onclick: function (e) { act(e.currentTarget, function () { return api('POST', 'plugins/invites', { remove: l }); }, 'Removed', function () { load(false); }); } }, l + ' ✕'); }))));
        return n;
      }
      var sub = P.tab === 'devs' ? vPluginDevs() : P.tab === 'reviews' ? vPluginReviews() : vPluginReports();
      return sub.then(function (node) { body.appendChild(node); return n; });
    });
  }
  function vPluginOne(id) {
    return api('GET', 'plugins/submission?id=' + encodeURIComponent(id)).then(function (s) {
      var n = h('div'), back = h('button', { class: 'btn sm', type: 'button', onclick: function () { state.plug.open = ''; load(true); } }, '← Back to review queue');
      n.appendChild(head(s.name, s.pluginId + ' · version ' + s.version, back));
      var m = s.manifest;
      n.appendChild(panel('Overview', null,
        h('p', null, h('b', { text: 'Status: ' }), pstat(s.status)),
        h('p', null, h('b', { text: 'Developer: ' }), s.login + (s.verified ? ' (verified)' : '') + ' · GitHub #' + (s.dev ? s.dev.githubId : '?')),
        h('p', { text: m.description }),
        h('p', { class: 'muted', text: 'Repository: ' + s.repo + ' · tag ' + s.tag + (s.folder ? ' · folder ' + s.folder : '') }),
        h('p', { class: 'muted mono', text: 'plugin file sha256 ' + s.entrySha }),
        s.note ? h('p', { text: 'Note: ' + s.note + (s.reviewedBy ? ' (' + s.reviewedBy + ')' : '') }) : null,
        s.otherVersions.length ? h('p', { class: 'muted', text: 'Other versions: ' + s.otherVersions.map(function (o) { return o.version + ' ' + o.status; }).join(', ') }) : null));
      n.appendChild(panel('What it asks for', s.risk + ' risk', m.permissions.length ? h('ul', { class: 'alist' }, m.permissions.map(function (x) { return h('li', { text: x }); })) : h('p', { class: 'muted', text: 'Nothing special.' }),
        m.domains.length ? h('p', { text: 'Websites: ' + m.domains.join(', ') }) : null,
        h('p', { class: 'muted', text: 'Commands: ' + (m.commands.join(', ') || 'none') + (m.events.length ? ' · Events: ' + m.events.join(', ') : '') })));
      n.appendChild(panel('Automatic checks', s.flagList.length ? String(s.flagList.length) + ' to look at' : 'none', s.flagList.length ? h('ul', { class: 'alist' }, s.flagList.map(function (x) { return h('li', { text: x }); })) : h('p', { class: 'muted', text: 'Nothing unusual found. This never means safe: read the code.' })));
      if (s.overlaps && s.overlaps.length) n.appendChild(panel('Overlap with other plugins', String(s.overlaps.length), s.overlaps.map(function (o) { return h('p', { class: 'note warn', text: o.plugin + ' ' + o.text }); })));
      n.appendChild(testPanel(s));
      if (s.replies && s.replies.length) n.appendChild(panel.apply(null, ['Messages from the developer', String(s.replies.length)].concat(s.replies.map(function (r) { return h('p', { class: 'muted', text: when(r.at) + ': ' + r.text }); }))));
      if (s.changes) {
        var c = s.changes, cl = [];
        if (c.permsAdded.length) cl.push(h('p', { class: 'note warn', text: 'New permissions since ' + c.version + ': ' + c.permsAdded.join(', ') }));
        if (c.permsRemoved.length) cl.push(h('p', { class: 'muted', text: 'Permissions dropped: ' + c.permsRemoved.join(', ') }));
        if (c.domainsAdded.length) cl.push(h('p', { class: 'note warn', text: 'New websites since ' + c.version + ': ' + c.domainsAdded.join(', ') }));
        var dl = function (d) { return d.tooBig ? h('p', { class: 'muted', text: 'Too long to compare here. Read the full code below.' }) : d.lines.length ? h('pre', { class: 'apre tall', tabindex: '0' }, d.lines.map(function (l) { return h('span', { class: l.t === '+' ? 'dadd' : l.t === '-' ? 'ddel' : 'dctx', text: (l.t === '~' ? '  ' : l.t + ' ') + l.s + '\n' }); })) : h('p', { class: 'muted', text: 'No change.' }); };
        cl.push(h('p', { class: 'muted', text: 'Code: ' + (c.code.tooBig ? 'too long to compare' : '+' + c.code.added + ' / -' + c.code.removed + ' lines') + ' · compared with version ' + c.version + ' (' + c.status + ')' }));
        cl.push(dl(c.code)); cl.push(h('p', { class: 'muted', text: 'turbofex-plugin.json' })); cl.push(dl(c.manifest));
        n.appendChild(panel.apply(null, ['What changed since ' + c.version, c.permsAdded.length ? 'new permissions' : null].concat(cl)));
      }
      n.appendChild(panel('turbofex-plugin.json', null, h('pre', { class: 'apre', tabindex: '0', text: s.manifestRaw })));
      n.appendChild(panel('Plugin code', String(s.entrySource.split('\n').length) + ' lines', h('pre', { class: 'apre tall', tabindex: '0', text: s.entrySource })));
      if (typeof s.icon === 'string' && /^data:image\/png;base64,[A-Za-z0-9+\/=]+$/.test(s.icon)) n.appendChild(panel('Logo (icon.png)', '', h('img', { src: s.icon, width: 64, height: 64, alt: 'logo' })));
      if (Array.isArray(s.shots) && s.shots.length) n.appendChild(panel('Screenshots', String(s.shots.length), h('div', { class: 'avr' }, s.shots.filter(function (x) { return /^data:image\/png;base64,[A-Za-z0-9+\/=]+$/.test(x); }).map(function (x) { return h('img', { src: x, width: 160, alt: 'screenshot' }); }))));
      [['README.md', s.readme], ['CHANGELOG.md', s.changelog]].forEach(function (d) { if (d[1]) n.appendChild(panel(d[0], String(d[1].split('\n').length) + ' lines (shown on the Plugins page as plain text)', h('pre', { class: 'apre tall', tabindex: '0', text: d[1] }))); });
      var bar = h('div', { class: 'abar' });
      var ticks = {}, apprBtn = null;
      if (s.status === 'pending') {
        bar.appendChild(h('div', { class: 'ckl' }, h('b', { text: 'Before you approve' }), NEEDS.map(function (x) {
          return h('label', { class: 'ck' }, h('input', { type: 'checkbox', onchange: function (e) { ticks[x[0]] = e.currentTarget.checked; var all = NEEDS.every(function (k) { return ticks[k[0]]; }); if (apprBtn) { apprBtn.disabled = !all; apprBtn.title = all ? '' : 'Tick every step of the checklist first'; } } }), h('span', { text: x[1] }));
        }), h('small', { class: 'muted', text: 'The Approve button unlocks when every step is ticked. What you ticked is saved with the approval.' })));
      }
      if (s.status === 'pending') {
        apprBtn = h('button', { class: 'btn solid', type: 'button', onclick: function (e) { var b = e.currentTarget; dlg({ title: 'Approve ' + s.name + ' ' + s.version + '?', text: s.autoOn ? 'It is published to the store right away, and bots can install it. You read the code above, and this approves exactly that code.' : 'It then waits for your phone command (node tools/registry.js pull). Nothing is published yet. You read the code above, and this approves exactly that code.', fields: [{ name: 'note', label: 'Private note (optional)' }], ok: 'Approve' }, function (v) { act(b, function () { return api('POST', 'plugins/review', { id: s.id, decision: 'approve', note: v.note, checks: Object.keys(ticks).filter(function (k) { return ticks[k]; }) }); }, 'Approved', function () { load(false); }); }); } }, 'Approve');
        apprBtn.disabled = true; apprBtn.title = 'Tick every step of the checklist first'; bar.appendChild(apprBtn);
      }
      if (s.status === 'pending') {
        bar.appendChild(h('button', { class: 'btn', type: 'button', onclick: function (e) { var b = e.currentTarget; dlg({ title: 'Ask for changes to ' + s.name + ' ' + s.version + '?', text: 'The developer sees this note, fixes the plugin and sends it again (the same version number is fine). Use this instead of Reject when it can be fixed.', fields: [{ name: 'note', label: 'What should change' }], ok: 'Ask for changes' }, function (v) { act(b, function () { return api('POST', 'plugins/review', { id: s.id, decision: 'changes', note: v.note }); }, 'Sent back to the developer', function () { load(false); }); }); } }, 'Ask for changes'));
      }
      if (s.status === 'pending' || s.status === 'approved') {
        bar.appendChild(h('button', { class: 'btn danger', type: 'button', onclick: function (e) { var b = e.currentTarget; dlg({ title: 'Reject ' + s.name + ' ' + s.version + '?', text: 'The developer sees this reason, so keep it short and kind.', fields: [{ name: 'note', label: 'Reason' }], ok: 'Reject', danger: true }, function (v) { act(b, function () { return api('POST', 'plugins/review', { id: s.id, decision: 'reject', note: v.note }); }, 'Rejected', function () { load(false); }); }); } }, 'Reject'));
      }
      if (s.status === 'published' && !s.revoke) {
        bar.appendChild(h('button', { class: 'btn', type: 'button', onclick: function (e) { var b = e.currentTarget; act(b, function () { return api('POST', 'plugins/feature', { id: s.pluginId, on: !s.featured }); }, s.featured ? 'Removed from featured' : 'Featured', function () { load(false); }); } }, s.featured ? 'Remove from featured' : 'Feature this plugin'));
        bar.appendChild(h('button', { class: 'btn danger', type: 'button', onclick: function (e) { var b = e.currentTarget; dlg({ title: 'Withdraw ' + s.name + ' ' + s.version + ' from the store?', text: s.autoOn ? 'The Plugins page hides it at once and bots REMOVE it by themselves, usually within about 10 minutes (a bot that is offline does it when it is back online) and tell their owners.' : 'The Plugins page hides it at once. Bots switch it off only after you run the phone command (node tools/registry.js pull) and push the registry.', fields: [{ name: 'reason', label: 'Reason (bots show it to their owners)' }], ok: 'Withdraw', danger: true }, function (v) { act(b, function () { return api('POST', 'plugins/revoke', { id: s.id, reason: v.reason }); }, s.autoOn ? 'Withdrawn' : 'Marked for withdrawal', function () { load(false); }); } ); } }, 'Withdraw from the store'));
      }
      if (s.revoke) bar.appendChild(h('p', { class: 'note warn', text: s.revoke.done ? 'Withdrawn and signed: bots remove it. Reason: ' + s.revoke.reason : 'Withdrawal waiting for the phone command (pull, then push the registry, then published). Reason: ' + s.revoke.reason }));
      if (s.dev) {
        bar.appendChild(h('button', { class: 'btn', type: 'button', onclick: function (e) { var b = e.currentTarget; act(b, function () { return api('POST', 'plugins/dev', { githubId: s.dev.githubId, verified: !s.dev.verified }); }, s.dev.verified ? 'Verified mark removed' : 'Developer verified', function () { load(false); }); } }, s.dev.verified ? 'Remove verified mark' : 'Mark developer as verified'));
      }
      return reviewLayout(n, bar, s);
    });
  }
  // the owner's checklist (the server needs all of these before it approves)
  var NEEDS = [['perms', 'I read "What it asks for" and every permission fits what the plugin says it does'], ['flags', 'I looked at "Automatic checks" and any overlap warning'], ['tested', 'The test run passed (or I understand why a step failed)'], ['mine', 'I tried it on my own bot or in the Playground'], ['fits', 'It does what its description says and is not a copy, spam or a trick']];
  // the automatic test run: the plugin runs in a hidden frame (same sandbox as the bot's) with a pretend chat
  function testPanel(s) {
    var out = h('div', { class: 'trun' }), btn = h('button', { class: 'btn', type: 'button' }, 'Run the test'), frame = null, timer = null;
    var status = h('p', { class: 'muted', text: 'Runs every command, event and schedule once or twice in the same kind of sandbox the bot uses, with a pretend chat. Nothing is sent anywhere.' });
    function done() { clearTimeout(timer); if (frame) { frame.remove(); frame = null; } btn.disabled = false; }
    function show(r) {
      clear(out);
      if (r.error) { out.appendChild(h('p', { class: 'note bad', text: 'The test could not run: ' + r.error })); return; }
      if (!r.results.length) { out.appendChild(h('p', { class: 'muted', text: r.note || 'Nothing to run.' })); return; }
      var bad = r.results.filter(function (x) { return !x.ok; }).length, quiet = r.results.filter(function (x) { return x.quiet; }).length;
      out.appendChild(h('p', { class: 'note ' + (bad ? 'bad' : quiet ? 'warn' : ''), text: bad ? bad + ' of ' + r.results.length + ' steps FAILED. Do not approve until the developer fixes it.' : 'All ' + r.results.length + ' steps ran without a problem.' + (quiet ? ' ' + quiet + ' of them said nothing, check that this is meant.' : '') }));
      out.appendChild(h('ul', { class: 'alist trl' }, r.results.map(function (x) {
        return h('li', { class: x.ok ? (x.quiet ? 'q' : 'g') : 'x' }, h('b', { text: (x.ok ? (x.quiet ? '⚠️ ' : '✅ ') : '❌ ') + x.label }), x.error ? h('span', { class: 'muted', text: ' — ' + x.error }) : null, x.said.length ? h('small', { class: 'muted mono', text: x.said.slice(0, 2).join(' · ').slice(0, 220) }) : null);
      })));
    }
    btn.addEventListener('click', function () {
      btn.disabled = true; clear(out); status.textContent = 'Starting the test…';
      frame = h('iframe', { src: '/smoketest.html', title: 'test run', 'aria-hidden': 'true', hidden: true });
      var onmsg = function (ev) {
        if (ev.origin !== location.origin || !frame || ev.source !== frame.contentWindow) return; var d = ev.data || {};
        if (d.t === 'ready') frame.contentWindow.postMessage({ t: 'run', manifest: s.manifestRaw, source: s.entrySource }, location.origin);
        else if (d.t === 'progress') status.textContent = 'Running step ' + (d.i + 1) + ' of ' + d.n + '…';
        else if (d.t === 'result') { window.removeEventListener('message', onmsg); status.textContent = 'Test finished.'; show(d.r); done(); }
      };
      window.addEventListener('message', onmsg);
      timer = setTimeout(function () { window.removeEventListener('message', onmsg); status.textContent = ''; show({ error: 'it took too long or the browser blocked it. Try again, or use the Playground.' }); done(); }, 120000);
      document.body.appendChild(frame);
    });
    return panel('Test run', 'automatic', status, btn, out);
  }
  // the review page: tabs for the long parts on the left, the decision always in view on the right
  function reviewLayout(n, bar, s) {
    var kids = [].slice.call(n.children), hd = kids.shift(), G = { review: [], changes: [], code: [], docs: [] };
    kids.forEach(function (k) {
      var h3 = k.querySelector && k.querySelector('h3'), t = h3 && h3.firstChild ? h3.firstChild.textContent : '';
      G[/^What changed/.test(t) ? 'changes' : /^(turbofex-plugin|Plugin code)/.test(t) ? 'code' : /^(Logo|Screenshots|README|CHANGELOG)/.test(t) ? 'docs' : 'review'].push(k);
    });
    var names = [['review', 'Review'], ['changes', 'What changed'], ['code', 'Code'], ['docs', 'Docs and images']].filter(function (x) { return G[x[0]].length; });
    var cur = names[0][0], pane = h('div', { class: 'rpane' }), tb = h('div');
    function show(t) { cur = t; clear(pane); G[t].forEach(function (k) { pane.appendChild(k); }); clear(tb); tb.appendChild(tabs(names, cur, show)); }
    var side = h('aside', { class: 'rside' }, h('div', { class: 'dcard' },
      h('div', { class: 'rhead' }, h('span', { class: 'pav big', 'aria-hidden': 'true', text: initial(s.name) }), h('div', null, h('b', { text: s.name }), h('small', { text: 'v' + s.version + ' · ' + s.login + (s.verified ? ' ✓' : '') }))),
      h('div', { class: 'ptags' }, pstat(s.status), h('span', { class: 'tag ' + s.risk, text: s.risk + ' risk' }), s.flagList && s.flagList.length ? h('span', { class: 'tag warn', text: s.flagList.length + ' to check' }) : null),
      h('h4', { text: 'Decision' }), bar));
    show(cur);
    return h('div', null, hd, h('div', { class: 'rv' }, h('div', { class: 'rmain' }, tb, pane), side));
  }
  function vPluginReviews() {
    return api('GET', 'plugins/reviews').then(function (j) {
      var P = state.plug, box = h('div'), list = h('div', { class: 'tbl-wrap' });
      var chips = [['all', 'All', j.reviews.length], ['shown', 'Shown', j.reviews.filter(function (r) { return !r.hidden; }).length], ['hidden', 'Hidden', j.reviews.filter(function (r) { return r.hidden; }).length]];
      var draw = function () {
        clear(list);
        var rows = j.reviews.filter(function (r) { return (P.f === 'all' || (P.f === 'hidden') === !!r.hidden) && hit(r.plugin + ' ' + r.login + ' ' + r.text, P.q); }).map(function (r) {
          return h('div', { class: 'rev' + (r.hidden ? ' off' : '') }, h('span', { class: 'pav', 'aria-hidden': 'true', text: initial(r.login) }),
            h('div', { class: 'rbody' }, h('div', { class: 'rtop' }, h('b', { text: r.login }), h('span', { class: 'stars', text: '★'.repeat(r.stars) + '☆'.repeat(5 - r.stars), 'aria-label': r.stars + ' of 5 stars' }), h('span', { class: 'muted', text: 'on ' + r.plugin + ' · ' + when(r.at) })), h('p', { text: r.text || '(no text)' })),
            h('div', { class: 'ract' }, h('span', { class: 'tag ' + (r.hidden ? 'bad' : 'ok'), text: r.hidden ? 'hidden' : 'shown' }), h('button', { class: 'btn sm', type: 'button', onclick: function (e) { var b = e.currentTarget; act(b, function () { return api('POST', 'plugins/review-hide', { plugin: r.plugin, githubId: r.githubId, hidden: !r.hidden }); }, r.hidden ? 'Shown again' : 'Hidden', function () { load(false); }); } }, r.hidden ? 'Show' : 'Hide')));
        });
        list.appendChild(rows.length ? h('div', { class: 'revs' }, rows) : h('p', { class: 'empty', text: j.reviews.length ? 'Nothing matches.' : 'Nobody has rated a plugin yet.' }));
      };
      box.appendChild(h('p', { class: 'muted', text: 'Newest first. A hidden rating is not shown and does not count in the average.' }));
      box.appendChild(toolbar({ placeholder: 'Search plugin, person or text', q: P.q, onQ: function (v) { P.q = v; draw(); }, chips: chips, chip: P.f, onChip: function (c) { P.f = c; draw(); } }));
      draw(); box.appendChild(list); return box;
    });
  }
  function vPluginReports() {
    return api('GET', 'plugins/reports').then(function (j) {
      var P = state.plug, box = h('div'), list = h('div'), nOpen = j.reports.filter(function (r) { return r.status === 'open'; }).length;
      var chips = [['all', 'All', j.reports.length], ['open', 'Open', nOpen], ['closed', 'Closed', j.reports.length - nOpen]];
      var draw = function () {
        clear(list);
        var rows = j.reports.filter(function (r) { return (P.f === 'all' || r.status === P.f) && hit(r.plugin + ' ' + r.login + ' ' + r.reasonText + ' ' + r.text, P.q); }).map(function (r) {
          var open = r.status === 'open';
          return h('div', { class: 'rev' + (open ? ' flag' : ' off') }, h('span', { class: 'pav', 'aria-hidden': 'true', text: initial(r.plugin) }),
            h('div', { class: 'rbody' }, h('div', { class: 'rtop' }, h('b', { text: r.plugin }), h('span', { class: 'tag warn', text: r.reasonText }), h('span', { class: 'muted', text: 'by ' + r.login + ' · ' + when(r.at) })), h('p', { text: r.text || '(no details)' })),
            h('div', { class: 'ract' }, h('span', { class: 'tag ' + (open ? 'bad' : 'ok'), text: open ? 'open' : 'closed' }), h('button', { class: 'btn sm', type: 'button', onclick: function (e) { var b = e.currentTarget; act(b, function () { return api('POST', 'plugins/report-set', { plugin: r.plugin, githubId: r.githubId, status: open ? 'closed' : 'open' }); }, open ? 'Closed' : 'Reopened', function () { load(false); }); } }, open ? 'Close' : 'Reopen')));
        });
        list.appendChild(rows.length ? h('div', { class: 'revs' }, rows) : h('p', { class: 'empty', text: j.reports.length ? 'Nothing matches.' : 'Nobody has reported a plugin.' }));
      };
      box.appendChild(h('p', { class: 'muted', text: 'People who signed in with GitHub and reported a plugin. Open ones first. To remove a plugin, open it under Review queue and use Withdraw.' }));
      box.appendChild(toolbar({ placeholder: 'Search plugin, person or reason', q: P.q, onQ: function (v) { P.q = v; draw(); }, chips: chips, chip: P.f, onChip: function (c) { P.f = c; draw(); } }));
      draw(); box.appendChild(list); return box;
    });
  }
  function vPluginDevs() {
    return api('GET', 'plugins/devs').then(function (j) {
      var P = state.plug, box = h('div'), list = h('div', { class: 'pgrid' });
      var st = function (d) { return d.blocked ? 'blocked' : d.verified ? 'verified' : 'new'; };
      var chips = [['all', 'All', j.developers.length]].concat(['verified', 'new', 'blocked'].map(function (k) { return [k, k.charAt(0).toUpperCase() + k.slice(1), j.developers.filter(function (d) { return st(d) === k; }).length]; })).filter(function (c) { return c[0] === 'all' || c[2]; });
      var draw = function () {
        clear(list);
        var rows = j.developers.filter(function (d) { return (P.f === 'all' || st(d) === P.f) && hit(d.login + ' ' + d.githubId, P.q); }).map(function (d) {
          return h('div', { class: 'pcard2 dev' }, h('span', { class: 'pav', 'aria-hidden': 'true', text: initial(d.login) }),
            h('span', { class: 'pmain' }, h('b', { text: d.login }), h('small', { text: 'GitHub #' + d.githubId }), h('span', { class: 'pmeta', text: d.submissions + (d.submissions === 1 ? ' plugin' : ' plugins') + ' · last sign-in ' + agoShort(d.lastLogin) })),
            h('span', { class: 'ptags' }, h('span', { class: 'tag ' + (d.blocked ? 'bad' : d.verified ? 'ok' : ''), text: st(d) })),
            h('span', { class: 'pact' },
              h('button', { class: 'btn sm', type: 'button', onclick: function (e) { var b = e.currentTarget; act(b, function () { return api('POST', 'plugins/dev', { githubId: d.githubId, verified: !d.verified }); }, d.verified ? 'Verified mark removed' : 'Verified', function () { load(false); }); } }, d.verified ? 'Unverify' : 'Verify'),
              h('button', { class: 'btn sm danger', type: 'button', onclick: function (e) { var b = e.currentTarget; var go2 = function () { act(b, function () { return api('POST', 'plugins/dev', { githubId: d.githubId, blocked: !d.blocked }); }, d.blocked ? 'Unblocked' : 'Blocked', function () { load(false); }); }; if (d.blocked) go2(); else confirmThen('Block ' + d.login + '? They can no longer sign in or send plugins.', go2, 'Block'); } }, d.blocked ? 'Unblock' : 'Block')));
        });
        add(list, rows.length ? rows : h('p', { class: 'empty', text: j.developers.length ? 'Nothing matches.' : 'Nobody has signed in yet.' }));
      };
      box.appendChild(h('p', { class: 'muted', text: 'People who signed in with GitHub. Blocking stops them from signing in and sending plugins.' }));
      box.appendChild(toolbar({ placeholder: 'Search developer', q: P.q, onQ: function (v) { P.q = v; draw(); }, chips: chips, chip: P.f, onChip: function (c) { P.f = c; draw(); } }));
      draw(); box.appendChild(list); return box;
    });
  }

  // ---------- Settings ----------
  function vSettings() {
    return api('GET', 'settings').then(function (s) {
      var n = h('div'); n.appendChild(head('Settings', s.canEdit ? 'Changes apply immediately' : 'Read only: only an owner can change settings', null));
      var edit = s.canEdit, pA = h('div'), pB = h('div');
      var on = h('input', { id: 'st-on', type: 'checkbox', checked: s.maintenance.on, disabled: !edit }), msg = h('textarea', { id: 'st-msg', maxlength: 200, disabled: !edit, placeholder: 'TurboFex Pair is paused for maintenance. Please come back soon.' });
      msg.value = s.maintenance.message || '';
      on.addEventListener('change', function () { $('st-lbl').textContent = on.checked ? 'Turn ON when you press Save (pairing paused)' : 'Turn OFF when you press Save (site open)'; });
      pA.appendChild(panel('Maintenance mode', null, h('p', { class: 'muted', text: 'While this is on, nobody can start a new pairing (the public page shows your message). Pairings already running finish normally, and the dashboard keeps working.' }),
        h('label', { class: 'sw', for: 'st-on' }, on, h('span', { id: 'st-lbl', text: s.maintenance.on ? 'Maintenance is ON (pairing paused)' : 'Maintenance is OFF (site open)' })),
        h('div', { class: 'fld' }, h('label', { for: 'st-msg', text: 'Message shown to visitors' }), msg),
        edit ? h('button', { class: 'btn solid', type: 'button', onclick: function (e) { var b = e.currentTarget; var go = function () { act(b, function () { return api('POST', 'settings', { maintenance: { on: on.checked, message: msg.value } }); }, on.checked ? 'Maintenance mode is ON' : 'Maintenance mode is off', function () { load(false); }); }; if (on.checked && !s.maintenance.on) confirmThen('Turn maintenance mode ON? Nobody will be able to start a pairing.', go); else go(); } }, 'Save maintenance') : null));
      var fields = [['pair', 'Pairing attempts per visitor', 'every 15 minutes'], ['number', 'Attempts per phone number', 'every 15 minutes'], ['maxJobs', 'Pairings running at the same time', 'the whole site']];
      var inputs = {};
      var rows = fields.map(function (f) { inputs[f[0]] = h('input', { id: 'lm-' + f[0], type: 'number', min: s.ranges[f[0]].min, max: s.ranges[f[0]].max, step: 1, value: s.limits[f[0]], disabled: !edit, inputmode: 'numeric' }); return h('div', { class: 'fld' }, h('label', { for: 'lm-' + f[0], text: f[1] + ' (' + f[2] + ')' }), inputs[f[0]], h('small', { text: 'Allowed: ' + s.ranges[f[0]].min + '–' + s.ranges[f[0]].max + ' · default ' + s.defaults[f[0]] })); });
      pA.appendChild(panel('Pairing limits', null, h('div', { class: 'frow c3' }, rows), edit ? h('button', { class: 'btn solid', type: 'button', onclick: function (e) { var b = e.currentTarget; act(b, function () { var l = {}; Object.keys(inputs).forEach(function (k) { l[k] = inputs[k].value; }); return api('POST', 'settings', { limits: l }); }, 'Limits saved', function () { load(false); }); } }, 'Save limits') : null));
      pB.appendChild(panel('Trusted devices', null, h('p', { class: 'muted', text: 'A device you trusted at sign-in skips the 6-digit code for 30 days (the password is still asked). Press this to cancel that on every device, for your account.' }), h('button', { class: 'btn', type: 'button', onclick: function (e) { var b = e.currentTarget; confirmThen('Forget all trusted devices? Every device will ask for the code again.', function () { act(b, function () { return api('POST', 'trust/forget'); }, 'Trusted devices forgotten'); }); } }, 'Forget trusted devices')));
      pB.appendChild(panel('Your account', null, h('div', { class: 'kv' }, h('div', null, h('span', { text: 'Signed in as' }), h('b', { text: me.user })), h('div', null, h('span', { text: 'Role' }), h('b', { text: me.role })), h('div', null, h('span', { text: 'Allowed' }), h('b', { text: me.perms.join(', ') })), h('div', null, h('span', { text: 'Auto sign-out' }), h('b', { text: Math.round(me.idleMs / 60000) + ' min idle · 8 h at most' })))));
      n.appendChild(tabs([['site', 'Site and pairing'], ['sec', 'Security and account']], state.set.tab, function (t) { state.set.tab = t; load(true); }));
      n.appendChild(state.set.tab === 'sec' ? pB : pA);
      return n;
    });
  }

  // ---------- start ----------
  function start() {
    return api('GET', 'me').then(function (m) {
      me = m; csrf = m.csrf; $('who-u').textContent = m.user; $('who-r').textContent = m.role;
      $('login').hidden = true; $('app').hidden = false;
      var t = (location.hash || '').slice(1); if (VIEWS[t] && !(t === 'audit' && !can('audit.view'))) tab = t;
      drawNav(); load(true); schedule(); pollAlerts();
    });
  }
  api('GET', 'me').then(function (m) { me = m; csrf = m.csrf; return start(); }, function () { /* showLogin() was already called by api() on 401 */ });
  // if the first call fails with 401, api() already showed the login; if the server is unreachable show it too
  setTimeout(function () { if (!me && $('login').hidden && $('app').hidden) showLogin(); }, 1500);
})();
