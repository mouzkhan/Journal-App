const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

global.window = {};
const localValues = new Map();
global.localStorage = {
    getItem(key) { return localValues.has(key) ? localValues.get(key) : null; },
    setItem(key, value) { localValues.set(key, String(value)); },
    removeItem(key) { localValues.delete(key); }
};

const {
    JournalStorage,
    ProJournal,
    blobToBase64,
    buildExport,
    buildPrintHtml,
    decryptBackupEnvelope,
    deriveEncryptionKey,
    encryptBackupEnvelope,
    filterEntries,
    isDateKey,
    localDateKey,
    markdownToSafeHtml,
    parseBackup,
    prepareBackupAttachments,
    validateAttachmentFile,
    validateBackupEntry
} = require("../app.js");

const entry = (id, properties = {}) => ({
    id,
    title: `Entry ${id}`,
    text: "journal text",
    mood: "Neutral",
    category: "Personal",
    tags: [],
    favorite: false,
    pinned: false,
    archived: false,
    draft: false,
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    entryDate: "2023-11-14",
    ...properties
});

function editorHarness(initialEntry) {
    const nodes = new Map();
    const node = selector => {
        if (!nodes.has(selector)) nodes.set(selector, { value: "", textContent: "", innerHTML: "", classList: { toggle() {}, add() {}, remove() {} } });
        return nodes.get(selector);
    };
    global.document = {
        querySelector: node,
        body: { classList: { dark: false, toggle(name, force) { this.dark = force === undefined ? !this.dark : force; }, contains(name) { return this.dark; } } }
    };
    const journal = Object.create(ProJournal.prototype);
    journal.entries = [initialEntry];
    journal.currentId = initialEntry.id;
    journal.selectedMood = initialEntry.mood;
    journal.saveTimer = null;
    journal.saveRequest = 0;
    journal.storage = { put: async saved => { journal.persisted = saved; } };
    journal.updateSaveStatus = status => { journal.status = status; };
    journal.updatePreview = () => {};
    journal.renderList = () => {};
    journal.refreshView = () => {};
    journal.toast = message => { journal.toastMessage = message; };
    node("#titleInput").value = initialEntry.title;
    node("#journalText").value = initialEntry.text;
    node("#tagInput").value = initialEntry.tags.join(", ");
    node("#categoryInput").value = initialEntry.category;
    return { journal, node };
}

function memoryDatabase(initialEntries = []) {
    const data = new Map([
        ["entries", new Map(initialEntries.map(item => [item.id, item]))],
        ["attachments", new Map()]
    ]);
    const database = {
        records: data,
        objectStoreNames: { contains: name => data.has(name) },
        createObjectStore(name, options) {
            if (!data.has(name)) data.set(name, new Map());
            return { createIndex() {} };
        },
        transaction(storeNames) {
            const names = Array.isArray(storeNames) ? storeNames : [storeNames];
            const working = new Map(names.map(name => [name, new Map(data.get(name) || [])]));
            const transaction = { error: null };
            const request = result => {
                const item = { result, onsuccess: null, onerror: null };
                setTimeout(() => item.onsuccess?.(), 0);
                return item;
            };
            transaction.objectStore = name => {
                if (!working.has(name)) throw new Error(`Store ${name} is outside this transaction.`);
                const records = working.get(name);
                return {
                    put(value) { records.set(name === "settings" ? value.key : value.id, value); },
                    add(value) {
                        const key = name === "settings" ? value.key : value.id;
                        if (records.has(key)) throw new Error("Duplicate key.");
                        records.set(key, value);
                    },
                    get(key) { return request(records.get(key)); },
                    getAll() { return request([...records.values()]); },
                    delete(key) { records.delete(key); },
                    clear() { records.clear(); },
                    index(indexName) {
                        return {
                            getAll(value) {
                                return request([...records.values()].filter(item => item[indexName] === value));
                            }
                        };
                    }
                };
            };
            setTimeout(() => {
                names.forEach(name => data.set(name, working.get(name)));
                transaction.oncomplete?.();
            }, 0);
            return transaction;
        }
    };
    return database;
}

const pngBytes = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const pngBlob = () => new Blob([pngBytes], { type: "image/png" });
const fakeFile = (name, type, bytes, declaredSize = bytes.length) => ({
    name,
    type,
    size: declaredSize,
    slice(start, end) { return new Blob([bytes.slice(start, end)]); }
});

test("localStorage persistence supports entry create, read, update, replace and delete", async () => {
    localValues.clear();
    const storage = new JournalStorage();
    await storage.ready;

    await storage.put(entry("one"));
    await storage.put(entry("two"));
    await storage.put(entry("one", { title: "Updated" }));
    assert.equal((await storage.getAll()).length, 2);
    assert.equal((await storage.getAll()).find(item => item.id === "one").title, "Updated");

    await storage.remove("two");
    await storage.replace([entry("three")]);
    assert.deepEqual((await storage.getAll()).map(item => item.id), ["three"]);
});

test("IndexedDB transactions resolve on completion and reject on abort", async () => {
    const records = new Map();
    let abortNext = false;
    const database = {
        objectStoreNames: { contains: () => true },
        transaction() {
            const working = new Map(records);
            const shouldAbort = abortNext;
            abortNext = false;
            const transaction = {
                error: null,
                objectStore() {
                    return {
                        put(value) { working.set(value.id, value); },
                        delete(id) { working.delete(id); },
                        clear() { working.clear(); },
                        getAll() {
                            const request = {};
                            setTimeout(() => {
                                request.result = [...records.values()];
                                request.onsuccess();
                            }, 0);
                            return request;
                        }
                    };
                }
            };
            setTimeout(() => {
                if (shouldAbort) {
                    transaction.error = new Error("simulated abort");
                    if (transaction.onabort) transaction.onabort();
                    return;
                }
                records.clear();
                working.forEach((value, key) => records.set(key, value));
                if (transaction.oncomplete) transaction.oncomplete();
            }, 0);
            return transaction;
        }
    };
    global.window = { indexedDB: true };
    global.indexedDB = {
        open() {
            const request = { result: database };
            setTimeout(() => request.onsuccess(), 0);
            return request;
        }
    };

    try {
        const storage = new JournalStorage();
        await storage.ready;
        await storage.put(entry("indexed"));
        assert.equal((await storage.getAll())[0].id, "indexed");
        abortNext = true;
        await assert.rejects(storage.put(entry("aborted")), /simulated abort/);
        assert.deepEqual([...records.keys()], ["indexed"]);
    } finally {
        global.window = {};
        delete global.indexedDB;
    }
});

test("IndexedDB v1 upgrade adds an attachment store without replacing existing entries", async () => {
    const existing = entry("keep", { title: "Existing data" });
    const database = memoryDatabase([existing]);
    let openedVersion;
    global.window = { indexedDB: true };
    global.indexedDB = {
        open(name, version) {
            openedVersion = version;
            const request = { result: database };
            setTimeout(() => {
                request.onupgradeneeded?.();
                request.onsuccess?.();
            }, 0);
            return request;
        }
    };

    try {
        const storage = new JournalStorage();
        await storage.ready;
        assert.equal(openedVersion, 3);
        assert.equal(await storage.supportsAttachments(), true);
        assert.deepEqual(await storage.getAll(), [existing]);
        assert.deepEqual(await storage.getAllAttachments(), []);
    } finally {
        global.window = {};
        delete global.indexedDB;
    }
});

test("IndexedDB v2 upgrade adds encryption stores without replacing entries or attachments", async () => {
    const existing = entry("v2-entry", { title: "Keep me" });
    const attachment = { id: "v2-attachment", entryId: existing.id, name: "photo.png", type: "image/png", size: pngBytes.length, createdAt: 1, blob: pngBlob() };
    const database = memoryDatabase([existing]);
    database.records.set("attachments", new Map([[attachment.id, attachment]]));
    let openedVersion;
    global.window = { indexedDB: true };
    global.indexedDB = {
        open(name, version) {
            openedVersion = version;
            const request = { result: database };
            setTimeout(() => {
                request.onupgradeneeded?.();
                request.onsuccess?.();
            }, 0);
            return request;
        }
    };

    try {
        const storage = new JournalStorage();
        await storage.ready;
        assert.equal(openedVersion, 3);
        assert.deepEqual(await storage.getAll(), [existing]);
        assert.deepEqual(await storage.getAttachmentsForEntry(existing.id), [attachment]);
        assert.equal(database.objectStoreNames.contains("secureEntries"), true);
    } finally {
        global.window = {};
        delete global.indexedDB;
    }
});

test("encryption migration preserves data, encrypts attachments and preferences, rejects wrong keys, and can be reversed", async () => {
    localValues.clear();
    const metadata = { id: "secure-file", name: "photo.png", type: "image/png", size: pngBytes.length, createdAt: 12 };
    const original = entry("secure-entry", { text: "private journal text", attachments: [metadata] });
    const database = memoryDatabase([original]);
    ["secureEntries", "secureAttachments", "securePreferences", "settings"].forEach(name => database.createObjectStore(name));
    database.createObjectStore("secureAttachments").createIndex("entryId", "entryId", { unique: false });
    const storage = Object.create(JournalStorage.prototype);
    Object.assign(storage, {
        db: database,
        ready: Promise.resolve(true),
        isEncrypted: false,
        cryptoKey: null,
        encryptionConfig: null
    });
    await storage.addAttachment(original, { ...metadata, entryId: original.id, blob: pngBlob() });
    localStorage.setItem("projournalCategories", JSON.stringify(["Private"]));
    localStorage.setItem("projournalTags", JSON.stringify(["personal"]));

    const config = await storage.enableEncryption("journal passphrase", {
        categories: ["Private"],
        tags: ["personal"]
    });
    assert.equal(storage.isEncrypted, true);
    assert.deepEqual(await storage.getAll(), [original]);
    assert.deepEqual((await storage.getPreferences()).categories, ["Private"]);
    assert.equal((await storage.getAttachment(metadata.id)).blob.size, pngBytes.length);
    assert.equal(database.records.get("entries").size, 0);
    assert.equal(database.records.get("attachments").size, 0);
    assert.equal(database.records.get("secureEntries").get(original.id).ciphertext instanceof Uint8Array, true);
    assert.equal(Buffer.from(database.records.get("secureEntries").get(original.id).ciphertext).includes(Buffer.from("private journal text")), false);
    assert.equal(localStorage.getItem("projournalCategories"), null);
    assert.equal(localStorage.getItem("projournalPendingEntry"), null);

    const wrongStorage = Object.create(JournalStorage.prototype);
    Object.assign(wrongStorage, {
        db: database,
        ready: Promise.resolve(true),
        isEncrypted: true,
        encryptionConfig: config,
        cryptoKey: await deriveEncryptionKey("incorrect passphrase", Buffer.from(config.salt, "base64"), config.iterations)
    });

    await assert.rejects(wrongStorage.getAll());

    assert.equal(localStorage.getItem("projournalEncryptedMode"), "1");
    const restored = await storage.disableEncryption();
    assert.deepEqual(restored.entries, [original]);
    assert.deepEqual(restored.preferences.tags, ["personal"]);
    assert.equal(storage.isEncrypted, false);
    assert.deepEqual(await storage.getAll(), [original]);
    assert.equal(database.records.get("secureEntries").size, 0);
    assert.equal(localStorage.getItem("projournalEncryptedMode"), null);
    assert.deepEqual(await storage.getPlainPreferences(), { categories: ["Private"], tags: ["personal"] });
});

test("encrypted storage refuses plaintext localStorage fallback when IndexedDB is unavailable", async () => {
    localValues.clear();
    const storage = Object.create(JournalStorage.prototype);
    Object.assign(storage, { ready: Promise.resolve(false), db: null, isEncrypted: true, cryptoKey: {} });
    await assert.rejects(storage.getAll(), /refusing plaintext fallback/);
    await assert.rejects(storage.put(entry("must-not-leak")), /refusing plaintext fallback/);
    await assert.rejects(storage.replace([entry("must-not-leak")]), /refusing plaintext fallback/);
    assert.equal(localStorage.getItem("journalEntries"), null);
});

test("failed encryption activation leaves plaintext entries and attachments intact", async () => {
    localValues.clear();
    const metadata = { id: "rollback-file", name: "photo.png", type: "image/png", size: pngBytes.length, createdAt: 1 };
    const original = entry("rollback-entry", { text: "must remain available", attachments: [metadata] });
    const database = memoryDatabase([original]);
    ["secureEntries", "secureAttachments", "securePreferences", "settings"].forEach(name => database.createObjectStore(name));
    database.createObjectStore("secureAttachments").createIndex("entryId", "entryId", { unique: false });
    const storage = Object.create(JournalStorage.prototype);
    Object.assign(storage, { db: database, ready: Promise.resolve(true), isEncrypted: false, cryptoKey: null, encryptionConfig: null });
    await storage.addAttachment(original, { ...metadata, entryId: original.id, blob: pngBlob() });
    localStorage.setItem("projournalCategories", JSON.stringify(["Keep"]));
    const originalRemoveItem = localStorage.removeItem;
    localStorage.removeItem = key => {
        if (key === "projournalCategories") throw new Error("simulated localStorage failure");
        originalRemoveItem(key);
    };

    try {
        await assert.rejects(storage.enableEncryption("rollback passphrase", { categories: ["Keep"], tags: [] }), /simulated localStorage failure/);
        assert.equal(storage.isEncrypted, false);
        assert.deepEqual(await storage.getAll(), [original]);
        assert.equal((await storage.getAttachment(metadata.id)).blob.size, pngBytes.length);
        assert.equal(localStorage.getItem("projournalEncryptedMode"), null);
    } finally {
        localStorage.removeItem = originalRemoveItem;
    }
});

test("encrypted mode never writes plaintext editor recovery to localStorage", () => {
    localValues.clear();
    const journal = Object.create(ProJournal.prototype);
    journal.storage = { isEncrypted: true };
    journal.preservePendingEntry();
    assert.equal(localStorage.getItem("projournalPendingEntry"), null);
});

test("encrypted backup authenticates content, rejects wrong passphrases, and restores through encrypted storage", async () => {
    const metadata = { id: "backup-image", name: "memory.png", type: "image/png", size: pngBytes.length, createdAt: 12 };
    const original = entry("backup-entry", { text: "encrypted backup journal body", attachments: [metadata] });
    const backupContent = buildExport([original], "json", new Date("2024-02-01T00:00:00Z"), {
        customCategories: ["Personal"],
        customTags: ["memory"]
    }, [{
        ...metadata,
        entryId: original.id,
        data: await blobToBase64(pngBlob())
    }]).content;
    const envelope = await encryptBackupEnvelope(backupContent, "backup passphrase");
    assert.equal(envelope.encrypted, true);
    assert.equal(envelope.version, 3);
    await assert.rejects(decryptBackupEnvelope(envelope, "wrong passphrase"));
    const tampered = { ...envelope, ciphertext: `${envelope.ciphertext.slice(0, -4)}AAAA` };
    await assert.rejects(decryptBackupEnvelope(tampered, "backup passphrase"));
    const decrypted = await decryptBackupEnvelope(envelope, "backup passphrase");
    const backup = parseBackup(JSON.parse(decrypted));
    const entries = backup.entries.map(item => ({ ...item, attachments: item.attachments || [] }));
    const attachments = prepareBackupAttachments(backup, entries);

    const database = memoryDatabase([entry("existing")]);
    ["secureEntries", "secureAttachments", "securePreferences", "settings"].forEach(name => database.createObjectStore(name));
    database.createObjectStore("secureAttachments").createIndex("entryId", "entryId", { unique: false });
    const storage = Object.create(JournalStorage.prototype);
    Object.assign(storage, {
        db: database,
        ready: Promise.resolve(true),
        isEncrypted: true,
        cryptoKey: await deriveEncryptionKey("journal passphrase", new Uint8Array(16), 100000),
        encryptionConfig: { version: 1 }
    });
    await storage.replaceWithAttachments(entries, attachments, true, { categories: ["Personal"], tags: ["memory"] });
    assert.deepEqual(await storage.getAll(), entries);
    assert.deepEqual(await storage.getPreferences(), { categories: ["Personal"], tags: ["memory"] });
    assert.equal((await storage.getAttachment(metadata.id)).blob.size, pngBytes.length);
});

test("attachment storage supports retrieval, duplication, removal, and entry deletion", async () => {
    const storage = Object.create(JournalStorage.prototype);
    storage.db = memoryDatabase();
    storage.ready = Promise.resolve(true);
    const metadata = { id: "image-1", name: "photo.png", type: "image/png", size: pngBytes.length, createdAt: 1 };
    const original = entry("with-file", { attachments: [metadata] });

    await storage.addAttachment(original, { ...metadata, entryId: original.id, blob: pngBlob() });
    assert.equal((await storage.getAttachment("image-1")).blob.size, pngBytes.length);
    assert.equal((await storage.getAttachmentsForEntry(original.id)).length, 1);

    const copy = await storage.duplicateEntry(original, { ...original, id: "copy", attachments: [] });
    assert.equal(copy.attachments.length, 1);
    assert.notEqual(copy.attachments[0].id, metadata.id);
    assert.equal((await storage.getAttachmentsForEntry("copy")).length, 1);

    const updated = await storage.removeAttachment(original, metadata.id);
    assert.deepEqual(updated.attachments, []);
    assert.equal(await storage.getAttachment(metadata.id), null);
    await storage.remove("copy");
    assert.deepEqual(await storage.getAttachmentsForEntry("copy"), []);
});

test("attachment fallback is explicit and imported attachment IDs are remapped on merge", async () => {
    const storage = Object.create(JournalStorage.prototype);
    storage.db = null;
    storage.ready = Promise.resolve(false);
    assert.equal(await storage.supportsAttachments(), false);
    await assert.rejects(storage.addAttachment(entry("local"), {}), /require IndexedDB/);

    const metadata = { id: "shared-file", name: "photo.png", type: "image/png", size: pngBytes.length, createdAt: 1 };
    const journal = Object.create(ProJournal.prototype);
    const merged = journal.mergeBackupData(
        [entry("same")],
        [entry("same", { attachments: [metadata] })],
        [{ ...metadata, entryId: "same", blob: pngBlob() }]
    );

    assert.equal(merged.entries.length, 2);
    const importedEntry = merged.entries[1];
    assert.notEqual(importedEntry.id, "same");
    assert.notEqual(importedEntry.attachments[0].id, metadata.id);
    assert.equal(merged.attachments[0].entryId, importedEntry.id);
    assert.equal(merged.attachments[0].id, importedEntry.attachments[0].id);
});

test("attachment validation rejects unsupported, oversized, and mismatched files", async () => {
    assert.equal(await validateAttachmentFile(fakeFile("photo.png", "image/png", pngBytes)), true);
    await assert.rejects(validateAttachmentFile(fakeFile("photo.svg", "image/svg+xml", pngBytes)), /Unsupported file type/);
    await assert.rejects(validateAttachmentFile(fakeFile("photo.jpg", "image/png", pngBytes)), /extension/);
    await assert.rejects(validateAttachmentFile(fakeFile("photo.png", "image/png", pngBytes, 10 * 1024 * 1024 + 1)), /limit/);
    await assert.rejects(validateAttachmentFile(fakeFile("spoofed.png", "image/png", Uint8Array.from([0x3c, 0x73, 0x76, 0x67]))), /content/);
});

test("versioned backup encodes attachments and restores validated binary data", async () => {
    const metadata = { id: "image-1", name: "photo.png", type: "image/png", size: pngBytes.length, createdAt: 1 };
    const journalEntry = entry("backup-file", { attachments: [metadata] });
    const payload = {
        ...metadata,
        entryId: journalEntry.id,
        data: await blobToBase64(pngBlob())
    };
    const serialized = buildExport([journalEntry], "json", new Date("2024-02-03T00:00:00Z"), {}, [payload]);
    const backup = parseBackup(JSON.parse(serialized.content));
    const restored = prepareBackupAttachments(backup, [journalEntry]);

    assert.equal(backup.version, 2);
    assert.equal(restored.length, 1);
    assert.deepEqual(new Uint8Array(await restored[0].blob.arrayBuffer()), pngBytes);
    assert.throws(() => prepareBackupAttachments({
        ...backup,
        attachments: [{ ...payload, data: "not-base64" }]
    }, [journalEntry]), /Base64/);
    assert.throws(() => prepareBackupAttachments({
        ...backup,
        attachments: [{ ...payload, entryId: "other" }]
    }, [journalEntry]), /references/);
});

test("backup restore writes entries and binary attachments together", async () => {
    const storage = Object.create(JournalStorage.prototype);
    storage.db = memoryDatabase();
    storage.ready = Promise.resolve(true);
    const metadata = { id: "image-restore", name: "photo.png", type: "image/png", size: pngBytes.length, createdAt: 1 };
    const journalEntry = entry("restored", { attachments: [metadata] });
    const record = { ...metadata, entryId: journalEntry.id, blob: pngBlob() };

    await storage.replaceWithAttachments([journalEntry], [record], true);
    assert.deepEqual((await storage.getAll()).map(item => item.id), ["restored"]);
    assert.equal((await storage.getAttachment(metadata.id)).blob.size, pngBytes.length);
    await storage.replaceWithAttachments([entry("empty")], [], true);
    assert.deepEqual(await storage.getAllAttachments(), []);
});

test("voice transcription is opt-in and remains separate until the user inserts it", () => {
    class Recognition {
        start() { this.onstart(); }
        stop() { this.onend(); }
        abort() { this.onend(); }
    }
    const nodes = new Map();
    const node = selector => {
        if (!nodes.has(selector)) {
            nodes.set(selector, {
                value: "",
                hidden: true,
                disabled: false,
                attributes: {},
                setAttribute(name, value) { this.attributes[name] = value; },
                setRangeText(value, start, end) {
                    this.value = this.value.slice(0, start) + value + this.value.slice(end);
                    this.selectionStart = this.selectionEnd = start + value.length;
                },
                dispatchEvent() {},
                focus() {}
            });
        }
        return nodes.get(selector);
    };
    global.document = { querySelector: node };
    global.window = { SpeechRecognition: Recognition };
    const journal = Object.create(ProJournal.prototype);
    journal.currentId = "voice-entry";
    journal.speechTranscript = "";
    journal.speechTargetEntryId = null;
    journal.speechRecording = false;
    journal.recognition = null;
    journal.queueSave = () => { journal.queued = true; };
    journal.toast = message => { journal.toastMessage = message; };
    node("#journalText").dispatchEvent = () => journal.queueSave();
    node("#journalText").value = "Existing text";
    node("#journalText").selectionStart = node("#journalText").selectionEnd = node("#journalText").value.length;

    assert.equal(journal.startVoiceRecognition(), true);
    assert.equal(journal.speechRecording, true);
    journal.recognition.onresult({
        resultIndex: 0,
        results: [{ isFinal: true, 0: { transcript: "recognized words" } }]
    });
    assert.equal(node("#journalText").value, "Existing text");
    assert.equal(node("#speechDraft").value, "recognized words");
    journal.stopVoiceRecognition();
    node("#speechDraft").value = "edited words";
    journal.insertVoiceTranscript();

    assert.equal(node("#journalText").value, "Existing text\n\nedited words");
    assert.equal(journal.queued, true);
    assert.equal(node("#speechPanel").hidden, true);
    global.window = {};
});

test("voice recognition reports unsupported browsers and microphone errors", () => {
    const nodes = new Map();
    const node = selector => {
        if (!nodes.has(selector)) nodes.set(selector, { value: "", hidden: true, disabled: false, attributes: {}, setAttribute(name, value) { this.attributes[name] = value; } });
        return nodes.get(selector);
    };
    global.document = { querySelector: node };
    global.window = {};
    const journal = Object.create(ProJournal.prototype);
    journal.toast = message => { journal.toastMessage = message; };
    assert.equal(journal.startVoiceRecognition(), false);
    assert.match(node("#speechStatus").textContent, /not supported/);

    class Recognition {
        start() { this.onstart(); }
        stop() { this.onend(); }
        abort() { this.onend(); }
    }
    global.window = { SpeechRecognition: Recognition };
    journal.recognition = null;
    journal.speechRecording = false;
    journal.speechTranscript = "";
    journal.speechErrorMessage = "";
    journal.currentId = null;
    journal.startVoiceRecognition();
    journal.recognition.onerror({ error: "not-allowed" });
    assert.match(node("#speechStatus").textContent, /permission was denied/i);
    assert.match(journal.toastMessage, /permission was denied/i);
    global.window = {};
});

test("app lock stores a salted verifier, rate-limits failures, and accepts only the configured password", async () => {
    localValues.delete("projournalAppLock");
    localValues.delete("projournalLockAttempts");
    const nodes = new Map([
        ["#newLockPassword", { value: "private passphrase" }],
        ["#confirmLockPassword", { value: "private passphrase" }],
        ["#lockIdleMinutes", { value: "5" }]
    ]);
    global.document = {
        querySelector(selector) {
            if (!nodes.has(selector)) nodes.set(selector, { value: "", textContent: "", disabled: false, setAttribute() {} });
            return nodes.get(selector);
        }
    };
    const journal = Object.create(ProJournal.prototype);
    journal.lockConfig = null;
    journal.updateLockButton = () => {};
    journal.resetLockTimer = () => {};
    journal.renderSettings = () => {};
    journal.lockApp = async () => true;
    journal.toast = message => { journal.toastMessage = message; };

    await journal.enableAppLock();
    const stored = localStorage.getItem("projournalAppLock");
    assert.ok(stored);
    assert.equal(stored.includes("private passphrase"), false);
    journal.lockConfig = journal.readLockConfig();

    const rejected = await journal.verifyLockPassphrase("wrong passphrase");
    assert.equal(rejected.valid, false);
    assert.match(rejected.message, /incorrect password/i);
    const accepted = await journal.verifyLockPassphrase("private passphrase");
    assert.equal(accepted.valid, true);

    for (let attempt = 0; attempt < 5; attempt++) journal.recordLockFailure();
    assert.ok(journal.readLockAttempts().blockedUntil > Date.now());
    const throttled = await journal.verifyLockPassphrase("private passphrase");
    assert.equal(throttled.valid, false);
    assert.match(throttled.message, /try again/i);
    localValues.delete("projournalAppLock");
    localValues.delete("projournalLockAttempts");
});

test("autosave persists the latest editor text after its debounce interval", async () => {
    const { journal, node } = editorHarness(entry("autosave"));
    node("#journalText").value = "latest draft text";
    journal.queueSave();
    await new Promise(resolve => setTimeout(resolve, 700));

    assert.equal(journal.persisted.text, "latest draft text");
    assert.equal(journal.persisted.draft, false);
    assert.equal(journal.status, "Saved just now");
});

test("clearing an entry saves an empty recoverable draft", async () => {
    const { journal, node } = editorHarness(entry("empty"));
    node("#titleInput").value = "";
    node("#journalText").value = "";

    assert.equal(await journal.saveCurrent(true), true);
    assert.equal(journal.persisted.text, "");
    assert.equal(journal.persisted.draft, true);
});

test("flag updates flush pending editor text before writing", async () => {
    const { journal, node } = editorHarness(entry("flag"));
    node("#journalText").value = "new text not yet autosaved";
    journal.updateEntryActionButtons = () => {};
    await journal.toggleFlag("favorite");

    assert.equal(journal.persisted.text, "new text not yet autosaved");
    assert.equal(journal.persisted.favorite, true);
});

test("legacy entries migrate when the primary store is empty", async () => {
    let replaced;
    const journal = Object.create(ProJournal.prototype);
    journal.storage = {
        getAll: async () => [],
        getLegacy: () => [{ id: "legacy", title: "Old entry", text: "Preserved" }],
        replace: async items => { replaced = items; }
    };

    await journal.migrateLegacy();
    assert.equal(replaced[0].id, "legacy");
    assert.equal(replaced[0].text, "Preserved");
    assert.equal(replaced[0].entryDate.length, 10);
    assert.deepEqual(replaced[0].attachments, []);
});

test("pending recovery restores unsaved content without discarding it", async () => {
    localValues.set("projournalPendingEntry", JSON.stringify(entry("recovered", { text: "saved from unload" })));
    const journal = Object.create(ProJournal.prototype);
    journal.entries = [];
    journal.toast = message => { journal.message = message; };

    await journal.recoverPendingEntry();
    assert.equal(journal.entries[0].text, "saved from unload");
    assert.match(journal.message, /Recovered/);
    localValues.delete("projournalPendingEntry");
});

test("backup validation rejects malformed fields and dates", () => {
    assert.equal(validateBackupEntry(entry("valid")), true);
    assert.throws(() => validateBackupEntry({ id: "bad", text: 42 }), /text/);
    assert.throws(() => validateBackupEntry({ id: "bad", entryDate: "2023-02-29" }), /YYYY-MM-DD/);
});

test("failed backup replacement leaves the current journal in memory", async () => {
    global.window.confirm = () => true;
    const journal = Object.create(ProJournal.prototype);
    journal.entries = [entry("existing")];
    journal.importEntries = [entry("replacement")];
    journal.currentId = null;
    journal.saveCurrent = async () => true;
    journal.storage = { replace: async () => { throw new Error("quota exceeded"); } };
    journal.toast = message => { journal.message = message; };

    const loggedErrors = [];
    const originalConsoleError = console.error;
    console.error = (...args) => loggedErrors.push(args);
    try {
        await journal.importBackup(true);
    } finally {
        console.error = originalConsoleError;
    }
    assert.deepEqual(journal.entries.map(item => item.id), ["existing"]);
    assert.match(journal.message, /Could not access/);
    assert.equal(loggedErrors.length, 1);
    delete global.window.confirm;
});

test("search trims whitespace and applies tags, date, and archive filters", () => {
    const entries = [
        entry("match", { title: "A Quiet Morning", tags: ["reflection"], entryDate: "2024-01-02" }),
        entry("archived", { title: "A Quiet Evening", archived: true, entryDate: "2024-01-02" }),
        entry("old", { title: "Quiet Memory", tags: ["reflection"], entryDate: "2023-12-31" })
    ];
    const result = filterEntries(entries, {
        query: "  quiet morning  ",
        mood: "",
        category: "",
        tag: "",
        sort: "newest",
        favoriteFilter: "",
        dateFrom: "2024-01-01",
        dateTo: "2024-01-31"
    });

    assert.deepEqual(result.map(item => item.id), ["match"]);
});

test("undo and redo restore prior editor text", () => {
    const textarea = {
        value: "after",
        selectionStart: 0,
        selectionEnd: 0,
        focus() {},
        setRangeText(value) { this.value = value; }
    };
    global.document = { querySelector: selector => selector === "#journalText" ? textarea : {} };
    const journal = Object.create(ProJournal.prototype);
    journal.undoStack = ["before", "after"];
    journal.redoStack = [];
    journal.updateStats = () => {};
    journal.queueSave = () => {};

    journal.formatText("undo");
    assert.equal(textarea.value, "before");
    journal.formatText("redo");
    assert.equal(textarea.value, "after");
});

test("backup export returns valid JSON and rejects unknown formats", () => {
    const entries = [entry("export")];
    const output = buildExport(entries, "json", new Date("2024-02-03T00:00:00Z"), {
        customCategories: ["Personalized"],
        customTags: ["important"]
    });
    const backup = JSON.parse(output.content);

    assert.equal(output.filename, "projournal_backup_2024-02-03.json");
    assert.deepEqual(backup.entries, entries);
    assert.deepEqual(backup.customCategories, ["Personalized"]);
    assert.deepEqual(backup.customTags, ["important"]);
    assert.throws(() => buildExport(entries, "exe"), /Unsupported export format/);
});

test("backup parser accepts legacy arrays and versioned ProJournal metadata", () => {
    assert.deepEqual(parseBackup([entry("legacy")]).customTags, null);
    const parsed = parseBackup({
        format: "ProJournal",
        version: 1,
        entries: [entry("current")],
        customCategories: ["  Personal  ", "Personal"],
        customTags: ["ideas"]
    });

    assert.deepEqual(parsed.customCategories, ["Personal"]);
    assert.deepEqual(parsed.customTags, ["ideas"]);
    assert.throws(() => parseBackup({ format: "ProJournal", version: 2, entries: [] }), /Backup/);
});

test("print export escapes titles and keeps Markdown behind the sanitizer", () => {
    const html = buildPrintHtml(
        [entry("print", { title: "<img src=x onerror=alert(1)>" })],
        { parse: text => `<p>${text}</p>` },
        { sanitize: markup => markup.replace("<img", "&lt;img") }
    );

    assert.match(html, /&lt;img/);
    assert.match(html, /<p>journal text<\/p>/);
    assert.doesNotMatch(html, /<img/);
});

test("calendar date keys remain local and invalid dates are rejected", () => {
    assert.equal(localDateKey("2024-02-29"), "2024-02-29");
    assert.equal(isDateKey("2024-02-29"), true);
    assert.equal(isDateKey("2023-02-29"), false);
});

test("theme preference persists across reloads", () => {
    localValues.clear();
    const { journal } = editorHarness(entry("theme"));
    journal.toggleTheme();
    assert.equal(localStorage.getItem("theme"), "dark");
    journal.loadTheme();
    assert.equal(document.body.classList.contains("dark"), true);
});

test("Markdown is rendered as escaped text when the sanitizer is unavailable", () => {
    const safeHtml = markdownToSafeHtml('<img src=x onerror="alert(1)">', { parse: value => value }, null);
    assert.equal(safeHtml, "&lt;img src=x onerror=&quot;alert(1)&quot;&gt;");
});

test("merge keeps incoming ID collisions as separate entries", () => {
    const journal = Object.create(ProJournal.prototype);
    const merged = journal.mergeEntries([entry("same")], [entry("same", { title: "Imported" })]);

    assert.equal(merged.length, 2);
    assert.notEqual(merged[0].id, merged[1].id);
    assert.equal(merged[1].title, "Imported");
});

test("deployment shell includes live entry point and mobile accessibility hooks", () => {
    const root = path.resolve(__dirname, "..");
    const html = fs.readFileSync(path.join(root, "Journal.html"), "utf8");
    const css = fs.readFileSync(path.join(root, "app.css"), "utf8");
    const manifest = JSON.parse(fs.readFileSync(path.join(root, "manifest.webmanifest"), "utf8"));
    const index = fs.readFileSync(path.join(root, "index.html"), "utf8");

    assert.match(html, /viewport-fit=cover/);
    assert.match(html, /id="appBoot"/);
    assert.match(html, /splash-screen/);
    assert.match(html, /id="sidebarBackdrop"/);
    assert.match(html, /Skip to main content/);
    assert.match(css, /@media \(max-width: 480px\)/);
    assert.match(css, /prefers-reduced-motion/);
    assert.match(css, /env\(safe-area-inset-bottom\)/);
    assert.equal(manifest.start_url, "./Journal.html");
    assert.match(index, /Journal\.html/);
});
