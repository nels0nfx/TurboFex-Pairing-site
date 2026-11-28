#!/usr/bin/env node
'use strict';
// Fetches the latest TurboFex release from GitHub and updates downloads/ (the hosting ZIP and the launcher) when there is a newer one.
//   node tools/fetch-latest-release.js                (run it by hand when you publish a new bot release)
// Environment:  BOT_REPO       owner/name of the bot repository      (default nels0nfx/TurboFex)
//               BOT_REPO_TOKEN a GitHub token that can read the bot repo's releases (needed only if that repo is private)
//               GITHUB_API     API address (default https://api.github.com; the tests point it at a fake)
// Exit codes: 0 = up to date or updated (prints which), 1 = failed (nothing is changed).
const fs = require('fs');
const path = require('path');
const { apply } = require('./prepare-hosting-zip');

async function run(env = process.env, dir = path.join(__dirname, '..', 'downloads'), fetchFn = globalThis.fetch) {
  const repo = env.BOT_REPO || 'nels0nfx/TurboFex', api = String(env.GITHUB_API || 'https://api.github.com').replace(/\/+$/, '');
  const headers = { Accept: 'application/vnd.github+json', 'User-Agent': 'turbofex-pair-site' };
  if (env.BOT_REPO_TOKEN) headers.Authorization = 'Bearer ' + env.BOT_REPO_TOKEN;
  const rel = await fetchFn(`${api}/repos/${repo}/releases/latest`, { headers, signal: AbortSignal.timeout(30000) });
  if (!rel.ok) throw new Error(`GitHub answered ${rel.status} for the latest release of ${repo}${rel.status === 404 ? ' (is the repository private? set BOT_REPO_TOKEN)' : ''}.`);
  const j = await rel.json();
  const asset = (j.assets || []).find((a) => /^TurboFex-hosting.*\.zip$/i.test(a.name));
  if (!asset) throw new Error('The latest release has no TurboFex-hosting….zip file.');
  // the API address of the asset works for private repositories too; a public one can use the browser address
  const url = env.BOT_REPO_TOKEN && asset.url ? asset.url : asset.browser_download_url;
  const dl = await fetchFn(url, { headers: { ...headers, Accept: 'application/octet-stream' }, redirect: 'follow', signal: AbortSignal.timeout(120000) });
  if (!dl.ok) throw new Error(`Could not download ${asset.name} (${dl.status}).`);
  const buf = Buffer.from(await dl.arrayBuffer());
  const r = apply(buf, dir);   // checks everything (required files, imports, no private files or secrets) before writing anything
  return { tag: j.tag_name, ...r };
}
module.exports = { run };

if (require.main === module) {
  run().then((r) => { console.log(r.changed ? `Updated to TurboFex v${r.version} (release ${r.tag}).` : `Already up to date (v${r.version}).`); }).catch((err) => { console.error(err.message); process.exit(1); });
}
