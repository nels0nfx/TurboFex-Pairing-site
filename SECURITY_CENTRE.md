# Security Centre (v4.13.0)

Admin -> Security Centre. Tabs: Overview, Live, Cases, Access, Defence. The audit log is the existing Safety -> Audit log page.

## What was built
- New: security.js, public/admin-security.js, public/admin-security.css, test/soc.test.js, this file.
- Extended: server.js (gate in front of all routes), admin.js (permissions, API under /admin/api/soc/, lock safeguard, alerts badge), ratelimit.js (reports Redis trouble), public/admin.js and admin.html (menu entry).
- Reused: admin sign-in with 2FA, CSRF token, hash-chained audit log, rate limiter, Supabase copy, alerts badge.
- Database: no new tables and no migration. Uses the existing tfx_kv table (keys sc:state, sc:incidents).

## What the server enforces
- Blocked addresses and ranges (IPv4, IPv6): 15 min to permanent; they expire by themselves.
- Refuses attack text in the address line (database, script, path tricks), scanner paths, odd methods, requests over 2.5 MB.
- Limit per address per minute, growing delay on wrong admin sign-ins, short automatic blocks for repeat attackers.
- Lockdown: stops new public actions; admin, pages, running bots, webhooks and already-made session IDs keep working.
- Never auto-blocks: trusted list, private/proxy addresses, addresses an admin used in the last 30 days.

## Who can do what
viewer: look (addresses hidden). moderator: also investigate and block. owner: also settings, trusted list, lockdown, sign out other admins.

## Deploy
- Nothing new to install. Keep TRUST_PROXY=1 when the site is behind Caddy or another proxy, otherwise the Defence status warns you and automatic blocking pauses.
- Keep SITE_SECRET as it is.
- Optional: SECURITY_TELEGRAM_TOKEN + SECURITY_TELEGRAM_CHAT_ID, ABUSEIPDB_KEY, REDIS_URL.
- Locked out? Set SECURITY_ENFORCE=off on the server and restart.
- Rollback: `git revert HEAD && git push`. Old versions ignore data/security/.

## Limits (not covered)
- A large flood (DDoS) has to be stopped in front of the server (for example Cloudflare). The app cannot absorb it.
- Block list and settings live on one server; several copies would not share them.
- Request bodies are not scanned (plugin code legitimately contains scripts and database words).
- No special detection of proxies/VPNs or scraping beyond request limits. Plugin upload checks stay in the existing plugin checker and do not create cases.
- Expired, used and wrong session IDs cannot be told apart, so they are one category.
- Dashboard user sign-ins are detected but their sessions have no new revoke control.
- Audit log: editing a middle line is detected; cutting lines off the end, or rewriting the whole file with server access, is not.
- Phone networks share addresses, so a block can affect innocent people on the same one. Automatic blocks are short for that reason.
- Privacy page: it says addresses are not written to a permanent record. Suspicious requests now keep the full address for 14 days (changeable). Update that sentence.

## Not tested
Real Telegram, AbuseIPDB, Supabase and Redis servers (tested with stand-ins), the live server behind Caddy, real iPhone, real WhatsApp linking.
