# Bot patch: "I am online" report (for the TurboFex bot repository, not the pairing site)

This lets a bot tell the pairing site that it really is online, so the Deploy page can show "Your bot reported it is online as +234•••89" instead of asking the person to take their own word for it. Without it everything still works; the page just cannot show that line.

What it does, in plain words:
- When the bot collects its login from the pairing site, the site also hands it a one-time token (in a header, never in the saved login). The bot keeps it in `data/online-token.txt`. The one-file launcher does the same when it collects the login.
- When WhatsApp connects, the bot sends the site `{ token, number }` once. The site counts it only if the token is the one it issued for that collection AND the number is the one that was paired. It is the bot's own report (the site cannot see WhatsApp), and the page says so. A site that is asleep just means the token is kept and tried again on the next connection.

How to apply (in the bot repo, then release as usual):
```
cd TurboFex            # the bot repo
patch -p1 < online-ping.patch
```
It adds `core/onlineping.js` (copy also in this folder) and changes two places: `core/sessionid.js` (keep the token when the login is downloaded) and `whatsapp/connection.js` (one try/catch call after the "is online as" banner). The patch was checked to apply cleanly to the v1.8.4 files. For a newer version, if `patch` complains, make the same two small edits by hand from the patch text; they are three lines each.
