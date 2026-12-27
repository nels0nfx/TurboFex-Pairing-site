/* The optional "keep your bot safe (add a database)" step, shared by the Deploy and Install pages.
   The database link holds a password, so everything happens in the visitor's browser: nothing here is sent to the site,
   stored or logged, and the boxes are emptied when the page is closed. */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else {
    root.TFXDb = api;
    if (root.document) api.mount(root.document);
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var PROVIDERS = [
    { id: 'supabase', name: 'Supabase', site: 'https://supabase.com', ask: 'Paste the link from Supabase', steps: [
      'Open supabase.com, sign up and press New project.',
      'Choose a database password and write it down.',
      'Press Connect at the top of your project.',
      'Copy the link under Session pooler. Paste it below.'] },
    { id: 'neon', name: 'Neon', site: 'https://neon.tech', ask: 'Paste the link from Neon', steps: [
      'Open neon.tech, sign up and create a project.',
      'Press Connect.',
      'Copy the link. Paste it below.'] },
    { id: 'mongodb', name: 'MongoDB', site: 'https://www.mongodb.com/atlas', ask: 'Paste the link from MongoDB Atlas', steps: [
      'Open mongodb.com/atlas, sign up and create a free cluster.',
      'Add a database user with a password and write it down.',
      'Open Network Access and allow access from anywhere.',
      'Press Connect, then Drivers, and copy the link. Paste it below.'] },
    { id: 'host', name: 'My host gives one', ask: 'Paste the link your host gave you', steps: [
      'Open your hosting panel or host page and find Databases.',
      'Create a database.',
      'Copy its link below. If you only see separate details, choose "I have separate details".'] }
  ];
  var PLACEHOLDER = /\[YOUR.?PASSWORD\]|<db_password>|<password>/i;

  function enc(s) { return encodeURIComponent(s).replace(/[!'()*]/g, function (c) { return '%' + c.charCodeAt(0).toString(16).toUpperCase(); }); }
  function fail(text) { return { ok: false, error: text }; }

  // tidies what people really paste (quotes, "DATABASE_URL=", "psql ...") and says plainly what is wrong
  function checkLink(input, password) {
    var t = String(input || '').trim();
    t = t.replace(/^psql\s+/i, '').replace(/^(export\s+)?DATABASE_URL\s*=\s*/i, '').trim().replace(/^(["'`])([\s\S]*)\1$/, '$2').trim();
    if (!t) return fail('Paste your database link first.');
    if (/^https?:\/\//i.test(t)) return fail('That is a web page address, not a database link. A database link starts with postgresql://, mysql:// or mongodb+srv://');
    if (!/^(postgres|postgresql|mysql|mariadb|mongodb|mongodb\+srv):\/\//i.test(t)) return fail('That does not look like a database link. It starts with postgresql://, mysql:// or mongodb+srv://');
    if (PLACEHOLDER.test(t)) {
      if (!password) return { ok: false, needsPassword: true, error: 'Your link still needs your password. Type it in the password box.' };
      t = t.replace(PLACEHOLDER, function () { return enc(password); });
    }
    if (/\s/.test(t)) return fail('There is a space or a new line in the link. Copy it again.');
    if (/^(mysql|mariadb):/i.test(t) && !/^[a-z]+:\/\/(.*@)?[^\/@]+\/[^\/?#]+/i.test(t)) return fail('The link has no database name at the end, for example mysql://user:password@host:3306/mydatabase');
    var warn = /@db\.[a-z0-9]+\.supabase\.co\b/i.test(t) ? 'This is the direct Supabase link. Many hosts cannot reach it. If the bot says it cannot connect, copy the one called Session pooler.' : '';
    return { ok: true, link: t, warn: warn };
  }

  // for hosts that show the details one by one instead of a link
  function buildFromParts(p) {
    var v = function (k) { return String((p && p[k]) || '').trim(); };
    var type = v('type') === 'mysql' ? 'mysql' : 'postgresql';
    var host = v('host').replace(/^[a-z+]+:\/\//i, '').replace(/\/.*$/, ''), port = v('port');
    var m = host.match(/^([^:\[\]]+):(\d+)$/);
    if (m) { host = m[1]; if (!port) port = m[2]; }
    var user = v('user'), database = v('database'), password = String((p && p.password) || '');
    if (!host) return fail('Type the host (the database address).');
    if (/[\s@'"]/.test(host)) return fail('The host has a space or a symbol that does not belong there.');
    if (!user) return fail('Type the database user name.');
    if (!password) return fail('Type the database password.');
    if (!database) return fail('Type the database name.');
    if (port && !/^\d{1,5}$/.test(port)) return fail('The port must be a number.');
    return { ok: true, link: type + '://' + enc(user) + ':' + enc(password) + '@' + host + ':' + (port || (type === 'mysql' ? '3306' : '5432')) + '/' + enc(database), warn: '' };
  }

  // the same link with the password hidden, for showing on screen
  function hide(link) { return String(link).replace(/^([a-z+]+:\/\/[^:\/@]*:)[\s\S]*@/i, '$1••••••@'); }

  function sh(s) { return "'" + String(s).replace(/'/g, "'\\''") + "'"; }

  // where the link goes on each host. layout: 'launcher' (Deploy page) or 'zip' (Install page)
  function placement(host, layout, link) {
    var zip = layout === 'zip';
    if (host === 'termux' || host === 'vps') {
      var save = 'cd ' + (zip ? '~/TurboFex' : '~/turbofex') + " && printf '\\nDATABASE_URL=%s\\n' " + sh(link) + ' >> config.env';
      var again = zip ? 'npm start' : host === 'vps' ? 'pm2 restart turbofex' : 'node index.js';
      return { text: (host === 'vps' && !zip ? '' : 'Stop the bot first if it is running (Ctrl and C). ') + 'This saves the link and starts the bot again.', label: host === 'vps' ? 'Server' : 'Termux', lines: [save, again] };
    }
    if (host === 'docker') {
      if (zip) return { text: 'Add this line to the .env file in your TurboFex folder, then run: docker compose up -d --build', label: '.env', plain: true, lines: ["DATABASE_URL='" + link.replace(/'/g, '%27') + "'"] };
      return { text: 'Open docker-compose.yml, add these two lines under "turbofex:" (keep the spaces), then run: docker compose up -d', label: 'docker-compose.yml', plain: true, lines: ['    environment:', "      DATABASE_URL: '" + link.replace(/\$/g, '$$$$').replace(/'/g, "''") + "'"] };
    }
    if (host === 'panel' || host === 'desktop' || host === 'windows') {
      return { text: (host === 'panel' ? 'Upload config.env to the main folder, next to index.js, and restart. If your panel has a Variables page, you can add DATABASE_URL there instead.' : 'Put config.env in the same folder as index.js, then start the bot again.') + ' Already have a config.env? Add the line to it instead.', file: 'DATABASE_URL=' + link + '\n' };
    }
    return { text: 'On your host, open Variables (or Environment), add this one and save.', label: 'Variables', plain: true, lines: ['DATABASE_URL=' + link] };
  }

  // ---------- the panel ----------
  function panel(doc, layout) {
    var host = 'termux', chosen = 'supabase', parts = false, made = null;
    function el(tag, attrs, kids) {
      var n = doc.createElement(tag);
      Object.keys(attrs || {}).forEach(function (k) { if (k === 'text') n.textContent = attrs[k]; else if (k === 'class') n.className = attrs[k]; else n.setAttribute(k, attrs[k]); });
      [].concat(kids || []).forEach(function (c) { if (c) n.appendChild(typeof c === 'string' ? doc.createTextNode(c) : c); });
      return n;
    }
    function empty(n) { while (n.firstChild) n.removeChild(n.firstChild); }
    function input(label, id, type, hint) {
      var i = el('input', { type: type || 'text', id: id, autocomplete: type === 'password' ? 'new-password' : 'off', spellcheck: 'false', autocapitalize: 'none', autocorrect: 'off', placeholder: hint || '' });
      i.addEventListener('keydown', function (e) { if (e.key === 'Enter') make(); });
      return { input: i, box: el('div', { class: 'db-field' }, [el('label', { for: id, text: label }), i]) };
    }
    var link = input('Your link', 'db-link', 'text', 'postgresql://…'), pass = input('Database password', 'db-pass', 'password');
    var pHost = input('Host', 'db-host'), pPort = input('Port (leave empty if not shown)', 'db-port'), pUser = input('User name', 'db-user'), pPass = input('Password', 'db-ppass', 'password'), pName = input('Database name', 'db-name');
    var type = el('select', { id: 'db-type' }, [el('option', { value: 'postgresql', text: 'PostgreSQL' }), el('option', { value: 'mysql', text: 'MySQL or MariaDB' })]);

    var tabs = el('div', { class: 'db-tabs', role: 'group', 'aria-label': 'Which database' });
    var guide = el('div', {}), form = el('div', {}), out = el('div', { 'aria-live': 'polite' });
    PROVIDERS.forEach(function (p) {
      var b = el('button', { type: 'button', 'data-db': p.id, text: p.name });
      b.addEventListener('click', function () { if (chosen === p.id) return; chosen = p.id; parts = false; made = null; link.input.value = ''; pass.input.value = ''; draw(); });
      tabs.appendChild(b);
    });

    function codeBlock(label, plain, shown, real) {
      var btn = el('button', { type: 'button', class: 'cb', text: 'Copy' });
      btn.addEventListener('click', function () {
        var text = real.join('\n');
        function done(ok) { btn.textContent = ok ? 'Copied' : 'Could not copy'; setTimeout(function () { btn.textContent = 'Copy'; }, 2000); }
        function old() { var ta = el('textarea', { 'aria-hidden': 'true', class: 'db-off' }); ta.value = text; doc.body.appendChild(ta); ta.select(); var ok = false; try { ok = doc.execCommand('copy'); } catch (e) { ok = false; } doc.body.removeChild(ta); done(ok); }
        var nav = typeof navigator !== 'undefined' ? navigator : null;
        if (nav && nav.clipboard && nav.clipboard.writeText) nav.clipboard.writeText(text).then(function () { done(true); }, old); else old();
      });
      return el('div', { class: 'code' }, [el('div', { class: 'bar2' }, [el('span', { text: label }), btn]), el('pre', plain ? { class: 'plain' } : {}, shown.map(function (l) { return el('span', { class: 'ln', text: l + '\n' }); }))]);
    }
    function result() {
      empty(out);
      if (!made) return;
      if (!made.ok) { out.appendChild(el('p', { class: 'db-note bad', role: 'alert', text: made.error })); return; }
      var real = placement(host, layout, made.link), shown = placement(host, layout, hide(made.link));
      out.appendChild(el('p', { class: 'db-note ok', text: 'Ready. Now give it to your bot:' }));
      if (made.warn) out.appendChild(el('p', { class: 'db-note warn', text: made.warn }));
      out.appendChild(el('p', { class: 'db-say', text: real.text }));
      if (real.file) {
        var dl = el('button', { type: 'button', class: 'btn p', text: 'Download config.env' });
        dl.addEventListener('click', function () {
          var url = URL.createObjectURL(new Blob([real.file], { type: 'text/plain;charset=utf-8' })), a = el('a', { href: url, download: 'config.env' });
          doc.body.appendChild(a); a.click(); doc.body.removeChild(a); setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
        });
        out.appendChild(el('div', { class: 'db-btns' }, [dl]));
      } else out.appendChild(codeBlock(real.label, real.plain, shown.lines, real.lines));
      out.appendChild(el('p', { class: 'db-say', text: 'When it works, the bot sends you a message saying the database is connected. Send .database any time to check.' }));
    }
    function make() {
      if (parts) made = buildFromParts({ type: type.value, host: pHost.input.value, port: pPort.input.value, user: pUser.input.value, password: pPass.input.value, database: pName.input.value });
      else {
        made = checkLink(link.input.value, pass.input.value);
        if (made.needsPassword) pass.box.hidden = false;
      }
      result();
    }
    function draw() {
      var p = PROVIDERS.filter(function (x) { return x.id === chosen; })[0];
      [].forEach.call(tabs.childNodes, function (b) { b.setAttribute('aria-pressed', b.getAttribute('data-db') === chosen ? 'true' : 'false'); });
      empty(guide); empty(form);
      guide.appendChild(el('ol', { class: 'db-steps' }, p.steps.map(function (s) { return el('li', { text: s }); })));
      if (p.site) guide.appendChild(el('p', { class: 'db-say' }, [el('a', { href: p.site, target: '_blank', rel: 'noopener noreferrer', text: 'Open ' + p.name })]));
      if (chosen === 'host') {
        var sw = el('button', { type: 'button', class: 'db-switch', text: parts ? 'I have a link' : 'I have separate details' });
        sw.addEventListener('click', function () { parts = !parts; made = null; draw(); });
        form.appendChild(sw);
      }
      if (parts) [el('div', { class: 'db-field' }, [el('label', { for: 'db-type', text: 'Kind of database' }), type]), pHost.box, pPort.box, pUser.box, pPass.box, pName.box].forEach(function (n) { form.appendChild(n); });
      else {
        link.box.firstChild.textContent = p.ask;
        form.appendChild(link.box);
        pass.box.hidden = !PLACEHOLDER.test(link.input.value);
        form.appendChild(pass.box);
      }
      var go = el('button', { type: 'button', class: 'btn p', text: 'Make my setup' });
      go.addEventListener('click', make);
      form.appendChild(el('div', { class: 'db-btns' }, [go]));
      result();
    }
    link.input.addEventListener('input', function () { pass.box.hidden = !PLACEHOLDER.test(link.input.value); });

    var node = el('details', { class: 'panel mt db-box', id: 'database' }, [
      el('summary', {}, [el('span', {}, [el('b', { text: 'Keep your bot safe (add a database)' }), el('small', { text: 'Optional. You can skip this.' })]), el('i', { 'aria-hidden': 'true', text: '+' })]),
      el('div', { class: 'db-body' }, [
        el('p', { class: 'db-say', text: 'Some hosts delete the bot\'s files when it restarts or updates. With a database, your settings and WhatsApp login come back by themselves.' }),
        el('p', { class: 'db-label', text: 'Which database?' }), tabs, guide, form, out,
        el('p', { class: 'db-say', text: 'Your link holds your password. It stays on this page: it is not sent to this site and not saved. Use one database for one bot, and never send the link in a chat.' })
      ])
    ]);
    draw();
    return {
      node: node,
      setHost: function (id) { if (id && id !== host) { host = id; result(); } },
      clear: function () { [link, pass, pHost, pPort, pUser, pPass, pName].forEach(function (f) { f.input.value = ''; }); made = null; result(); }
    };
  }

  // the Install page marks a place with data-dbguide; the Deploy page asks for the panel itself (deploy.js)
  function mount(doc) {
    var spot = doc.querySelector && doc.querySelector('[data-dbguide]');
    if (!spot) return null;
    var p = panel(doc, 'zip');
    spot.appendChild(p.node);
    [].forEach.call(doc.querySelectorAll('[data-key]'), function (tab) {
      tab.addEventListener('click', function () { p.setHost(tab.getAttribute('data-key')); });
      if (tab.getAttribute('aria-selected') === 'true' || (typeof location !== 'undefined' && location.hash === '#' + tab.getAttribute('data-key'))) p.setHost(tab.getAttribute('data-key'));
    });
    if (typeof location !== 'undefined' && location.hash === '#database') { p.node.open = true; p.node.scrollIntoView(); }
    if (typeof window !== 'undefined' && window.addEventListener) window.addEventListener('pagehide', p.clear);
    return p;
  }

  return { PROVIDERS: PROVIDERS, checkLink: checkLink, buildFromParts: buildFromParts, placement: placement, hide: hide, panel: panel, mount: mount };
});
