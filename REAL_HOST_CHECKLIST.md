# Real-host checklist (what the automatic tests cannot do)

Use a spare WhatsApp number. Tick each line when you have seen it with your own eyes.

Site
- [ ] Menu -> Deploy opens the Deploy page; it looks right on your phone in dark AND light mode.
- [ ] Pair a spare number, press Deploy: the session ID is already in, hidden on screen, with a countdown.
- [ ] Admin -> Server tab shows no "migration needed" notice, and the Deploy row counts your clicks.

For each host you want to offer (do at least one of each kind)
- [ ] Hosting panel: download index.js, upload, start. The log shows "Your login is collected", then (a few minutes later) the bot is online and `.ping` answers. Admin counts "bots online".
- [ ] Termux: both commands. Same log lines.
- [ ] VPS: both commands; `pm2 status` shows turbofex online; reboot the server and it comes back without a new ID.
- [ ] Docker: unzip turbofex-docker.zip, `docker compose up -d --build`, `docker compose logs -f`. Then `docker compose down` and `up -d` again: it must NOT ask for a new ID (the login lives in ./session).
- [ ] Render / Koyeb: repo + bot files + service + variables + SESSION_ID last. Check the service does not go to sleep, and a redeploy keeps the login.
- [ ] A slow host: start the "install first" file, wait for it to finish, then "Already installed? Add the ID only."

Safety
- [ ] Use an ID twice: the second try says it is expired, and nothing breaks.
- [ ] Let an ID run out on the page: it is wiped and the page says so.
- [ ] Change one byte of a bot ZIP on a test copy: the launcher must refuse to install it.
