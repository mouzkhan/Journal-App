(() => {
    "use strict";

    const LEGACY_KEY = "journalEntries";
    const RECOVERY_KEY = "projournalPendingEntry";
    const DB_NAME = "ProJournal";
    const STORE_NAME = "entries";
    const ATTACHMENT_STORE = "attachments";
    const SECURE_ENTRY_STORE = "secureEntries";
    const SECURE_ATTACHMENT_STORE = "secureAttachments";
    const SECURE_PREFERENCE_STORE = "securePreferences";
    const SETTINGS_STORE = "settings";
    const DB_VERSION = 3;
    const ENCRYPTION_MARKER_KEY = "projournalEncryptedMode";
    const LOCK_STORAGE_KEY = "projournalAppLock";
    const LOCK_ATTEMPTS_KEY = "projournalLockAttempts";
    const LOCK_KDF_ITERATIONS = 310000;
    const ENCRYPTION_KDF_ITERATIONS = 310000;
    const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
    const MAX_DOCUMENT_BYTES = 25 * 1024 * 1024;
    const MAX_ENTRY_ATTACHMENT_BYTES = 50 * 1024 * 1024;
    const MAX_BACKUP_BYTES = 100 * 1024 * 1024;
    const ATTACHMENT_TYPES = {
        "image/jpeg": [".jpg", ".jpeg"],
        "image/png": [".png"],
        "image/webp": [".webp"],
        "image/gif": [".gif"],
        "application/pdf": [".pdf"],
        "text/plain": [".txt"],
        "text/csv": [".csv"],
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document": [".docx"]
    };
    const CATEGORIES = ["Personal", "Work", "Study", "Ideas", "Goals", "Gratitude", "Travel"];
    const MOODS = [
        ["Happy", "Happy", "😄"], ["Excited", "Excited", "🤩"], ["Calm", "Calm", "😌"],
        ["Grateful", "Grateful", "🙏"], ["Neutral", "Neutral", "😐"], ["Anxious", "Anxious", "😟"],
        ["Sad", "Sad", "😔"], ["Frustrated", "Frustrated", "😤"], ["Tired", "Tired", "😴"]
    ];
    const WRITING_PROMPTS = [
        "What is one small moment from today you want to remember?",
        "What has been taking up the most space in your thoughts lately?",
        "What is something you handled better than you expected?",
        "What would make tomorrow feel a little easier?",
        "Name something you are grateful for and why it matters to you.",
        "What is a recent challenge teaching you about yourself?"
    ];

    class JournalStorage {
        constructor() {
            this.db = null;
            this.isEncrypted = false;
            this.cryptoKey = null;
            this.encryptionConfig = null;
            this.ready = this.open();
        }
        open() {
            return new Promise(resolve => {
                if (!("indexedDB" in window)) return resolve(false);
                const request = indexedDB.open(DB_NAME, DB_VERSION);
                request.onupgradeneeded = () => {
                    const db = request.result;
                    if (!db.objectStoreNames.contains(STORE_NAME)) db.createObjectStore(STORE_NAME, { keyPath: "id" });
                    if (!db.objectStoreNames.contains(ATTACHMENT_STORE)) {
                        const store = db.createObjectStore(ATTACHMENT_STORE, { keyPath: "id" });
                        store.createIndex("entryId", "entryId", { unique: false });
                    }
                    if (!db.objectStoreNames.contains(SECURE_ENTRY_STORE)) db.createObjectStore(SECURE_ENTRY_STORE, { keyPath: "id" });
                    if (!db.objectStoreNames.contains(SECURE_ATTACHMENT_STORE)) {
                        const store = db.createObjectStore(SECURE_ATTACHMENT_STORE, { keyPath: "id" });
                        store.createIndex("entryId", "entryId", { unique: false });
                    }
                    if (!db.objectStoreNames.contains(SECURE_PREFERENCE_STORE)) db.createObjectStore(SECURE_PREFERENCE_STORE, { keyPath: "id" });
                    if (!db.objectStoreNames.contains(SETTINGS_STORE)) db.createObjectStore(SETTINGS_STORE, { keyPath: "key" });
                };
                request.onsuccess = () => {
                    this.db = request.result;
                    this.db.onversionchange = () => this.db.close();
                    resolve(true);
                };
                request.onerror = () => {
                    console.warn("IndexedDB unavailable; using localStorage:", request.error);
                    resolve(false);
                };
                request.onblocked = () => {
                    console.warn("IndexedDB open was blocked; using localStorage.");
                    resolve(false);
                };
            });
        }

        async getAll() {
            await this.ready;
            if (this.isEncrypted && !this.db) throw new Error("Encrypted journal storage is unavailable; refusing plaintext fallback.");
            if (!this.db) return this.getLegacy();
            if (this.isEncrypted) {
                if (!this.cryptoKey) throw new Error("Unlock the encrypted journal before reading entries.");
                const records = await this.readAllRecords(SECURE_ENTRY_STORE);
                return Promise.all(records.map(record => decryptJsonRecord(this.cryptoKey, "entry", record)));
            }
            return new Promise((resolve, reject) => {
                const request = this.db.transaction(STORE_NAME, "readonly").objectStore(STORE_NAME).getAll();
                request.onsuccess = () => resolve(request.result || []);
                request.onerror = () => reject(request.error);
            });
        }
        async readAllRecords(storeName) {
            return new Promise((resolve, reject) => {
                const request = this.db.transaction(storeName, "readonly").objectStore(storeName).getAll();
                request.onsuccess = () => resolve(request.result || []);
                request.onerror = () => reject(request.error);
            });
        }
        async readRecord(storeName, id) {
            return new Promise((resolve, reject) => {
                const request = this.db.transaction(storeName, "readonly").objectStore(storeName).get(id);
                request.onsuccess = () => resolve(request.result || null);
                request.onerror = () => reject(request.error);
            });
        }
        async getEncryptionConfig() {
            await this.ready;
            if (!this.db || !this.db.objectStoreNames.contains(SETTINGS_STORE)) return null;
            const setting = await this.readRecord(SETTINGS_STORE, "encryption");
            return setting?.value || null;
        }
        async getPlainPreferences() {
            await this.ready;
            if (!this.db || !this.db.objectStoreNames.contains(SETTINGS_STORE)) return null;
            const setting = await this.readRecord(SETTINGS_STORE, "plainPreferences");
            return setting?.value || null;
        }
        async updateEncryptionConfig(config) {
            await this.ready;
            if (!this.isEncrypted || !this.cryptoKey) throw new Error("Unlock the encrypted journal before changing its settings.");
            return new Promise((resolve, reject) => {
                const transaction = this.db.transaction(SETTINGS_STORE, "readwrite");
                transaction.objectStore(SETTINGS_STORE).put({ key: "encryption", value: config });
                transaction.oncomplete = () => resolve();
                transaction.onerror = () => reject(transaction.error);
                transaction.onabort = () => reject(transaction.error || new Error("Encryption settings update was aborted."));
            });
        }
        async recoverEncryptionMigrationPreferences() {
            await this.ready;
            if (!this.db || !this.db.objectStoreNames.contains(SETTINGS_STORE)) return;
            const [encryption, pending] = await Promise.all([
                this.readRecord(SETTINGS_STORE, "encryption"),
                this.readRecord(SETTINGS_STORE, "migrationPreferences")
            ]);
            if (encryption?.value) return;
            if (pending?.value) {
                const preferences = pending.value;
                if (!localStorage.getItem("projournalCategories")) localStorage.setItem("projournalCategories", JSON.stringify(preferences.categories || []));
                if (!localStorage.getItem("projournalTags")) localStorage.setItem("projournalTags", JSON.stringify(preferences.tags || []));
                await new Promise((resolve, reject) => {
                    const transaction = this.db.transaction(SETTINGS_STORE, "readwrite");
                    transaction.objectStore(SETTINGS_STORE).delete("migrationPreferences");
                    transaction.oncomplete = () => resolve();
                    transaction.onerror = () => reject(transaction.error);
                    transaction.onabort = () => reject(transaction.error || new Error("Preference recovery was aborted."));
                });
            }
            try { localStorage.removeItem(ENCRYPTION_MARKER_KEY); }
            catch (error) { console.warn("Could not clear the encryption recovery marker:", error); }
        }
        async putPreferences(preferences) {
            await this.ready;
            if (this.isEncrypted && !this.db) throw new Error("Encrypted journal storage is unavailable; preferences were not saved.");
            if (!this.isEncrypted || !this.cryptoKey) throw new Error("Encrypted preferences require an unlocked encrypted journal.");
            const record = await encryptJsonRecord(this.cryptoKey, "preferences", "journal", preferences);
            return new Promise((resolve, reject) => {
                const transaction = this.db.transaction(SECURE_PREFERENCE_STORE, "readwrite");
                transaction.objectStore(SECURE_PREFERENCE_STORE).put(record);
                transaction.oncomplete = () => resolve();
                transaction.onerror = () => reject(transaction.error);
                transaction.onabort = () => reject(transaction.error || new Error("Encrypted preferences save was aborted."));
            });
        }
        async getPreferences() {
            await this.ready;
            if (this.isEncrypted && !this.db) throw new Error("Encrypted journal storage is unavailable.");
            if (!this.isEncrypted || !this.cryptoKey) throw new Error("Unlock the encrypted journal before reading preferences.");
            const record = await this.readRecord(SECURE_PREFERENCE_STORE, "journal");
            return record ? decryptJsonRecord(this.cryptoKey, "preferences", record) : { categories: [], tags: [] };
        }
        async encryptAttachmentRecord(attachment, key = this.cryptoKey) {
            const { id, entryId, name, type, size, createdAt, blob } = attachment;
            const metadata = await encryptBytes(
                key,
                new TextEncoder().encode(JSON.stringify({ name, type, size, createdAt })),
                `attachment-metadata:${id}`
            );
            const content = await encryptBytes(
                key,
                new Uint8Array(await blob.arrayBuffer()),
                `attachment-content:${id}`
            );
            return {
                id,
                entryId,
                metadataIv: metadata.iv,
                encryptedMetadata: metadata.ciphertext,
                contentIv: content.iv,
                encryptedContent: content.ciphertext
            };
        }
        async decryptAttachmentRecord(record, key = this.cryptoKey) {
            const metadata = JSON.parse(new TextDecoder().decode(await decryptBytes(
                key,
                record.metadataIv,
                record.encryptedMetadata,
                `attachment-metadata:${record.id}`
            )));
            const bytes = await decryptBytes(
                key,
                record.contentIv,
                record.encryptedContent,
                `attachment-content:${record.id}`
            );
            if (bytes.length !== metadata.size) throw new Error(`Attachment "${metadata.name}" failed its integrity check.`);
            return {
                id: record.id,
                entryId: record.entryId,
                ...metadata,
                blob: new Blob([bytes], { type: metadata.type })
            };
        }
        async enableEncryption(passphrase, preferences) {
            await this.ready;
            if (!this.db || !this.db.objectStoreNames.contains(SECURE_ENTRY_STORE)) {
                throw new Error("Client-side encryption requires IndexedDB; it cannot be enabled in localStorage fallback mode.");
            }
            if (await this.getEncryptionConfig()) throw new Error("Journal encryption is already enabled.");
            if (typeof passphrase !== "string" || passphrase.length < 12) {
                throw new Error("Encryption passphrases must be at least 12 characters.");
            }
            if (!globalThis.crypto?.getRandomValues || !globalThis.crypto?.subtle) {
                throw new Error("Web Crypto is unavailable; encryption cannot be enabled in this browser context.");
            }
            const entries = await this.getAll();
            const attachments = await this.getAllAttachments();
            const salt = crypto.getRandomValues(new Uint8Array(16));
            const key = await deriveEncryptionKey(passphrase, salt, ENCRYPTION_KDF_ITERATIONS);
            const check = await encryptBytes(key, new TextEncoder().encode("ProJournal encryption key check"), "ProJournal:encryption-check:v1");
            const config = {
                version: 1,
                salt: bytesToBase64(salt),
                iterations: ENCRYPTION_KDF_ITERATIONS,
                checkIv: bytesToBase64(check.iv),
                checkCiphertext: bytesToBase64(check.ciphertext),
                idleMinutes: 5
            };
            const encryptedEntries = await Promise.all(entries.map(entry => encryptJsonRecord(key, "entry", entry.id, entry)));
            const encryptedAttachments = await Promise.all(attachments.map(attachment => this.encryptAttachmentRecord(attachment, key)));
            const encryptedPreferences = await encryptJsonRecord(key, "preferences", "journal", preferences);
            const rawPreferences = {
                categories: localStorage.getItem("projournalCategories"),
                tags: localStorage.getItem("projournalTags"),
                legacy: localStorage.getItem(LEGACY_KEY),
                recovery: localStorage.getItem(RECOVERY_KEY),
                encryptionMarker: localStorage.getItem(ENCRYPTION_MARKER_KEY)
            };
            await new Promise((resolve, reject) => {
                const transaction = this.db.transaction([SECURE_ENTRY_STORE, SECURE_ATTACHMENT_STORE, SECURE_PREFERENCE_STORE, SETTINGS_STORE], "readwrite");
                const entryStore = transaction.objectStore(SECURE_ENTRY_STORE);
                entryStore.clear();
                encryptedEntries.forEach(record => entryStore.put(record));
                const attachmentStore = transaction.objectStore(SECURE_ATTACHMENT_STORE);
                attachmentStore.clear();
                encryptedAttachments.forEach(record => attachmentStore.put(record));
                const preferenceStore = transaction.objectStore(SECURE_PREFERENCE_STORE);
                preferenceStore.clear();
                preferenceStore.put(encryptedPreferences);
                transaction.objectStore(SETTINGS_STORE).put({ key: "migrationPreferences", value: preferences });
                transaction.oncomplete = () => resolve();
                transaction.onerror = () => reject(transaction.error);
                transaction.onabort = () => reject(transaction.error || new Error("Encryption staging was aborted."));
            });
            try {
                const decryptedEntries = await Promise.all(encryptedEntries.map(record => decryptJsonRecord(key, "entry", record)));
                if (decryptedEntries.some((entry, index) => JSON.stringify(entry) !== JSON.stringify(entries[index]))) {
                    throw new Error("Encrypted entry verification failed; original data was not changed.");
                }
                for (let index = 0; index < encryptedAttachments.length; index++) {
                    const decrypted = await this.decryptAttachmentRecord(encryptedAttachments[index], key);
                    const [expected, actual] = await Promise.all([
                        attachments[index].blob.arrayBuffer(),
                        decrypted.blob.arrayBuffer()
                    ]);
                    const expectedMetadata = (({ id, entryId, name, type, size, createdAt }) => ({ id, entryId, name, type, size, createdAt }))(attachments[index]);
                    const actualMetadata = (({ id, entryId, name, type, size, createdAt }) => ({ id, entryId, name, type, size, createdAt }))(decrypted);
                    const expectedBytes = new Uint8Array(expected);
                    const actualBytes = new Uint8Array(actual);
                    if (JSON.stringify(actualMetadata) !== JSON.stringify(expectedMetadata) ||
                        expectedBytes.length !== actualBytes.length ||
                        expectedBytes.some((byte, byteIndex) => byte !== actualBytes[byteIndex])) {
                        throw new Error("Encrypted attachment verification failed; original data was not changed.");
                    }
                }
                const decryptedPreferences = await decryptJsonRecord(key, "preferences", encryptedPreferences);
                if (JSON.stringify(decryptedPreferences) !== JSON.stringify(preferences)) {
                    throw new Error("Encrypted preference verification failed; original data was not changed.");
                }
                localStorage.setItem(ENCRYPTION_MARKER_KEY, "1");
                localStorage.removeItem("projournalCategories");
                localStorage.removeItem("projournalTags");
                localStorage.removeItem(LEGACY_KEY);
                localStorage.removeItem(RECOVERY_KEY);
                await new Promise((resolve, reject) => {
                    const transaction = this.db.transaction([STORE_NAME, ATTACHMENT_STORE, SETTINGS_STORE], "readwrite");
                    transaction.objectStore(STORE_NAME).clear();
                    transaction.objectStore(ATTACHMENT_STORE).clear();
                    transaction.objectStore(SETTINGS_STORE).put({ key: "encryption", value: config });
                    transaction.objectStore(SETTINGS_STORE).delete("migrationPreferences");
                    transaction.objectStore(SETTINGS_STORE).delete("plainPreferences");
                    transaction.oncomplete = () => resolve();
                    transaction.onerror = () => reject(transaction.error);
                    transaction.onabort = () => reject(transaction.error || new Error("Encryption activation was aborted."));
                });
            } catch (error) {
                const restore = (keyName, value) => {
                    if (value === null) localStorage.removeItem(keyName);
                    else localStorage.setItem(keyName, value);
                };
                try {
                    restore("projournalCategories", rawPreferences.categories);
                    restore("projournalTags", rawPreferences.tags);
                    restore(LEGACY_KEY, rawPreferences.legacy);
                    restore(RECOVERY_KEY, rawPreferences.recovery);
                    restore(ENCRYPTION_MARKER_KEY, rawPreferences.encryptionMarker);
                } catch (restoreError) {
                    console.error("Could not restore pre-encryption local preferences:", restoreError);
                }
                this.cryptoKey = null;
                throw error;
            }
            this.encryptionConfig = config;
            this.cryptoKey = key;
            this.isEncrypted = true;
            try {
                localStorage.removeItem(LOCK_STORAGE_KEY);
                localStorage.removeItem(LOCK_ATTEMPTS_KEY);
            } catch (error) {
                console.warn("Could not remove the convenience app-lock settings:", error);
            }
            return config;
        }
        async disableEncryption() {
            await this.ready;
            if (!this.isEncrypted || !this.cryptoKey || !this.db) {
                throw new Error("Unlock the encrypted journal before disabling encryption.");
            }
            const [entries, attachments, preferences] = await Promise.all([
                this.getAll(),
                this.getAllAttachments(),
                this.getPreferences()
            ]);
            await new Promise((resolve, reject) => {
                const transaction = this.db.transaction([
                    STORE_NAME, ATTACHMENT_STORE, SECURE_ENTRY_STORE,
                    SECURE_ATTACHMENT_STORE, SECURE_PREFERENCE_STORE, SETTINGS_STORE
                ], "readwrite");
                const entryStore = transaction.objectStore(STORE_NAME);
                entryStore.clear();
                entries.forEach(entry => entryStore.put(entry));
                const attachmentStore = transaction.objectStore(ATTACHMENT_STORE);
                attachmentStore.clear();
                attachments.forEach(attachment => attachmentStore.put(attachment));
                transaction.objectStore(SECURE_ENTRY_STORE).clear();
                transaction.objectStore(SECURE_ATTACHMENT_STORE).clear();
                transaction.objectStore(SECURE_PREFERENCE_STORE).clear();
                transaction.objectStore(SETTINGS_STORE).delete("encryption");
                transaction.objectStore(SETTINGS_STORE).put({ key: "plainPreferences", value: preferences });
                transaction.oncomplete = () => resolve();
                transaction.onerror = () => reject(transaction.error);
                transaction.onabort = () => reject(transaction.error || new Error("Encryption removal was aborted."));
            });
            this.isEncrypted = false;
            this.cryptoKey = null;
            this.encryptionConfig = null;
            try { localStorage.removeItem(ENCRYPTION_MARKER_KEY); }
            catch (error) { console.warn("Could not clear the encryption recovery marker:", error); }
            return { entries, attachments, preferences };
        }
        async supportsAttachments() {
            await this.ready;
            if (this.isEncrypted && !this.db) throw new Error("Encrypted journal storage is unavailable.");
            return Boolean(this.db && this.db.objectStoreNames.contains(ATTACHMENT_STORE));
        }
        async getAttachment(id) {
            await this.ready;
            if (this.isEncrypted && !this.db) throw new Error("Encrypted journal storage is unavailable.");
            if (!this.db) return null;
            if (this.isEncrypted) {
                if (!this.cryptoKey) throw new Error("Unlock the encrypted journal before reading attachments.");
                const record = await this.readRecord(SECURE_ATTACHMENT_STORE, id);
                return record ? this.decryptAttachmentRecord(record) : null;
            }
            return new Promise((resolve, reject) => {
                const request = this.db.transaction(ATTACHMENT_STORE, "readonly").objectStore(ATTACHMENT_STORE).get(id);
                request.onsuccess = () => resolve(request.result || null);
                request.onerror = () => reject(request.error);
            });
        }
        async getAttachmentsForEntry(entryId) {
            await this.ready;
            if (this.isEncrypted && !this.db) throw new Error("Encrypted journal storage is unavailable.");
            if (!this.db) return [];
            if (this.isEncrypted) {
                if (!this.cryptoKey) throw new Error("Unlock the encrypted journal before reading attachments.");
                const records = await new Promise((resolve, reject) => {
                    const request = this.db.transaction(SECURE_ATTACHMENT_STORE, "readonly").objectStore(SECURE_ATTACHMENT_STORE).index("entryId").getAll(entryId);
                    request.onsuccess = () => resolve(request.result || []);
                    request.onerror = () => reject(request.error);
                });
                return Promise.all(records.map(record => this.decryptAttachmentRecord(record)));
            }
            return new Promise((resolve, reject) => {
                const request = this.db.transaction(ATTACHMENT_STORE, "readonly").objectStore(ATTACHMENT_STORE).index("entryId").getAll(entryId);
                request.onsuccess = () => resolve(request.result || []);
                request.onerror = () => reject(request.error);
            });
        }
        async getAllAttachments() {
            await this.ready;
            if (this.isEncrypted && !this.db) throw new Error("Encrypted journal storage is unavailable.");
            if (!this.db) return [];
            if (this.isEncrypted) {
                if (!this.cryptoKey) throw new Error("Unlock the encrypted journal before reading attachments.");
                const records = await this.readAllRecords(SECURE_ATTACHMENT_STORE);
                return Promise.all(records.map(record => this.decryptAttachmentRecord(record)));
            }
            return new Promise((resolve, reject) => {
                const request = this.db.transaction(ATTACHMENT_STORE, "readonly").objectStore(ATTACHMENT_STORE).getAll();
                request.onsuccess = () => resolve(request.result || []);
                request.onerror = () => reject(request.error);
            });
        }
        async put(entry) {
            await this.ready;
            if (this.isEncrypted && !this.db) throw new Error("Encrypted journal storage is unavailable; refusing plaintext fallback.");
            if (!this.db) {
                const entries = await this.getLegacy();
                const index = entries.findIndex(item => item.id === entry.id);
                if (index >= 0) entries[index] = entry; else entries.push(entry);
                localStorage.setItem(LEGACY_KEY, JSON.stringify(entries));
                return;
            }
            if (this.isEncrypted) {
                if (!this.cryptoKey) throw new Error("Unlock the encrypted journal before saving entries.");
                const record = await encryptJsonRecord(this.cryptoKey, "entry", entry.id, entry);
                return new Promise((resolve, reject) => {
                    const transaction = this.db.transaction(SECURE_ENTRY_STORE, "readwrite");
                    transaction.objectStore(SECURE_ENTRY_STORE).put(record);
                    transaction.oncomplete = () => resolve();
                    transaction.onerror = () => reject(transaction.error);
                    transaction.onabort = () => reject(transaction.error || new Error("Encrypted entry save was aborted."));
                });
            }
            return new Promise((resolve, reject) => {
                const transaction = this.db.transaction(STORE_NAME, "readwrite");
                transaction.objectStore(STORE_NAME).put(entry);
                transaction.oncomplete = () => resolve();
                transaction.onerror = () => reject(transaction.error);
                transaction.onabort = () => reject(transaction.error || new Error("IndexedDB write was aborted."));
            });
        }
        async remove(id) {
            await this.ready;
            if (this.isEncrypted && !this.db) throw new Error("Encrypted journal storage is unavailable; refusing plaintext fallback.");
            if (!this.db) {
                const entries = await this.getLegacy();
                localStorage.setItem(LEGACY_KEY, JSON.stringify(entries.filter(item => item.id !== id)));
                return;
            }
            if (this.isEncrypted) {
                if (!this.cryptoKey) throw new Error("Unlock the encrypted journal before deleting entries.");
                const attachments = await new Promise((resolve, reject) => {
                    const request = this.db.transaction(SECURE_ATTACHMENT_STORE, "readonly").objectStore(SECURE_ATTACHMENT_STORE).index("entryId").getAll(id);
                    request.onsuccess = () => resolve(request.result || []);
                    request.onerror = () => reject(request.error);
                });
                return new Promise((resolve, reject) => {
                    const transaction = this.db.transaction([SECURE_ENTRY_STORE, SECURE_ATTACHMENT_STORE], "readwrite");
                    transaction.objectStore(SECURE_ENTRY_STORE).delete(id);
                    const attachmentStore = transaction.objectStore(SECURE_ATTACHMENT_STORE);
                    attachments.forEach(attachment => attachmentStore.delete(attachment.id));
                    transaction.oncomplete = () => resolve();
                    transaction.onerror = () => reject(transaction.error);
                    transaction.onabort = () => reject(transaction.error || new Error("Encrypted entry delete was aborted."));
                });
            }
            const attachments = await this.getAttachmentsForEntry(id);
            return new Promise((resolve, reject) => {
                const transaction = this.db.transaction([STORE_NAME, ATTACHMENT_STORE], "readwrite");
                transaction.objectStore(STORE_NAME).delete(id);
                const attachmentStore = transaction.objectStore(ATTACHMENT_STORE);
                attachments.forEach(attachment => attachmentStore.delete(attachment.id));
                transaction.oncomplete = () => resolve();
                transaction.onerror = () => reject(transaction.error);
                transaction.onabort = () => reject(transaction.error || new Error("IndexedDB delete was aborted."));
            });
        }
        async addAttachment(entry, attachment) {
            await this.ready;
            if (this.isEncrypted && !this.db) throw new Error("Encrypted journal storage is unavailable.");
            if (!this.db || !this.db.objectStoreNames.contains(ATTACHMENT_STORE)) {
                throw new Error("Attachments require IndexedDB; they are unavailable in localStorage fallback mode.");
            }
            if (attachment.entryId !== entry.id || !(entry.attachments || []).some(item => item.id === attachment.id)) {
                throw new Error("Attachment metadata does not match the journal entry.");
            }
            if (this.isEncrypted) {
                if (!this.cryptoKey) throw new Error("Unlock the encrypted journal before saving attachments.");
                const [entryRecord, attachmentRecord] = await Promise.all([
                    encryptJsonRecord(this.cryptoKey, "entry", entry.id, entry),
                    this.encryptAttachmentRecord(attachment)
                ]);
                return new Promise((resolve, reject) => {
                    const transaction = this.db.transaction([SECURE_ENTRY_STORE, SECURE_ATTACHMENT_STORE], "readwrite");
                    transaction.objectStore(SECURE_ENTRY_STORE).put(entryRecord);
                    transaction.objectStore(SECURE_ATTACHMENT_STORE).add(attachmentRecord);
                    transaction.oncomplete = () => resolve();
                    transaction.onerror = () => reject(transaction.error);
                    transaction.onabort = () => reject(transaction.error || new Error("Encrypted attachment save was aborted."));
                });
            }
            return new Promise((resolve, reject) => {
                const transaction = this.db.transaction([STORE_NAME, ATTACHMENT_STORE], "readwrite");
                transaction.objectStore(STORE_NAME).put(entry);
                transaction.objectStore(ATTACHMENT_STORE).add(attachment);
                transaction.oncomplete = () => resolve();
                transaction.onerror = () => reject(transaction.error);
                transaction.onabort = () => reject(transaction.error || new Error("Attachment save was aborted."));
            });
        }
        async removeAttachment(entry, attachmentId) {
            await this.ready;
            if (!this.db) throw new Error("Attachments require IndexedDB.");
            const existing = await this.getAttachment(attachmentId);
            if (!existing || existing.entryId !== entry.id) throw new Error("Attachment does not belong to this journal entry.");
            const updated = { ...entry, attachments: (entry.attachments || []).filter(item => item.id !== attachmentId) };
            if (this.isEncrypted) {
                if (!this.cryptoKey) throw new Error("Unlock the encrypted journal before removing attachments.");
                const record = await encryptJsonRecord(this.cryptoKey, "entry", entry.id, updated);
                return new Promise((resolve, reject) => {
                    const transaction = this.db.transaction([SECURE_ENTRY_STORE, SECURE_ATTACHMENT_STORE], "readwrite");
                    transaction.objectStore(SECURE_ENTRY_STORE).put(record);
                    transaction.objectStore(SECURE_ATTACHMENT_STORE).delete(attachmentId);
                    transaction.oncomplete = () => resolve(updated);
                    transaction.onerror = () => reject(transaction.error);
                    transaction.onabort = () => reject(transaction.error || new Error("Encrypted attachment removal was aborted."));
                });
            }
            return new Promise((resolve, reject) => {
                const transaction = this.db.transaction([STORE_NAME, ATTACHMENT_STORE], "readwrite");
                transaction.objectStore(STORE_NAME).put(updated);
                transaction.objectStore(ATTACHMENT_STORE).delete(attachmentId);
                transaction.oncomplete = () => resolve(updated);
                transaction.onerror = () => reject(transaction.error);
                transaction.onabort = () => reject(transaction.error || new Error("Attachment removal was aborted."));
            });
        }
        async duplicateEntry(entry, copy) {
            await this.ready;
            if (this.isEncrypted && !this.db) throw new Error("Encrypted journal storage is unavailable; refusing plaintext fallback.");
            const attachments = this.db ? await this.getAttachmentsForEntry(entry.id) : [];
            if (!this.db && entry.attachments?.length) throw new Error("Attachments cannot be duplicated because IndexedDB is unavailable.");
            if (attachments.length !== (entry.attachments || []).length) throw new Error("One or more attachments are unavailable; the entry was not duplicated.");
            const copies = attachments.map(attachment => ({
                ...attachment,
                id: uid(),
                entryId: copy.id,
                createdAt: Date.now()
            }));
            copy.attachments = copies.map(({ blob, ...metadata }) => metadata);
            if (!this.db) {
                await this.put(copy);
                return copy;
            }
            if (this.isEncrypted) {
                if (!this.cryptoKey) throw new Error("Unlock the encrypted journal before duplicating entries.");
                const [entryRecord, attachmentRecords] = await Promise.all([
                    encryptJsonRecord(this.cryptoKey, "entry", copy.id, copy),
                    Promise.all(copies.map(attachment => this.encryptAttachmentRecord(attachment)))
                ]);
                return new Promise((resolve, reject) => {
                    const transaction = this.db.transaction([SECURE_ENTRY_STORE, SECURE_ATTACHMENT_STORE], "readwrite");
                    transaction.objectStore(SECURE_ENTRY_STORE).put(entryRecord);
                    const attachmentStore = transaction.objectStore(SECURE_ATTACHMENT_STORE);
                    attachmentRecords.forEach(attachment => attachmentStore.add(attachment));
                    transaction.oncomplete = () => resolve(copy);
                    transaction.onerror = () => reject(transaction.error);
                    transaction.onabort = () => reject(transaction.error || new Error("Encrypted entry duplication was aborted."));
                });
            }
            return new Promise((resolve, reject) => {
                const transaction = this.db.transaction([STORE_NAME, ATTACHMENT_STORE], "readwrite");
                transaction.objectStore(STORE_NAME).put(copy);
                const attachmentStore = transaction.objectStore(ATTACHMENT_STORE);
                copies.forEach(attachment => attachmentStore.add(attachment));
                transaction.oncomplete = () => resolve(copy);
                transaction.onerror = () => reject(transaction.error);
                transaction.onabort = () => reject(transaction.error || new Error("Entry duplication was aborted."));
            });
        }
        async replace(entries) {
            await this.ready;
            if (this.isEncrypted && !this.db) throw new Error("Encrypted journal storage is unavailable; refusing plaintext fallback.");
            if (!this.db) { localStorage.setItem(LEGACY_KEY, JSON.stringify(entries)); return; }
            if (this.isEncrypted) {
                if (!this.cryptoKey) throw new Error("Unlock the encrypted journal before replacing entries.");
                const records = await Promise.all(entries.map(entry => encryptJsonRecord(this.cryptoKey, "entry", entry.id, entry)));
                return new Promise((resolve, reject) => {
                    const transaction = this.db.transaction(SECURE_ENTRY_STORE, "readwrite");
                    const store = transaction.objectStore(SECURE_ENTRY_STORE);
                    store.clear();
                    records.forEach(record => store.put(record));
                    transaction.oncomplete = () => resolve();
                    transaction.onerror = () => reject(transaction.error);
                    transaction.onabort = () => reject(transaction.error || new Error("Encrypted entry replacement was aborted."));
                });
            }
            return new Promise((resolve, reject) => {
                const transaction = this.db.transaction(STORE_NAME, "readwrite");
                const store = transaction.objectStore(STORE_NAME);
                store.clear();
                entries.forEach(entry => store.put(entry));
                transaction.oncomplete = () => resolve();
                transaction.onerror = () => reject(transaction.error);
                transaction.onabort = () => reject(transaction.error || new Error("IndexedDB replacement was aborted."));
            });
        }
        async replaceWithAttachments(entries, attachments, replaceAttachments, preferences = null) {
            await this.ready;
            if (this.isEncrypted && !this.db) throw new Error("Encrypted journal storage is unavailable; refusing plaintext fallback.");
            const entryById = new Map(entries.map(entry => [entry.id, entry]));
            const attachmentIds = new Set();
            for (const attachment of attachments) {
                const entry = entryById.get(attachment.entryId);
                if (!entry || attachmentIds.has(attachment.id) ||
                    !(entry.attachments || []).some(item => item.id === attachment.id)) {
                    throw new Error("Backup attachment references do not match the journal entries.");
                }
                attachmentIds.add(attachment.id);
            }
            if (!this.db) {
                if (attachments.length || entries.some(entry => entry.attachments?.length)) {
                    throw new Error("This backup contains attachments, but IndexedDB is unavailable.");
                }
                localStorage.setItem(LEGACY_KEY, JSON.stringify(entries));
                return;
            }
            if (this.isEncrypted) {
                if (!this.cryptoKey) throw new Error("Unlock the encrypted journal before restoring backups.");
                const [entryRecords, attachmentRecords, preferenceRecord] = await Promise.all([
                    Promise.all(entries.map(entry => encryptJsonRecord(this.cryptoKey, "entry", entry.id, entry))),
                    Promise.all(attachments.map(attachment => this.encryptAttachmentRecord(attachment))),
                    preferences ? encryptJsonRecord(this.cryptoKey, "preferences", "journal", preferences) : null
                ]);
                return new Promise((resolve, reject) => {
                    const transaction = this.db.transaction([SECURE_ENTRY_STORE, SECURE_ATTACHMENT_STORE, SECURE_PREFERENCE_STORE], "readwrite");
                    const entryStore = transaction.objectStore(SECURE_ENTRY_STORE);
                    entryStore.clear();
                    entryRecords.forEach(record => entryStore.put(record));
                    const attachmentStore = transaction.objectStore(SECURE_ATTACHMENT_STORE);
                    if (replaceAttachments) attachmentStore.clear();
                    attachmentRecords.forEach(attachment => attachmentStore.put(attachment));
                    if (preferenceRecord) transaction.objectStore(SECURE_PREFERENCE_STORE).put(preferenceRecord);
                    transaction.oncomplete = () => resolve();
                    transaction.onerror = () => reject(transaction.error);
                    transaction.onabort = () => reject(transaction.error || new Error("Encrypted backup restore was aborted."));
                });
            }
            return new Promise((resolve, reject) => {
                const transaction = this.db.transaction([STORE_NAME, ATTACHMENT_STORE], "readwrite");
                const entryStore = transaction.objectStore(STORE_NAME);
                entryStore.clear();
                entries.forEach(entry => entryStore.put(entry));
                const attachmentStore = transaction.objectStore(ATTACHMENT_STORE);
                if (replaceAttachments) attachmentStore.clear();
                attachments.forEach(attachment => attachmentStore.put(attachment));
                transaction.oncomplete = () => resolve();
                transaction.onerror = () => reject(transaction.error);
                transaction.onabort = () => reject(transaction.error || new Error("Backup restore was aborted."));
            });
        }
        getLegacy() {
            const raw = localStorage.getItem(LEGACY_KEY);
            if (!raw) return [];
            const parsed = JSON.parse(raw);
            if (!Array.isArray(parsed)) throw new Error("Legacy journal data is not a JSON array.");
            return parsed;
        }
    }

    const $ = selector => document.querySelector(selector);
    const $$ = selector => Array.from(document.querySelectorAll(selector));
    const hasLocalStorageItem = key => {
        try { return localStorage.getItem(key) !== null; }
        catch (error) {
            console.warn("Could not inspect local preferences:", error);
            return false;
        }
    };
    const hasEncryptionMarker = () => {
        try { return localStorage.getItem(ENCRYPTION_MARKER_KEY) === "1"; }
        catch (error) {
            console.error("Could not inspect the encryption mode marker:", error);
            return true;
        }
    };
    const escapeHtml = value => String(value).replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;" })[char]);
    const uid = () => (globalThis.crypto?.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`);
    const formatBytes = value => value >= 1024 * 1024 ? `${(value / (1024 * 1024)).toFixed(1)} MiB` : `${Math.ceil(value / 1024)} KiB`;
    const bytesToBase64 = bytes => {
        let binary = "";
        const chunkSize = 0x8000;
        for (let offset = 0; offset < bytes.length; offset += chunkSize) {
            binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
        }
        return btoa(binary);
    };
    const base64ToBytes = value => Uint8Array.from(atob(value), character => character.charCodeAt(0));
    const deriveLockVerifier = async (passphrase, salt) => {
        if (!globalThis.crypto?.subtle) throw new Error("Web Crypto is unavailable; app lock cannot be configured in this context.");
        const material = await crypto.subtle.importKey("raw", new TextEncoder().encode(passphrase), "PBKDF2", false, ["deriveBits"]);
        const bits = await crypto.subtle.deriveBits({
            name: "PBKDF2",
            salt,
            iterations: LOCK_KDF_ITERATIONS,
            hash: "SHA-256"
        }, material, 256);
        return new Uint8Array(bits);
    };
    const deriveEncryptionKey = async (passphrase, salt, iterations = ENCRYPTION_KDF_ITERATIONS) => {
        if (!globalThis.crypto?.subtle) throw new Error("Web Crypto is unavailable; encryption cannot be used in this context.");
        const material = await crypto.subtle.importKey("raw", new TextEncoder().encode(passphrase), "PBKDF2", false, ["deriveKey"]);
        return crypto.subtle.deriveKey({
            name: "PBKDF2",
            salt,
            iterations,
            hash: "SHA-256"
        }, material, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
    };
    const encryptBytes = async (key, plaintext, additionalData) => {
        const iv = crypto.getRandomValues(new Uint8Array(12));
        const ciphertext = await crypto.subtle.encrypt({
            name: "AES-GCM",
            iv,
            additionalData: new TextEncoder().encode(additionalData)
        }, key, plaintext);
        return { iv, ciphertext: new Uint8Array(ciphertext) };
    };
    const decryptBytes = async (key, iv, ciphertext, additionalData) => new Uint8Array(await crypto.subtle.decrypt({
        name: "AES-GCM",
        iv,
        additionalData: new TextEncoder().encode(additionalData)
    }, key, ciphertext));
    const encryptJsonRecord = async (key, namespace, id, value) => ({
        id,
        ...(await encryptBytes(key, new TextEncoder().encode(JSON.stringify(value)), `${namespace}:${id}`))
    });
    const decryptJsonRecord = async (key, namespace, record) => JSON.parse(new TextDecoder().decode(
        await decryptBytes(key, record.iv, record.ciphertext, `${namespace}:${record.id}`)
    ));
    const encryptBackupEnvelope = async (content, passphrase) => {
        if (typeof passphrase !== "string" || passphrase.length < 12) {
            throw new Error("Encrypted backup passphrases must be at least 12 characters.");
        }
        if (!globalThis.crypto?.getRandomValues) throw new Error("Secure random values are unavailable; encrypted backups cannot be created.");
        const salt = crypto.getRandomValues(new Uint8Array(16));
        const key = await deriveEncryptionKey(passphrase, salt, ENCRYPTION_KDF_ITERATIONS);
        const encrypted = await encryptBytes(key, new TextEncoder().encode(content), "ProJournal:backup:v3");
        return {
            format: "ProJournal",
            version: 3,
            encrypted: true,
            salt: bytesToBase64(salt),
            iterations: ENCRYPTION_KDF_ITERATIONS,
            iv: bytesToBase64(encrypted.iv),
            ciphertext: bytesToBase64(encrypted.ciphertext)
        };
    };
    const decryptBackupEnvelope = async (envelope, passphrase) => {
        if (!envelope || envelope.format !== "ProJournal" || envelope.version !== 3 ||
            envelope.encrypted !== true || typeof envelope.salt !== "string" ||
            !Number.isInteger(envelope.iterations) || envelope.iterations < 100000 || envelope.iterations > 2000000 ||
            typeof envelope.iv !== "string" || typeof envelope.ciphertext !== "string") {
            throw new Error("Encrypted backup envelope is invalid.");
        }
        const salt = base64ToBytes(envelope.salt);
        const iv = base64ToBytes(envelope.iv);
        if (salt.length !== 16 || iv.length !== 12) throw new Error("Encrypted backup key parameters are invalid.");
        const key = await deriveEncryptionKey(passphrase, salt, envelope.iterations);
        const plaintext = await decryptBytes(key, iv, base64ToBytes(envelope.ciphertext), "ProJournal:backup:v3");
        return new TextDecoder().decode(plaintext);
    };
    const constantTimeEqual = (left, right) => {
        if (left.length !== right.length) return false;
        let difference = 0;
        for (let index = 0; index < left.length; index++) difference |= left.charCodeAt(index) ^ right.charCodeAt(index);
        return difference === 0;
    };
    const isDateKey = value => {
        if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
        const [year, month, day] = value.split("-").map(Number);
        const date = new Date(year, month - 1, day);
        return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day;
    };
    const localDateKey = date => {
        if (isDateKey(date)) return date;
        const d = new Date(date);
        if (Number.isNaN(d.getTime())) return "";
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    };
    const formatDate = value => {
        const date = isDateKey(value) ? new Date(`${value}T12:00:00`) : new Date(value);
        return date.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
    };
    const moodInfo = value => MOODS.find(item => item[0] === value) || MOODS[4];
    const filterEntries = (source, options) => {
        const query = options.query.trim().toLocaleLowerCase();
        let entries = source.filter(entry =>
            (options.favoriteFilter === "archived" ? entry.archived : !entry.archived)
        );
        if (query) entries = entries.filter(entry => [entry.title, entry.text, entry.category, ...(entry.tags || [])].join(" ").toLocaleLowerCase().includes(query));
        if (options.mood) entries = entries.filter(entry => entry.mood === options.mood);
        if (options.category) entries = entries.filter(entry => entry.category === options.category);
        if (options.tag) entries = entries.filter(entry => (entry.tags || []).includes(options.tag));
        if (options.favoriteFilter === "favorites") entries = entries.filter(entry => entry.favorite);
        if (options.favoriteFilter === "pinned") entries = entries.filter(entry => entry.pinned);
        if (options.dateFrom) entries = entries.filter(entry => localDateKey(entry.entryDate || entry.createdAt) >= options.dateFrom);
        if (options.dateTo) entries = entries.filter(entry => localDateKey(entry.entryDate || entry.createdAt) <= options.dateTo);
        return entries.sort((a, b) => {
            if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
            if (options.sort === "oldest") return a.createdAt - b.createdAt;
            if (options.sort === "edited") return b.updatedAt - a.updatedAt;
            if (options.sort === "title") return (a.title || "Untitled").localeCompare(b.title || "Untitled");
            return b.createdAt - a.createdAt;
        });
    };
    const markdownToSafeHtml = (raw, parser, purify) => {
        if (!parser || !purify) return escapeHtml(raw).replace(/\n/g, "<br>");
        return purify.sanitize(parser.parse(raw));
    };
    const attachmentLimit = type => type.startsWith("image/") ? MAX_IMAGE_BYTES : MAX_DOCUMENT_BYTES;
    const hasValidAttachmentSignature = (type, bytes) => {
        const startsWith = values => values.every((value, index) => bytes[index] === value);
        if (type === "image/jpeg") return startsWith([0xff, 0xd8, 0xff]);
        if (type === "image/png") return startsWith([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
        if (type === "image/gif") return startsWith([0x47, 0x49, 0x46, 0x38]);
        if (type === "image/webp") return startsWith([0x52, 0x49, 0x46, 0x46]) && String.fromCharCode(...bytes.slice(8, 12)) === "WEBP";
        if (type === "application/pdf") return String.fromCharCode(...bytes.slice(0, 5)) === "%PDF-";
        if (type === "application/vnd.openxmlformats-officedocument.wordprocessingml.document") return startsWith([0x50, 0x4b, 0x03, 0x04]);
        if (type === "text/plain" || type === "text/csv") return true;
        return false;
    };
    const validateAttachmentFile = async file => {
        if (!file || !Object.prototype.hasOwnProperty.call(ATTACHMENT_TYPES, file.type)) {
            throw new Error("Unsupported file type. Use JPEG, PNG, WebP, GIF, PDF, TXT, CSV, or DOCX.");
        }
        const extension = `.${String(file.name || "").split(".").pop().toLowerCase()}`;
        if (!ATTACHMENT_TYPES[file.type].includes(extension) || !file.name || file.name.length > 255) {
            throw new Error("The file name extension does not match its supported file type.");
        }
        if (!Number.isSafeInteger(file.size) || file.size <= 0 || file.size > attachmentLimit(file.type)) {
            throw new Error(`File exceeds the ${file.type.startsWith("image/") ? "10 MiB image" : "25 MiB document"} limit or is empty.`);
        }
        const header = new Uint8Array(await file.slice(0, 16).arrayBuffer());
        if (!hasValidAttachmentSignature(file.type, header)) {
            throw new Error("The file content does not match its declared type.");
        }
        return true;
    };
    const validateAttachmentBlob = async (blob, type, size) => {
        if (!blob || blob.size !== size || !Object.prototype.hasOwnProperty.call(ATTACHMENT_TYPES, type) || size > attachmentLimit(type)) return false;
        const header = new Uint8Array(await blob.slice(0, 16).arrayBuffer());
        return hasValidAttachmentSignature(type, header);
    };
    const blobToBase64 = async blob => {
        const bytes = new Uint8Array(await blob.arrayBuffer());
        let binary = "";
        const chunkSize = 0x8000;
        for (let offset = 0; offset < bytes.length; offset += chunkSize) {
            binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
        }
        return btoa(binary);
    };
    const base64ToBlob = (value, type, expectedSize) => {
        if (typeof value !== "string" || value.length > Math.ceil(expectedSize / 3) * 4 + 4 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) {
            throw new Error("Attachment backup data is not valid Base64.");
        }
        let binary;
        try { binary = atob(value); }
        catch (_) { throw new Error("Attachment backup data could not be decoded."); }
        if (binary.length !== expectedSize) throw new Error("Attachment backup size does not match its metadata.");
        const bytes = Uint8Array.from(binary, character => character.charCodeAt(0));
        if (!hasValidAttachmentSignature(type, bytes)) throw new Error("Attachment backup content does not match its declared type.");
        return new Blob([bytes], { type });
    };
    const buildExport = (entries, format, date = new Date(), preferences = {}, attachments = []) => {
        let content = "";
        let mime = "text/plain";
        const filename = `projournal_backup_${date.toISOString().slice(0, 10)}`;
        if (format === "json") {
            const references = new Map();
            entries.forEach(entry => (entry.attachments || []).forEach(metadata => {
                if (references.has(metadata.id)) throw new Error("Attachment IDs are duplicated in journal entries.");
                references.set(metadata.id, { entryId: entry.id, metadata });
            }));
            if (references.size !== attachments.length || attachments.some(item => {
                const reference = references.get(item.id);
                return !reference || reference.entryId !== item.entryId ||
                    reference.metadata.name !== item.name || reference.metadata.type !== item.type ||
                    reference.metadata.size !== item.size || reference.metadata.createdAt !== item.createdAt ||
                    typeof item.data !== "string";
            })) {
                throw new Error("Backup attachment data does not match the journal entries.");
            }
            content = JSON.stringify({
                format: "ProJournal",
                version: 2,
                entries,
                customCategories: preferences.customCategories || [],
                customTags: preferences.customTags || [],
                attachments
            }, null, 2);
            mime = "application/json";
        } else if (format === "md") {
            content = entries.map(entry => `# ${entry.title || "Untitled Entry"}\n\n${entry.text}\n\n---\n`).join("\n");
            mime = "text/markdown";
        } else if (format === "txt") {
            content = entries.map(entry => `${entry.title || "Untitled Entry"}\n${entry.text}`).join("\n\n---\n\n");
        } else {
            throw new Error(`Unsupported export format: ${format}`);
        }
        return { content, mime, filename: `${filename}.${format === "md" ? "md" : format === "txt" ? "txt" : "json"}` };
    };
    const parseBackup = parsed => {
        if (Array.isArray(parsed)) return { version: 0, entries: parsed, customCategories: null, customTags: null, attachments: [] };
        if (!parsed || typeof parsed !== "object" || parsed.format !== "ProJournal" || ![1, 2].includes(parsed.version) || !Array.isArray(parsed.entries)) {
            throw new Error("Backup must be a ProJournal JSON backup or a legacy entries array.");
        }
        if (parsed.version === 2 && !Array.isArray(parsed.attachments)) throw new Error("Backup attachments must be an array.");
        for (const key of ["customCategories", "customTags"]) {
            if (!Array.isArray(parsed[key]) || parsed[key].some(value => typeof value !== "string")) {
                throw new Error(`Backup ${key} must be an array of text values.`);
            }
        }
        return {
            version: parsed.version,
            entries: parsed.entries,
            customCategories: [...new Set(parsed.customCategories.map(value => value.trim()).filter(Boolean))],
            customTags: [...new Set(parsed.customTags.map(value => value.trim()).filter(Boolean))],
            attachments: parsed.version === 2 ? parsed.attachments : []
        };
    };
    const prepareBackupAttachments = (backup, entries) => {
        if (backup.version < 2 && entries.some(entry => entry.attachments.length)) {
            throw new Error("This backup references attachments but does not contain attachment data.");
        }
        const references = new Map();
        const totals = new Map();
        entries.forEach(entry => {
            for (const metadata of entry.attachments || []) {
                if (references.has(metadata.id)) throw new Error("Backup attachment IDs must be unique.");
                references.set(metadata.id, { entryId: entry.id, metadata });
            }
        });
        const attachments = [];
        const seen = new Set();
        for (const item of backup.attachments) {
            if (!item || typeof item !== "object" || typeof item.id !== "string" ||
                typeof item.entryId !== "string" || typeof item.name !== "string" ||
                typeof item.type !== "string" || !Object.prototype.hasOwnProperty.call(ATTACHMENT_TYPES, item.type) ||
                !Number.isSafeInteger(item.size) || item.size <= 0 ||
                !Number.isFinite(item.createdAt) || typeof item.data !== "string") {
                throw new Error("Backup contains invalid attachment metadata.");
            }
            if (seen.has(item.id)) throw new Error("Backup attachment IDs must be unique.");
            seen.add(item.id);
            const reference = references.get(item.id);
            if (!reference || reference.entryId !== item.entryId ||
                reference.metadata.name !== item.name || reference.metadata.type !== item.type ||
                reference.metadata.size !== item.size || reference.metadata.createdAt !== item.createdAt) {
                throw new Error("Backup attachment references do not match their entries.");
            }
            const extension = `.${item.name.split(".").pop().toLowerCase()}`;
            if (!item.name || item.name.length > 255 || !ATTACHMENT_TYPES[item.type].includes(extension) ||
                item.size > attachmentLimit(item.type)) {
                throw new Error(`Backup attachment "${item.name || "unnamed"}" has an invalid name, type, or size.`);
            }
            const total = (totals.get(item.entryId) || 0) + item.size;
            if (total > MAX_ENTRY_ATTACHMENT_BYTES) throw new Error("Backup attachments exceed the 50 MiB per-entry limit.");
            totals.set(item.entryId, total);
            const blob = base64ToBlob(item.data, item.type, item.size);
            attachments.push({
                id: item.id,
                entryId: item.entryId,
                name: item.name,
                type: item.type,
                size: item.size,
                createdAt: item.createdAt,
                blob
            });
        }
        if (seen.size !== references.size) throw new Error("Backup is missing data for one or more referenced attachments.");
        return attachments;
    };
    const buildPrintHtml = (entries, parser, purify) => entries.map(entry => `
        <article class="print-entry">
            <h1>${escapeHtml(entry.title || "Untitled Entry")}</h1>
            <p class="print-entry-date">${escapeHtml(formatDate(entry.entryDate || entry.createdAt))}</p>
            <div>${markdownToSafeHtml(entry.text || "", parser, purify)}</div>
        </article>`).join("");
    const validateBackupEntry = entry => {
        if (!entry || typeof entry !== "object" || Array.isArray(entry)) throw new Error("Every backup entry must be a JSON object.");
        for (const key of ["title", "text", "category"]) {
            if (key in entry && typeof entry[key] !== "string") throw new Error(`Entry ${key} must be text.`);
        }
        if ("id" in entry && !["string", "number"].includes(typeof entry.id)) throw new Error("Entry IDs must be text or numbers.");
        if ("tags" in entry && (!Array.isArray(entry.tags) || entry.tags.some(tag => typeof tag !== "string"))) throw new Error("Entry tags must be an array of text values.");
        if ("attachments" in entry && (!Array.isArray(entry.attachments) || entry.attachments.some(attachment =>
            !attachment || typeof attachment !== "object" || typeof attachment.id !== "string" ||
            typeof attachment.name !== "string" || typeof attachment.type !== "string" ||
            !Object.prototype.hasOwnProperty.call(ATTACHMENT_TYPES, attachment.type) ||
            !Number.isSafeInteger(attachment.size) || attachment.size <= 0 ||
            !Number.isFinite(attachment.createdAt)
        ))) throw new Error("Entry attachments contain invalid metadata.");
        for (const key of ["favorite", "pinned", "archived", "draft"]) {
            if (key in entry && typeof entry[key] !== "boolean") throw new Error(`Entry ${key} must be true or false.`);
        }
        for (const key of ["timestamp", "createdAt", "updatedAt"]) {
            if (key in entry && (!Number.isFinite(entry[key]) || typeof entry[key] !== "number")) throw new Error(`Entry ${key} must be a valid number.`);
        }
        if ("entryDate" in entry && !isDateKey(entry.entryDate)) throw new Error("Entry dates must use YYYY-MM-DD.");
        return true;
    };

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
            this.saveRequest = 0;
            this.importEntries = null;
            this.importAttachments = null;
            this.importCategories = null;
            this.importTags = null;
            this.importReadRequest = 0;
            this.importOpener = null;
            this.calendarDate = new Date();
            this.selectedCalendarDate = localDateKey(new Date());
            this.analyticsYear = new Date().getFullYear();
            this.previewOpen = false;
            this.attachmentUrls = [];
            this.recognition = null;
            this.speechRecording = false;
            this.speechTranscript = "";
            this.speechTargetEntryId = null;
            this.speechErrorMessage = "";
            this.lockConfig = null;
            this.encryptionConfig = null;
            this.isEncrypted = false;
            this.isLocked = false;
            this.lockTimer = null;
            this.eventsBound = false;
            this.lockActivityHandler = null;
            this.init();
        }

        async init() {
            try {
                this.loadTheme();
                this.bindShellStatusEvents();
                await this.storage.ready;
                if (!this.storage.db && hasEncryptionMarker()) {
                    throw new Error("Encrypted journal storage is unavailable. ProJournal will not use plaintext fallback storage.");
                }
                await this.storage.recoverEncryptionMigrationPreferences();
                this.encryptionConfig = await this.storage.getEncryptionConfig();
                if (this.encryptionConfig) {
                    this.validateEncryptionConfig(this.encryptionConfig);
                    if (localStorage.getItem(ENCRYPTION_MARKER_KEY) !== "1") {
                        localStorage.setItem(ENCRYPTION_MARKER_KEY, "1");
                    }
                    this.isEncrypted = true;
                    this.storage.isEncrypted = true;
                    this.storage.encryptionConfig = this.encryptionConfig;
                    this.isLocked = true;
                    this.bindUnlockEvents();
                    this.showLockScreen();
                    this.hideBoot();
                    return;
                }
                let lockReadError = null;
                try { this.lockConfig = this.readLockConfig(); }
                catch (error) {
                    lockReadError = error;
                    console.error("Could not read app-lock configuration:", error);
                }
                if (this.lockConfig) {
                    this.isLocked = true;
                    this.bindUnlockEvents();
                    this.showLockScreen();
                    this.hideBoot();
                    return;
                }
                await this.loadJournal();
                if (lockReadError) this.toast("App-lock settings are corrupted; the journal loaded without a lock. Stored journal data was left unchanged.", true);
            } catch (error) {
                console.error("Could not initialize journal data:", error);
                this.showBootError(error.message || "Could not open journal data.");
                this.toast("Could not load journal data. Your stored data was left unchanged.", true);
            }
        }
        bindShellStatusEvents() {
            const retry = $("#appBootRetry");
            if (retry && !retry.dataset.bound) {
                retry.dataset.bound = "true";
                retry.addEventListener("click", () => window.location.reload());
            }
            if (this.networkStatusBound) return;
            this.networkStatusBound = true;
            const updateNetworkStatus = () => {
                document.body.classList.toggle("offline", !navigator.onLine);
            };
            window.addEventListener("online", updateNetworkStatus);
            window.addEventListener("offline", updateNetworkStatus);
            updateNetworkStatus();
        }
        hideBoot() {
            const boot = $("#appBoot");
            if (!boot || boot.hidden || boot.classList.contains("splash-exiting")) return;
            const finish = () => {
                boot.hidden = true;
                boot.classList.remove("splash-exiting");
            };
            if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
                finish();
                return;
            }
            boot.classList.add("splash-exiting");
            window.setTimeout(finish, 280);
        }
        showBootError(message) {
            const boot = $("#appBoot");
            if (!boot) return;
            $("#appBootMessage").textContent = message;
            $("#appBootRetry").hidden = false;
            boot.classList.add("error");
        }
        async loadJournal() {
            const preferences = this.storage.isEncrypted
                ? await this.storage.getPreferences()
                : await this.storage.getPlainPreferences() || {};
            const categories = this.storage.isEncrypted || !hasLocalStorageItem("projournalCategories")
                ? preferences.categories || []
                : this.loadJson("projournalCategories", []);
            const tags = this.storage.isEncrypted || !hasLocalStorageItem("projournalTags")
                ? preferences.tags || []
                : this.loadJson("projournalTags", []);
            this.customCategories = Array.isArray(categories) ? categories.filter(value => typeof value === "string") : [];
            this.customTags = Array.isArray(tags) ? tags.filter(value => typeof value === "string") : [];
            if (!this.storage.isEncrypted) await this.migrateLegacy();
            this.entries = await this.storage.getAll();
            this.normalizeEntries();
            if (!this.storage.isEncrypted) await this.recoverPendingEntry();
            if (await this.persistAll()) {
                try { localStorage.removeItem(RECOVERY_KEY); }
                catch (error) { console.warn("Could not clear recovered draft marker:", error); }
            }
            if (!this.eventsBound) {
                this.setupMoodControls();
                this.setupCategoryControls();
                this.bindEvents();
                await this.updateAttachmentAvailability();
            } else {
                this.setupCategoryControls();
            }
            this.bindLockActivityEvents();
            this.renderList();
            this.createEntryIfEmpty();
            this.navigate("dashboard");
            this.updateLockButton();
            this.resetLockTimer();
            this.hideBoot();
        }
        readLockConfig() {
            const raw = localStorage.getItem(LOCK_STORAGE_KEY);
            if (!raw) return null;
            const config = JSON.parse(raw);
            if (!config || config.version !== 1 || typeof config.salt !== "string" ||
                typeof config.verifier !== "string" || ![1, 5, 10, 15, 30].includes(config.idleMinutes)) {
                throw new Error("Stored app-lock settings have an unsupported format.");
            }
            if (base64ToBytes(config.salt).length !== 16 || base64ToBytes(config.verifier).length !== 32) {
                throw new Error("Stored app-lock credentials are invalid.");
            }
            return config;
        }
        validateEncryptionConfig(config) {
            if (!config || config.version !== 1 || typeof config.salt !== "string" ||
                !Number.isInteger(config.iterations) || config.iterations < 100000 || config.iterations > 2000000 ||
                typeof config.checkIv !== "string" || typeof config.checkCiphertext !== "string" ||
                ![1, 5, 10, 15, 30].includes(config.idleMinutes)) {
                throw new Error("Stored encryption settings have an unsupported format.");
            }
            if (base64ToBytes(config.salt).length !== 16 || base64ToBytes(config.checkIv).length !== 12 ||
                base64ToBytes(config.checkCiphertext).length < 16) {
                throw new Error("Stored encryption parameters are invalid.");
            }
        }
        bindUnlockEvents() {
            if (this.unlockEventsBound) return;
            $("#unlockForm").addEventListener("submit", event => {
                event.preventDefault();
                this.unlockApp();
            });
            this.unlockEventsBound = true;
        }
        showLockScreen(message = "") {
            $("#appRoot").hidden = true;
            $("#appLockScreen").hidden = false;
            $("#lockExplanation").textContent = this.encryptionConfig
                ? "This journal is encrypted in this browser. The passphrase is never stored; forgotten passphrases cannot be recovered."
                : "This is a convenience lock, not encryption. Journal data remains plaintext in browser storage.";
            $("#unlockPasswordLabel").textContent = this.encryptionConfig ? "Encryption passphrase" : "App-lock password";
            $("#lockStatus").textContent = message || (this.encryptionConfig ? "Enter the encryption passphrase to unlock." : "Enter your app-lock password to continue.");
            $("#unlockPassword").value = "";
            $("#unlockPassword").focus();
        }
        updateLockButton() {
            const button = $("#lockButton");
            const enabled = Boolean(this.lockConfig || this.encryptionConfig);
            button.disabled = !enabled;
            button.setAttribute("aria-label", enabled ? "Lock ProJournal" : "App lock is not enabled");
            button.title = enabled ? "Lock ProJournal" : "Enable app lock in Settings";
        }
        bindLockActivityEvents() {
            if (this.lockActivityHandler) return;
            this.lockActivityHandler = () => this.resetLockTimer();
            ["pointerdown", "keydown", "touchstart"].forEach(type => window.addEventListener(type, this.lockActivityHandler, { passive: true }));
        }
        resetLockTimer() {
            clearTimeout(this.lockTimer);
            const config = this.encryptionConfig || this.lockConfig;
            if (!config || this.isLocked) return;
            this.lockTimer = setTimeout(() => this.lockApp(), config.idleMinutes * 60 * 1000);
        }
        readLockAttempts() {
            try {
                const value = JSON.parse(localStorage.getItem(LOCK_ATTEMPTS_KEY) || "{}");
                return {
                    failures: Number.isInteger(value.failures) && value.failures >= 0 ? value.failures : 0,
                    lockouts: Number.isInteger(value.lockouts) && value.lockouts >= 0 ? value.lockouts : 0,
                    blockedUntil: Number.isFinite(value.blockedUntil) ? value.blockedUntil : 0
                };
            } catch (error) {
                console.warn("Could not read app-lock rate-limit state:", error);
                return { failures: 0, lockouts: 0, blockedUntil: 0 };
            }
        }
        recordLockFailure() {
            const state = this.readLockAttempts();
            state.failures++;
            if (state.failures >= 5) {
                const seconds = Math.min(30 * 2 ** state.lockouts, 15 * 60);
                state.lockouts++;
                state.failures = 0;
                state.blockedUntil = Date.now() + seconds * 1000;
                localStorage.setItem(LOCK_ATTEMPTS_KEY, JSON.stringify(state));
                return `Too many incorrect attempts. Try again in ${seconds} seconds.`;
            }
            localStorage.setItem(LOCK_ATTEMPTS_KEY, JSON.stringify(state));
            return `Incorrect password. ${5 - state.failures} attempts remain before a temporary delay.`;
        }
        async verifyLockPassphrase(passphrase) {
            const state = this.readLockAttempts();
            if (state.blockedUntil > Date.now()) {
                const seconds = Math.ceil((state.blockedUntil - Date.now()) / 1000);
                return { valid: false, message: `Too many incorrect attempts. Try again in ${seconds} seconds.` };
            }
            const verifier = bytesToBase64(await deriveLockVerifier(passphrase, base64ToBytes(this.lockConfig.salt)));
            if (constantTimeEqual(verifier, this.lockConfig.verifier)) {
                localStorage.removeItem(LOCK_ATTEMPTS_KEY);
                return { valid: true, message: "" };
            }
            return { valid: false, message: this.recordLockFailure() };
        }
        async verifyEncryptionPassphrase(passphrase) {
            const state = this.readLockAttempts();
            if (state.blockedUntil > Date.now()) {
                const seconds = Math.ceil((state.blockedUntil - Date.now()) / 1000);
                return { valid: false, message: `Too many incorrect attempts. Try again in ${seconds} seconds.` };
            }
            try {
                const key = await deriveEncryptionKey(passphrase, base64ToBytes(this.encryptionConfig.salt), this.encryptionConfig.iterations);
                const check = await decryptBytes(
                    key,
                    base64ToBytes(this.encryptionConfig.checkIv),
                    base64ToBytes(this.encryptionConfig.checkCiphertext),
                    "ProJournal:encryption-check:v1"
                );
                if (new TextDecoder().decode(check) !== "ProJournal encryption key check") {
                    throw new Error("Encryption key verification failed.");
                }
                localStorage.removeItem(LOCK_ATTEMPTS_KEY);
                return { valid: true, key, message: "" };
            } catch (error) {
                if (error.name !== "OperationError") throw error;
                return { valid: false, message: this.recordLockFailure() };
            }
        }
        async unlockApp() {
            const passphrase = $("#unlockPassword").value;
            if (!passphrase) {
                $("#lockStatus").textContent = this.encryptionConfig ? "Enter the encryption passphrase." : "Enter your app-lock password.";
                return;
            }
            try {
                const result = this.encryptionConfig
                    ? await this.verifyEncryptionPassphrase(passphrase)
                    : await this.verifyLockPassphrase(passphrase);
                if (!result.valid) {
                    $("#lockStatus").textContent = result.message;
                    $("#unlockPassword").select();
                    return;
                }
                if (result.key) {
                    this.storage.cryptoKey = result.key;
                    this.storage.encryptionConfig = this.encryptionConfig;
                    this.storage.isEncrypted = true;
                }
                this.isLocked = false;
                $("#unlockPassword").value = "";
                await this.loadJournal();
                $("#appLockScreen").hidden = true;
                $("#appRoot").hidden = false;
            } catch (error) {
                console.error("Could not unlock ProJournal:", error);
                this.isLocked = true;
                if (this.encryptionConfig) this.storage.cryptoKey = null;
                this.revokeAttachmentUrls();
                this.entries = [];
                this.currentId = null;
                ["#titleInput", "#journalText", "#tagInput", "#categoryInput", "#entryList", "#dashboardContent", "#calendarContent", "#insightsContent", "#favoritesContent", "#tagsContent", "#archiveContent", "#attachmentsList"].forEach(selector => {
                    const element = $(selector);
                    if ("value" in element) element.value = "";
                    else element.textContent = "";
                });
                this.showLockScreen(`Could not unlock journal data: ${error.message}`);
            }
        }
        async lockApp() {
            if ((!this.lockConfig && !this.encryptionConfig) || this.isLocked) return false;
            if (!await this.saveCurrent(true)) this.toast("Some unsaved changes could not be saved; locking anyway.", true);
            clearTimeout(this.lockTimer);
            try { localStorage.removeItem(RECOVERY_KEY); }
            catch (error) { console.warn("Could not clear the pending-entry recovery marker:", error); }
            this.discardVoiceTranscript();
            this.revokeAttachmentUrls();
            this.entries = [];
            this.currentId = null;
            this.selectedMood = "Neutral";
            $$("#moodPicker .mood-button").forEach(button => {
                const selected = button.dataset.mood === "Neutral";
                button.classList.toggle("selected", selected);
                button.setAttribute("aria-pressed", String(selected));
            });
            if (this.encryptionConfig) this.storage.cryptoKey = null;
            ["#titleInput", "#journalText", "#tagInput", "#categoryInput", "#markdownPreview", "#entryList", "#dashboardContent", "#calendarContent", "#insightsContent", "#favoritesContent", "#tagsContent", "#archiveContent", "#attachmentsList", "#attachmentStatus", "#speechDraft", "#speechStatus", "#writingPromptText"].forEach(selector => {
                const element = $(selector);
                if ("value" in element) element.value = "";
                else element.textContent = "";
            });
            $("#writingPrompt").hidden = true;
            if ($("#importModal").classList.contains("open")) this.closeImport();
            this.isLocked = true;
            this.bindUnlockEvents();
            this.showLockScreen(this.encryptionConfig
                ? "ProJournal is locked. Enter the encryption passphrase to continue."
                : "ProJournal is locked. Enter your app-lock password to continue.");
            return true;
        }
        async enableAppLock() {
            const passphrase = $("#newLockPassword").value;
            const confirmation = $("#confirmLockPassword").value;
            if (passphrase.length < 8) {
                $("#lockSettingsStatus").textContent = "Use a password with at least 8 characters.";
                return;
            }
            if (passphrase !== confirmation) {
                $("#lockSettingsStatus").textContent = "The passwords do not match.";
                return;
            }
            try {
                if (!globalThis.crypto?.getRandomValues) throw new Error("Secure random values are unavailable in this browser context.");
                const salt = crypto.getRandomValues(new Uint8Array(16));
                const verifier = await deriveLockVerifier(passphrase, salt);
                const config = {
                    version: 1,
                    salt: bytesToBase64(salt),
                    verifier: bytesToBase64(verifier),
                    idleMinutes: Number($("#lockIdleMinutes").value) || 5
                };
                localStorage.setItem(LOCK_STORAGE_KEY, JSON.stringify(config));
                this.lockConfig = config;
                $("#newLockPassword").value = "";
                $("#confirmLockPassword").value = "";
                this.renderSettings();
                this.updateLockButton();
                this.resetLockTimer();
                this.toast("App lock enabled. Journal data remains unencrypted.");
                await this.lockApp();
            } catch (error) {
                console.error("Could not enable app lock:", error);
                $("#lockSettingsStatus").textContent = error.message;
            }
        }
        async disableAppLock() {
            const status = $("#lockSettingsStatus");
            try {
                const result = await this.verifyLockPassphrase($("#disableLockPassword").value);
                if (!result.valid) {
                    status.textContent = result.message;
                    return;
                }
                localStorage.removeItem(LOCK_STORAGE_KEY);
                localStorage.removeItem(LOCK_ATTEMPTS_KEY);
                this.lockConfig = null;
                clearTimeout(this.lockTimer);
                this.updateLockButton();
                this.renderSettings();
                this.toast("App lock disabled. Journal data remains in browser storage.");
            } catch (error) {
                console.error("Could not disable app lock:", error);
                status.textContent = error.message;
            }
        }
        async updateLockTimeout() {
            const minutes = Number($("#lockIdleMinutes").value);
            const config = this.encryptionConfig || this.lockConfig;
            const status = $(this.encryptionConfig ? "#encryptionSettingsStatus" : "#lockSettingsStatus");
            if (![1, 5, 10, 15, 30].includes(minutes) || !config) return;
            const updated = { ...config, idleMinutes: minutes };
            try {
                if (this.encryptionConfig) {
                    await this.storage.updateEncryptionConfig(updated);
                    this.encryptionConfig = updated;
                } else {
                    localStorage.setItem(LOCK_STORAGE_KEY, JSON.stringify(updated));
                    this.lockConfig = updated;
                }
                this.resetLockTimer();
                status.textContent = `Automatically locks after ${minutes} minutes of inactivity.`;
            } catch (error) {
                console.error("Could not save app-lock timeout:", error);
                status.textContent = error.message || "Could not save the inactivity timeout.";
            }
        }
        async enableEncryptionFromSettings() {
            const passphrase = $("#newEncryptionPassphrase").value;
            const confirmation = $("#confirmEncryptionPassphrase").value;
            const status = $("#encryptionSettingsStatus");
            if (passphrase.length < 12) {
                status.textContent = "Use an encryption passphrase with at least 12 characters.";
                return;
            }
            if (passphrase !== confirmation) {
                status.textContent = "The passphrases do not match.";
                return;
            }
            if (!await this.saveCurrent(true)) return;
            const button = $("#enableEncryptionButton");
            button.disabled = true;
            status.textContent = "Encrypting and verifying journal records. Keep this page open.";
            try {
                const config = await this.storage.enableEncryption(passphrase, {
                    categories: this.customCategories,
                    tags: this.customTags
                });
                this.encryptionConfig = config;
                this.isEncrypted = true;
                this.storage.isEncrypted = true;
                this.lockConfig = null;
                $("#newEncryptionPassphrase").value = "";
                $("#confirmEncryptionPassphrase").value = "";
                this.updateLockButton();
                this.toast("Encryption enabled and verified. Keep the passphrase safe.");
                await this.lockApp();
            } catch (error) {
                console.error("Could not enable journal encryption:", error);
                status.textContent = error.message;
                button.disabled = false;
            }
        }
        async disableEncryptionFromSettings() {
            const status = $("#encryptionSettingsStatus");
            try {
                const input = $("#disableEncryptionPassphrase");
                const result = await this.verifyEncryptionPassphrase(input.value);
                input.value = "";
                if (!result.valid) {
                    status.textContent = result.message;
                    return;
                }
                if (!window.confirm("Disable client-side encryption? Journal entries and attachments will be stored in plaintext in this browser.")) return;
                this.storage.cryptoKey = result.key;
                const restored = await this.storage.disableEncryption();
                this.customCategories = restored.preferences.categories || [];
                this.customTags = restored.preferences.tags || [];
                this.encryptionConfig = null;
                this.isEncrypted = false;
                this.storage.isEncrypted = false;
                this.lockConfig = null;
                this.entries = restored.entries;
                this.updateLockButton();
                this.setupCategoryControls();
                this.renderList();
                this.renderSettings();
                this.toast("Encryption disabled. Journal data is now plaintext in browser storage.");
            } catch (error) {
                console.error("Could not disable journal encryption:", error);
                status.textContent = error.message;
            }
        }
        async migrateLegacy() {
            const existing = await this.storage.getAll();
            if (existing.length) return;
            const legacy = this.storage.getLegacy();
            if (legacy.length) {
                const migrated = legacy.map(entry => this.normalizeEntry(entry));
                await this.storage.replace(migrated);
            }
        }

        async recoverPendingEntry() {
            let raw;
            try {
                raw = localStorage.getItem(RECOVERY_KEY);
            } catch (error) {
                console.warn("Could not read the pending-entry recovery marker:", error);
                return;
            }
            if (!raw) return;
            try {
                const recovered = this.normalizeEntry(JSON.parse(raw));
                const index = this.entries.findIndex(entry => entry.id === recovered.id);
                if (index >= 0) this.entries[index] = recovered;
                else this.entries.unshift(recovered);
                this.toast("Recovered unsaved writing from the previous session");
            } catch (error) {
                console.error("Could not recover pending journal text:", error);
                this.toast("A pending recovery record could not be read; it was left unchanged.", true);
            }
        }

        normalizeEntries() {
            const ids = new Set();
            this.entries = this.entries.map(entry => {
                const normalized = this.normalizeEntry(entry);
                if (ids.has(normalized.id)) {
                    console.warn(`Duplicate entry ID "${normalized.id}" was remapped during recovery.`);
                    normalized.id = uid();
                }
                ids.add(normalized.id);
                return normalized;
            });
        }
        normalizeEntry(entry) {
            if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
                throw new TypeError("Journal entries must be JSON objects.");
            }
            const now = Date.now();
            const timestamp = Number.isFinite(Number(entry.timestamp)) && Number(entry.timestamp) > 0 ? Number(entry.timestamp) : now;
            const createdAt = Number.isFinite(Number(entry.createdAt)) && Number(entry.createdAt) > 0 ? Number(entry.createdAt) : timestamp;
            const legacyMoodMap = { "😄": "Happy", "🤩": "Excited", "😌": "Calm", "🙏": "Grateful", "😐": "Neutral", "😟": "Anxious", "😔": "Sad", "😤": "Frustrated", "😴": "Tired" };
            const mood = MOODS.some(item => item[0] === entry.mood) ? entry.mood : (legacyMoodMap[entry.mood] || "Neutral");
            return {
                id: entry.id ? String(entry.id) : uid(),
                title: typeof entry.title === "string" ? entry.title : "",
                text: typeof entry.text === "string" ? entry.text : "",
                mood,
                category: typeof entry.category === "string" && entry.category ? entry.category : "Personal",
                tags: Array.isArray(entry.tags) ? entry.tags.filter(tag => typeof tag === "string" && tag.trim()).map(tag => tag.trim()) : [],
                attachments: Array.isArray(entry.attachments) ? entry.attachments.filter(item =>
                    item && typeof item.id === "string" && typeof item.name === "string" &&
                    typeof item.type === "string" && Number.isSafeInteger(item.size) && Number.isFinite(item.createdAt)
                ).map(item => ({ id: item.id, name: item.name, type: item.type, size: item.size, createdAt: item.createdAt })) : [],
                favorite: Boolean(entry.favorite),
                pinned: Boolean(entry.pinned),
                archived: Boolean(entry.archived),
                draft: entry.draft !== false,
                createdAt,
                updatedAt: Number(entry.updatedAt) || timestamp,
                entryDate: isDateKey(entry.entryDate) ? entry.entryDate : localDateKey(createdAt)
            };
        }

        loadJson(key, fallback) {
            try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch (_) { return fallback; }
        }
        saveJson(key, value) {
            try {
                localStorage.setItem(key, JSON.stringify(value));
                return true;
            } catch (error) {
                console.error(`Could not save ${key}:`, error);
                return false;
            }
        }
        async saveCustomPreferences(categories, tags) {
            if (this.storage.isEncrypted) {
                await this.storage.putPreferences({ categories, tags });
                return;
            }
            const previousCategories = this.customCategories || [];
            const previousTags = this.customTags || [];
            if (!this.saveJson("projournalCategories", categories) || !this.saveJson("projournalTags", tags)) {
                this.saveJson("projournalCategories", previousCategories);
                this.saveJson("projournalTags", previousTags);
                throw new Error("Could not save custom categories and tags.");
            }
        }
        async persistAll(showError = true, entries = this.entries) {
            try { await this.storage.replace(entries); return true; }
            catch (error) {
                console.error("Storage error:", error);
                if (showError) this.toast("Could not access browser storage", true);
                return false;
            }
        }

        bindEvents() {
            if (this.eventsBound) return;
            $$(".nav-button").forEach(button => button.addEventListener("click", () => this.navigate(button.dataset.view)));
            $("#newEntryButton").addEventListener("click", () => this.newEntry());
            $("#openSidebar").addEventListener("click", () => {
                $("#sidebar").classList.add("open");
                $("#sidebarBackdrop").hidden = false;
                $("#openSidebar").setAttribute("aria-expanded", "true");
            });
            $("#closeSidebar").addEventListener("click", () => {
                $("#sidebar").classList.remove("open");
                $("#sidebarBackdrop").hidden = true;
                $("#openSidebar").setAttribute("aria-expanded", "false");
                $("#openSidebar").focus();
            });
            $("#sidebarBackdrop").addEventListener("click", () => {
                $("#sidebar").classList.remove("open");
                $("#sidebarBackdrop").hidden = true;
                $("#openSidebar").setAttribute("aria-expanded", "false");
                $("#openSidebar").focus();
            });
            $("#themeToggle").addEventListener("click", () => this.toggleTheme());
            $("#lockButton").addEventListener("click", () => this.lockApp());
            $("#searchInput").addEventListener("input", () => this.renderList());
            ["moodFilter", "categoryFilter", "tagFilter", "sortFilter", "favoriteFilter", "dateFromFilter", "dateToFilter"].forEach(id => $("#" + id).addEventListener("change", () => this.renderList()));
            $("#titleInput").addEventListener("input", () => this.queueSave());
            $("#tagInput").addEventListener("input", () => this.queueSave());
            $("#categoryInput").addEventListener("change", async () => {
                if ($("#categoryInput").value === "__new") {
                    const name = window.prompt("New category name:");
                    if (!name?.trim()) {
                        $("#categoryInput").value = "Personal";
                        return;
                    }
                    const category = name.trim();
                    if (!this.customCategories.includes(category)) {
                        const categories = [...this.customCategories, category];
                        try {
                            await this.saveCustomPreferences(categories, this.customTags);
                        } catch (error) {
                            console.error("Could not save category:", error);
                            this.toast(error.message, true);
                            $("#categoryInput").value = "Personal";
                            return;
                        }
                        this.customCategories = categories;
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
            $("#chooseAttachments").addEventListener("click", () => $("#attachmentInput").click());
            $("#attachmentInput").addEventListener("change", async event => {
                await this.addAttachments(Array.from(event.target.files || []));
                event.target.value = "";
            });
            $("#saveButton").addEventListener("click", () => this.saveCurrent(false));
            window.addEventListener("beforeunload", () => {
                this.preservePendingEntry();
                this.saveCurrent(false);
            });
            window.addEventListener("keydown", event => this.handleGlobalKeys(event));
            $("#promptButton").addEventListener("click", () => this.showWritingPrompt());
            $("#hidePromptButton").addEventListener("click", () => { $("#writingPrompt").hidden = true; });
            $("#focusModeButton").addEventListener("click", () => this.toggleFocusMode());
            $("#voiceButton").addEventListener("click", () => this.toggleVoiceRecognition());
            $("#insertTranscript").addEventListener("click", () => this.insertVoiceTranscript());
            $("#discardTranscript").addEventListener("click", () => this.discardVoiceTranscript());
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
            this.eventsBound = true;
        }

        setupMoodControls() {
            $("#moodPicker").innerHTML = MOODS.map(item => `<button type="button" class="mood-button ${item[0] === this.selectedMood ? "selected" : ""}" data-mood="${item[0]}" title="${item[1]}" aria-label="${item[1]}" aria-pressed="${item[0] === this.selectedMood}">${item[2]}</button>`).join("");
            $("#moodPicker").addEventListener("click", event => {
                const button = event.target.closest("[data-mood]");
                if (!button) return;
                this.selectedMood = button.dataset.mood;
                $$("#moodPicker .mood-button").forEach(item => {
                    item.classList.toggle("selected", item === button);
                    item.setAttribute("aria-pressed", String(item === button));
                });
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
                    this.renderAttachments(null);
                }
            }
        }
        async newEntry(switchView = true) {
            if (!await this.saveCurrent(true)) return;
            const now = Date.now();
            const entry = {
                id: uid(), title: "", text: "", mood: "Neutral", category: "Personal", tags: [],
                attachments: [], favorite: false, pinned: false, archived: false, draft: true,
                createdAt: now, updatedAt: now, entryDate: localDateKey(now)
            };
            this.entries.unshift(entry);
            if (!await this.persistEntry(entry)) {
                this.entries = this.entries.filter(item => item.id !== entry.id);
                return;
            }
            this.loadEntry(entry.id);
            if (switchView) this.navigate("journal");
            if (switchView && window.innerWidth <= 768) $("#journalLayout").classList.remove("mobile-list");
            $("#titleInput").focus();
            return entry;
        }
        async persistEntry(entry) {
            try {
                await this.storage.put(entry);
                const index = this.entries.findIndex(item => item.id === entry.id);
                if (index >= 0) this.entries[index] = entry;
                this.renderList();
                return true;
            } catch (error) {
                console.error("Could not save new entry:", error);
                this.toast("Could not save entry", true);
                return false;
            }
        }
        loadEntry(id) {
            const entry = this.entries.find(item => item.id === id);
            if (!entry) return;
            if (this.recognition && this.currentId !== id) this.stopVoiceRecognition();
            this.saveRequest++;
            this.currentId = id;
            this.selectedMood = entry.mood || "Neutral";
            $("#titleInput").value = entry.title;
            $("#journalText").value = entry.text;
            $("#categoryInput").value = entry.category || "Personal";
            $("#tagInput").value = (entry.tags || []).join(", ");
            $$("#moodPicker .mood-button").forEach(button => {
                const selected = button.dataset.mood === this.selectedMood;
                button.classList.toggle("selected", selected);
                button.setAttribute("aria-pressed", String(selected));
            });
            this.updateEntryActionButtons(entry);
            this.undoStack = [entry.text];
            this.redoStack = [];
            this.previewOpen = false;
            $("#markdownPreview").classList.remove("active");
            $("#journalText").style.display = "";
            $("#previewButton").setAttribute("aria-pressed", "false");
            this.updateStats();
            this.updateSaveStatus(entry.updatedAt ? "Saved just now" : "Not saved");
            this.renderAttachments(entry);
            this.renderList();
            if (window.innerWidth <= 768) $("#journalLayout").classList.remove("mobile-list");
        }
        currentEntry() { return this.entries.find(entry => entry.id === this.currentId); }
        async updateAttachmentAvailability() {
            const available = await this.storage.supportsAttachments();
            $("#chooseAttachments").disabled = !available;
            $("#attachmentInput").disabled = !available;
            $("#attachmentStatus").textContent = available
                ? "Images and documents are stored in this browser. Limits: 10 MiB per image, 25 MiB per document, 50 MiB per entry."
                : "Attachments require IndexedDB and are unavailable in localStorage fallback mode.";
        }
        revokeAttachmentUrls() {
            for (const url of this.attachmentUrls || []) URL.revokeObjectURL(url);
            this.attachmentUrls = [];
        }
        async renderAttachments(entry = this.currentEntry()) {
            const list = $("#attachmentsList");
            if (!list) return;
            this.revokeAttachmentUrls();
            list.textContent = "";
            if (!entry || !entry.attachments?.length) return;
            const entryId = entry.id;
            for (const metadata of entry.attachments) {
                const card = document.createElement("div");
                card.className = "attachment-card";
                const content = document.createElement("div");
                const remove = document.createElement("button");
                remove.type = "button";
                remove.className = "attachment-remove";
                remove.dataset.attachmentId = metadata.id;
                remove.setAttribute("aria-label", `Remove attachment ${metadata.name}`);
                remove.textContent = "×";
                let record = null;
                try { record = await this.storage.getAttachment(metadata.id); }
                catch (error) { console.error("Could not read attachment:", error); }
                if (this.currentId !== entryId) return;
                let valid = false;
                try {
                    valid = Boolean(record && record.entryId === entryId && record.type === metadata.type &&
                        await validateAttachmentBlob(record.blob, metadata.type, metadata.size));
                } catch (error) {
                    console.error("Could not validate attachment:", error);
                }
                if (!valid) {
                    const missing = document.createElement("span");
                    missing.className = "attachment-missing";
                    missing.textContent = `${metadata.name} (unavailable or corrupted)`;
                    content.appendChild(missing);
                } else {
                    const url = URL.createObjectURL(record.blob);
                    (this.attachmentUrls || (this.attachmentUrls = [])).push(url);
                    const link = document.createElement("a");
                    link.className = "attachment-content";
                    link.href = url;
                    link.download = metadata.name;
                    link.textContent = `${metadata.name} (${formatBytes(metadata.size)})`;
                    if (metadata.type.startsWith("image/")) {
                        const image = document.createElement("img");
                        image.className = "attachment-preview";
                        image.src = url;
                        image.alt = metadata.name;
                        link.prepend(image);
                    }
                    content.appendChild(link);
                }
                card.append(content, remove);
                list.appendChild(card);
            }
            list.onclick = event => {
                const button = event.target.closest("[data-attachment-id]");
                if (button) this.removeAttachment(button.dataset.attachmentId);
            };
        }
        async addAttachments(files) {
            if (!files.length) return;
            if (!await this.storage.supportsAttachments()) {
                this.toast("Attachments require IndexedDB", true);
                return;
            }
            if (!await this.saveCurrent(false)) return;
            let entry = this.currentEntry();
            if (!entry) {
                this.toast("Save the entry before adding attachments", true);
                return;
            }
            let totalBytes = (entry.attachments || []).reduce((total, item) => total + item.size, 0);
            let added = 0;
            const failures = [];
            for (const file of files) {
                try {
                    await validateAttachmentFile(file);
                    if (totalBytes + file.size > MAX_ENTRY_ATTACHMENT_BYTES) {
                        throw new Error("Attachments exceed the 50 MiB per-entry limit.");
                    }
                    const metadata = { id: uid(), name: file.name, type: file.type, size: file.size, createdAt: Date.now() };
                    const updated = { ...entry, attachments: [...(entry.attachments || []), metadata], updatedAt: Date.now() };
                    await this.storage.addAttachment(updated, {
                        ...metadata,
                        entryId: entry.id,
                        blob: file.slice(0, file.size, file.type)
                    });
                    this.entries = this.entries.map(item => item.id === entry.id ? updated : item);
                    entry = updated;
                    totalBytes += file.size;
                    added++;
                } catch (error) {
                    failures.push(`${file.name || "File"}: ${error.message}`);
                }
            }
            await this.renderAttachments(entry);
            this.renderList();
            if (failures.length) {
                console.error("Some attachments could not be added:", failures);
                this.toast(failures[0], true);
            } else if (added) {
                this.toast(`${added} attachment${added === 1 ? "" : "s"} added`);
            }
        }
        async removeAttachment(attachmentId) {
            const entry = this.currentEntry();
            if (!entry) return;
            try {
                const updated = await this.storage.removeAttachment(entry, attachmentId);
                this.entries = this.entries.map(item => item.id === entry.id ? updated : item);
                await this.renderAttachments(updated);
                this.renderList();
                this.toast("Attachment removed");
            } catch (error) {
                console.error("Could not remove attachment:", error);
                this.toast("Could not remove attachment", true);
            }
        }
        updateEntryActionButtons(entry) {
            const actions = [
                ["favoriteButton", "favorite", "Add to favorites", "Remove from favorites"],
                ["pinButton", "pinned", "Pin entry", "Unpin entry"],
                ["archiveButton", "archived", "Archive entry", "Restore entry"]
            ];
            actions.forEach(([id, field, inactiveLabel, activeLabel]) => {
                const button = $("#" + id);
                const active = Boolean(entry[field]);
                button.classList.toggle("active", active);
                button.setAttribute("aria-pressed", String(active));
                button.setAttribute("aria-label", active ? activeLabel : inactiveLabel);
                button.title = active ? activeLabel : inactiveLabel;
            });
            $("#archiveButton").innerHTML = entry.archived ? `<i class="ph ph-archive-tray"></i>` : `<i class="ph ph-archive"></i>`;
        }
        queueSave() {
            if (!this.currentId) {
                const title = $("#titleInput").value.trim();
                const text = $("#journalText").value;
                if (!title && !text) return;
                const now = Date.now();
                const entry = {
                    id: uid(), title, text, mood: this.selectedMood, category: $("#categoryInput").value,
                    tags: $("#tagInput").value.split(",").map(tag => tag.trim()).filter(Boolean),
                    attachments: [],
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
        preservePendingEntry() {
            if (this.storage.isEncrypted) {
                try { localStorage.removeItem(RECOVERY_KEY); }
                catch (error) { console.warn("Could not clear the plaintext recovery marker from encrypted mode:", error); }
                return;
            }
            const entry = this.currentEntry();
            if (!entry) return;
            const title = $("#titleInput").value.trim();
            const text = $("#journalText").value;
            const recovery = {
                ...entry,
                title,
                text,
                mood: this.selectedMood,
                category: $("#categoryInput").value === "__new" ? "Personal" : $("#categoryInput").value,
                tags: [...new Set($("#tagInput").value.split(",").map(tag => tag.trim()).filter(Boolean))],
                draft: !title && !text,
                updatedAt: Date.now()
            };
            try {
                localStorage.setItem(RECOVERY_KEY, JSON.stringify(recovery));
            } catch (error) {
                console.error("Could not preserve pending journal text:", error);
                this.toast("Could not preserve unsaved writing", true);
            }
        }
        async saveCurrent(auto = false) {
            clearTimeout(this.saveTimer);
            const entry = this.currentEntry();
            if (!entry) return true;
            const title = $("#titleInput").value.trim();
            const text = $("#journalText").value;
            const tags = $("#tagInput").value.split(",").map(tag => tag.trim()).filter(Boolean);
            const now = Date.now();
            const updated = {
                ...entry,
                title,
                text,
                mood: this.selectedMood,
                category: $("#categoryInput").value === "__new" ? "Personal" : $("#categoryInput").value,
                tags: [...new Set(tags)],
                draft: !title && !text,
                updatedAt: now
            };
            const request = ++this.saveRequest;
            this.entries = this.entries.map(item => item.id === entry.id ? updated : item);
            this.updateSaveStatus("Saving...");
            try {
                await this.storage.put(updated);
                if (this.currentId === entry.id && this.saveRequest === request) {
                    this.updateSaveStatus(updated.draft ? "Draft saved" : "Saved just now");
                    $("#editedTimestamp").textContent = `Edited ${new Date(now).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`;
                    this.updatePreview();
                }
                this.renderList();
                if (!auto && this.currentId === entry.id) this.toast(updated.draft ? "Draft saved" : "Entry saved");
                if (this.currentId === entry.id) this.refreshView();
                return true;
            } catch (error) {
                console.error("Save failed:", error);
                if (this.currentId === entry.id && this.saveRequest === request) {
                    this.updateSaveStatus("Error saving", true);
                    this.toast("Could not save entry", true);
                }
                return false;
            }
        }

        renderList() {
            const entries = filterEntries(this.entries, {
                query: $("#searchInput")?.value || "",
                mood: $("#moodFilter")?.value || "",
                category: $("#categoryFilter")?.value || "",
                tag: $("#tagFilter")?.value || "",
                sort: $("#sortFilter")?.value || "newest",
                favoriteFilter: $("#favoriteFilter")?.value || "",
                dateFrom: $("#dateFromFilter")?.value || "",
                dateTo: $("#dateToFilter")?.value || ""
            });
            const tags = [...new Set([...this.entries.flatMap(entry => entry.tags || []), ...this.customTags])].sort();
            const currentTag = $("#tagFilter").value;
            $("#tagFilter").innerHTML = `<option value="">All tags</option>${tags.map(value => `<option value="${escapeHtml(value)}">${escapeHtml(value)}</option>`).join("")}`;
            if (tags.includes(currentTag)) $("#tagFilter").value = currentTag;
            $("#entryList").innerHTML = entries.length ? entries.map(entry => `
                <article class="entry-card ${entry.id === this.currentId ? "active" : ""}" data-entry-id="${escapeHtml(entry.id)}" role="button" tabindex="0" aria-label="Open ${escapeHtml(entry.title || "Untitled Entry")}">
                    <div class="entry-card-top"><span>${entry.draft ? "Draft · " : ""}${formatDate(entry.entryDate || entry.createdAt)}</span><span>${entry.pinned ? "📌 " : ""}${entry.favorite ? "★ " : ""}${moodInfo(entry.mood)[2]}</span></div>
                    <div class="entry-card-title">${escapeHtml(entry.title || "Untitled Entry")}</div>
                    <div class="entry-card-preview">${escapeHtml(entry.text || "Start writing...")}</div>
                    ${entry.tags?.length ? `<div class="tag-row">${entry.tags.map(value => `<span class="tag-chip">${escapeHtml(value)}</span>`).join("")}</div>` : ""}
                </article>`).join("") : `<div class="empty-state"><div><i class="ph ph-notebook"></i><p>No entries found</p></div></div>`;
            $$("#entryList .entry-card").forEach(card => card.addEventListener("click", async () => {
                if (!await this.saveCurrent(false)) return;
                this.loadEntry(card.dataset.entryId);
                if (window.innerWidth <= 768) $("#journalLayout").classList.remove("mobile-list");
            }));
            $$("#entryList .entry-card").forEach(card => card.addEventListener("keydown", event => {
                if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    card.click();
                }
            }));
        }

        async toggleFlag(flag) {
            if (!await this.saveCurrent(true)) return;
            const entry = this.currentEntry();
            if (!entry) return;
            const updated = { ...entry, [flag]: !entry[flag], updatedAt: Date.now() };
            try {
                await this.storage.put(updated);
                this.entries = this.entries.map(item => item.id === entry.id ? updated : item);
                if (this.currentId === entry.id) this.updateEntryActionButtons(updated);
                this.renderList();
                this.refreshView();
                this.toast(flag === "favorite" ? (updated.favorite ? "Added to favorites" : "Removed from favorites") : flag === "pinned" ? (updated.pinned ? "Entry pinned" : "Entry unpinned") : (updated.archived ? "Entry archived" : "Entry restored"));
            } catch (error) {
                console.error("Could not update entry:", error);
                this.toast("Could not update entry", true);
            }
        }
        async duplicateEntry() {
            if (!await this.saveCurrent(false)) return;
            const entry = this.currentEntry();
            if (!entry) return;
            const now = Date.now();
            const copy = { ...entry, id: uid(), title: `${entry.title || "Untitled"} (copy)`, draft: false, favorite: false, pinned: false, archived: false, createdAt: now, updatedAt: now };
            try {
                await this.storage.duplicateEntry(entry, copy);
            } catch (error) {
                console.error("Could not duplicate entry:", error);
                this.toast("Could not duplicate entry", true);
                return;
            }
            this.entries.unshift(copy);
            this.loadEntry(copy.id);
            this.navigate("journal");
            this.toast("Entry duplicated");
        }
        async deleteCurrent() {
            const entry = this.currentEntry();
            if (!entry) return;
            if (!window.confirm("Delete this entry permanently?")) return;
            if (!await this.saveCurrent(false)) return;
            try {
                await this.storage.remove(entry.id);
            } catch (error) {
                console.error("Could not delete entry:", error);
                this.toast("Could not delete entry", true);
                return;
            }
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
            if (type === "strike") replacement = `~~${selected || "strikethrough"}~~`;
            if (type === "code") replacement = `\`${selected || "code"}\``;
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
            if (event.key.toLowerCase() === "z") { event.preventDefault(); this.formatText(event.shiftKey ? "redo" : "undo"); }
        }
        handleGlobalKeys(event) {
            const modal = $("#importModal");
            const modalOpen = modal.classList.contains("open");
            if (event.key === "Escape") {
                if (modalOpen) this.closeImport();
                else if (document.body.classList.contains("focus-mode")) this.toggleFocusMode(false);
                else {
                    $("#sidebar").classList.remove("open");
                    $("#sidebarBackdrop").hidden = true;
                    $("#openSidebar").setAttribute("aria-expanded", "false");
                }
                return;
            }
            if (modalOpen && event.key === "Tab") {
                const controls = $$("#importModal button, #importModal input").filter(control => !control.disabled);
                if (!controls.length) return;
                const first = controls[0], last = controls[controls.length - 1];
                if (event.shiftKey && document.activeElement === first) {
                    event.preventDefault();
                    last.focus();
                } else if (!event.shiftKey && document.activeElement === last) {
                    event.preventDefault();
                    first.focus();
                }
                return;
            }
            if (!(event.ctrlKey || event.metaKey)) return;
            const key = event.key.toLowerCase();
            if (event.shiftKey && key === "f") {
                event.preventDefault();
                this.toggleFocusMode();
            } else if (event.shiftKey && key === "p") {
                event.preventDefault();
                this.showWritingPrompt();
            } else if (key === "s") {
                event.preventDefault();
                this.saveCurrent(false);
            } else if (key === "n") {
                event.preventDefault();
                this.newEntry();
            } else if (key === "enter") {
                event.preventDefault();
                this.saveCurrent(false);
            }
        }
        showWritingPrompt() {
            const prompt = WRITING_PROMPTS[Math.floor(Math.random() * WRITING_PROMPTS.length)];
            $("#writingPromptText").textContent = prompt;
            $("#writingPrompt").hidden = false;
        }
        toggleFocusMode(force) {
            const enabled = force === undefined ? !document.body.classList.contains("focus-mode") : force;
            document.body.classList.toggle("focus-mode", enabled);
            const button = $("#focusModeButton");
            button.setAttribute("aria-pressed", String(enabled));
            button.setAttribute("aria-label", enabled ? "Exit distraction-free mode" : "Toggle distraction-free mode");
            button.title = enabled ? "Exit distraction-free mode (Esc)" : "Toggle distraction-free mode";
            button.innerHTML = enabled ? `<i class="ph ph-arrows-in"></i>` : `<i class="ph ph-arrows-out"></i>`;
            if (enabled) $("#journalText").focus();
        }
        toggleVoiceRecognition() {
            if (this.speechRecording) this.stopVoiceRecognition();
            else this.startVoiceRecognition();
        }
        startVoiceRecognition() {
            const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
            if (!Recognition) {
                $("#speechPanel").hidden = false;
                $("#speechStatus").textContent = "Voice recognition is not supported by this browser.";
                this.toast("Voice recognition is not supported by this browser", true);
                return false;
            }
            if (this.recognition) return false;
            try {
                const recognition = new Recognition();
                this.recognition = recognition;
                this.speechTargetEntryId = this.currentId;
                this.speechErrorMessage = "";
                recognition.lang = navigator.language || "en-US";
                recognition.continuous = true;
                recognition.interimResults = true;
                recognition.maxAlternatives = 1;
                recognition.onstart = () => {
                    if (this.recognition !== recognition) return;
                    this.speechRecording = true;
                    $("#speechPanel").hidden = false;
                    $("#speechDraft").disabled = true;
                    $("#insertTranscript").disabled = true;
                    $("#voiceButton").setAttribute("aria-pressed", "true");
                    $("#voiceButton").setAttribute("aria-label", "Stop voice transcription");
                    $("#voiceButton").title = "Stop voice transcription";
                    $("#speechStatus").textContent = "Listening. Your browser's speech service may process audio externally.";
                };
                recognition.onresult = event => {
                    if (this.recognition !== recognition) return;
                    const interim = [];
                    for (let index = event.resultIndex; index < event.results.length; index++) {
                        const result = event.results[index];
                        if (result.isFinal) {
                            const text = result[0].transcript.trim();
                            if (text) this.speechTranscript += `${this.speechTranscript ? " " : ""}${text}`;
                        } else interim.push(result[0].transcript);
                    }
                    $("#speechDraft").value = this.speechTranscript;
                    $("#speechStatus").textContent = interim.length
                        ? `Listening: ${interim.join(" ")}`
                        : "Listening. Your browser's speech service may process audio externally.";
                };
                recognition.onerror = event => {
                    if (this.recognition !== recognition) return;
                    const messages = {
                        "not-allowed": "Microphone permission was denied. Allow microphone access in browser settings to use voice input.",
                        "service-not-allowed": "The browser speech service is unavailable or not permitted.",
                        "audio-capture": "No microphone is available to the browser.",
                        "network": "The browser speech service is unavailable. Audio may require an external network service.",
                        "no-speech": "No speech was detected. You can try recording again.",
                        "aborted": "Voice recognition was stopped."
                    };
                    this.speechErrorMessage = messages[event.error] || `Voice recognition failed (${event.error || "unknown error"}).`;
                    $("#speechStatus").textContent = this.speechErrorMessage;
                    if (event.error !== "aborted") this.toast(this.speechErrorMessage, true);
                };
                recognition.onend = () => {
                    if (this.recognition !== recognition) return;
                    this.recognition = null;
                    this.speechRecording = false;
                    $("#speechDraft").disabled = false;
                    $("#insertTranscript").disabled = false;
                    $("#voiceButton").setAttribute("aria-pressed", "false");
                    $("#voiceButton").setAttribute("aria-label", "Start voice transcription");
                    $("#voiceButton").title = "Start voice transcription";
                    if (!this.speechErrorMessage) {
                        $("#speechStatus").textContent = this.speechTranscript
                            ? "Recording stopped. Review or edit the transcription; it has not been added to the entry."
                            : "Recording stopped. No speech was transcribed.";
                    }
                };
                $("#speechPanel").hidden = false;
                $("#speechDraft").value = this.speechTranscript;
                $("#speechStatus").textContent = "Starting microphone…";
                recognition.start();
                return true;
            } catch (error) {
                this.recognition = null;
                this.speechRecording = false;
                const message = error.name === "NotAllowedError"
                    ? "Microphone permission was denied."
                    : `Could not start voice recognition: ${error.message}`;
                $("#speechStatus").textContent = message;
                this.toast(message, true);
                return false;
            }
        }
        stopVoiceRecognition() {
            if (!this.recognition) return;
            try {
                this.recognition.stop();
                $("#speechStatus").textContent = "Stopping voice recognition…";
            } catch (error) {
                console.error("Could not stop voice recognition:", error);
                this.toast("Could not stop voice recognition", true);
            }
        }
        insertVoiceTranscript() {
            if (this.speechRecording) {
                this.toast("Stop recording before inserting the transcription", true);
                return;
            }
            if (this.speechTargetEntryId && this.currentId !== this.speechTargetEntryId) {
                this.toast("Return to the entry where you recorded this transcription", true);
                return;
            }
            const transcript = $("#speechDraft").value.trim();
            if (!transcript) {
                this.toast("There is no transcription to insert", true);
                return;
            }
            const textarea = $("#journalText");
            const separator = textarea.value && !textarea.value.endsWith("\n") ? "\n\n" : "";
            const insertion = `${separator}${transcript}`;
            textarea.setRangeText(insertion, textarea.selectionStart, textarea.selectionEnd, "end");
            textarea.dispatchEvent(new Event("input"));
            textarea.focus();
            this.discardVoiceTranscript();
        }
        discardVoiceTranscript() {
            const recognition = this.recognition;
            this.recognition = null;
            this.speechRecording = false;
            if (recognition) {
                try { recognition.abort(); }
                catch (error) {
                    console.error("Could not discard voice recognition:", error);
                    this.toast("Could not discard voice recognition", true);
                }
            }
            this.speechTranscript = "";
            this.speechTargetEntryId = null;
            this.speechErrorMessage = "";
            $("#speechDraft").value = "";
            $("#speechDraft").disabled = true;
            $("#insertTranscript").disabled = false;
            $("#speechPanel").hidden = true;
            $("#speechStatus").textContent = "";
            $("#voiceButton").setAttribute("aria-pressed", "false");
            $("#voiceButton").setAttribute("aria-label", "Start voice transcription");
            $("#voiceButton").title = "Start voice transcription";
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
            $("#previewButton").setAttribute("aria-pressed", String(this.previewOpen));
            $("#previewButton").setAttribute("aria-label", this.previewOpen ? "Hide preview" : "Show preview");
            $("#previewButton").title = this.previewOpen ? "Hide preview" : "Show preview";
            if (this.previewOpen) this.updatePreview();
        }
        updatePreview() {
            const raw = $("#journalText").value;
            $("#markdownPreview").innerHTML = markdownToSafeHtml(raw, window.marked, window.DOMPurify);
        }

        navigate(view) {
            $$(".nav-button").forEach(button => {
                const active = button.dataset.view === view;
                button.classList.toggle("active", active);
                if (active) button.setAttribute("aria-current", "page");
                else button.removeAttribute("aria-current");
            });
            $$(".view").forEach(panel => panel.classList.remove("active"));
            const map = { dashboard: "dashboardView", journal: "journalView", calendar: "calendarView", insights: "insightsView", favorites: "favoritesView", tags: "tagsView", archive: "archiveView", settings: "settingsView" };
            $("#" + map[view]).classList.add("active");
            $("#pageTitle").textContent = view === "dashboard" ? "Dashboard" : view[0].toUpperCase() + view.slice(1);
            $("#sidebar").classList.remove("open");
            $("#sidebarBackdrop").hidden = true;
            $("#openSidebar").setAttribute("aria-expanded", "false");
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
            const weekStartKey = localDateKey(weekStart);
            const todayKey = localDateKey(now);
            const thisWeek = entries.filter(entry => {
                const dateKey = localDateKey(entry.entryDate || entry.createdAt);
                return dateKey >= weekStartKey && dateKey <= todayKey;
            }).length;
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
            $$("#dashboardContent .recent-row").forEach(row => {
                row.addEventListener("click", () => this.openEntry(row.dataset.entryId));
                row.addEventListener("keydown", event => {
                    if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        this.openEntry(row.dataset.entryId);
                    }
                });
            });
        }
        recentRow(entry) {
            return `<div class="recent-row" data-entry-id="${escapeHtml(entry.id)}" role="button" tabindex="0" aria-label="Open ${escapeHtml(entry.title || "Untitled Entry")}"><div class="recent-main"><div class="recent-title">${escapeHtml(entry.title || "Untitled Entry")}</div><div class="recent-meta">${formatDate(entry.updatedAt)} · ${this.wordCount(entry)} words</div></div><span>${moodInfo(entry.mood)[2]}</span></div>`;
        }

        async openEntry(id) {
            if (!await this.saveCurrent(false)) return;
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
                const dayEntries = this.entries.filter(entry => !entry.archived && !entry.draft && localDateKey(entry.entryDate || entry.createdAt) === key);
                const isToday = key === localDateKey(new Date());
                const ariaLabel = `${formatDate(key)}, ${dayEntries.length} ${dayEntries.length === 1 ? "entry" : "entries"}`;
                html += `<div class="calendar-day ${date.getMonth() !== month ? "muted" : ""} ${isToday ? "today" : ""} ${key === this.selectedCalendarDate ? "selected" : ""}"><button type="button" class="calendar-day-select" data-date="${key}" aria-label="${ariaLabel}" aria-pressed="${key === this.selectedCalendarDate}"><span class="calendar-day-number">${date.getDate()}</span></button><div class="day-entries">${dayEntries.slice(0, 3).map(entry => `<button type="button" class="day-entry" data-entry-id="${escapeHtml(entry.id)}">${escapeHtml(entry.title || "Untitled")} ${moodInfo(entry.mood)[2]}</button>`).join("")}</div></div>`;
            }
            html += `</div>`;
            $("#calendarContent").innerHTML = html;
            $("#prevMonth").addEventListener("click", () => { this.calendarDate = new Date(year, month - 1, 1); this.renderCalendar(); });
            $("#nextMonth").addEventListener("click", () => { this.calendarDate = new Date(year, month + 1, 1); this.renderCalendar(); });
            $("#calendarQuickCreate").addEventListener("click", () => this.newEntryForDate(this.selectedCalendarDate));
            $$("#calendarContent .day-entry").forEach(item => item.addEventListener("click", () => this.openEntry(item.dataset.entryId)));
            $$("#calendarContent .calendar-day-select").forEach(item => item.addEventListener("click", () => {
                this.selectedCalendarDate = item.dataset.date;
                $$("#calendarContent .calendar-day").forEach(day => {
                    const selected = day.querySelector(".calendar-day-select") === item;
                    day.classList.toggle("selected", selected);
                    day.querySelector(".calendar-day-select").setAttribute("aria-pressed", String(selected));
                });
            }));
        }
        async newEntryForDate(dateKey) {
            if (!isDateKey(dateKey)) return;
            const entry = await this.newEntry(true);
            if (!entry) return;
            const updated = { ...entry, entryDate: dateKey };
            try {
                await this.storage.put(updated);
                this.entries = this.entries.map(item => item.id === entry.id ? updated : item);
                $("#editedTimestamp").textContent = `Entry date ${dateKey}`;
            } catch (error) {
                console.error("Could not save calendar entry date:", error);
                this.toast("Could not save entry date", true);
            }
        }

        renderInsights(year = this.analyticsYear) {
            const entries = this.getVisibleEntries();
            this.analyticsYear = Number(year);
            const yearEntries = entries.filter(entry => localDateKey(entry.entryDate || entry.createdAt).startsWith(`${this.analyticsYear}-`));
            const monthData = Array(12).fill(0);
            const dayData = new Map();
            yearEntries.forEach(entry => {
                const dateKey = localDateKey(entry.entryDate || entry.createdAt);
                monthData[Number(dateKey.slice(5, 7)) - 1]++;
                dayData.set(dateKey, (dayData.get(dateKey) || 0) + 1);
            });
            const max = Math.max(1, ...monthData);
            const moodCounts = MOODS.map(item => [item[0], item[2], yearEntries.filter(entry => entry.mood === item[0]).length]);
            const years = [...new Set([new Date().getFullYear(), ...entries.map(entry => Number(localDateKey(entry.entryDate || entry.createdAt).slice(0, 4)))])].sort((a, b) => b - a);
            const first = new Date(this.analyticsYear, 0, 1);
            first.setDate(first.getDate() - first.getDay());
            const daysInYear = (new Date(this.analyticsYear + 1, 0, 0) - new Date(this.analyticsYear, 0, 1)) / 86400000 + 1;
            const heatmapLength = Math.ceil((daysInYear + new Date(this.analyticsYear, 0, 1).getDay()) / 7) * 7;
            const heatmap = Array.from({ length: heatmapLength }, (_, index) => {
                const date = new Date(first);
                date.setDate(first.getDate() + index);
                const key = localDateKey(date);
                const count = dayData.get(key) || 0;
                const level = count === 0 ? 0 : count === 1 ? 1 : count === 2 ? 2 : 3;
                return `<span class="heatmap-cell level-${level}" title="${key}: ${count} ${count === 1 ? "entry" : "entries"}" aria-label="${formatDate(key)}: ${count} ${count === 1 ? "entry" : "entries"}"></span>`;
            }).join("");
            $("#insightsContent").innerHTML = `
                <div class="dashboard-grid"><div class="metric-card"><div class="metric-label">Archived</div><div class="metric-value">${this.entries.filter(entry => entry.archived).length}</div></div><div class="metric-card"><div class="metric-label">Favorites</div><div class="metric-value">${entries.filter(entry => entry.favorite).length}</div></div><div class="metric-card"><div class="metric-label">Pinned</div><div class="metric-value">${entries.filter(entry => entry.pinned).length}</div></div><div class="metric-card"><div class="metric-label">Longest streak</div><div class="metric-value">${this.streak().longest} days</div></div></div>
                <section class="panel" style="margin-top:14px"><div class="calendar-head"><h2 style="margin:0">Writing activity</h2><label>Year <select class="field" id="analyticsYear" aria-label="Analytics year">${years.map(item => `<option value="${item}" ${item === this.analyticsYear ? "selected" : ""}>${item}</option>`).join("")}</select></label></div><div class="heatmap-grid" role="img" aria-label="Daily writing activity for ${this.analyticsYear}">${heatmap}</div><div class="mood-bars">${monthData.map((count, index) => `<div class="mood-row"><span>${new Date(this.analyticsYear, index, 1).toLocaleDateString(undefined, { month: "short" })}</span><div class="mood-track"><div class="mood-fill" style="width:${count / max * 100}%"></div></div><span>${count}</span></div>`).join("")}</div></section>
                <div class="dashboard-body"><section class="panel"><h2>Year summary</h2><p>${yearEntries.length} ${yearEntries.length === 1 ? "entry" : "entries"} · ${yearEntries.reduce((sum, entry) => sum + this.wordCount(entry), 0).toLocaleString()} words</p></section><section class="panel"><h2>Mood distribution</h2><div class="mood-bars">${moodCounts.map(item => `<div class="mood-row"><span>${item[1]}</span><div class="mood-track"><div class="mood-fill" style="width:${item[2] / Math.max(1, yearEntries.length) * 100}%"></div></div><span>${item[2]}</span></div>`).join("")}</div></section></div>`;
            $("#analyticsYear").addEventListener("change", event => this.renderInsights(Number(event.target.value)));
        }

        renderFavorites() { this.renderEntryCards("favoritesContent", this.getVisibleEntries().filter(entry => entry.favorite), "No favorite entries"); }
        renderArchive() { this.renderEntryCards("archiveContent", this.entries.filter(entry => entry.archived), "No archived entries"); }
        renderEntryCards(containerId, entries, emptyText) {
            $("#" + containerId).innerHTML = entries.length ? `<div class="cards-grid">${entries.map(entry => `<article class="tag-card" data-entry-id="${escapeHtml(entry.id)}" role="button" tabindex="0" aria-label="Open ${escapeHtml(entry.title || "Untitled Entry")}"><h3>${escapeHtml(entry.title || "Untitled Entry")}</h3><p>${formatDate(entry.updatedAt)} · ${this.wordCount(entry)} words · ${moodInfo(entry.mood)[2]}</p></article>`).join("")}</div>` : `<div class="empty-state"><div><i class="ph ph-star"></i><p>${emptyText}</p></div></div>`;
            $$("#" + containerId + " .tag-card").forEach(card => {
                card.addEventListener("click", () => this.openEntry(card.dataset.entryId));
                card.addEventListener("keydown", event => {
                    if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        this.openEntry(card.dataset.entryId);
                    }
                });
            });
        }
        renderTags() {
            const tags = [...new Set([...this.entries.flatMap(entry => entry.tags || []), ...this.customTags])].sort();
            $("#tagsContent").innerHTML = `<div style="display:flex;justify-content:flex-end;margin-bottom:12px"><button class="btn" id="addTagButton"><i class="ph ph-plus"></i>Add tag</button></div><div class="cards-grid">${tags.map(tag => {
                const count = this.entries.filter(entry => (entry.tags || []).includes(tag)).length;
                return `<article class="tag-card"><h3><button class="tag-filter-button" data-tag-filter="${escapeHtml(tag)}">${escapeHtml(tag)}</button></h3><p>${count} ${count === 1 ? "entry" : "entries"} · Filter by this tag</p><div class="settings-actions" style="margin-top:12px"><button class="btn" data-tag-action="rename" data-tag-name="${escapeHtml(tag)}">Rename</button><button class="btn danger" data-tag-action="delete" data-tag-name="${escapeHtml(tag)}">Delete</button></div></article>`;
            }).join("")}</div>`;
            $("#addTagButton").addEventListener("click", async () => {
                const name = window.prompt("New tag name:");
                if (!name?.trim()) return;
                const tag = name.trim();
                if (!this.customTags.includes(tag)) {
                    const tags = [...this.customTags, tag];
                    try {
                        await this.saveCustomPreferences(this.customCategories, tags);
                    } catch (error) {
                        console.error("Could not save tag:", error);
                        this.toast(error.message, true);
                        return;
                    }
                    this.customTags = tags;
                }
                this.renderTags();
                this.renderList();
                this.toast(`Tag "${tag}" created`);
            });
            $$("#tagsContent [data-tag-filter]").forEach(button => button.addEventListener("click", () => {
                this.navigate("journal");
                $("#tagFilter").value = button.dataset.tagFilter;
                this.renderList();
            }));
            $$("#tagsContent [data-tag-action]").forEach(button => button.addEventListener("click", () => this.manageTag(button.dataset.tagAction, button.dataset.tagName)));
        }
        async manageTag(action, oldName) {
            if (!await this.saveCurrent(true)) return;
            let nextEntries = this.entries;
            let nextTags = this.customTags;
            if (action === "delete") {
                if (!window.confirm(`Delete tag "${oldName}" from all entries?`)) return;
                nextEntries = this.entries.map(entry => ({ ...entry, tags: (entry.tags || []).filter(tag => tag !== oldName), updatedAt: Date.now() }));
                nextTags = this.customTags.filter(tag => tag !== oldName);
            } else {
                const newName = window.prompt(`Rename "${oldName}"`, oldName);
                if (!newName?.trim() || newName.trim() === oldName) return;
                const renamed = newName.trim();
                nextEntries = this.entries.map(entry => ({ ...entry, tags: [...new Set((entry.tags || []).map(tag => tag === oldName ? renamed : tag))], updatedAt: Date.now() }));
                nextTags = this.customTags.map(tag => tag === oldName ? renamed : tag);
            }
            try {
                await this.saveCustomPreferences(this.customCategories, nextTags);
            } catch (error) {
                console.error("Could not save tag changes:", error);
                this.toast(error.message, true);
                return;
            }
            if (!await this.persistAll(true, nextEntries)) {
                try { await this.saveCustomPreferences(this.customCategories, this.customTags); }
                catch (error) {
                    console.error("Could not restore previous tag preferences:", error);
                    this.toast("Could not restore previous tag preferences.", true);
                }
                return;
            }
            this.entries = nextEntries;
            this.customTags = nextTags;
            this.renderTags();
            this.renderList();
            this.toast("Tags updated");
        }

        renderSettings() {
            const lockControls = this.lockConfig ? `
                <div class="lock-form">
                    <label for="lockIdleMinutes">Automatically lock after inactivity
                        <select class="field" id="lockIdleMinutes">
                            ${[1, 5, 10, 15, 30].map(minutes => `<option value="${minutes}" ${this.lockConfig.idleMinutes === minutes ? "selected" : ""}>${minutes} minutes</option>`).join("")}
                        </select>
                    </label>
                    <form id="disableLockForm" class="lock-form">
                        <label for="disableLockPassword">Current password
                            <input class="field" id="disableLockPassword" type="password" autocomplete="current-password" required>
                        </label>
                        <button class="btn danger" type="submit">Disable app lock</button>
                    </form>
                    <button class="btn" type="button" id="lockNowButton">Lock now</button>
                </div>` : `
                <form id="enableLockForm" class="lock-form">
                    <label for="newLockPassword">App-lock password (at least 8 characters)
                        <input class="field" id="newLockPassword" type="password" autocomplete="new-password" minlength="8" required>
                    </label>
                    <label for="confirmLockPassword">Confirm password
                        <input class="field" id="confirmLockPassword" type="password" autocomplete="new-password" minlength="8" required>
                    </label>
                    <label for="lockIdleMinutes">Automatically lock after inactivity
                        <select class="field" id="lockIdleMinutes">
                            <option value="1">1 minute</option><option value="5" selected>5 minutes</option>
                            <option value="10">10 minutes</option><option value="15">15 minutes</option><option value="30">30 minutes</option>
                        </select>
                    </label>
                    <button class="btn primary" type="submit">Enable app lock</button>
                </form>`;
            const encryptionControls = this.encryptionConfig ? `
                <div class="lock-form">
                    <label for="lockIdleMinutes">Automatically lock after inactivity
                        <select class="field" id="lockIdleMinutes">
                            ${[1, 5, 10, 15, 30].map(minutes => `<option value="${minutes}" ${this.encryptionConfig.idleMinutes === minutes ? "selected" : ""}>${minutes} minutes</option>`).join("")}
                        </select>
                    </label>
                    <form id="disableEncryptionForm" class="lock-form">
                        <label for="disableEncryptionPassphrase">Current encryption passphrase
                            <input class="field" id="disableEncryptionPassphrase" type="password" autocomplete="current-password" required>
                        </label>
                        <button class="btn danger" type="submit">Disable encryption</button>
                    </form>
                    <button class="btn" type="button" id="lockNowButton">Lock now</button>
                </div>` : `
                <form id="enableEncryptionForm" class="lock-form">
                    <label for="newEncryptionPassphrase">Encryption passphrase (at least 12 characters)
                        <input class="field" id="newEncryptionPassphrase" type="password" autocomplete="new-password" minlength="12" required>
                    </label>
                    <label for="confirmEncryptionPassphrase">Confirm passphrase
                        <input class="field" id="confirmEncryptionPassphrase" type="password" autocomplete="new-password" minlength="12" required>
                    </label>
                    <button class="btn primary" id="enableEncryptionButton" type="submit" ${!this.storage.db || !globalThis.crypto?.subtle ? "disabled" : ""}>Encrypt journal</button>
                    ${!this.storage.db || !globalThis.crypto?.subtle ? `<p>Encryption requires IndexedDB and Web Crypto in a secure browser context.</p>` : ""}
                </form>`;
            $("#settingsContent").innerHTML = `
                <div class="settings-grid">
                    <section class="panel settings-row"><div><strong>Theme</strong><p>Switch between light and dark appearance.</p></div><button class="btn" id="settingsTheme">${document.body.classList.contains("dark") ? "Use light theme" : "Use dark theme"}</button></section>
                    <section class="panel settings-row"><div><strong>Backup export</strong><p>JSON backups include attachments. Encrypted JSON uses a separate passphrase. Markdown, text, and PDF exports are always plaintext.</p></div><div class="settings-actions"><button class="btn" data-export="json">JSON</button><button class="btn" data-export="json-encrypted">Encrypted JSON</button><button class="btn" data-export="md">Markdown</button><button class="btn" data-export="txt">TXT</button><button class="btn" data-export="pdf">PDF</button></div></section>
                    <section class="panel settings-row"><div><strong>Import backup</strong><p>Entries remain local to this browser. Preview and validate before importing.</p></div><button class="btn" id="openImport">Import JSON</button></section>
                    ${!this.encryptionConfig ? `<section class="panel lock-settings">
                        <h2>Application lock</h2>
                        <p>This is a convenience barrier, not encryption. Journal entries, attachments, and backups remain plaintext in browser storage and can be accessed by someone with browser-profile or developer-tools access. Use a unique password; five incorrect attempts trigger a temporary delay.</p>
                        ${lockControls}
                        <p class="lock-status" id="lockSettingsStatus" role="status" aria-live="polite"></p>
                    </section>` : ""}
                    <section class="panel lock-settings">
                        <h2>Client-side encryption</h2>
                        <p>${this.encryptionConfig
                            ? "AES-GCM-256 encrypts entries, attachment metadata and contents, and custom categories/tags in IndexedDB. A PBKDF2-SHA-256 key is derived in memory; the passphrase is never stored. Forgotten passphrases cannot be recovered. Back up before changing devices."
                            : "Optional AES-GCM-256 encryption for journal entries, attachment metadata and contents, and custom categories/tags in IndexedDB. Encryption requires a passphrase; losing it means the journal cannot be recovered. Keep an encrypted backup in a separate safe location."}</p>
                        ${encryptionControls}
                        <p class="lock-status" id="encryptionSettingsStatus" role="status" aria-live="polite"></p>
                    </section>
                    <section class="panel settings-row"><div><strong>Privacy</strong><p>Journal content is stored locally in IndexedDB. No journal text is sent to a server by this app.</p></div></section>
                </div>`;
            $("#settingsTheme").addEventListener("click", () => this.toggleTheme());
            $("#openImport").addEventListener("click", () => this.openImport());
            $$("[data-export]").forEach(button => button.addEventListener("click", () => this.exportData(button.dataset.export)));
            if (this.encryptionConfig) {
                $("#lockIdleMinutes").addEventListener("change", () => this.updateLockTimeout());
                $("#disableEncryptionForm").addEventListener("submit", event => {
                    event.preventDefault();
                    this.disableEncryptionFromSettings();
                });
                $("#lockNowButton").addEventListener("click", () => this.lockApp());
            } else {
                $("#enableEncryptionForm").addEventListener("submit", event => {
                    event.preventDefault();
                    this.enableEncryptionFromSettings();
                });
            }
            if (!this.encryptionConfig) {
                if (this.lockConfig) {
                    $("#lockIdleMinutes").addEventListener("change", () => this.updateLockTimeout());
                    $("#disableLockForm").addEventListener("submit", event => {
                        event.preventDefault();
                        this.disableAppLock();
                    });
                    $("#lockNowButton").addEventListener("click", () => this.lockApp());
                } else {
                    $("#enableLockForm").addEventListener("submit", event => {
                        event.preventDefault();
                        this.enableAppLock();
                    });
                }
            }
        }

        toggleTheme() {
            document.body.classList.toggle("dark");
            const dark = document.body.classList.contains("dark");
            try {
                localStorage.setItem("theme", dark ? "dark" : "light");
            } catch (error) {
                console.error("Could not persist theme preference:", error);
                this.toast("Theme changed but could not be saved", true);
            }
            $("#themeToggle").innerHTML = dark ? `<i class="ph ph-sun"></i>` : `<i class="ph ph-moon"></i>`;
        }
        loadTheme() {
            let dark = false;
            try {
                dark = localStorage.getItem("theme") === "dark";
            } catch (error) {
                console.warn("Could not read theme preference:", error);
            }
            document.body.classList.toggle("dark", dark);
            $("#themeToggle").innerHTML = dark ? `<i class="ph ph-sun"></i>` : `<i class="ph ph-moon"></i>`;
        }

        exportPrompt() {
            const choice = window.prompt("Export format: json, md, txt, or pdf", "json");
            if (choice) this.exportData(choice.toLowerCase());
        }
        async exportData(format) {
            if (!await this.saveCurrent(true)) return;
            if (format === "pdf") {
                if (this.encryptionConfig && !window.confirm("PDF/print output is plaintext and will leave the encrypted browser store. Continue?")) return;
                if (!this.entries.length) { this.toast("No entries to print", true); return; }
                const printView = document.createElement("section");
                printView.id = "printExport";
                printView.innerHTML = buildPrintHtml(this.entries, window.marked, window.DOMPurify);
                document.body.appendChild(printView);
                try {
                    window.print();
                } finally {
                    printView.remove();
                }
                return;
            }
            const entries = this.entries;
            if (!entries.length) { this.toast("No entries to export", true); return; }
            if (this.encryptionConfig && ["md", "txt", "json"].includes(format) &&
                !window.confirm("This export will contain unencrypted journal content. Continue?")) return;
            let backupPassphrase = "";
            if (format === "json-encrypted") {
                backupPassphrase = window.prompt("Choose a passphrase for this encrypted backup (at least 12 characters). It cannot be recovered.");
                if (backupPassphrase === null) return;
                if (backupPassphrase.length < 12) {
                    this.toast("Encrypted backup passphrases must be at least 12 characters", true);
                    return;
                }
                if (backupPassphrase !== window.prompt("Confirm the encrypted backup passphrase.")) {
                    this.toast("Backup passphrases did not match", true);
                    return;
                }
                format = "json";
            }
            let output;
            try {
                let attachments = [];
                if (format === "json") {
                    const records = await this.storage.getAllAttachments();
                    const references = new Map();
                    entries.forEach(entry => (entry.attachments || []).forEach(metadata => {
                        if (references.has(metadata.id)) throw new Error("Attachment IDs are duplicated in journal entries.");
                        references.set(metadata.id, { entry, metadata });
                    }));
                    const byId = new Map(records.map(record => [record.id, record]));
                    for (const [id, reference] of references) {
                        const record = byId.get(id);
                        if (!record || record.entryId !== reference.entry.id || record.size !== reference.metadata.size ||
                            record.type !== reference.metadata.type ||
                            !await validateAttachmentBlob(record.blob, reference.metadata.type, reference.metadata.size)) {
                            throw new Error("One or more attachments are missing or corrupted; the backup was not created.");
                        }
                    }
                    const estimatedBytes = [...references.keys()].reduce((total, id) => {
                        const record = byId.get(id);
                        return total + Math.ceil(record.size / 3) * 4;
                    }, 0);
                    if (estimatedBytes > MAX_BACKUP_BYTES) throw new Error("The backup exceeds the 100 MiB export limit.");
                    attachments = await Promise.all([...references.values()].map(async ({ entry, metadata }) => {
                        const record = byId.get(metadata.id);
                        return {
                            id: metadata.id,
                            entryId: entry.id,
                            name: metadata.name,
                            type: metadata.type,
                            size: metadata.size,
                            createdAt: metadata.createdAt,
                            data: await blobToBase64(record.blob)
                        };
                    }));
                }
                output = buildExport(entries, format, new Date(), {
                    customCategories: this.customCategories,
                    customTags: this.customTags
                }, attachments);
                if (backupPassphrase) {
                    const envelope = await encryptBackupEnvelope(output.content, backupPassphrase);
                    output.content = JSON.stringify(envelope, null, 2);
                }
                if (new Blob([output.content]).size > MAX_BACKUP_BYTES) throw new Error("The backup exceeds the 100 MiB export limit.");
            } catch (error) {
                this.toast(error.message, true);
                return;
            }
            const url = URL.createObjectURL(new Blob([output.content], { type: `${output.mime};charset=utf-8` }));
            const link = document.createElement("a");
            link.href = url; link.download = output.filename; document.body.appendChild(link); link.click(); link.remove();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
            this.toast(`${format.toUpperCase()} exported`);
        }

        previewImport(file) {
            if (!file) return;
            const request = ++this.importReadRequest;
            this.importEntries = null;
            this.importAttachments = null;
            this.importCategories = null;
            this.importTags = null;
            if (file.size > MAX_BACKUP_BYTES) {
                $("#importPreview").textContent = "Invalid backup: file exceeds the 100 MiB limit.";
                return;
            }
            const reader = new FileReader();
            reader.onload = async () => {
                if (request !== this.importReadRequest) return;
                try {
                    let parsed = JSON.parse(reader.result);
                    if (parsed?.format === "ProJournal" && parsed.version === 3 && parsed.encrypted === true) {
                        const passphrase = window.prompt("Enter the encrypted backup passphrase. It is not stored.");
                        if (passphrase === null) {
                            $("#importPreview").textContent = "Encrypted backup preview cancelled.";
                            return;
                        }
                        try {
                            parsed = JSON.parse(await decryptBackupEnvelope(parsed, passphrase));
                        } catch (error) {
                            if (error.name === "OperationError") throw new Error("Incorrect passphrase or damaged encrypted backup.");
                            throw error;
                        }
                    }
                    const backup = parseBackup(parsed);
                    const ids = new Set();
                    const hasAttachments = backup.attachments.length > 0 || backup.entries.some(entry => Array.isArray(entry.attachments) && entry.attachments.length > 0);
                    this.importEntries = backup.entries.map(entry => {
                        validateBackupEntry(entry);
                        const normalized = this.normalizeEntry(entry);
                        if (ids.has(normalized.id)) {
                            if (hasAttachments) throw new Error("Backups containing attachments must use unique entry IDs.");
                            normalized.id = uid();
                        }
                        ids.add(normalized.id);
                        return normalized;
                    });
                    this.importAttachments = prepareBackupAttachments(backup, this.importEntries);
                    this.importCategories = backup.customCategories;
                    this.importTags = backup.customTags;
                    const settingsSummary = this.importCategories ? ` Custom categories: ${this.importCategories.length}; custom tags: ${this.importTags.length}.` : "";
                    const attachmentSummary = this.importAttachments.length ? ` Attachments: ${this.importAttachments.length}.` : "";
                    $("#importPreview").innerHTML = `${this.importEntries.length} valid entries detected.${escapeHtml(settingsSummary + attachmentSummary)}<br>${escapeHtml(this.importEntries.slice(0, 5).map(entry => entry.title || "Untitled").join(", "))}`;
                } catch (error) {
                    this.importEntries = null;
                    this.importAttachments = null;
                    this.importCategories = null;
                    this.importTags = null;
                    $("#importPreview").textContent = `Invalid backup: ${error.message}`;
                }
            };
            reader.onerror = () => {
                if (request !== this.importReadRequest) return;
                this.importEntries = null;
                this.importAttachments = null;
                this.importCategories = null;
                this.importTags = null;
                $("#importPreview").textContent = "Could not read the selected backup file.";
            };
            reader.readAsText(file);
        }
        openImport() {
            this.importOpener = document.activeElement;
            $("#importModal").classList.add("open");
            $("#importFile").focus();
        }
        closeImport() {
            $("#importModal").classList.remove("open");
            this.importEntries = null;
            this.importAttachments = null;
            this.importCategories = null;
            this.importTags = null;
            this.importReadRequest++;
            $("#importFile").value = "";
            $("#importPreview").textContent = "Choose a ProJournal JSON backup.";
            if (this.importOpener?.focus) this.importOpener.focus();
            this.importOpener = null;
        }
        async importBackup(replace) {
            if (!this.importEntries) { this.toast("Choose a valid JSON backup", true); return; }
            if (replace && !window.confirm("Replace all existing journal entries with this backup?")) return;
            if (!await this.saveCurrent(true)) return;
            const imported = replace
                ? { entries: this.importEntries, attachments: this.importAttachments || [] }
                : this.mergeBackupData(this.entries, this.importEntries, this.importAttachments || []);
            const previousCategories = this.customCategories;
            const previousTags = this.customTags;
            const categories = this.importCategories
                ? (replace ? this.importCategories : [...new Set([...previousCategories, ...this.importCategories])])
                : previousCategories;
            const tags = this.importTags
                ? (replace ? this.importTags : [...new Set([...previousTags, ...this.importTags])])
                : previousTags;
            if (this.importCategories && !this.storage.isEncrypted &&
                (!this.saveJson("projournalCategories", categories) || !this.saveJson("projournalTags", tags))) {
                this.saveJson("projournalCategories", previousCategories);
                this.saveJson("projournalTags", previousTags);
                this.toast("Could not save backup settings", true);
                return;
            }
            try {
                await this.storage.replaceWithAttachments(
                    imported.entries,
                    imported.attachments,
                    replace,
                    this.storage.isEncrypted ? { categories, tags } : null
                );
            } catch (error) {
                console.error("Could not restore backup:", error);
                if (this.importCategories) {
                    this.saveJson("projournalCategories", previousCategories);
                    this.saveJson("projournalTags", previousTags);
                }
                this.toast(error.message.includes("attachments") ? error.message : "Could not access browser storage", true);
                return;
            }
            this.entries = imported.entries;
            this.customCategories = categories;
            this.customTags = tags;
            this.setupCategoryControls();
            this.currentId = null;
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
                const copy = { ...entry };
                if (ids.has(copy.id)) copy.id = uid();
                ids.add(copy.id);
                merged.push(copy);
            });
            return merged;
        }
        mergeBackupData(existing, incoming, incomingAttachments) {
            const existingIds = new Set(existing.map(entry => entry.id));
            const entries = [...existing];
            const entryIds = new Map();
            const attachmentIds = new Map();
            incoming.forEach(entry => {
                let id = entry.id;
                if (existingIds.has(id)) id = uid();
                existingIds.add(id);
                entryIds.set(entry.id, id);
                const attachments = (entry.attachments || []).map(metadata => {
                    const attachmentId = uid();
                    attachmentIds.set(metadata.id, attachmentId);
                    return { ...metadata, id: attachmentId };
                });
                const copy = { ...entry, id, attachments };
                entries.push(copy);
            });
            const attachments = incomingAttachments.map(record => ({
                ...record,
                id: attachmentIds.get(record.id),
                entryId: entryIds.get(record.entryId)
            }));
            return { entries, attachments };
        }

        toast(message, error = false) {
            const toast = $("#toast");
            toast.textContent = message;
            toast.className = `toast show ${error ? "error" : ""}`;
            clearTimeout(this.toastTimer);
            this.toastTimer = setTimeout(() => toast.className = "toast", 2600);
        }
    }

    if (typeof module !== "undefined" && module.exports) {
        module.exports = {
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
        };
    }

    if (typeof document !== "undefined") {
        document.addEventListener("DOMContentLoaded", () => {
            try { window.proJournal = new ProJournal(); }
            catch (error) { console.error("ProJournal initialization failed:", error); }
        });
    }

    if (typeof navigator !== "undefined" && "serviceWorker" in navigator) {
        window.addEventListener("load", () => {
            navigator.serviceWorker.register("./service-worker.js").catch(error => {
                console.warn("Offline mode unavailable:", error);
            });
        });
    }
})();
