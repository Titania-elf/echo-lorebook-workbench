import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';

export const WORKBENCH_NAMESPACE = 'lorebook-director-workbench';
const UID_LIMIT = 1000000;
const INVALID_BOOK_CHARS = /[<>:"/\\|?*\x00-\x1f]/;
const RESERVED_CATEGORIES = new Set(['全部', '常驻', '不指定分类']);

const isObject = value => Boolean(value && typeof value === 'object' && !Array.isArray(value));

export function validateBookName(input) {
    const name = String(input || '').trim();
    if (!name || name === '.' || name === '..' || INVALID_BOOK_CHARS.test(name)) {
        throw new Error('世界书名称无效，请避免包含路径分隔符或特殊字符。');
    }
    return name;
}

export function resolveBookPath(worldsDir, bookName) {
    const name = validateBookName(bookName);
    const root = path.resolve(worldsDir);
    const file = path.resolve(root, `${name}.json`);
    if (path.dirname(file) !== root) {
        throw new Error('非法世界书路径。');
    }
    return { name, file };
}

function getCategories(data) {
    const raw = data?.extensions?.[WORKBENCH_NAMESPACE]?.categories;
    if (!Array.isArray(raw)) return [];
    return raw
        .filter(item => isObject(item) && typeof item.id === 'string' && item.id && typeof item.name === 'string' && item.name.trim())
        .map(item => (item.parentId && typeof item.parentId === 'string'
            ? { id: item.id, name: item.name.trim(), parentId: item.parentId }
            : { id: item.id, name: item.name.trim() }));
}

function getEntryCategoryMap(data) {
    const raw = data?.extensions?.[WORKBENCH_NAMESPACE]?.entryCategories;
    return isObject(raw) ? raw : {};
}

function getEntryCategory(data, uid) {
    const table = getEntryCategoryMap(data);
    return Object.hasOwn(table, String(uid)) && typeof table[String(uid)] === 'string' ? table[String(uid)] : '';
}

function ensureNamespace(data) {
    if (!isObject(data.extensions)) data.extensions = {};
    if (!isObject(data.extensions[WORKBENCH_NAMESPACE])) data.extensions[WORKBENCH_NAMESPACE] = {};
    return data.extensions[WORKBENCH_NAMESPACE];
}

function folderPathChain(categories, id) {
    if (!id) return [];
    const byId = new Map(categories.map(item => [item.id, item]));
    const chain = [];
    const seen = new Set();
    let current = byId.get(id);
    while (current && !seen.has(current.id)) {
        seen.add(current.id);
        chain.unshift(current);
        current = current.parentId ? byId.get(current.parentId) : null;
    }
    return chain;
}

function folderPathString(categories, id) {
    return folderPathChain(categories, id).map(item => item.name).join('/');
}

function parseFolderSegments(folderPath) {
    if (!folderPath) return [];
    return String(folderPath)
        .split(/[/\\›>]/)
        .map(segment => segment.trim())
        .filter(Boolean);
}

function validateFolderName(rawName) {
    const name = String(rawName || '').trim();
    if (!name || Array.from(name).length > 32) {
        throw new Error('文件夹名称请填写 1 到 32 个字符。');
    }
    if (RESERVED_CATEGORIES.has(name)) {
        throw new Error(`「${name}」为保留名称，请换一个文件夹名称。`);
    }
    return name;
}

function findOrCreateFolderByPath(data, folderPath, { createMissing = true } = {}) {
    const segments = parseFolderSegments(folderPath);
    if (!segments.length) return { id: '', path: '' };
    const ns = ensureNamespace(data);
    const categories = getCategories(data);
    let parentId = '';

    for (const rawSegment of segments) {
        const name = validateFolderName(rawSegment);
        const existing = categories.find(item => (item.parentId || '') === parentId
            && item.name.toLocaleLowerCase() === name.toLocaleLowerCase());
        if (existing) {
            parentId = existing.id;
            continue;
        }
        if (!createMissing) {
            throw new Error(`未找到文件夹路径「${segments.join('/')}」中的「${name}」。`);
        }
        const id = `category-${crypto.randomUUID()}`;
        const record = parentId ? { id, name, parentId } : { id, name };
        categories.push(record);
        parentId = id;
    }

    ns.categories = categories;
    return { id: parentId, path: folderPathString(categories, parentId) };
}

function nextUid(data) {
    const entries = isObject(data.entries) ? data.entries : {};
    const existing = Object.keys(entries)
        .map(Number)
        .filter(value => Number.isInteger(value) && value >= 0 && value < UID_LIMIT);
    const watermark = data?.extensions?.[WORKBENCH_NAMESPACE]?.uidWatermark;
    const base = Number.isInteger(watermark) && watermark >= -1 && watermark < UID_LIMIT ? watermark : -1;
    const highest = existing.reduce((max, value) => Math.max(max, value), base);
    const uid = highest + 1;
    if (uid >= UID_LIMIT) throw new Error('条目 UID 已达到安全上限。');
    const ns = ensureNamespace(data);
    ns.uidWatermark = uid;
    return uid;
}

function createNativeEntry(uid, { title = '', content = '', mode = 'green', keys = [], order = 100, position = 1, disable = false } = {}) {
    const normalizedKeys = Array.isArray(keys)
        ? keys.map(item => String(item || '').trim()).filter(Boolean)
        : String(keys || '').split(',').map(item => item.trim()).filter(Boolean);
    return {
        uid,
        key: normalizedKeys,
        keysecondary: [],
        comment: String(title || '').trim(),
        content: String(content || ''),
        constant: mode === 'blue',
        vectorized: false,
        selective: true,
        selectiveLogic: 0,
        addMemo: true,
        order: Number.isFinite(Number(order)) ? Number(order) : 100,
        position: Number.isFinite(Number(position)) ? Number(position) : 1,
        disable: Boolean(disable),
        excludeRecursion: false,
        preventRecursion: false,
        delayUntilRecursion: false,
        probability: 100,
        useProbability: true,
        depth: 4,
        group: '',
        groupOverride: false,
        groupWeight: 100,
        scanDepth: null,
        caseSensitive: null,
        matchWholeWords: null,
        useGroupScoring: null,
        automationId: '',
        role: 0,
        sticky: 0,
        cooldown: 0,
        delay: 0,
        displayIndex: uid,
    };
}

async function readBookFile(worldsDir, bookName) {
    const { name, file } = resolveBookPath(worldsDir, bookName);
    let raw;
    try {
        raw = await fs.readFile(file, 'utf8');
    } catch (error) {
        if (error.code === 'ENOENT') throw new Error(`未找到世界书《${name}》。`);
        throw error;
    }
    let data;
    try {
        data = JSON.parse(raw);
    } catch {
        throw new Error(`世界书《${name}》JSON 格式损坏，无法解析。`);
    }
    if (!isObject(data) || !isObject(data.entries)) {
        throw new Error(`世界书《${name}》缺少有效的 entries 结构。`);
    }
    return { name, file, data, raw };
}

async function writeBookAtomic(worldsDir, name, file, data, previousRaw = null) {
    if (previousRaw !== null) {
        const backupDir = path.join(path.resolve(worldsDir), '.echo-mcp-backups');
        await fs.mkdir(backupDir, { recursive: true });
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        const backupFile = path.join(backupDir, `${name}.${stamp}.json`);
        await fs.writeFile(backupFile, previousRaw, 'utf8');
    }
    const serialized = `${JSON.stringify(data, null, 2)}\n`;
    const tempFile = `${file}.${crypto.randomUUID()}.tmp`;
    await fs.writeFile(tempFile, serialized, 'utf8');
    await fs.rename(tempFile, file);
}

export async function listWorldbooks(worldsDir) {
    const root = path.resolve(worldsDir);
    await fs.mkdir(root, { recursive: true });
    const items = await fs.readdir(root, { withFileTypes: true });
    const books = [];
    for (const item of items) {
        if (!item.isFile() || !item.name.endsWith('.json') || item.name.startsWith('.')) continue;
        const bookName = item.name.slice(0, -5);
        try {
            const { data } = await readBookFile(root, bookName);
            const entryCount = Object.keys(data.entries).length;
            const folderCount = getCategories(data).length;
            books.push({ name: bookName, entryCount, folderCount });
        } catch {
            books.push({ name: bookName, entryCount: null, folderCount: null, error: '无法解析' });
        }
    }
    books.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
    return { worldsDir: root, count: books.length, books };
}

export async function getWorldbookTree(worldsDir, bookName) {
    const { name, data } = await readBookFile(worldsDir, bookName);
    const categories = getCategories(data);
    const validIds = new Set(categories.map(item => item.id));
    const entryRows = Object.entries(data.entries).map(([key, entry]) => {
        const rawCat = getEntryCategory(data, key);
        const folderId = validIds.has(rawCat) ? rawCat : '';
        return {
            uid: entry?.uid ?? key,
            title: String(entry?.comment || '').trim() || (Array.isArray(entry?.key) ? entry.key.join('、') : '') || `条目 ${key}`,
            mode: entry?.constant ? 'blue' : 'green',
            keys: Array.isArray(entry?.key) ? entry.key : [],
            disabled: Boolean(entry?.disable),
            contentLength: String(entry?.content || '').length,
            folderId,
            folderPath: folderId ? folderPathString(categories, folderId) : '',
        };
    });

    const buildNode = parentId => categories
        .filter(item => (item.parentId || '') === parentId)
        .map(folder => ({
            id: folder.id,
            name: folder.name,
            path: folderPathString(categories, folder.id),
            subfolders: buildNode(folder.id),
            entries: entryRows
                .filter(entry => entry.folderId === folder.id)
                .map(({ folderId, folderPath, ...rest }) => rest),
        }));

    return {
        book: name,
        folderCount: categories.length,
        entryCount: entryRows.length,
        folders: buildNode(''),
        uncategorized: entryRows
            .filter(entry => !entry.folderId)
            .map(({ folderId, folderPath, ...rest }) => rest),
    };
}

export async function searchEntries(worldsDir, bookName, query, folderPath = '') {
    const { name, data } = await readBookFile(worldsDir, bookName);
    const categories = getCategories(data);
    const needle = String(query || '').trim().toLocaleLowerCase();
    const prefix = parseFolderSegments(folderPath).join('/').toLocaleLowerCase();

    const matches = [];
    for (const [key, entry] of Object.entries(data.entries)) {
        if (!isObject(entry)) continue;
        const catId = getEntryCategory(data, key);
        const pathStr = folderPathString(categories, catId);
        if (prefix && !pathStr.toLocaleLowerCase().startsWith(prefix)) continue;
        const title = String(entry.comment || '').trim();
        const keys = Array.isArray(entry.key) ? entry.key.map(String) : [];
        const content = String(entry.content || '');
        const haystack = `${title} ${keys.join(' ')} ${content}`.toLocaleLowerCase();
        if (needle && !haystack.includes(needle)) continue;
        matches.push({
            uid: entry.uid ?? key,
            title: title || keys.join('、') || `条目 ${key}`,
            folderPath: pathStr || '未分类',
            mode: entry.constant ? 'blue' : 'green',
            keys,
            disabled: Boolean(entry.disable),
            excerpt: content.replace(/\s+/g, ' ').slice(0, 180),
        });
    }
    return { book: name, query: query || '', count: matches.length, matches: matches.slice(0, 50) };
}

export async function readEntries(worldsDir, bookName, uids) {
    const { name, data } = await readBookFile(worldsDir, bookName);
    const categories = getCategories(data);
    const list = (Array.isArray(uids) ? uids : [uids]).slice(0, 10);
    const entries = [];
    const missing = [];

    for (const rawUid of list) {
        const key = String(rawUid);
        const entry = Object.hasOwn(data.entries, key) ? data.entries[key] : null;
        if (!isObject(entry)) {
            missing.push(key);
            continue;
        }
        const catId = getEntryCategory(data, key);
        entries.push({
            uid: entry.uid ?? key,
            title: String(entry.comment || '').trim(),
            folderPath: folderPathString(categories, catId) || '未分类',
            mode: entry.constant ? 'blue' : 'green',
            keys: Array.isArray(entry.key) ? entry.key : [],
            content: String(entry.content || ''),
            position: entry.position ?? 1,
            order: entry.order ?? 100,
            disabled: Boolean(entry.disable),
        });
    }
    return { book: name, entries, missing };
}

export async function createWorldbook(worldsDir, bookName) {
    const { name, file } = resolveBookPath(worldsDir, bookName);
    await fs.mkdir(path.resolve(worldsDir), { recursive: true });
    try {
        await fs.access(file);
        throw new Error(`世界书《${name}》已经存在。`);
    } catch (error) {
        if (error.code !== 'ENOENT') throw error;
    }
    const data = { entries: {} };
    await writeBookAtomic(worldsDir, name, file, data, null);
    return { book: name, created: true };
}

export async function createFolder(worldsDir, bookName, folderName, parentPath = '') {
    const { name, file, data, raw } = await readBookFile(worldsDir, bookName);
    const fullSegments = [...parseFolderSegments(parentPath), validateFolderName(folderName)];
    const result = findOrCreateFolderByPath(data, fullSegments.join('/'), { createMissing: true });
    await writeBookAtomic(worldsDir, name, file, data, raw);
    return { book: name, folderId: result.id, folderPath: result.path };
}

export async function createEntry(worldsDir, bookName, params) {
    const { name, file, data, raw } = await readBookFile(worldsDir, bookName);
    const mode = params.mode === 'blue' ? 'blue' : 'green';
    const uid = nextUid(data);
    const entry = createNativeEntry(uid, {
        title: params.title,
        content: params.content,
        mode,
        keys: params.keys,
        order: params.order,
        position: params.position,
        disable: params.disable,
    });
    data.entries[String(uid)] = entry;

    let folderPath = '';
    if (params.folder_path && String(params.folder_path).trim()) {
        const folder = findOrCreateFolderByPath(data, params.folder_path, { createMissing: true });
        const ns = ensureNamespace(data);
        if (!isObject(ns.entryCategories)) ns.entryCategories = {};
        ns.entryCategories[String(uid)] = folder.id;
        folderPath = folder.path;
    }

    await writeBookAtomic(worldsDir, name, file, data, raw);
    return {
        book: name,
        uid,
        title: entry.comment,
        mode,
        keys: entry.key,
        folderPath: folderPath || '未分类',
        contentLength: entry.content.length,
    };
}

export async function updateEntry(worldsDir, bookName, params) {
    const { name, file, data, raw } = await readBookFile(worldsDir, bookName);
    const key = String(params.uid);
    if (!Object.hasOwn(data.entries, key) || !isObject(data.entries[key])) {
        throw new Error(`未找到 UID 为 ${key} 的条目。`);
    }
    const entry = data.entries[key];
    if (params.title !== undefined) entry.comment = String(params.title).trim();
    if (params.content !== undefined) entry.content = String(params.content);
    if (params.mode !== undefined) {
        entry.constant = params.mode === 'blue';
        entry.vectorized = false;
    }
    if (params.keys !== undefined) {
        entry.key = Array.isArray(params.keys)
            ? params.keys.map(item => String(item || '').trim()).filter(Boolean)
            : String(params.keys || '').split(',').map(item => item.trim()).filter(Boolean);
    }
    if (params.order !== undefined && Number.isFinite(Number(params.order))) entry.order = Number(params.order);
    if (params.position !== undefined && Number.isFinite(Number(params.position))) entry.position = Number(params.position);
    if (params.disable !== undefined) entry.disable = Boolean(params.disable);

    const ns = ensureNamespace(data);
    if (params.folder_path !== undefined) {
        if (!isObject(ns.entryCategories)) ns.entryCategories = {};
        if (!String(params.folder_path).trim()) {
            delete ns.entryCategories[key];
        } else {
            const folder = findOrCreateFolderByPath(data, params.folder_path, { createMissing: true });
            ns.entryCategories[key] = folder.id;
        }
    }

    const categories = getCategories(data);
    const finalCatId = getEntryCategory(data, key);
    await writeBookAtomic(worldsDir, name, file, data, raw);
    return {
        book: name,
        uid: entry.uid ?? key,
        title: entry.comment,
        mode: entry.constant ? 'blue' : 'green',
        keys: Array.isArray(entry.key) ? entry.key : [],
        folderPath: folderPathString(categories, finalCatId) || '未分类',
        contentLength: String(entry.content || '').length,
    };
}

export async function deleteEntry(worldsDir, bookName, uid) {
    const { name, file, data, raw } = await readBookFile(worldsDir, bookName);
    const key = String(uid);
    if (!Object.hasOwn(data.entries, key)) {
        throw new Error(`未找到 UID 为 ${key} 的条目。`);
    }
    const title = String(data.entries[key]?.comment || '').trim() || `条目 ${key}`;
    delete data.entries[key];
    const table = data?.extensions?.[WORKBENCH_NAMESPACE]?.entryCategories;
    if (isObject(table) && Object.hasOwn(table, key)) delete table[key];
    await writeBookAtomic(worldsDir, name, file, data, raw);
    return { book: name, uid: key, deletedTitle: title, backedUp: true };
}