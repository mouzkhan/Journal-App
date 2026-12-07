# ProJournal

ProJournal is a local-first, browser-based personal journal. Entries are stored in the browser; the app has no account, sync service, or AI integration.

## Features

- Dashboard with entry totals, word count, writing streaks, recent and pinned entries, mood overview, and weekly activity
- Markdown editor with preview, sanitized HTML, autosave status, word/character counts, and formatting for emphasis, headings, quotes, lists, checklists, links, strikethrough, and inline code
- Search, sorting, mood/category/tag filters, date ranges, favorites, pinning, archives, duplication, deletion, and text undo/redo
- Multiple image and document attachments per entry, stored as binary IndexedDB records with image previews and individual removal
- Optional user-started browser speech recognition with a separate, editable transcript review step
- Default and custom categories, tag management, mood tracking, and calendar-based entry dates
- Interactive monthly calendar and year-by-year writing totals, monthly activity, and daily activity heatmap
- Writing prompts, distraction-free writing mode, keyboard shortcuts, and keyboard-accessible entry/calendar controls
- Versioned JSON backup and restore (entries, attachments, custom categories/tags), Markdown/TXT export, and print-to-PDF
- Optional app lock with a salted password verifier, inactivity timeout, manual lock, and increasing delays after repeated failures
- Optional client-side encryption for entries, attachment contents and metadata, and custom categories/tags in IndexedDB
- Optional passphrase-encrypted JSON backups with authenticated encryption and passphrase-based restore
- Legacy JSON-array import, validation, merge-ID collision handling, and best-effort recovery of the active editor contents after a normal page unload
- Light/dark themes, responsive navigation, and a service-worker app shell for offline access to local app files

## Requirements

- A current desktop or mobile browser with JavaScript and localStorage enabled; IndexedDB is required for file attachments
- Python 3 or another static HTTP server for local use
- Node.js 18 or newer to run the automated tests

## Deployment

ProJournal is a static application and can be deployed to HTTPS static hosting without a backend or environment variables. Keep `Journal.html`, `app.js`, `app.css`, `service-worker.js`, `manifest.webmanifest`, `icon.svg`, and the deployment redirect files together at the site root.

- **GitHub Pages:** publish this repository or its build directory, enable HTTPS, and open `/` (the included `index.html` redirects to `Journal.html`). `.nojekyll` prevents generated-site processing.
- **Netlify:** select the repository with no build command and publish the repository root. `_headers` and `netlify.toml` add cache and browser security headers.
- **Any HTTPS static host:** serve the repository root unchanged and route `/` to `index.html` or `Journal.html`. Do not use a non-HTTPS origin for production encryption or PWA features.

## Installation and running

From the project directory, start a local server:

```powershell
python -m http.server 8080
```

Open [http://localhost:8080/Journal.html](http://localhost:8080/Journal.html). A web server is recommended instead of opening the file directly; service workers require a secure context such as HTTPS or localhost.

To run the tests:

```powershell
npm test
```

The test suite uses Node's built-in test runner and does not install runtime or test dependencies.

## Usage

- Choose **New entry**, add a title and text, then use the toolbar or let autosave store your work. The Save button and `Ctrl+S` / `Cmd+S` save immediately.
- Use `Ctrl+N` / `Cmd+N` for a new entry, `Ctrl+Z` / `Cmd+Z` and `Ctrl+Shift+Z` / `Cmd+Shift+Z` for text undo/redo, and `Ctrl+Enter` / `Cmd+Enter` to save.
- `Ctrl+Shift+F` / `Cmd+Shift+F` toggles distraction-free mode. Press `Esc` to exit it. `Ctrl+Shift+P` / `Cmd+Shift+P` shows a writing prompt.
- Use the calendar to select a journal date or create an entry for that date. Insights can be switched by year.
- Attach JPEG, PNG, WebP, or GIF images; PDF, TXT, CSV, or DOCX documents. Images display previews; documents download when selected. The limits are 10 MiB per image, 25 MiB per document, and 50 MiB of attachments per entry.
- Use the microphone button to start speech recognition manually. Stop recording, edit the transcript in the review box, then choose **Insert into entry**; nothing is inserted or saved automatically.
- In Settings, export a JSON backup regularly. Plaintext versions 1 and 2 include entries and version 2 includes attachments. Encrypted backups use the separate version 3 envelope. Import accepts legacy arrays and plaintext or encrypted ProJournal backups; choose merge or replace after reviewing the file. The JSON file limit is 100 MiB. A replace is not committed in memory unless browser storage accepts the complete backup.
- The app lock is a convenience barrier only; enabling it does not encrypt stored data.
- To encrypt the journal, choose **Encrypt journal** and set a passphrase of at least 12 characters. ProJournal encrypts and verifies existing records before switching stores, then locks. Keep the passphrase safe: it is never stored and cannot be recovered. The **Encrypted JSON** export uses a separate passphrase and can be restored by selecting the backup and entering that passphrase.
- Disabling encryption requires the current passphrase and explicitly returns entries and attachments to plaintext browser storage. Markdown, TXT, PDF/print, and ordinary JSON exports contain plaintext; ProJournal asks for confirmation before plaintext exports from an encrypted journal.
- Draft entries remain in the journal list. Clearing a saved entry stores it as a draft instead of silently retaining stale text.

## Architecture

- `Journal.html`: application shell, accessible controls, and views
- `app.css`: responsive layout, themes, focus mode, heatmap, and print styles
- `app.js`: entry model, IndexedDB/localStorage persistence, attachment storage, migration, editing, search, analytics, backup/import, and UI
- `service-worker.js`: versioned same-origin app-shell cache and offline navigation fallback
- `manifest.webmanifest` and `icon.svg`: PWA metadata and app icon
- `tests/app.test.js`: persistence and critical behavior tests

IndexedDB v3 is the primary store. Plaintext entries and binary attachment Blobs use `entries` and `attachments`; attachments are indexed by entry ID. Optional encryption uses separate `secureEntries`, `secureAttachments`, and `securePreferences` stores, with encryption parameters in `settings`. Upgrading from v1/v2 adds stores without clearing existing data. The encryption migration stages and verifies ciphertext before an atomic activation clears plaintext IndexedDB records; a non-secret localStorage mode marker prevents fallback to plaintext if IndexedDB later becomes unavailable. LocalStorage recovery data and category/tag preferences are also removed. If IndexedDB cannot be opened, entries use the legacy `journalEntries` localStorage key only when the marker does not indicate encryption; attachments and encryption are unavailable in this fallback. When encryption is disabled, plaintext custom preferences are kept in the settings store as a fallback and ordinary settings changes continue using localStorage.

## Privacy and security

- The app does not send journal entries to a ProJournal server. There is no AI feature or network sync.
- Voice recognition is an explicit user action, but the selected browser speech provider may process audio externally. Check the browser/provider privacy terms before recording.
- The app lock alone is **not encryption**. Its password verifier and throttling state are stored in localStorage, and a user with browser-profile or developer-tools access can bypass the lock.
- When enabled, client-side encryption uses AES-GCM-256 with random 96-bit nonces and record identifiers as authenticated additional data. A 256-bit key is derived in memory using PBKDF2-SHA-256 with a random 128-bit salt and 310,000 iterations. The passphrase is never stored. Encryption protects stored journal records at rest, but does not protect an unlocked session from same-origin scripts, browser extensions, malware, or someone able to alter the app or browser profile. Browser storage can still be deleted or corrupted.
- Encrypted JSON backups use a separate user-supplied passphrase, a fresh random salt and nonce, PBKDF2-SHA-256, and AES-GCM authentication. Neither journal nor backup passphrases are stored. Forgotten passphrases cannot be recovered. Markdown, TXT, PDF/print, or ordinary JSON exports are plaintext; the UI warns before plaintext exports from an encrypted journal.
- Before normal page unload, the active editor is copied to a localStorage recovery key only when journal encryption is off. This is plaintext and best-effort; browser or device crashes may not fire the unload event. Encrypted mode avoids writing this recovery copy.
- Markdown and DOMPurify are loaded from fixed CDN versions with Subresource Integrity checks. The icon stylesheet is also version-pinned. The browser contacts the CDN for these static assets when online; the app sends no journal content in those requests. If integrity verification or CDN loading fails, Markdown preview falls back to escaped plain text.
- JSON import is limited to 100 MiB, validates entry fields, attachment references, file sizes/types and binary signatures, and escapes titles in the import preview. Imported Markdown is not rendered as HTML until passed through the sanitizer.
- Use browser/device security, private browsing where appropriate, and regular backups for sensitive data.

## Browser and offline behavior

The app targets current Chrome, Edge, Firefox, and Safari releases. Browser versions are not certified by a CI matrix. Web Crypto and IndexedDB are required for client-side encryption; use HTTPS or localhost. IndexedDB/localStorage restrictions, private browsing policies, storage quotas, or browser data eviction can affect persistence.

The service worker caches the local app shell and provides the app page when an offline navigation fails. CDN libraries and icon fonts are not cached by the service worker: offline use remains available, but icons may be missing and Markdown preview uses safe plain-text fallback until those assets are available.

## Known limitations

- Data is isolated to one browser profile and does not sync between devices. The localStorage fallback has smaller storage limits than IndexedDB.
- Attachments are available only with IndexedDB. Supported images are JPEG/PNG/WebP/GIF; supported documents are PDF/TXT/CSV/DOCX. Documents are stored and downloaded but are not rendered inline. JSON backups have a 100 MiB limit; Markdown, text, and print exports do not include binary attachment contents.
- Autosave is debounced; before-unload recovery is best-effort, not a guarantee against process termination or device failure.
- Speech recognition depends on browser support and may require microphone permission and an external speech service. A browser without the SpeechRecognition API cannot use voice input.
- Encryption is optional and available only with IndexedDB and Web Crypto. It is not an account recovery system; forgotten journal or backup passphrases make the corresponding data unrecoverable. The encrypted backup envelope is version 3; plaintext version 1/2 backups and legacy JSON arrays remain importable.
- AI assistance and cloud backup/sync are not implemented. No journal content is transmitted for AI processing.
- Undo/redo covers journal body text, not title or metadata changes.
- Insights are based on saved, non-archived entries; rendering and summary calculations scan the entry collection, so very large journals may take longer to display.
- PDF export uses the browser's print dialog. Markdown preview requires the pinned external libraries for rich rendering; the safe fallback displays escaped text.
