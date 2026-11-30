import { MODULE, entryId, entryVersion } from './core.js';

const SOURCE_KEYS = ['globalLore', 'characterLore', 'chatLore', 'personaLore'];
const OWNER = '__echoLorebookSchedulerTurn';
const MASK = Object.freeze({
    disable: true, sticky: null, cooldown: null, delay: null,
    delayUntilRecursion: false, excludeRecursion: false, preventRecursion: true,
});

function verifyNativeSources(payload, snapshot, routes) {
    const mounted = new Map(routes.map(route => [route.target, route]));
    const seen = new Map();
    for (const key of SOURCE_KEYS) {
        if (!Array.isArray(payload?.[key])) throw new Error('酒馆没有返回完整的世界书来源列表。');
        for (const entry of payload[key]) {
            const route = mounted.get(entry.world);
            if (!route) continue;
            const id = entryId(entry);
            if (!route.nativeCopy || route.scanKey !== key || snapshot.versions.get(id) !== entryVersion(entry) || seen.has(id)) {
                throw new Error(`《${entry.world}》的原生读取与已保存的调度副本不同，请先保存或刷新世界书。`);
            }
            seen.set(id, entry);
        }
    }
    const expected = routes.reduce((count, route) => count + (route.nativeCopy ? route.entries.length : 0), 0);
    if (seen.size !== expected) throw new Error('部分已挂载的调度副本条目未被酒馆读取，已跳过本轮调度。');
    return seen;
}

function replaceEntries(target, entries) {
    target.length = 0;
    for (const entry of entries) target.push(entry);
}

/**
 * Ownership belongs to one generation and one native sorted array. Source-list swaps
 * never touch the book cache. Keep this object after cancellation until any already
 * cloned scan has also been restored.
 */
export class SchedulerScanGate {
    constructor({ snapshot, catalog, prepared, ...turn }) {
        Object.assign(this, turn);
        this.snapshot = snapshot;
        this.catalog = new Map(catalog.map(item => [item.id, item.entry]));
        const scheduledBooks = new Set(catalog.map(item => item.entry.world));
        this.routes = [...snapshot.routes.values()].filter(route => scheduledBooks.has(route.target));
        this.routedBooks = new Map();
        this.prepared = prepared;
        this.nonce ||= globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
        this.sources = [];
        this.scanEntries = null;
        this.activeMap = null;
        this.inserted = new Map();
        this.staged = false;
        this.cancelled = false;
        this.completed = false;
        this.injected = false;
        this.committed = false;
        this.recovered = false;
    }

    stage(payload) {
        if (this.staged) throw new Error('调度等待期间出现了另一轮世界书读取，已放弃本轮接管。');
        const nativeEntries = verifyNativeSources(payload, this.snapshot, this.routes);
        const byBook = new Map();
        const byRoute = new Map();
        for (const route of this.routes) {
            for (const name of [route.source, route.target]) {
                if (byBook.has(name)) throw new Error('同一本世界书有多个调度副本来源，已跳过本轮接管。');
                byBook.set(name, route);
            }
            byRoute.set(route, route.entries.map(entry => {
                const id = entryId(entry);
                const nativeEntry = nativeEntries.get(id);
                const source = nativeEntry || entry;
                if (Object.hasOwn(source, OWNER)) throw new Error('世界书副本含有未清理的调度标记，已跳过本轮接管。');
                if (!this.catalog.has(id)) return nativeEntry || structuredClone(entry);
                return Object.assign(structuredClone(source), MASK, { [OWNER]: { nonce: this.nonce, id, role: 'mask' } });
            }));
        }
        const changes = [];
        for (const key of SOURCE_KEYS) {
            const entries = payload[key];
            const pending = new Set(this.routes.filter(route => route.scanKey === key));
            const staged = [];
            const append = route => {
                if (pending.delete(route)) for (const copy of byRoute.get(route)) staged.push(copy);
            };
            for (const entry of entries) {
                const route = byBook.get(entry.world);
                if (route) append(route);
                else staged.push(entry);
            }
            for (const route of pending) append(route); // Also covers mounted originals with no entries.
            if (staged.length !== entries.length || staged.some((entry, index) => entry !== entries[index])) {
                changes.push({ entries, original: [...entries], staged });
            }
        }
        // Prepare everything before swapping any element, so a copy/validation failure
        // leaves the native source lists unchanged.
        this.routedBooks = byBook;
        this.sources = changes;
        for (const { entries, staged } of changes) replaceEntries(entries, staged);
        this.staged = true;
    }

    owns(entry, role) {
        return entry?.[OWNER]?.nonce === this.nonce && (!role || entry[OWNER].role === role);
    }

    matches(entries) {
        return entries === this.scanEntries || entries.some(entry => this.owns(entry, 'mask'));
    }

    restoreFields(entry, original, parsed = false) {
        for (const [key, value] of Object.entries(MASK)) {
            if (entry[key] !== value) continue;
            if (Object.hasOwn(original, key)) entry[key] = structuredClone(original[key]);
            else delete entry[key];
        }
        if (parsed) {
            if (Object.hasOwn(original, 'hash')) entry.hash = original.hash;
            else delete entry.hash;
        }
        delete entry[OWNER];
    }

    restoreSources() {
        for (const { entries, original } of this.sources) {
            // Restore only the swapped books; keep other listeners' entries and edits.
            const unrelated = entries.filter(entry => !this.routedBooks.has(entry.world));
            const restored = [];
            let next = 0;
            for (const entry of original) {
                if (this.routedBooks.has(entry.world)) restored.push(entry);
                else if (next < unrelated.length) restored.push(unrelated[next++]);
            }
            for (; next < unrelated.length; next++) restored.push(unrelated[next]);
            replaceEntries(entries, restored);
        }
        this.sources = [];
    }

    restoreScan(entries = this.scanEntries) {
        if (!entries) return;
        for (const entry of entries) {
            if (!this.owns(entry, 'mask')) continue;
            const original = this.catalog.get(entryId(entry));
            if (original) this.restoreFields(entry, original, true);
        }
    }

    removeInserted(map = this.activeMap) {
        if (!map) return;
        for (const [key] of this.inserted) if (this.owns(map.get(key), 'included')) map.delete(key);
    }

    cancel() {
        if (this.completed) return;
        this.cancelled = true;
        this.restoreSources();
        this.restoreScan();
        this.removeInserted();
    }

    inject(args) {
        if (!Array.isArray(args.sortedEntries) || !(args.activated?.entries instanceof Map)) {
            throw new Error('酒馆的世界书扫描接口不完整。');
        }
        if (this.scanEntries && this.scanEntries !== args.sortedEntries) throw new Error('扫描已不属于本轮调度。');
        this.scanEntries = args.sortedEntries;
        this.activeMap = args.activated.entries;
        if (this.injected) {
            for (const [key, entry] of this.inserted) {
                if (this.activeMap.get(key) !== entry) throw new Error('本轮注入的条目已被其他扫描操作改变。');
            }
            return;
        }
        const seen = new Set();
        for (const entry of args.sortedEntries) {
            const id = entryId(entry);
            const route = this.routedBooks.get(entry.world);
            if ((route && route.source === entry.world) || (this.catalog.has(id) && !this.owns(entry, 'mask'))) {
                throw new Error('扫描仍包含已被替换的原生条目，已放弃本轮接管。');
            }
            if (!this.owns(entry, 'mask')) continue;
            const original = this.catalog.get(id);
            if (!original || seen.has(id)) throw new Error('扫描副本中出现了重复或不属于本轮的调度条目。');
            const restored = structuredClone(entry);
            this.restoreFields(restored, original, true);
            if (entryVersion(restored) !== entryVersion(original)) throw new Error('世界书条目在等待期间发生变化，已放弃本轮接管。');
            seen.add(id);
        }
        if (seen.size !== this.catalog.size) throw new Error('本轮接管的世界书副本不完整。');
        const copies = this.prepared.map(entry => {
            const copy = structuredClone(entry);
            copy[OWNER] = { nonce: this.nonce, id: entryId(copy), role: 'included' };
            return [JSON.stringify([MODULE, this.nonce, entryId(copy)]), copy];
        });
        for (const [key, copy] of copies) {
            this.activeMap.set(key, copy);
            this.inserted.set(key, copy);
        }
        this.injected = true;
        this.restoreSources();
    }

    acceptedIds(entries) {
        return entries.filter(entry => this.owns(entry, 'included')).map(entryId);
    }

    finish() {
        this.restoreSources();
        // Masked sorted copies must stay disabled until the host finishes scanning.
        // Their stamp is removed here only after prompt construction has completed.
        this.restoreScan();
        this.completed = true;
        this.sources = [];
        this.activeMap = null;
        this.scanEntries = null;
        this.inserted.clear();
    }
}
