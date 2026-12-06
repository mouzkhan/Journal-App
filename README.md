# ProJournal

ProJournal is a responsive, browser-based journaling application with a distraction-free Markdown editor.

## Run

Open `Journal.html` through a local web server, for example:

```powershell
python -m http.server 8080
```

Then visit `http://localhost:8080/Journal.html`.

## Features

- Dashboard with entry totals, word count, writing streaks, recent entries, pinned entries, and mood overview
- Markdown editing and sanitized preview
- Autosave with save-status feedback
- Search, sorting, mood/category/tag filters
- Date-range, favorite, and pinned entry filters
- Favorites, pinned entries, archives, duplicates, undo, and redo
- Default and custom categories
- Tag creation, renaming, deletion, and filtering
- Interactive monthly calendar
- Mood and monthly-writing insights
- JSON, Markdown, TXT, and print/PDF export
- JSON backup import with merge or replace confirmation
- Responsive desktop and mobile navigation
- Light and dark themes
- Installable PWA shell with offline app assets

## Data and privacy

Journal entries are stored in IndexedDB. If IndexedDB is unavailable, the app falls back to `localStorage`. Existing entries under the legacy `journalEntries` localStorage key are migrated automatically.

Data remains local to the browser. No journal content is sent to a server by this app.

## Architecture

- `Journal.html`: application shell and view structure
- `app.css`: responsive visual system and print styles
- `app.js`: storage, state, views, editor behavior, exports, and imports
