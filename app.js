(() => {
    "use strict";

    const LEGACY_KEY = "journalEntries";
    const DB_NAME = "ProJournal";
    const STORE_NAME = "entries";
    const CATEGORIES = ["Personal", "Work", "Study", "Ideas", "Goals", "Gratitude", "Travel"];
    const MOODS = [
        ["Happy", "Happy", "😄"], ["Excited", "Excited", "🤩"], ["Calm", "Calm", "😌"],
        ["Grateful", "Grateful", "🙏"], ["Neutral", "Neutral", "😐"], ["Anxious", "Anxious", "😟"],
        ["Sad", "Sad", "😔"], ["Frustrated", "Frustrated", "😤"], ["Tired", "Tired", "😴"]
    ];

    class JournalStorage {
        constructor() { this.db = null; this.ready = this.open(); }
        open() {
            return new Promise(resolve => {
                if (!("indexedDB" in window)) return resolve(false);
                const request = indexedDB.open(DB_NAME, 1);
                request.onupgradeneeded = () => {
                    const db = request.result;
                    if (!db.objectStoreNames.contains(STORE_NAME)) db.createObjectStore(STORE_NAME, { keyPath: "id" });
                };
                request.onsuccess = () => { this.db = request.result; resolve(true); };
                request.onerror = () => resolve(false);
            });
        }
        async getAll() {
            await this.ready;
            if (!this.db) return this.getLegacy();
            return new Promise((resolve, reject) => {
                const request = this.db.transaction(STORE_NAME, "readonly").objectStore(STORE_NAME).getAll();
                request.onsuccess = () => resolve(request.result || []);
                request.onerror = () => reject(request.error);
            });
        }
        async put(entry) {
            await this.ready;
            if (!this.db) {
                const entries = await this.getLegacy();
                const index = entries.findIndex(item => item.id === entry.id);
                if (index >= 0) entries[index] = entry; else entries.push(entry);
                localStorage.setItem(LEGACY_KEY, JSON.stringify(entries));
                return;
            }
            return new Promise((resolve, reject) => {
                const transaction = this.db.transaction(STORE_NAME, "readwrite");
                transaction.objectStore(STORE_NAME).put(entry);
                transaction.oncomplete = () => resolve();
                transaction.onerror = () => reject(transaction.error);
            });
        }
        async remove(id) {
            await this.ready;
            if (!this.db) {
                const entries = await this.getLegacy();
                localStorage.setItem(LEGACY_KEY, JSON.stringify(entries.filter(item => item.id !== id)));
                return;
            }
            return new Promise((resolve, reject) => {
                const transaction = this.db.transaction(STORE_NAME, "readwrite");
                transaction.objectStore(STORE_NAME).delete(id);
                transaction.oncomplete = () => resolve();
                transaction.onerror = () => reject(transaction.error);
            });
        }
        async replace(entries) {
            await this.ready;
            if (!this.db) { localStorage.setItem(LEGACY_KEY, JSON.stringify(entries)); return; }
            return new Promise((resolve, reject) => {
                const transaction = this.db.transaction(STORE_NAME, "readwrite");
                const store = transaction.objectStore(STORE_NAME);
                store.clear();
                entries.forEach(entry => store.put(entry));
                transaction.oncomplete = () => resolve();
                transaction.onerror = () => reject(transaction.error);
            });
        }
        getLegacy() {
            try {
                const parsed = JSON.parse(localStorage.getItem(LEGACY_KEY) || "[]");
                return Array.isArray(parsed) ? parsed : [];
            } catch (_) { return []; }
        }
    }

    const $ = selector => document.querySelector(selector);
    const $$ = selector => Array.from(document.querySelectorAll(selector));
    const escapeHtml = value => String(value).replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;" })[char]);
    const uid = () => (globalThis.crypto?.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`);
    const localDateKey = date => {
        const d = new Date(date);
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    };
    const formatDate = value => new Date(value).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
    const moodInfo = value => MOODS.find(item => item[0] === value) || MOODS[4];

    class ProJournal {
        constructor() {
            this.storage = new JournalStorage();
            this.entries = [];
            this.customCategories = [];
            this.customTags = [];
            this.currentId = null;
            this.selectedMood = "Neutral";
            this.saveTimer = null;
            this.undoStack = [];
            this.redoStack = [];
            this.importEntries = null;
            this.calendarDate = new Date();
            this.selectedCalendarDate = localDateKey(new Date());
            this.previewOpen = false;
            this.init();
        }

        async init() {
            this.loadTheme();
            this.customCategories = this.loadJson("projournalCategories", []);
            this.customTags = this.loadJson("projournalTags", []);
            await this.migrateLegacy();
            this.entries = await this.storage.getAll();
            this.normalizeEntries();
            await this.persistAll(false);
            this.setupMoodControls();
            this.setupCategoryControls();
            this.bindEvents();
            this.renderList();
            this.createEntryIfEmpty();
            this.navigate("dashboard");
        }

        async migrateLegacy() {
            const legacy = await this.storage.getLegacy();
            const existing = await this.storage.getAll();
            if (existing.length === 0 && legacy.length) {
                const migrated = legacy.map(entry => this.normalizeEntry(entry));
                await this.storage.replace(migrated);
            }
        }

        normalizeEntries() {
            this.entries = this.entries
                .map(entry => this.normalizeEntry(entry))
                .filter(entry => entry.draft !== true || Boolean(entry.title.trim() || entry.text.trim()));
        }
        normalizeEntry(entry) {
            const now = Date.now();
            const timestamp = Number(entry.timestamp) || now;
            const createdAt = Number(entry.createdAt) || timestamp;
            const legacyMoodMap = { "😄": "Happy", "🤩": "Excited", "😌": "Calm", "🙏": "Grateful", "😐": "Neutral", "😟": "Anxious", "😔": "Sad", "😤": "Frustrated", "😴": "Tired" };
            const mood = MOODS.some(item => item[0] === entry.mood) ? entry.mood : (legacyMoodMap[entry.mood] || "Neutral");
            return {
                id: entry.id ? String(entry.id) : uid(),
                title: String(entry.title || ""),
                text: String(entry.text || ""),
                mood,
                category: String(entry.category || "Personal"),
                tags: Array.isArray(entry.tags) ? entry.tags.map(String).filter(Boolean) : [],
                favorite: Boolean(entry.favorite),
                pinned: Boolean(entry.pinned),
                archived: Boolean(entry.archived),
                draft: entry.draft !== false,
                createdAt,
                updatedAt: Number(entry.updatedAt) || timestamp,
                entryDate: String(entry.entryDate || localDateKey(createdAt))
            };
        }

        loadJson(key, fallback) {
            try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch (_) { return fallback; }
        }
        saveJson(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); return true; } catch (_) { return false; } }
        async persistAll(showError = true) {
            try { await this.storage.replace(this.entries); return true; }
            catch (error) {
                console.error("Storage error:", error);
                if (showError) this.toast("Could not access browser storage", true);
                return false;
            }
        }

        bindEvents() {
            $$(".nav-button").forEach(button => button.addEventListener("click", () => this.navigate(button.dataset.view)));
            $("#newEntryButton").addEventListener("click", () => this.newEntry());
            $("#openSidebar").addEventListener("click", () => $("#sidebar").classList.add("open"));
            $("#closeSidebar").addEventListener("click", () => $("#sidebar").classList.remove("open"));
            $("#themeToggle").addEventListener("click", () => this.toggleTheme());
            $("#searchInput").addEventListener("input", () => this.renderList());
            ["moodFilter", "categoryFilter", "tagFilter", "sortFilter", "favoriteFilter", "dateFromFilter", "dateToFilter"].forEach(id => $("#" + id).addEventListener("change", () => this.renderList()));
            $("#titleInput").addEventListener("input", () => this.queueSave());
            $("#tagInput").addEventListener("input", () => this.queueSave());
            $("#categoryInput").addEventListener("change", () => {
                if ($("#categoryInput").value === "__new") {
                    const name = window.prompt("New category name:");
                    if (!name?.trim()) {
                        $("#categoryInput").value = "Personal";
                        return;
                    }
                    const category = name.trim();
                    if (!this.customCategories.includes(category)) {
                        this.customCategories.push(category);
                        this.saveJson("projournalCategories", this.customCategories);
                        this.setupCategoryControls();
                    }
                    $("#categoryInput").value = category;
                }
                this.queueSave();
            });
            $("#journalText").addEventListener("input", event => {
                this.recordHistory(event.target.value);
                this.updateStats();
                this.queueSave();
            });
            $("#saveButton").addEventListener("click", () => this.saveCurrent(false));
            window.addEventListener("beforeunload", () => this.saveCurrent(false));
            $("#journalText").addEventListener("keydown", event => this.handleEditorKeys(event));
            $("#formatToolbar").addEventListener("click", event => {
                const button = event.target.closest("[data-format]");
                if (button) this.formatText(button.dataset.format);
            });
            $("#favoriteButton").addEventListener("click", () => this.toggleFlag("favorite"));
            $("#pinButton").addEventListener("click", () => this.toggleFlag("pinned"));
            $("#archiveButton").addEventListener("click", () => this.toggleFlag("archived"));
            $("#duplicateButton").addEventListener("click", () => this.duplicateEntry());
            $("#deleteButton").addEventListener("click", () => this.deleteCurrent());
            $("#previewButton").addEventListener("click", () => this.togglePreview());
            $("#exportButton").addEventListener("click", () => this.exportPrompt());
            $("#mobileListClose").addEventListener("click", () => $("#journalLayout").classList.remove("mobile-list"));
            $("#closeImport").addEventListener("click", () => this.closeImport());
            $("#importFile").addEventListener("change", event => this.previewImport(event.target.files[0]));
            $("#mergeImport").addEventListener("click", () => this.importBackup(false));
            $("#replaceImport").addEventListener("click", () => this.importBackup(true));
        }

        setupMoodControls() {
            $("#moodPicker").innerHTML = MOODS.map(item => `<button class="mood-button ${item[0] === this.selectedMood ? "selected" : ""}" data-mood="${item[0]}" title="${item[1]}" aria-label="${item[1]}">${item[2]}</button>`).join("");
            $("#moodPicker").addEventListener("click", event => {
                const button = event.target.closest("[data-mood]");
                if (!button) return;
                this.selectedMood = button.dataset.mood;
                $$("#moodPicker .mood-button").forEach(item => item.classList.toggle("selected", item === button));
                this.queueSave();
            });
            $("#moodFilter").innerHTML = `<option value="">All moods</option>${MOODS.map(item => `<option value="${item[0]}">${item[2]} ${item[0]}</option>`).join("")}`;
        }
        setupCategoryControls() {
            const categories = [...new Set([...CATEGORIES, ...this.customCategories])];
            $("#categoryInput").innerHTML = categories.map(category => `<option value="${escapeHtml(category)}">${escapeHtml(category)}</option>`).join("") + `<option value="__new">+ Add category...</option>`;
            $("#categoryFilter").innerHTML = `<option value="">All categories</option>${categories.map(category => `<option value="${escapeHtml(category)}">${escapeHtml(category)}</option>`).join("")}`;
        }

        createEntryIfEmpty() {
            if (!this.currentId) {
                const recent = this.entries.filter(entry => !entry.archived).sort((a, b) => b.updatedAt - a.updatedAt)[0];
                if (recent) this.loadEntry(recent.id);
                else {
                    this.currentId = null;
                    $("#titleInput").value = "";
                    $("#journalText").value = "";
                    $("#tagInput").value = "";
                    $("#categoryInput").value = "Personal";
                    this.selectedMood = "Neutral";
                    $$("#moodPicker .mood-button").forEach(button => button.classList.toggle("selected", button.dataset.mood === "Neutral"));
                    this.updateStats();
                    this.updateSaveStatus("Not saved");
                }
            }
        }
        newEntry(switchView = true) {
            const now = Date.now();
            const entry = {
                id: uid(), title: "", text: "", mood: "Neutral", category: "Personal", tags: [],
                favorite: false, pinned: false, archived: false, draft: true,
                createdAt: now, updatedAt: now, entryDate: localDateKey(now)
            };
            this.entries.unshift(entry);
            this.persistEntry(entry);
            this.loadEntry(entry.id);
            if (switchView) this.navigate("journal");
            if (switchView && window.innerWidth <= 768) $("#journalLayout").classList.remove("mobile-list");
            $("#titleInput").focus();
        }
        async persistEntry(entry) {
            const index = this.entries.findIndex(item => item.id === entry.id);
            if (index >= 0) this.entries[index] = entry;
            await this.storage.put(entry);
            this.renderList();
        }
        loadEntry(id) {
            const entry = this.entries.find(item => item.id === id);
            if (!entry) return;
            this.currentId = id;
            this.selectedMood = entry.mood || "Neutral";
            $("#titleInput").value = entry.title;
            $("#journalText").value = entry.text;
            $("#categoryInput").value = entry.category || "Personal";
            $("#tagInput").value = (entry.tags || []).join(", ");
            $$("#moodPicker .mood-button").forEach(button => button.classList.toggle("selected", button.dataset.mood === this.selectedMood));
            $("#favoriteButton").classList.toggle("active", Boolean(entry.favorite));
            $("#pinButton").classList.toggle("active", Boolean(entry.pinned));
            $("#archiveButton").innerHTML = entry.archived ? `<i class="ph ph-archive-tray"></i>` : `<i class="ph ph-archive"></i>`;
            this.undoStack = [entry.text];
            this.redoStack = [];
            this.previewOpen = false;
            $("#markdownPreview").classList.remove("active");
            $("#journalText").style.display = "";
            this.updateStats();
            this.updateSaveStatus(entry.updatedAt ? "Saved just now" : "Not saved");
            this.renderList();
            if (window.innerWidth <= 768) $("#journalLayout").classList.remove("mobile-list");
        }
        currentEntry() { return this.entries.find(entry => entry.id === this.currentId); }
        queueSave() {
            if (!this.currentId) {
                const title = $("#titleInput").value.trim();
                const text = $("#journalText").value;
                if (!title && !text) return;
                const now = Date.now();
                const entry = {
                    id: uid(), title, text, mood: this.selectedMood, category: $("#categoryInput").value,
                    tags: $("#tagInput").value.split(",").map(tag => tag.trim()).filter(Boolean),
                    favorite: false, pinned: false, archived: false, draft: true,
                    createdAt: now, updatedAt: now, entryDate: localDateKey(now)
                };
                this.entries.unshift(entry);
                this.currentId = entry.id;
            }
            const entry = this.currentEntry();
            if (!entry) return;
            this.updateSaveStatus("Unsaved changes");
            clearTimeout(this.saveTimer);
            this.saveTimer = setTimeout(() => this.saveCurrent(true), 650);
        }
        async saveCurrent(auto = false) {
            clearTimeout(this.saveTimer);
            const entry = this.currentEntry();
            if (!entry) return;
            const title = $("#titleInput").value.trim();
            const text = $("#journalText").value;
            if (!title && !text) {
                this.updateSaveStatus("Unsaved changes");
                return;
            }
            const tags = $("#tagInput").value.split(",").map(tag => tag.trim()).filter(Boolean);
            const now = Date.now();
            const updated = { ...entry, title, text, mood: this.selectedMood, category: $("#categoryInput").value === "__new" ? "Personal" : $("#categoryInput").value,
                tags: [...new Set(tags)], draft: false, updatedAt: now };
            this.entries = this.entries.map(item => item.id === entry.id ? updated : item);
            this.updateSaveStatus("Saving...");
            try {
                await this.storage.put(updated);
                this.updateSaveStatus("Saved just now");
                $("#editedTimestamp").textContent = `Edited ${new Date(now).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`;
                this.updatePreview();
                this.renderList();
                if (!auto) this.toast("Entry saved");
                this.refreshView();
            } catch (error) {
                console.error("Save failed:", error);
                this.updateSaveStatus("Error saving", true);
                this.toast("Could not save entry", true);
            }
        }

        renderList() {
            const query = ($("#searchInput")?.value || "").toLowerCase();
            const mood = $("#moodFilter")?.value || "";
            const category = $("#categoryFilter")?.value || "";
            const tag = $("#tagFilter")?.value || "";
            const sort = $("#sortFilter")?.value || "newest";
            const favoriteFilter = $("#favoriteFilter")?.value || "";
            const dateFrom = $("#dateFromFilter")?.value || "";
            const dateTo = $("#dateToFilter")?.value || "";
            let entries = this.entries.filter(entry =>
                !(entry.draft && !entry.title.trim() && !entry.text.trim()) &&
                (favoriteFilter === "archived" ? entry.archived : !entry.archived)
            );
            if (query) entries = entries.filter(entry => [entry.title, entry.text, entry.category, ...(entry.tags || [])].join(" ").toLowerCase().includes(query));
            if (mood) entries = entries.filter(entry => entry.mood === mood);
            if (category) entries = entries.filter(entry => entry.category === category);
            if (tag) entries = entries.filter(entry => (entry.tags || []).includes(tag));
            if (favoriteFilter === "favorites") entries = entries.filter(entry => entry.favorite);
            if (favoriteFilter === "pinned") entries = entries.filter(entry => entry.pinned);
            if (dateFrom) entries = entries.filter(entry => localDateKey(entry.entryDate || entry.createdAt) >= dateFrom);
            if (dateTo) entries = entries.filter(entry => localDateKey(entry.entryDate || entry.createdAt) <= dateTo);
            entries.sort((a, b) => {
                if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
                if (sort === "oldest") return a.createdAt - b.createdAt;
                if (sort === "edited") return b.updatedAt - a.updatedAt;
                if (sort === "title") return (a.title || "Untitled").localeCompare(b.title || "Untitled");
                return b.createdAt - a.createdAt;
            });
            const tags = [...new Set([...this.entries.flatMap(entry => entry.tags || []), ...this.customTags])].sort();
            const currentTag = $("#tagFilter").value;
            $("#tagFilter").innerHTML = `<option value="">All tags</option>${tags.map(value => `<option value="${escapeHtml(value)}">${escapeHtml(value)}</option>`).join("")}`;
            if (tags.includes(currentTag)) $("#tagFilter").value = currentTag;
            $("#entryList").innerHTML = entries.length ? entries.map(entry => `
                <article class="entry-card ${entry.id === this.currentId ? "active" : ""}" data-entry-id="${escapeHtml(entry.id)}">
                    <div class="entry-card-top"><span>${formatDate(entry.entryDate || entry.createdAt)}</span><span>${entry.pinned ? "📌 " : ""}${entry.favorite ? "★ " : ""}${moodInfo(entry.mood)[2]}</span></div>
                    <div class="entry-card-title">${escapeHtml(entry.title || "Untitled Entry")}</div>
                    <div class="entry-card-preview">${escapeHtml(entry.text || "Start writing...")}</div>
                    ${entry.tags?.length ? `<div class="tag-row">${entry.tags.map(value => `<span class="tag-chip">${escapeHtml(value)}</span>`).join("")}</div>` : ""}
                </article>`).join("") : `<div class="empty-state"><div><i class="ph ph-notebook"></i><p>No entries found</p></div></div>`;
            $$("#entryList .entry-card").forEach(card => card.addEventListener("click", () => {
                this.saveCurrent(false);
                this.loadEntry(card.dataset.entryId);
                if (window.innerWidth <= 768) $("#journalLayout").classList.remove("mobile-list");
            }));
        }

        toggleFlag(flag) {
            const entry = this.currentEntry();
            if (!entry) return;
            const updated = { ...entry, [flag]: !entry[flag], updatedAt: Date.now() };
            this.entries = this.entries.map(item => item.id === entry.id ? updated : item);
            this.storage.put(updated).then(() => {
                this.renderList();
                this.refreshView();
                this.toast(flag === "favorite" ? (updated.favorite ? "Added to favorites" : "Removed from favorites") : flag === "pinned" ? (updated.pinned ? "Entry pinned" : "Entry unpinned") : (updated.archived ? "Entry archived" : "Entry restored"));
            }).catch(() => this.toast("Could not update entry", true));
        }
        async duplicateEntry() {
            await this.saveCurrent(false);
            const entry = this.currentEntry();
            if (!entry) return;
            const now = Date.now();
            const copy = { ...entry, id: uid(), title: `${entry.title || "Untitled"} (copy)`, draft: false, favorite: false, pinned: false, archived: false, createdAt: now, updatedAt: now };
            this.entries.unshift(copy);
            await this.storage.put(copy);
            this.loadEntry(copy.id);
            this.navigate("journal");
            this.toast("Entry duplicated");
        }
        async deleteCurrent() {
            const entry = this.currentEntry();
            if (!entry) return;
            if (!window.confirm("Delete this entry permanently?")) return;
            await this.saveCurrent(false);
            await this.storage.remove(entry.id);
            this.entries = this.entries.filter(item => item.id !== entry.id);
            this.currentId = null;
            this.renderList();
            this.refreshView();
            this.createEntryIfEmpty();
            this.toast("Entry deleted");
        }

        recordHistory(value) {
            if (this.undoStack[this.undoStack.length - 1] === value) return;
            this.undoStack.push(value);
            if (this.undoStack.length > 100) this.undoStack.shift();
            this.redoStack = [];
        }
        formatText(type) {
            const textarea = $("#journalText");
            const start = textarea.selectionStart;
            const end = textarea.selectionEnd;
            const selected = textarea.value.slice(start, end);
            let replacement = selected;
            if (type === "bold") replacement = `**${selected || "bold text"}**`;
            if (type === "italic") replacement = `_${selected || "italic text"}_`;
            if (type === "heading") replacement = `## ${selected || "Heading"}`;
            if (type === "quote") replacement = `> ${selected || "Quote"}`;
            if (type === "bullet") replacement = (selected || "List item").split("\n").map(line => `- ${line}`).join("\n");
            if (type === "number") replacement = (selected || "List item").split("\n").map((line, index) => `${index + 1}. ${line}`).join("\n");
            if (type === "check") replacement = (selected || "Task").split("\n").map(line => `- [ ] ${line}`).join("\n");
            if (type === "link") replacement = `[${selected || "link text"}](https://)`;
            if (type === "undo") {
                if (this.undoStack.length > 1) { this.redoStack.push(this.undoStack.pop()); textarea.value = this.undoStack[this.undoStack.length - 1]; }
                this.updateStats(); this.queueSave(); return;
            }
            if (type === "redo") {
                if (this.redoStack.length) { const value = this.redoStack.pop(); this.undoStack.push(value); textarea.value = value; }
                this.updateStats(); this.queueSave(); return;
            }
            textarea.setRangeText(replacement, start, end, "select");
            textarea.dispatchEvent(new Event("input"));
            textarea.focus();
        }
        handleEditorKeys(event) {
            if (!(event.ctrlKey || event.metaKey)) return;
            if (event.key.toLowerCase() === "s") { event.preventDefault(); this.saveCurrent(false); }
            if (event.key.toLowerCase() === "n") { event.preventDefault(); this.newEntry(); }
            if (event.key.toLowerCase() === "z") { event.preventDefault(); this.formatText(event.shiftKey ? "redo" : "undo"); }
        }

        updateStats() {
            const text = $("#journalText").value;
            const words = text.trim() ? text.trim().split(/\s+/).length : 0;
            $("#wordCount").textContent = `${words} words`;
            $("#charCount").textContent = `${text.length} chars`;
            this.updatePreview();
        }
        updateSaveStatus(status, error = false) {
            $("#saveStatus").textContent = status;
            $("#saveStatus").classList.toggle("error", error);
        }
        togglePreview() {
            this.previewOpen = !this.previewOpen;
            $("#markdownPreview").classList.toggle("active", this.previewOpen);
            $("#journalText").style.display = this.previewOpen ? "none" : "";
            if (this.previewOpen) this.updatePreview();
        }
        updatePreview() {
            const raw = $("#journalText").value;
            let html = window.marked ? marked.parse(raw) : escapeHtml(raw).replace(/\n/g, "<br>");
            if (window.DOMPurify) html = DOMPurify.sanitize(html);
            $("#markdownPreview").innerHTML = html;
        }

        navigate(view) {
            $$(".nav-button").forEach(button => button.classList.toggle("active", button.dataset.view === view));
            $$(".view").forEach(panel => panel.classList.remove("active"));
            const map = { dashboard: "dashboardView", journal: "journalView", calendar: "calendarView", insights: "insightsView", favorites: "favoritesView", tags: "tagsView", archive: "archiveView", settings: "settingsView" };
            $("#" + map[view]).classList.add("active");
            $("#pageTitle").textContent = view === "dashboard" ? "Dashboard" : view[0].toUpperCase() + view.slice(1);
            $("#sidebar").classList.remove("open");
            if (view === "journal" && window.innerWidth <= 768) $("#journalLayout").classList.add("mobile-list");
            this.refreshView(view);
        }
        refreshView(view) {
            if (!view) {
                const active = $(".nav-button.active");
                view = active?.dataset.view || "dashboard";
            }
            if (view === "dashboard") this.renderDashboard();
            if (view === "calendar") this.renderCalendar();
            if (view === "insights") this.renderInsights();
            if (view === "favorites") this.renderFavorites();
            if (view === "tags") this.renderTags();
            if (view === "archive") this.renderArchive();
            if (view === "settings") this.renderSettings();
        }

        getVisibleEntries() { return this.entries.filter(entry => !entry.archived && entry.draft !== true); }
        wordCount(entry) { return entry.text.trim() ? entry.text.trim().split(/\s+/).length : 0; }
        streak() {
            const dates = new Set(this.entries.filter(entry => !entry.draft).map(entry => localDateKey(entry.entryDate || entry.createdAt)));
            let longest = 0, currentRun = 0;
            const sorted = [...dates].sort();
            let previous = null;
            sorted.forEach(key => {
                const date = new Date(`${key}T12:00:00`);
                if (previous) {
                    const diff = Math.round((date - previous) / 86400000);
                    currentRun = diff === 1 ? currentRun + 1 : 1;
                } else currentRun = 1;
                longest = Math.max(longest, currentRun);
                previous = date;
            });
            let cursor = new Date();
            cursor.setHours(12, 0, 0, 0);
            let running = 0;
            if (!dates.has(localDateKey(cursor))) cursor.setDate(cursor.getDate() - 1);
            while (dates.has(localDateKey(cursor))) { running++; cursor.setDate(cursor.getDate() - 1); }
            return { current: running, longest };
        }
        renderDashboard() {
            const entries = this.getVisibleEntries();
            const totalWords = entries.reduce((sum, entry) => sum + this.wordCount(entry), 0);
            const streak = this.streak();
            const now = new Date();
            const weekStart = new Date(now); weekStart.setDate(now.getDate() - now.getDay());
            weekStart.setHours(0, 0, 0, 0);
            const thisWeek = entries.filter(entry => new Date(entry.createdAt) >= weekStart).length;
            const recent = [...entries].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 6);
            const pinned = entries.filter(entry => entry.pinned).slice(0, 5);
            const moodCounts = MOODS.map(item => [item[0], item[2], entries.filter(entry => entry.mood === item[0]).length]);
            const maxMood = Math.max(1, ...moodCounts.map(item => item[2]));
            $("#dashboardContent").innerHTML = `
                <div class="dashboard-grid">
                    <div class="metric-card"><div class="metric-label">Total entries</div><div class="metric-value">${entries.length}</div></div>
                    <div class="metric-card"><div class="metric-label">Words written</div><div class="metric-value">${totalWords.toLocaleString()}</div></div>
                    <div class="metric-card"><div class="metric-label">Current streak</div><div class="metric-value">${streak.current} days</div></div>
                    <div class="metric-card"><div class="metric-label">Longest streak</div><div class="metric-value">${streak.longest} days</div></div>
                </div>
                <div class="dashboard-body">
                    <section class="panel"><h2>Recent entries</h2><div class="recent-list">${recent.length ? recent.map(entry => this.recentRow(entry)).join("") : `<div class="empty-state"><div><i class="ph ph-notebook"></i><p>No entries yet</p></div></div>`}</div></section>
                    <section class="panel"><h2>Mood overview</h2><div class="mood-bars">${moodCounts.map(item => `<div class="mood-row"><span>${item[1]}</span><div class="mood-track"><div class="mood-fill" style="width:${item[2] / maxMood * 100}%"></div></div><span>${item[2]}</span></div>`).join("")}</div></section>
                    <section class="panel"><h2>Pinned entries</h2><div class="recent-list">${pinned.length ? pinned.map(entry => this.recentRow(entry)).join("") : `<p style="color:var(--muted)">Pin an entry to keep it here.</p>`}</div></section>
                    <section class="panel"><h2>This week</h2><div class="metric-value">${thisWeek}</div><p style="color:var(--muted);margin:8px 0 0">${now.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" })}</p></section>
                </div>`;
            $$("#dashboardContent .recent-row").forEach(row => row.addEventListener("click", () => this.openEntry(row.dataset.entryId)));
        }
        recentRow(entry) {
            return `<div class="recent-row" data-entry-id="${escapeHtml(entry.id)}"><div class="recent-main"><div class="recent-title">${escapeHtml(entry.title || "Untitled Entry")}</div><div class="recent-meta">${formatDate(entry.updatedAt)} · ${this.wordCount(entry)} words</div></div><span>${moodInfo(entry.mood)[2]}</span></div>`;
        }

        openEntry(id) {
            this.saveCurrent(false);
            this.loadEntry(id);
            this.navigate("journal");
            if (window.innerWidth <= 768) $("#journalLayout").classList.remove("mobile-list");
        }

        renderCalendar() {
            const year = this.calendarDate.getFullYear(), month = this.calendarDate.getMonth();
            const first = new Date(year, month, 1);
            const start = new Date(year, month, 1 - first.getDay());
            const monthName = this.calendarDate.toLocaleDateString(undefined, { month: "long", year: "numeric" });
            let html = `<div class="calendar-head"><button class="btn" id="prevMonth"><i class="ph ph-caret-left"></i></button><h2 style="margin:0">${monthName}</h2><div class="settings-actions"><button class="btn" id="calendarQuickCreate"><i class="ph ph-plus"></i>New entry</button><button class="btn" id="nextMonth"><i class="ph ph-caret-right"></i></button></div></div><div class="calendar-grid">`;
            ["Sun","Mon","Tue","Wed","Thu","Fri","Sat"].forEach(day => html += `<div class="calendar-weekday">${day}</div>`);
            for (let i = 0; i < 42; i++) {
                const date = new Date(start); date.setDate(start.getDate() + i);
                const key = localDateKey(date);
                const dayEntries = this.entries.filter(entry => !entry.archived && localDateKey(entry.entryDate || entry.createdAt) === key);
                const isToday = key === localDateKey(new Date());
                html += `<div class="calendar-day ${date.getMonth() !== month ? "muted" : ""} ${isToday ? "today" : ""} ${key === this.selectedCalendarDate ? "selected" : ""}" data-date="${key}"><div class="calendar-day-number">${date.getDate()}</div><div class="day-entries">${dayEntries.slice(0, 3).map(entry => `<div class="day-entry" data-entry-id="${escapeHtml(entry.id)}">${escapeHtml(entry.title || "Untitled")} ${moodInfo(entry.mood)[2]}</div>`).join("")}</div></div>`;
            }
            html += `</div>`;
            $("#calendarContent").innerHTML = html;
            $("#prevMonth").addEventListener("click", () => { this.calendarDate = new Date(year, month - 1, 1); this.renderCalendar(); });
            $("#nextMonth").addEventListener("click", () => { this.calendarDate = new Date(year, month + 1, 1); this.renderCalendar(); });
            $("#calendarQuickCreate").addEventListener("click", () => this.newEntryForDate(this.selectedCalendarDate));
            $$("#calendarContent .day-entry").forEach(item => item.addEventListener("click", event => { event.stopPropagation(); this.openEntry(item.dataset.entryId); }));
            $$("#calendarContent .calendar-day").forEach(item => item.addEventListener("click", () => {
                this.selectedCalendarDate = item.dataset.date;
                $$("#calendarContent .calendar-day").forEach(day => day.classList.toggle("selected", day === item));
            }));
        }
        newEntryForDate(dateKey) {
            this.newEntry(true);
            const entry = this.currentEntry();
            entry.entryDate = dateKey;
            $("#editedTimestamp").textContent = `Entry date ${dateKey}`;
            this.storage.put(entry);
        }

        renderInsights() {
            const entries = this.getVisibleEntries();
            const monthData = {};
            entries.forEach(entry => {
                const d = new Date(entry.entryDate || entry.createdAt);
                const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
                monthData[key] = (monthData[key] || 0) + 1;
            });
            const months = Object.keys(monthData).sort().slice(-6);
            const max = Math.max(1, ...months.map(key => monthData[key]));
            const moodCounts = MOODS.map(item => [item[0], item[2], entries.filter(entry => entry.mood === item[0]).length]);
            $("#insightsContent").innerHTML = `
                <div class="dashboard-grid"><div class="metric-card"><div class="metric-label">Archived</div><div class="metric-value">${this.entries.filter(entry => entry.archived).length}</div></div><div class="metric-card"><div class="metric-label">Favorites</div><div class="metric-value">${entries.filter(entry => entry.favorite).length}</div></div><div class="metric-card"><div class="metric-label">Pinned</div><div class="metric-value">${entries.filter(entry => entry.pinned).length}</div></div><div class="metric-card"><div class="metric-label">Longest streak</div><div class="metric-value">${this.streak().longest} days</div></div></div>
                <div class="dashboard-body"><section class="panel"><h2>Monthly writing activity</h2><div class="mood-bars">${months.length ? months.map(key => `<div class="mood-row"><span>${key}</span><div class="mood-track"><div class="mood-fill" style="width:${monthData[key] / max * 100}%"></div></div><span>${monthData[key]}</span></div>`).join("") : "<p style='color:var(--muted)'>No activity yet.</p>"}</div></section><section class="panel"><h2>Mood distribution</h2><div class="mood-bars">${moodCounts.map(item => `<div class="mood-row"><span>${item[1]}</span><div class="mood-track"><div class="mood-fill" style="width:${item[2] / Math.max(1, entries.length) * 100}%"></div></div><span>${item[2]}</span></div>`).join("")}</div></section></div>`;
        }

        renderFavorites() { this.renderEntryCards("favoritesContent", this.getVisibleEntries().filter(entry => entry.favorite), "No favorite entries"); }
        renderArchive() { this.renderEntryCards("archiveContent", this.entries.filter(entry => entry.archived), "No archived entries"); }
        renderEntryCards(containerId, entries, emptyText) {
            $("#" + containerId).innerHTML = entries.length ? `<div class="cards-grid">${entries.map(entry => `<article class="tag-card" data-entry-id="${escapeHtml(entry.id)}"><h3>${escapeHtml(entry.title || "Untitled Entry")}</h3><p>${formatDate(entry.updatedAt)} · ${this.wordCount(entry)} words · ${moodInfo(entry.mood)[2]}</p></article>`).join("")}</div>` : `<div class="empty-state"><div><i class="ph ph-star"></i><p>${emptyText}</p></div></div>`;
            $$("#" + containerId + " .tag-card").forEach(card => card.addEventListener("click", () => this.openEntry(card.dataset.entryId)));
        }
        renderTags() {
            const tags = [...new Set([...this.entries.flatMap(entry => entry.tags || []), ...this.customTags])].sort();
            $("#tagsContent").innerHTML = `<div style="display:flex;justify-content:flex-end;margin-bottom:12px"><button class="btn" id="addTagButton"><i class="ph ph-plus"></i>Add tag</button></div><div class="cards-grid">${tags.map(tag => {
                const count = this.entries.filter(entry => (entry.tags || []).includes(tag)).length;
                return `<article class="tag-card" data-tag="${escapeHtml(tag)}"><h3>${escapeHtml(tag)}</h3><p>${count} ${count === 1 ? "entry" : "entries"} · Click to filter</p><div class="settings-actions" style="margin-top:12px"><button class="btn" data-tag-action="rename" data-tag-name="${escapeHtml(tag)}">Rename</button><button class="btn danger" data-tag-action="delete" data-tag-name="${escapeHtml(tag)}">Delete</button></div></article>`;
            }).join("")}</div>`;
            $("#addTagButton").addEventListener("click", () => {
                const name = window.prompt("New tag name:");
                if (!name?.trim()) return;
                const tag = name.trim();
                if (!this.customTags.includes(tag)) this.customTags.push(tag);
                this.saveJson("projournalTags", this.customTags);
                this.renderTags();
                this.renderList();
                this.toast(`Tag "${tag}" created`);
            });
            $$("#tagsContent [data-tag]").forEach(card => card.addEventListener("click", event => {
                if (event.target.closest("[data-tag-action]")) return;
                this.navigate("journal");
                $("#tagFilter").value = card.dataset.tag;
                this.renderList();
            }));
            $$("#tagsContent [data-tag-action]").forEach(button => button.addEventListener("click", () => this.manageTag(button.dataset.tagAction, button.dataset.tagName)));
        }
        manageTag(action, oldName) {
            if (action === "delete") {
                if (!window.confirm(`Delete tag "${oldName}" from all entries?`)) return;
                this.entries = this.entries.map(entry => ({ ...entry, tags: (entry.tags || []).filter(tag => tag !== oldName), updatedAt: Date.now() }));
                this.customTags = this.customTags.filter(tag => tag !== oldName);
                this.saveJson("projournalTags", this.customTags);
            } else {
                const newName = window.prompt(`Rename "${oldName}"`, oldName);
                if (!newName?.trim() || newName.trim() === oldName) return;
                const renamed = newName.trim();
                this.entries = this.entries.map(entry => ({ ...entry, tags: [...new Set((entry.tags || []).map(tag => tag === oldName ? renamed : tag))], updatedAt: Date.now() }));
                this.customTags = this.customTags.map(tag => tag === oldName ? renamed : tag);
                this.saveJson("projournalTags", this.customTags);
            }
            this.persistAll(false).then(() => { this.renderTags(); this.renderList(); this.toast("Tags updated"); });
        }

        renderSettings() {
            $("#settingsContent").innerHTML = `
                <div class="settings-grid">
                    <section class="panel settings-row"><div><strong>Theme</strong><p>Switch between light and dark appearance.</p></div><button class="btn" id="settingsTheme">${document.body.classList.contains("dark") ? "Use light theme" : "Use dark theme"}</button></section>
                    <section class="panel settings-row"><div><strong>Backup export</strong><p>Download JSON, Markdown, or text. PDF export opens the print dialog.</p></div><div class="settings-actions"><button class="btn" data-export="json">JSON</button><button class="btn" data-export="md">Markdown</button><button class="btn" data-export="txt">TXT</button><button class="btn" data-export="pdf">PDF</button></div></section>
                    <section class="panel settings-row"><div><strong>Import backup</strong><p>Entries remain local to this browser. Preview and validate before importing.</p></div><button class="btn" id="openImport">Import JSON</button></section>
                    <section class="panel settings-row"><div><strong>Privacy</strong><p>Journal content is stored locally in IndexedDB. No journal text is sent to a server by this app.</p></div></section>
                </div>`;
            $("#settingsTheme").addEventListener("click", () => this.toggleTheme());
            $("#openImport").addEventListener("click", () => $("#importModal").classList.add("open"));
            $$("[data-export]").forEach(button => button.addEventListener("click", () => this.exportData(button.dataset.export)));
        }

        toggleTheme() {
            document.body.classList.toggle("dark");
            const dark = document.body.classList.contains("dark");
            localStorage.setItem("theme", dark ? "dark" : "light");
            $("#themeToggle").innerHTML = dark ? `<i class="ph ph-sun"></i>` : `<i class="ph ph-moon"></i>`;
        }
        loadTheme() {
            const dark = localStorage.getItem("theme") === "dark";
            document.body.classList.toggle("dark", dark);
            $("#themeToggle").innerHTML = dark ? `<i class="ph ph-sun"></i>` : `<i class="ph ph-moon"></i>`;
        }

        exportPrompt() {
            const choice = window.prompt("Export format: json, md, txt, or pdf", "json");
            if (choice) this.exportData(choice.toLowerCase());
        }
        exportData(format) {
            const entries = this.entries;
            if (!entries.length) { this.toast("No entries to export", true); return; }
            if (format === "pdf") { this.togglePreview(); window.print(); return; }
            let content = "", filename = `projournal_backup_${new Date().toISOString().slice(0, 10)}`, mime = "text/plain";
            if (format === "json") { content = JSON.stringify(entries, null, 2); mime = "application/json"; filename += ".json"; }
            if (format === "md") { content = entries.map(entry => `# ${entry.title || "Untitled Entry"}\n\n${entry.text}\n\n---\n`).join("\n"); filename += ".md"; mime = "text/markdown"; }
            if (format === "txt") { content = entries.map(entry => `${entry.title || "Untitled Entry"}\n${entry.text}`).join("\n\n---\n\n"); filename += ".txt"; }
            const url = URL.createObjectURL(new Blob([content], { type: `${mime};charset=utf-8` }));
            const link = document.createElement("a");
            link.href = url; link.download = filename; document.body.appendChild(link); link.click(); link.remove();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
            this.toast(`${format.toUpperCase()} exported`);
        }

        previewImport(file) {
            if (!file) return;
            const reader = new FileReader();
            reader.onload = () => {
                try {
                    const parsed = JSON.parse(reader.result);
                    if (!Array.isArray(parsed)) throw new Error("Backup must contain a JSON array.");
                    this.importEntries = parsed.map(entry => this.normalizeEntry(entry));
                    $("#importPreview").innerHTML = `${this.importEntries.length} valid entries detected.<br>${escapeHtml(this.importEntries.slice(0, 5).map(entry => entry.title || "Untitled").join(", "))}`;
                } catch (error) {
                    this.importEntries = null;
                    $("#importPreview").textContent = `Invalid backup: ${error.message}`;
                }
            };
            reader.readAsText(file);
        }
        closeImport() {
            $("#importModal").classList.remove("open");
            this.importEntries = null;
            $("#importPreview").textContent = "Choose a ProJournal JSON backup.";
        }
        async importBackup(replace) {
            if (!this.importEntries) { this.toast("Choose a valid JSON backup", true); return; }
            if (replace && !window.confirm("Replace all existing journal entries with this backup?")) return;
            const entries = replace ? this.importEntries : this.mergeEntries(this.entries, this.importEntries);
            this.entries = entries;
            await this.persistAll(false);
            this.closeImport();
            this.renderList();
            this.refreshView();
            this.createEntryIfEmpty();
            this.toast(replace ? "Backup restored" : "Entries merged");
        }
        mergeEntries(existing, incoming) {
            const ids = new Set(existing.map(entry => entry.id));
            const merged = [...existing];
            incoming.forEach(entry => {
                if (!ids.has(entry.id)) merged.push(entry);
            });
            return merged;
        }

        toast(message, error = false) {
            const toast = $("#toast");
            toast.textContent = message;
            toast.className = `toast show ${error ? "error" : ""}`;
            clearTimeout(this.toastTimer);
            this.toastTimer = setTimeout(() => toast.className = "toast", 2600);
        }
    }

    document.addEventListener("DOMContentLoaded", () => {
        try { window.proJournal = new ProJournal(); }
        catch (error) { console.error("ProJournal initialization failed:", error); }
    });

    if ("serviceWorker" in navigator) {
        window.addEventListener("load", () => {
            navigator.serviceWorker.register("./service-worker.js").catch(error => {
                console.warn("Offline mode unavailable:", error);
            });
        });
    }
})();
