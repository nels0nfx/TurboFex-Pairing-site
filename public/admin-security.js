/* Security Centre screens. They only show what the server sends; every rule and permission is enforced in security.js. */
(function () {
  'use strict';
  var TABS = [['overview', 'Overview'], ['live', 'Live'], ['incidents', 'Cases'], ['access', 'Access'], ['protect', 'Defence']];
  var S = { sub: 'overview', range: '86400000', from: '', to: '', sev: '', cat: '', ip: '', ep: '', day: '', status: 'active', page: 1, bq: '', bstate: 'active', bpage: 1, open: '' };
  var CATS = [['', 'All kinds'], ['auth', 'Sign-in'], ['app', 'Attack requests'], ['api', 'API abuse'], ['pairing', 'Pairing'], ['traffic', 'Traffic'], ['scan', 'Scanning'], ['access', 'Refused (blocked or lockdown)']];
  var DUR = { 15: '15 minutes', 60: '1 hour', 360: '6 hours', 1440: '24 hours', 10080: '7 days', 0: 'Permanent' };
  var LABEL = {
    autoBlock: 'Block attackers automatically', loginDelay: 'Slow down repeated wrong sign-ins', notify: 'Send phone alerts', intel: 'Outside reputation check',
    autoBlockMinutes: 'Automatic block length (minutes: 15, 60, 360, 1440 or 10080)', probeBlockAfter: 'Attack requests before a block (10 min)', loginBlockAfter: 'Wrong admin sign-ins before a block (15 min)',
    sessionBlockAfter: 'Wrong session IDs before a block (15 min)', rateBlockAfter: 'Refused-for-speed requests before a block (10 min)', loginLockPerAddress: 'Admin sign-in lock: wrong tries per address', loginLockPerUser: 'Admin sign-in lock: wrong tries per username',
    globalPerMin: 'Most requests per minute from one address', sessionPerMin: 'Session ID requests per minute', adminPostPerMin: 'Admin actions per minute', spikeFactor: 'Traffic warning: times above usual', spikeFloor: 'Traffic warning: at least this many a minute', retentionDays: 'Keep security records (days)',
  };
  var GROUPS = [['Sign-in protection', ['loginDelay', 'loginBlockAfter', 'loginLockPerAddress', 'loginLockPerUser']], ['API and pairing limits', ['globalPerMin', 'sessionPerMin', 'adminPostPerMin']], ['Automatic defence', ['autoBlock', 'sensitivity', 'autoBlockMinutes', 'probeBlockAfter', 'sessionBlockAfter', 'rateBlockAfter', 'spikeFactor', 'spikeFloor']], ['Alerts and records', ['notify', 'intel', 'retentionDays']]];
  var liveTimer = 0;

  window.TFSecurity = function (k) {
    var h = k.h;
    clearInterval(liveTimer);
    function get(route, q) { var s = []; Object.keys(q || {}).forEach(function (n) { if (q[n] !== '' && q[n] != null) s.push(n + '=' + encodeURIComponent(q[n])); }); return k.api('GET', 'soc/' + route + (s.length ? '?' + s.join('&') : '')); }
    function post(btn, route, body, ok, after) { k.act(btn, function () { return k.api('POST', 'soc/' + route, body); }, ok, after || function () { k.reload(); }); }
    function sev(x) { return h('span', { class: 'sx-sev ' + x, text: x }); }
    function btn(text, fn, cls) { return h('button', { type: 'button', class: 'btn sm ' + (cls || ''), onclick: function (e) { fn(e.currentTarget); } }, text); }
    function select(label, value, opts, pick) {
      var s = h('select', { 'aria-label': label }); opts.forEach(function (o) { s.appendChild(h('option', { value: o[0], text: o[1] })); }); s.value = value;
      if (pick) s.addEventListener('change', function () { pick(s.value); });
      return h('div', { class: 'fld' }, h('label', { text: label }), s);
    }
    function input(label, value, type, extra) { var i = h('input', Object.assign({ type: type || 'text', 'aria-label': label, autocomplete: 'off', maxlength: '120' }, extra || {})); i.value = value == null ? '' : value; var w = h('div', { class: 'fld' }, h('label', { text: label }), i); w.input = i; return w; }
    function item(top, title, lines, actions) { return h('article', { class: 'sx-item' }, h('div', { class: 'sx-top' }, top), title ? h('b', { text: title }) : null, lines.filter(Boolean).map(function (l) { return h('p', { text: l }); }), actions && actions.length ? h('div', { class: 'sx-act' }, actions) : null); }
    function pager(j, set) { if (j.pages < 2) return null; return h('div', { class: 'sx-pager' }, btn('Newer', function () { set(Math.max(1, j.page - 1)); }), h('span', { text: 'Page ' + j.page + ' of ' + j.pages + ' (' + j.total + ')' }), btn('Older', function () { set(Math.min(j.pages, j.page + 1)); })); }
    function frame(title, sub) {
      var n = h('div', { class: 'sx' }); n.appendChild(k.head('Security Centre', sub, null));
      var bar = k.tabs(TABS, S.sub, function (v) { S.sub = v; S.open = ''; S.page = 1; k.reload(true); }); bar.classList.add('sx-tabs'); n.appendChild(bar);
      if (title) n.appendChild(h('h3', { class: 'sx-h', text: title }));
      return n;
    }
    function bars(series) {
      var max = Math.max.apply(null, series.map(function (s) { return s.n; }).concat([1])), W = 320, w = W / series.length;
      var el = k.svg('svg', { viewBox: '0 0 ' + W + ' 80', class: 'sx-chart', role: 'img', 'aria-label': 'Events over time, highest ' + max });
      series.forEach(function (s, i) { var hh = s.n ? Math.max(3, s.n / max * 76) : 1; el.appendChild(k.svg('rect', { x: i * w + 1, y: 80 - hh, width: Math.max(1, w - 2), height: hh, rx: 2 })); });
      return el;
    }

    function overview() {
      var to = Date.now(), from = to - Number(S.range);
      if (S.range === 'custom') { from = S.from ? new Date(S.from + 'T00:00').getTime() : to - 86400000; to = S.to ? new Date(S.to + 'T23:59:59').getTime() : to; }
      return get('overview', { from: from, to: to }).then(function (o) {
        var n = frame(null, 'Real records from this server');
        if (o.now.lockdown) n.appendChild(h('div', { class: 'sx-lock', text: 'Emergency lockdown is ON. ' + o.now.lockdown.reason }));
        n.appendChild(select('Time', S.range, [['3600000', 'Last hour'], ['86400000', 'Last 24 hours'], ['604800000', 'Last 7 days'], ['2592000000', 'Last 30 days'], ['custom', 'Choose dates']], function (v) { S.range = v; k.reload(); }));
        if (S.range === 'custom') { var a = input('From', S.from, 'date'), b = input('To', S.to, 'date'); n.appendChild(h('div', { class: 'sx-row' }, a, b, btn('Show', function () { S.from = a.input.value; S.to = b.input.value; k.reload(); }))); }
        if (o.recordingSince > o.from) n.appendChild(h('p', { class: 'note', text: 'Records start ' + k.when(o.recordingSince) + '. Nothing is known about the time before that.' }));
        var t = o.totals, st = k.stat;
        n.appendChild(h('div', { class: 'grid' }, st('Threats detected', String(t.threats), null, t.threats ? 'bad' : 'good'), st('Active incidents', String(o.now.activeIncidents), 'right now'), st('High and critical', String(o.now.seriousIncidents), 'incidents', o.now.seriousIncidents ? 'bad' : ''), st('Blocked addresses', String(o.now.blocked), 'right now'), st('Requests refused', String(t.rejected)), st('Failed sign-ins', String(t.auth)), st('Pairing abuse', String(t.pairing)), st('API abuse', String(t.api))));
        n.appendChild(k.panel('Trend', null, t.threats || o.series.some(function (s) { return s.n; }) ? bars(o.series) : h('p', { class: 'empty', text: 'No security events in this period.' })));
        if (o.categories.length) n.appendChild(k.panel('What happened', null, o.categories.map(function (c) { return h('div', { class: 'sx-line' }, h('span', { text: c.why }), h('b', { text: String(c.count) })); })));
        n.appendChild(k.panel('Protection status', null, o.protection.map(function (p) { return h('div', { class: 'sx-line' }, h('span', null, h('i', { class: 'sx-dot ' + (p.ok ? 'ok' : 'off') }), p.name), h('small', { text: p.note })); })));
        return get('events', { limit: 5 }).then(function (j) { n.appendChild(k.panel('Latest events', null, j.items.length ? j.items.map(eventItem) : h('p', { class: 'empty', text: 'No events yet.' }))); return n; });
      });
    }

    function eventItem(e) {
      return item([sev(e.severity), h('span', { text: k.when(e.t) })], e.reason, [(e.ip || 'no address') + '  ' + (e.method || '') + ' ' + (e.endpoint || ''), 'Response: ' + e.response + (e.status ? '  ·  Incident: ' + e.status.replace('_', ' ') : '')], e.incident ? [btn('Investigate', function () { S.sub = 'incidents'; S.open = e.incident; k.reload(true); })] : []);
    }
    function filters(apply, withStatus) {
      var a = select('Severity', S.sev, [['', 'Any'], ['critical', 'Critical'], ['high', 'High'], ['medium', 'Medium'], ['low', 'Low']]), b = select('Kind', S.cat, CATS), c = input('IP address', S.ip), d = input('Page or endpoint', S.ep), e = input('Date', S.day, 'date');
      var s = withStatus ? select('Status', S.status, [['active', 'Active'], ['', 'All'], ['open', 'Open'], ['investigating', 'Investigating'], ['resolved', 'Resolved'], ['false_positive', 'False positive']]) : null;
      var det = h('details', { class: 'sx-filters' }, h('summary', { text: 'Filters' }), s, a, b, c, d, e, btn('Apply', function () {
        S.sev = a.querySelector('select').value; S.cat = b.querySelector('select').value; S.ip = c.input.value.trim(); S.ep = d.input.value.trim(); S.day = e.input.value; if (s) S.status = s.querySelector('select').value; S.page = 1; apply();
      }, 'solid'));
      return det;
    }
    function query() { var from = S.day ? new Date(S.day + 'T00:00').getTime() : ''; return { severity: S.sev, category: S.cat, ip: S.ip, endpoint: S.ep, from: from, to: from ? from + 86399999 : '', page: S.page }; }

    function live() {
      var n = frame(null, 'New events appear here by themselves'), state = h('p', { class: 'sx-state', role: 'status' }), list = h('div'), last = 0, busy = false;
      n.appendChild(filters(function () { k.reload(); })); n.appendChild(state); n.appendChild(list);
      function tick() {
        if (busy || document.hidden) return; busy = true;
        var q = query(); delete q.page;
        get('events', q).then(function (j) {
          if (j.latest !== last || !list.firstChild) { last = j.latest; k.clear(list); if (j.items.length) j.items.forEach(function (e) { list.appendChild(eventItem(e)); }); else list.appendChild(h('p', { class: 'empty', text: 'No matching events.' })); }
          state.className = 'sx-state ok'; state.textContent = 'Live. Checked ' + new Date(j.serverTime).toLocaleTimeString();
        }, function () { state.className = 'sx-state off'; state.textContent = 'Connection lost. This list may be out of date. Trying again…'; }).then(function () { busy = false; });
      }
      tick(); liveTimer = setInterval(function () { if (!n.isConnected) return clearInterval(liveTimer); tick(); }, 5000);
      return Promise.resolve(n);
    }

    function incidents() {
      if (S.open) return incident();
      var q = query(); q.status = S.status;
      return get('incidents', q).then(function (j) {
        var n = frame(null, 'Repeated events from one source are grouped');
        n.appendChild(filters(function () { k.reload(); }, true));
        if (!j.items.length) n.appendChild(h('p', { class: 'empty', text: 'No matching incidents.' }));
        j.items.forEach(function (i) { n.appendChild(item([sev(i.severity), h('span', { text: i.status.replace('_', ' ') }), h('span', { text: k.ago(i.last) })], i.category.replace(/[._]/g, ' '), [(i.ip || 'no single address') + '  ·  ' + i.count + ' events', i.endpoints.slice(0, 2).join(', ')], [btn('Investigate', function () { S.open = i.id; k.reload(true); })])); });
        var p = pager(j, function (x) { S.page = x; k.reload(); }); if (p) n.appendChild(p);
        return n;
      });
    }

    function incident() {
      return get('incident', { id: S.open }).then(function (j) {
        var i = j.incident, n = frame(null, 'Investigation');
        n.appendChild(btn('Back to cases', function () { S.open = ''; k.reload(true); }));
        var r = j.reputation;
        n.appendChild(k.panel('Summary', null, h('div', { class: 'sx-top' }, sev(i.severity), h('span', { text: i.status.replace('_', ' ') })), h('p', { text: j.why }),
          kv([['Source address', i.ip || 'Many addresses'], ['First seen', k.when(i.first)], ['Last seen', k.when(i.last)], ['Events', String(i.count)], ['Targets', i.endpoints.join(', ') || 'none'], ['Browser or tool', i.agent || 'not sent'], ['Rules triggered', i.rules.join(', ')], ['What the site did', i.responses.join(', ')], ['Blocked now', j.blocked ? 'Yes' : 'No'], ['On trusted list', j.trusted ? 'Yes' : 'No']])));
        n.appendChild(k.panel('Location and provider', null, r.available ? kv([['Source', r.source], ['Country (approx.)', r.country || 'unknown'], ['Internet provider', r.isp || 'unknown'], ['Type', r.usage || 'unknown'], ['Abuse score', r.score + ' of 100 (' + r.reports + ' reports)'], ['Tor', r.tor ? 'Yes' : 'No']]) : h('p', { class: 'muted', text: r.reason }), h('p', { class: 'muted', text: 'An IP address does not identify a person. Many people can share one.' })));
        if (k.can('security.investigate')) {
          var note = input('Investigation note', '', 'text', { maxlength: '500' }), se = select('Severity', i.severity, [['low', 'Low'], ['medium', 'Medium'], ['high', 'High'], ['critical', 'Critical']]);
          var set = function (b, status) { var body = { id: i.id, note: note.input.value }; if (status) body.status = status; var v = se.querySelector('select').value; if (v !== i.severity) body.severity = v; post(b, 'incident', body, 'Saved'); };
          n.appendChild(k.panel('Your decision', null, note, se, h('div', { class: 'sx-act' }, btn('Save note', function (b) { set(b); }), btn('Investigating', function (b) { set(b, 'investigating'); }), btn('Resolved', function (b) { set(b, 'resolved'); }), btn('False positive', function (b) { set(b, 'false_positive'); }))));
        }
        if (k.can('security.block') && i.ip) {
          var d = select('Block for', '60', Object.keys(DUR).sort(function (a, b) { return (Number(a) || 1e9) - (Number(b) || 1e9); }).map(function (x) { return [x, DUR[x]]; })), why = input('Reason', j.why);
          n.appendChild(k.panel('Block the source', null, d, why, h('div', { class: 'sx-act' }, btn('Block', function (b) {
            var m = Number(d.querySelector('select').value), go = function () { post(b, 'block', { incident: i.id, minutes: m, reason: why.input.value, confirm: true }, 'Blocked'); };
            if (m === 0) k.confirm('Block this address permanently?', go); else go();
          }, 'danger'), j.blocked ? btn('Unblock', function (b) { post(b, 'unblock', { incident: i.id }, 'Unblocked'); }) : null)));
        }
        if (i.notes.length) n.appendChild(k.panel('Notes', null, i.notes.map(function (x) { return item([h('span', { text: x.by }), h('span', { text: k.when(x.t) })], null, [x.text]); })));
        n.appendChild(k.panel('Timeline', 'latest ' + i.timeline.length, i.timeline.map(function (x) { return item([h('span', { text: k.when(x.t) }), h('span', { text: x.response })], null, [x.endpoint, x.reason]); })));
        if (j.blocks.length) n.appendChild(k.panel('Blocks on this address', null, j.blocks.map(blockItem)));
        if (j.related.length) n.appendChild(k.panel('Other incidents from this source', null, j.related.map(function (x) { return item([sev(x.severity), h('span', { text: x.status.replace('_', ' ') }), h('span', { text: k.ago(x.last) })], x.category.replace(/[._]/g, ' '), [x.count + ' events'], [btn('Open', function () { S.open = x.id; k.reload(true); })]); })));
        return n;
      }, function (e) { if (e.status === 404) { S.open = ''; return incidents(); } throw e; });
    }
    function kv(rows) { return h('div', { class: 'kv' }, rows.map(function (r) { return h('div', null, h('span', { text: r[0] }), h('b', { text: r[1] })); })); }
    function blockItem(b) {
      return item([h('span', { class: 'sx-sev ' + (b.status === 'active' ? 'critical' : 'low'), text: b.status }), h('span', { text: b.auto ? 'automatic' : 'by ' + b.by })], b.cidr, [b.reason, 'Added ' + k.when(b.at) + '  ·  ' + (b.removedAt ? 'removed ' + k.when(b.removedAt) + ' by ' + b.removedBy : b.until ? 'ends ' + k.when(b.until) : 'permanent')],
        b.status === 'active' && k.can('security.block') ? [btn('Unblock', function (x) { k.confirm('Unblock ' + b.cidr + '?', function () { post(x, 'unblock', { id: b.id }, 'Unblocked'); }); })] : []);
    }

    function access() {
      return get('access', { q: S.bq, state: S.bstate, page: S.bpage }).then(function (j) {
        var n = frame(null, 'Blocks are enforced on the server, on every page');
        if (k.can('security.block')) {
          var ip = input('IP address or range', '', 'text', { placeholder: '203.0.113.7 or 203.0.113.0/24' }), d = select('For', '60', j.durations.map(function (x) { return [String(x), DUR[x]]; })), why = input('Reason', '');
          n.appendChild(k.panel('Block an address', null, ip, d, why, h('div', { class: 'sx-act' }, btn('Block', function (b) {
            var m = Number(d.querySelector('select').value), body = { cidr: ip.input.value, minutes: m, reason: why.input.value, confirm: true };
            if (m === 0) k.confirm('Block ' + body.cidr + ' permanently?', function () { post(b, 'block', body, 'Blocked'); }); else post(b, 'block', body, 'Blocked');
          }, 'danger'))));
        }
        var find = input('Search', S.bq), st = select('Show', S.bstate, [['active', 'Active'], ['expired', 'Expired'], ['removed', 'Removed'], ['', 'All history']]);
        n.appendChild(k.panel('Blocked addresses', j.active + ' active', h('div', { class: 'sx-row' }, find, st, btn('Search', function () { S.bq = find.input.value; S.bstate = st.querySelector('select').value; S.bpage = 1; k.reload(); })), j.items.length ? j.items.map(blockItem) : h('p', { class: 'empty', text: 'Nothing here.' }), pager(j, function (x) { S.bpage = x; k.reload(); })));
        var trust = [h('p', { class: 'muted', text: 'Trusted addresses are never blocked, even by a range.' + (j.yourIp ? ' Your address now: ' + j.yourIp : '') })];
        if (k.can('security.trusted')) { var t = input('Address or range', ''), l = input('Name (for you)', ''); trust.push(t, l, h('div', { class: 'sx-act' }, btn('Trust it', function (b) { post(b, 'trust', { cidr: t.input.value, label: l.input.value }, 'Added'); }))); }
        j.allow.forEach(function (a) { trust.push(item([h('span', { text: 'by ' + a.by })], a.cidr, [a.label], k.can('security.trusted') ? [btn('Remove', function (b) { k.confirm('Stop trusting ' + a.cidr + '?', function () { post(b, 'trust', { remove: a.cidr }, 'Removed'); }); })] : [])); });
        n.appendChild(k.panel('Trusted list', null, trust));
        return n;
      });
    }

    function protect() {
      return get('config').then(function (j) {
        var n = frame(null, 'How the site defends itself'), on = j.lockdown.on;
        if (k.can('security.lockdown')) n.appendChild(k.panel('Emergency lockdown', on ? 'ON' : 'off', h('p', { text: on ? 'On since ' + k.when(j.lockdown.at) + ' by ' + j.lockdown.by + ': ' + j.lockdown.reason : 'Stops new pairing, sign-ins and uploads by visitors. You, running bots, webhooks and IDs already made keep working. Nothing is deleted.' }),
          btn(on ? 'Turn lockdown off' : 'Lock down the site', function (b) {
            k.dlg({ title: on ? 'Turn lockdown off' : 'Emergency lockdown', text: on ? 'Visitors can use the site again.' : 'Type LOCKDOWN to confirm.', ok: on ? 'Turn off' : 'Lock down', danger: !on, fields: on ? [] : [{ name: 'reason', label: 'Why' }, { name: 'confirm', label: 'Type LOCKDOWN' }] }, function (v) { post(b, 'lockdown', { on: !on, reason: v.reason || 'ended', confirm: v.confirm }, on ? 'Lockdown off' : 'Lockdown on'); });
          }, on ? '' : 'danger')));
        var fields = {};
        GROUPS.forEach(function (g) {
          var els = g[1].map(function (key) {
            var el;
            if (key === 'sensitivity') { el = select('Detection sensitivity', j.config[key], [['relaxed', 'Relaxed (fewer blocks)'], ['normal', 'Normal'], ['strict', 'Strict (more blocks)']]); fields[key] = function () { return el.querySelector('select').value; }; }
            else if (typeof j.defaults[key] === 'boolean') { el = select(LABEL[key], String(j.config[key]), [['true', 'On'], ['false', 'Off']]); fields[key] = function () { return el.querySelector('select').value === 'true'; }; }
            else { el = input(LABEL[key], j.config[key], 'number'); var inp = el.input; fields[key] = function () { return Number(inp.value); }; }
            if (!j.canEdit) el.querySelector('input,select').disabled = true;
            return el;
          });
          n.appendChild(k.panel(g[0], null, els));
        });
        if (j.canEdit) n.appendChild(h('div', { class: 'sx-act' }, btn('Save settings', function (b) { var set = {}; Object.keys(fields).forEach(function (key) { var v = fields[key](); if (v !== j.config[key]) set[key] = v; }); post(b, 'config', { set: set }, 'Saved'); }, 'solid'), btn('Restore defaults', function (b) { k.confirm('Put every security setting back to its default?', function () { post(b, 'config', { restore: true }, 'Restored'); }); })));
        n.appendChild(k.panel('Server-only settings', null, h('p', { class: 'muted', text: 'For safety these can only be changed on the server, not from this page.' }), kv([['Behind a proxy (TRUST_PROXY)', j.proxy.trustProxy ? 'Yes' : 'No'], ['Extra trusted proxies', j.proxy.extra || 'none']])));
        if (j.sessions) n.appendChild(k.panel('Admin sessions', String(j.sessions.length), j.sessions.map(function (s) { return item([h('span', { text: s.role }), h('span', { text: s.current ? 'this device' : k.ago(s.last) })], s.user, ['Signed in ' + k.when(s.created)]); }), btn('Sign out all other devices', function (b) { k.confirm('Sign out every other admin session and forget all trusted devices?', function () { post(b, 'sessions', {}, 'Done'); }); }, 'danger')));
        if (k.can('audit.view')) n.appendChild(btn('Open the audit log', function () { k.go('audit'); }));
        return n;
      });
    }

    return { overview: overview, live: live, incidents: incidents, access: access, protect: protect }[S.sub]();
  };
})();
