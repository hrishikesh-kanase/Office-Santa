# 🎅 Office Santa

A festive, zero-build web app for the office **Christmas & New Year Thanksgiving** game.
Employees log in with their work email, watch Santa fly in with a cart of gifts, and nominate
colleagues as their *Office Santa* in three categories: **Your Team**, **Your Office Floor**
and **Your Guardian**.

## Run it

It's plain HTML/CSS/JS, so there's nothing to install.

```powershell
# any static server works, e.g.
python -m http.server 5173
# then open http://localhost:5173
```

Opening `index.html` directly also works in most browsers. Excel parsing and the Excel template use
SheetJS from a CDN. If you're offline, CSV import/export still works.

## Features

| Area | What's there |
| --- | --- |
| Theme | Red/white/gold palette, continuous snowfall, ambient music toggle (bottom-right) |
| Audio | Plays `assets/holiday-ambient.mp3` if you add one, otherwise a synthesized Web Audio sleigh-bell "Jingle Bells" |
| Login | Email validated against the directory, plus a **Demo Login** picker |
| Intro | Santa + reindeer + gift cart flies in over fireworks with the "Ho! Ho! Ho!" banner; **Skip Intro** / **Enter Dashboard** (or press Esc) |
| Nominate | Category tiles: *Your Team* shows only your teammates; *Floor* and *Guardian* show everyone (your floor listed first) |
| Say Thanks to More | Pick several people, set a category per person or for the whole batch, and send one note to all of them |
| Feedback | Confetti + fireworks, toast, **My Sent Thanks** history (shows when someone thanks you back) |
| Notifications | Bell + unread badge, a **"You are the Santa for …"** popup, a banner, and an inbox drawer (fireworks play when it opens) with **Say Thank You Back** |
| Admin / HR | Upload `.xlsx`/`.csv` (merge or replace, de-duplicated by email), sample templates, directory add/remove, summary, leaderboard + self-nomination toggles, CSV exports, reset demo |
| Live | Open two tabs and log in as different employees. Thanks sent in one tab appears in the other right away |

Try **Priya Nair** in the demo picker. She already has unread nominations and a thank-you back.

## Excel format

| Employee Name | Email ID | Team Name | Floor *(optional → "Main Floor")* | Role / Guardian *(optional)* |
| --- | --- | --- | --- | --- |

Headers are matched loosely, so `Name`, `Email`, `Department` and `Location` also work. See `sample-employees.csv`.

## Wiring a real backend

All data goes through `DataStore` in [`js/storage.js`](js/storage.js), which uses a small async adapter
(`get` / `set` / `remove`). The default adapter uses `localStorage`. The file includes a commented
Supabase adapter example. For production, swap the method bodies for real `employees`,
`nominations` and `replies` tables with row-level security, and put the Admin console behind
real auth (it's open in this demo).

## Files

```
index.html          markup (login, intro, dashboard, drawer, modals)
css/styles.css      theme + animations
js/storage.js       DataStore + adapters (persistence abstraction)
js/seed.js          sample employees, nominations, replies
js/effects.js       snow, fireworks, confetti canvases
js/audio.js         ambient MP3 / Web Audio fallback + chimes
js/app.js           app logic
assets/             drop holiday-ambient.mp3 here (optional)
```
