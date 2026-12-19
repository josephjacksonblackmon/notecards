# Notecards

A study app for notecards, organized as **Folder → Set → Card**. (Older versions had a Class level above folders; `flattenFolders()` in `js/db.js` moves those folders to the top once per device, prefixing the class name where two folders share a name.)
It is a plain HTML/CSS/JavaScript web app (no build step, no dependencies) that
runs in any modern browser, including Safari on iPhone and iPad, and can be
installed to the Home Screen as a PWA.

## Live app
<https://josephjacksonblackmon.github.io/notecards/> (hosted on GitHub Pages from `main`).

Install on iPhone/iPad: open the link in Safari → Share → **Add to Home Screen**.
It then opens full-screen like an app and works offline.

To publish changes: bump `VERSION` in `sw.js`, commit, and `git push`. Pages
redeploys in a minute or two; installed copies pick it up on next launch.

## Run it locally

```bash
cd ~/code/notecards
python3 -m http.server 8080 --bind 0.0.0.0
```

Open <http://localhost:8080>.

### On an iPhone/iPad on the same Wi-Fi
Find your Mac's address (`ipconfig getifaddr en0`) and open `http://<that-ip>:8080`
in Safari. Everything works over plain http on your LAN except offline caching and
"Add to Home Screen" as a full app, which need https. Use the live link above for those.

## Cloud sync (optional)
Tap **Sign in to sync** to create an account or sign in (Supabase, email + password).
Each device keeps a full local copy and works offline; changes sync on open, a moment
after each edit, and every minute while the app is open. Newest edit wins.
**Forgot password? Change email?** on the sign-in sheet emails a link that opens a
"Set a new password" screen; once signed in, the sync menu has **Change email or password**.

- Backend: Supabase project set in `js/config.js` (the publishable key is meant to be public;
  row-level security limits each user to their own rows).
- Database setup: run `supabase/schema.sql` once in the Supabase SQL Editor
  (confirm the "destructive operations" prompt; it only drops this script's own policy/trigger).
- Auth → URL Configuration → Site URL should be the live app URL, so email links open it.
- Sync code: `js/sync.js` (REST calls, no SDK); `js/db.js` tracks changes and soft-deletes.

## Study modes and public sets
- Each set has **Study** (in order), **Shuffle**, **Quiz** (type the answer or multiple choice,
  `js/quiz.js`; typed answers forgive case, punctuation and small typos) and **Review**
  (spaced repetition, `js/srs.js`).
  Review progress is stored per card as `reviews` records and syncs like everything else.
- Tap ☆ on a card (in the set or while studying) to star it. **★ Starred only** on the set screen
  limits Study, Shuffle and Quiz to starred cards; the study results can star the cards you missed.
- A set can be **Public** or **Private** (default). Public sets are found by username under
  ⌕ on the Folders screen, and can be opened and studied by anyone, signed in or not.
  Visitors read them only through the `search_users`, `public_sets` and `public_set`
  functions in `supabase/schema.sql`; the records table itself stays private.

## Where data lives
In the browser's IndexedDB, on that device only (no account, no sync yet).
Use the **⋯** button on the Folders screen to export a JSON backup or import one.
Note: Safari may clear site data for sites you haven't visited in a while unless the
app is added to the Home Screen, so export backups now and then.

## Code layout
- `index.html` – shell, PWA meta tags
- `js/db.js` – data layer (IndexedDB). The only file that touches storage; replace
  or extend it to add a sync backend later.
- `js/app.js` – hash router, screens, study mode
- `css/app.css` – mobile-first responsive styles, dark mode, safe-area insets
- `sw.js`, `manifest.webmanifest`, `icons/` – PWA/offline support
  (bump `VERSION` in `sw.js` when you change files, so installed copies update)

## Later: Mac / Windows
The app is static files, so a desktop wrapper such as Tauri or Electron can load
this folder as-is.
