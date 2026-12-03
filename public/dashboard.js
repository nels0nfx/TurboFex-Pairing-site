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
  function head(t, l) { title.textContent = t; lead.textContent = l; }
  function show() { var a = [].slice.call(arguments); box.textContent = ''; a.forEach(function (n) { if (n) box.appendChild(n); }); }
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
  function numberCard() {
    var num = el('input', { class: 'dh-input', type: 'tel', inputmode: 'tel', autocomplete: 'tel', placeholder: '+234 801 234 5678', 'aria-label': 'Your WhatsApp number' });
    var code = el('input', { class: 'dh-input', type: 'text', inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: '6', placeholder: '6-digit code', 'aria-label': 'Your code' });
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
    return el('div', { class: 'dh-card' }, el('h2', { text: 'Or sign in with your number' }),
      el('p', { text: 'Your bot sends a code to your own WhatsApp chat. Use the number the bot runs on.' }),
      el('div', { class: 'dh-field' }, num), el('div', { class: 'dh-btns' }, send), out, step2);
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
      ),
      numberCard()
    );
  }
  function botCard(b, now) {
    var c = el('div', { class: 'dh-card' });
    c.appendChild(el('div', { class: 'dh-row' },
      el('div', { class: 'dh-name' }, el('span', { class: 'dh-dot' + (b.online ? ' on' : '') }), el('span', { text: b.label || 'Bot' })),
      el('span', { class: 'dh-state', text: (b.paused ? 'Paused · ' : '') + (b.online ? 'Online' : 'Offline · seen ' + ago(b.lastSeen, now)) })
    ));
    c.appendChild(el('div', { class: 'dh-facts' },
      fact('Version', b.version || 'not reported'), fact('Running for', b.online ? span(b.uptime) : '–'), fact('Mode', b.mode || '–'), fact('Runs on', b.platform || '–')
    ));
    var btns = el('div', { class: 'dh-btns' });
    btns.appendChild(el('button', { class: 'dh-btn main', type: 'button', text: 'Manage', onclick: function () { openBot(b.id); } }));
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
    var helping = data.helping || [];
    if (!list.length && !helping.length) out.push(el('div', { class: 'dh-card' }, el('h2', { text: 'No bots yet' }), el('p', { text: 'Bots you link on this site appear here once they report in (this takes a minute or two after the bot starts). A bot made before this feature must be updated, then linked once more.' }), el('div', { class: 'dh-btns' }, el('a', { class: 'dh-btn main dh-a', href: '/deploy', text: 'Deploy a bot' }))));
    list.forEach(function (b) { out.push(botCard(b, now)); });
    if (helping.length) {
      out.push(el('h2', { class: 'dh-sec', text: 'Groups you help manage' }));
      helping.forEach(function (h) {
        out.push(el('div', { class: 'dh-card' }, el('h2', { text: 'A bot owned by ' + (h.owner || 'someone') }), el('small', { text: 'You were invited as a group admin' + (h.as ? ' (' + h.as + ')' : '') + '. You can change the settings of the groups where you are an admin.' }),
          el('div', { class: 'dh-btns' }, el('button', { class: 'dh-btn main', type: 'button', text: 'Open my groups', disabled: h.online ? null : 'disabled', onclick: function () { openAdminGroups(h); } })), h.online ? '' : el('small', { text: 'The bot is offline right now.' })));
      });
    }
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
        el('button', { class: 'dh-btn', type: 'button', text: 'Sign out', onclick: function () { api('/api/dash/logout', {}).then(function () { notice = null; view = 'list'; load(); }); } }),
        el('button', { class: 'dh-btn', type: 'button', text: 'Sign out everywhere', onclick: function () { api('/api/dash/logout-all', {}).then(function () { notice = null; view = 'list'; load(); }); } }))));
    var del = sure('Delete my account', 'Tap again to delete for good', 'bad', function () {
      api('/api/dash/delete-account', { confirm: 'delete' }).then(function (r) { notice = r.ok ? msg('Your account was deleted. Your bots keep working.') : msg('Could not delete. Try again.', true); view = 'list'; load(); });
    });
    out.push(el('div', { class: 'dh-card' }, el('h2', { text: 'Delete account' }), el('p', { text: 'This removes your account, your bot links and every sign-in. Your bots themselves are not touched.' }), el('div', { class: 'dh-btns' }, del)));
    return out;
  }

  // ---------- one bot ----------
  var TYPE = { status: 'Status check', restart: 'Restart', update: 'Update', settings: 'Settings change', 'signin.code': 'Sign-in code' };
  var STATE = { queued: 'Waiting for the bot', sent: 'Running', done: 'Done', failed: 'Failed', expired: 'Not picked up', lost: 'No answer' };
  var LANG = { auto: 'Automatic', en: 'English', fr: 'French', es: 'Spanish', pt: 'Portuguese', ar: 'Arabic', id: 'Indonesian' };
  function when(t) { try { return new Date(t).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }); } catch (e) { return ''; } }
  function openBot(id) { view = 'bot'; botId = id; bd = null; draft = {}; waitId = null; botMsg = null; head('Manage bot', 'Loading…'); show(msg('Loading…')); loadBot(); }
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

    var upd = el('div', { class: 'dh-card' }, el('h2', { text: 'Updates' }), el('p', { text: 'You have version ' + (b.version || '–') + '. Check first, then install if there is a new one. The bot restarts by itself after an update.' }),
      el('div', { class: 'dh-btns' },
        el('button', { class: 'dh-btn', type: 'button', text: 'Check for updates', disabled: can ? null : 'disabled', onclick: function () { send('update', { apply: false }); } }),
        can ? sure('Update now', 'Tap again to update', 'main', function () { send('update', { apply: true }, true); }) : el('button', { class: 'dh-btn main', type: 'button', text: 'Update now', disabled: 'disabled' })));
    parts.push(upd);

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
      if (!n) { botMsg = msg('Nothing to save: you have not changed anything.'); return renderBot(); }
      send('settings', out);
    } })));
    parts.push(form);

    parts.push(el('div', { class: 'dh-card' }, el('h2', { text: 'Owner tools' }), el('p', { text: 'Send an announcement to all groups, see and change your API keys, or reset the bot settings. Each one is announced to you in WhatsApp.' }),
      el('div', { class: 'dh-btns' }, el('button', { class: 'dh-btn main', type: 'button', text: 'Open owner tools', disabled: b.online ? null : 'disabled', onclick: openTools }))));

    parts.push(el('div', { class: 'dh-card' }, el('h2', { text: 'Group admins' }), el('p', { text: 'Invite people to manage the settings of the groups where they are admins, without giving them anything else on the bot.' }),
      el('div', { class: 'dh-btns' }, el('button', { class: 'dh-btn main', type: 'button', text: 'Manage group admins', disabled: b.online ? null : 'disabled', onclick: openAdmins }))));

    parts.push(el('div', { class: 'dh-card' }, el('h2', { text: 'Plugins' }), el('p', { text: 'See the plugins on the bot, turn them on or off, remove them, or add one from the store after seeing what it asks for.' }),
      el('div', { class: 'dh-btns' }, el('button', { class: 'dh-btn main', type: 'button', text: 'Open plugins', disabled: b.online ? null : 'disabled', onclick: openPlugins }))));

    parts.push(el('div', { class: 'dh-card' }, el('h2', { text: 'Bot settings' }), el('p', { text: 'Status automation and how the bot answers. Your keys and passwords are never shown or changed here.' }),
      el('div', { class: 'dh-btns' }, el('button', { class: 'dh-btn main', type: 'button', text: 'Open settings', disabled: b.online ? null : 'disabled', onclick: openOwner }))));

    parts.push(el('div', { class: 'dh-card' }, el('h2', { text: 'Groups' }), el('p', { text: 'Manage the welcome message, link and word filters and spam protection for each group the bot is in. Only group names are shown here, never members.' }),
      el('div', { class: 'dh-btns' }, el('button', { class: 'dh-btn main', type: 'button', text: 'Manage groups', disabled: b.online ? null : 'disabled', onclick: openGroups }))));

    parts.push(el('div', { class: 'dh-card' }, el('h2', { text: 'Restart' }), el('p', { text: 'Restarts the bot. It is back in about a minute and tells you in WhatsApp.' }),
      el('div', { class: 'dh-btns' }, can ? sure('Restart bot', 'Tap again to restart', 'bad', function () { send('restart', {}, true); }) : el('button', { class: 'dh-btn bad', type: 'button', text: 'Restart bot', disabled: 'disabled' }))));

    parts.push(el('div', { class: 'dh-card' }, el('h2', { text: 'Safety and limits' }),
      el('ul', { class: 'dh-list' },
        el('li', null, el('b', { text: 'What this page can do' }), el('span', { text: 'status, update, restart and the settings above' })),
        el('li', null, el('b', { text: 'What it never does' }), el('span', { text: 'read chats, run commands as you, see your login or keys' })),
        el('li', null, el('b', { text: 'You are told' }), el('span', { text: 'the bot messages you in WhatsApp for every change' }))),
      el('p', { text: 'Every action is signed by this site and the bot checks it. You can also switch it off in WhatsApp with ".dashboard remote off".' }),
      el('div', { class: 'dh-btns' }, el('button', { class: 'dh-btn' + (b.paused ? ' main' : ' bad'), type: 'button', text: b.paused ? 'Resume remote control' : 'Pause remote control', onclick: function () {
        api('/api/dash/pause', { botId: botId, paused: !b.paused }).then(function (r) { botMsg = r.ok ? msg(b.paused ? 'Remote control is on again.' : 'Remote control is paused.') : msg('Could not change it. Try again.', true); loadBot(); });
      } }))));

    var act = el('div', { class: 'dh-card' }, el('h2', { text: 'Activity' }));
    if (!bd.audit.length) act.appendChild(el('p', { text: 'Nothing yet. Actions you send from here are listed here.' }));
    else act.appendChild(el('ul', { class: 'dh-list' }, bd.audit.map(function (e) {
      return el('li', null, el('b', { text: (TYPE[e.type] || e.type) + ' · ' + (STATE[e.st] || e.st) }), el('span', { text: when(e.t) + (e.by ? ' · ' + e.by : '') + (e.note ? ' · ' + e.note : '') }));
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
  start();
})();
