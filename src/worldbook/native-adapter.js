import {
    createWorldInfoEntry, loadWorldInfo, worldInfoCache, world_info, selected_world_info,
    newWorldInfoEntryDefinition, world_info_position, world_info_logic,
    originalWIDataKeyMap, splitKeywordsAndRegexes,
    checkWorldInfo, world_info_include_names, world_info_max_recursion_steps,
    world_info_character_strategy, world_info_insertion_strategy,
} from '../../../../../world-info.js';
import { getCharaFilename, getSanitizedFilename, getStringHash } from '../../../../../utils.js';
import { getTagKeyForEntity } from '../../../../../tags.js';
import { promptManager } from '../../../../../openai.js';
import { MODULE, entryId, entryVersion } from '../scheduler/core.js';
import { clone, sameValue } from '../workbench/workbench-state.js';
import { makeSchedulingCopy, readSchedulingIndex, resolveSchedulingBindings, schedulingCopyName, schedulingCopySource } from './scheduling-copy.js';

export class WorldbookError extends Error {
    constructor(message, { code = 'worldbook', uncertain = false, cause } = {}) {
        super(message, cause ? { cause } : undefined);
        this.name = 'WorldbookError';
        this.code = code;
        this.uncertain = uncertain;
    }
}

const object = value => value && typeof value === 'object' && !Array.isArray(value);
// Native duplicate suppression checks global, chat, persona, then character lore.
const MOUNT_PRIORITY = { globalLore: 0, chatLore: 1, personaLore: 2, characterLore: 3 };
const originalPathMap = {
    ...originalWIDataKeyMap,
    selectiveLogic: 'extensions.selectiveLogic',
    useProbability: 'extensions.useProbability',
    outletName: 'extensions.outlet_name',
    group: 'extensions.group',
};

/** Mirrors the host's leading-decorator handling before a copy has a native scan. */
function parseSchedulerEntry(entry) {
    const raw = entry.content || '';
    const decorators = [];
    let content = raw;
    if (raw.startsWith('@@')) {
        const lines = raw.split('\n');
        let fallback = false;
        for (const [index, line] of lines.entries()) {
            if (!line.startsWith('@@')) { content = lines.slice(index).join('\n'); break; }
            const alternative = line.startsWith('@@@');
            if (alternative && !fallback) continue;
            const tag = alternative ? line.slice(1) : line;
            fallback = !tag.startsWith('@@activate') && !tag.startsWith('@@dont_activate');
            if (!fallback) decorators.push(tag);
        }
    }
    const parsed = { ...entry, decorators, content };
    return { ...parsed, hash: getStringHash(JSON.stringify(parsed)) };
}

/** Known paths only; arbitrary imported keys never become executable markup or paths. */
function setPath(target, path, value) {
    const parts = path.split('.');
    let cursor = target;
    for (const key of parts.slice(0, -1)) {
        if (!object(cursor[key])) cursor[key] = {};
        cursor = cursor[key];
    }
    cursor[parts.at(-1)] = clone(value);
}

/** Preserve the native file and synchronize the character-book mirror when present. */
export function synchronizeOriginalData(data, uid, entry, fields, { create = false, remove = false } = {}) {
    if (!data.originalData || !Array.isArray(data.originalData.entries)) return;
    const originals = data.originalData.entries;
    let index = -1;
    for (let position = originals.length - 1; position >= 0; position--) {
        const item = originals[position];
        const identity = object(item) ? item.id ?? item.uid : undefined;
        if ((typeof identity === 'string' || typeof identity === 'number') && String(identity) === String(uid)) { index = position; break; }
    }
    if (remove) {
        if (index >= 0) originals.splice(index, 1);
        return;
    }
    let original = index >= 0 ? originals[index] : null;
    if (!original && !create) return;
    if (!original) {
        // id is the character-book identity; uid also keeps native mirror helpers usable.
        original = { id: uid, uid, extensions: clone(object(entry.extensions) ? entry.extensions : {}) };
        originals.push(original);
    }
    for (const field of fields) {
        if (field === 'uid') continue;
        if (field === 'disable') {
            original.enabled = !entry.disable;
            continue;
        }
        const path = originalPathMap[field];
        if (!path || entry[field] === undefined) continue;
        setPath(original, path, entry[field]);
        if (field === 'position' && (entry.position === world_info_position.before || entry.position === world_info_position.after)) {
            original.position = entry.position === world_info_position.before ? 'before_char' : 'after_char';
        }
    }
    if (create && original.enabled === undefined) original.enabled = !entry.disable;
}

/** All host-specific behavior lives here. No model requests are made by this adapter. */
export class NativeWorldbookAdapter {
    constructor(getContext) {
        this.getContext = getContext;
        this.definition = newWorldInfoEntryDefinition;
        this.positions = world_info_position;
        this.logic = world_info_logic;
        this.records = new Map();
        this.directoryLoaded = false;
        this.recovering = false;
        this.synchronizeOriginalData = synchronizeOriginalData;
    }

    async request(endpoint, body, { signal, write = false } = {}) {
        const context = this.getContext();
        let response;
        try {
            response = await fetch(`/api/worldinfo/${endpoint}`, {
                method: 'POST', headers: context.getRequestHeaders(),
                body: JSON.stringify(body), credentials: 'same-origin', cache: 'no-cache', signal,
            });
        } catch (cause) {
            if (signal?.aborted) throw cause;
            throw new WorldbookError(write
                ? '保存请求中断，结果暂不确定。草稿已保留，重试前会先读取世界书。'
                : '无法连接酒馆读取世界书，请检查连接后重试。',
            { code: 'network', uncertain: write, cause });
        }
        if (!response.ok) {
            throw new WorldbookError(`${write ? '世界书未确认保存' : '读取世界书失败'}：HTTP ${response.status}。请检查酒馆登录与服务状态。`,
                { code: 'http', uncertain: write && response.status >= 500 });
        }
        try {
            return await response.json();
        } catch (cause) {
            throw new WorldbookError(write
                ? '保存响应无法解析，结果暂不确定。草稿已保留，重试前会读取世界书。'
                : '酒馆返回的数据无法解析，请检查世界书格式或重新登录。',
            { code: 'response', uncertain: write, cause });
        }
    }

    async directory({ fresh = false, signal } = {}) {
        if (fresh) {
            const data = await this.request('list', {}, { signal });
            if (!Array.isArray(data)) throw new WorldbookError('世界书目录格式异常。');
            this.records = new Map(data.filter(item => object(item) && typeof item.file_id === 'string')
                .map(item => [item.file_id, {
                    name: item.file_id,
                    displayName: !item.file_id.startsWith('echo-org-backup-') && typeof item.name === 'string' && item.name ? item.name : item.file_id,
                    schedulingSource: schedulingCopySource(item, item.file_id),
                }]));
            this.directoryLoaded = true;
            return [...this.records.values()];
        }
        if (this.directoryLoaded) return [...this.records.values()];
        return this.getContext().getWorldInfoNames().map(name => ({ name, displayName: name }));
    }

    associations() {
        const context = this.getContext();
        const result = new Map();
        const add = (name, label, priority, scanKey) => {
            if (typeof name !== 'string' || !name) return;
            const current = result.get(name) || { labels: [], priority, scanKey };
            if (!current.labels.includes(label)) current.labels.push(label);
            current.priority = Math.min(current.priority, priority);
            if (MOUNT_PRIORITY[scanKey] < MOUNT_PRIORITY[current.scanKey]) current.scanKey = scanKey;
            result.set(name, current);
        };
        const character = context.characterId != null ? context.characters?.[context.characterId] : null;
        add(character?.data?.extensions?.world, '角色卡绑定', 0, 'characterLore');
        if (character) {
            try {
                const filename = getCharaFilename(context.characterId);
                const extra = world_info.charLore?.find(item => item.name === filename)?.extraBooks;
                if (Array.isArray(extra)) for (const name of extra) add(name, '角色辅助绑定', 1, 'characterLore');
            } catch { /* A group without a selected character has no character preference. */ }
        }
        for (const name of selected_world_info) add(name, '全局已启用', 2, 'globalLore');
        add(context.chatMetadata?.world_info, '聊天挂载', 3, 'chatLore');
        add(context.powerUserSettings?.persona_description_lorebook, '人设挂载', 3, 'personaLore');
        return result;
    }

    schedulerBindings(books) {
        return resolveSchedulingBindings(books, this.records, this.associations());
    }

    schedulerApplicable(entry, type = 'normal') {
        if (Array.isArray(entry.triggers) && entry.triggers.length && !entry.triggers.includes(type)) return false;
        const filter = entry.characterFilter;
        if (Array.isArray(filter?.names) && filter.names.length) {
            const included = filter.names.includes(getCharaFilename(this.getContext().characterId));
            if (filter.isExclude ? included : !included) return false;
        }
        if (Array.isArray(filter?.tags) && filter.tags.length) {
            const context = this.getContext();
            const tagKey = getTagKeyForEntity(context.characterId);
            const tags = tagKey ? context.tagMap?.[tagKey] : null;
            if (Array.isArray(tags)) {
                const included = tags.some(tag => filter.tags.includes(tag));
                if (filter.isExclude ? included : !included) return false;
            }
        }
        const decorators = Array.isArray(entry.decorators) ? entry.decorators : [];
        return !decorators.includes('@@dont_activate') || decorators.includes('@@activate');
    }

    assertSchedulerSlots(included, type) {
        if (this.getContext().mainApi !== 'openai' || !included.length) return;
        if (!promptManager) throw new WorldbookError('酒馆的正文预设尚未准备好。');
        for (const position of new Set(included.map(item => item.position))) {
            const id = position === 'before' ? 'worldInfoBefore' : 'worldInfoAfter';
            const name = position === 'before' ? '世界书之前' : '世界书之后';
            const prompt = promptManager.getPromptById(id);
            if (promptManager.isPromptDisabledForActiveCharacter(id)
                || (prompt && !promptManager.shouldTrigger(prompt, type))) {
                throw new WorldbookError(`正文预设中的“${name}”已关闭或不适用于本次生成，请先启用该位置。`);
            }
        }
    }

    /** Read only verified copies, without touching native bindings or the book cache. */
    async schedulerSnapshot(books, { signal } = {}) {
        const snapshot = { bindings: [], mountedBooks: [], unindexedBooks: [], routes: new Map(), cards: new Map(), versions: new Map() };
        if (!books.length || !this.associations().size) return snapshot;
        await this.directory({ fresh: true, signal });
        const bindings = this.schedulerBindings(books);
        snapshot.bindings = bindings;
        snapshot.mountedBooks = bindings.map(binding => binding.managed);
        const targets = [...new Set(bindings.filter(binding => binding.validCopy).map(binding => binding.target))];
        const saved = new Map(await Promise.all(targets.map(async name => [
            name, await this.readBook(name, { fresh: true, signal, requireExisting: false }),
        ])));
        for (const binding of bindings) {
            const { target: world } = binding;
            if (snapshot.routes.has(world)) continue;
            const data = saved.get(world);
            const index = readSchedulingIndex(data, world);
            if (!index?.size) {
                snapshot.unindexedBooks.push(binding.managed);
                continue;
            }
            const entries = Object.values(data.entries).map(({ uid, world: _world, ...fields }) => ({ uid, world, ...fields }));
            snapshot.routes.set(world, { ...binding, entries });
            for (const entry of entries) {
                const id = entryId(entry);
                snapshot.versions.set(id, entryVersion(entry));
                snapshot.cards.set(id, index.get(String(entry.uid)));
            }
        }
        return snapshot;
    }

    schedulerEntries(snapshot) {
        const entriesFor = key => [...snapshot.routes.values()]
            .filter(route => route.scanKey === key).flatMap(route => route.entries);
        const byOrder = (a, b) => b.order - a.order;
        const global = entriesFor('globalLore');
        const character = entriesFor('characterLore');
        let main;
        switch (Number(world_info_character_strategy)) {
            case world_info_insertion_strategy.global_first: main = [...global.sort(byOrder), ...character.sort(byOrder)]; break;
            case world_info_insertion_strategy.character_first: main = [...character.sort(byOrder), ...global.sort(byOrder)]; break;
            default: main = [...global, ...character].sort(byOrder); break;
        }
        return [...entriesFor('chatLore').sort(byOrder), ...entriesFor('personaLore').sort(byOrder), ...main].map(parseSchedulerEntry);
    }

    /**
     * Rare recovery after a scan already skipped masked entries. A fresh native scan also
     * works when the outer scan reached its recursion cap. Capture its expanded entries
     * before the builder and leave formatting/regex/timers to the original scan once.
     */
    async recoverSchedulerScan(input, contextSize, type, parentEntries, guard) {
        if (this.recovering) throw new WorldbookError('另一个原生恢复正在进行。');
        guard();
        const context = this.getContext();
        const fields = context.getCharacterCardFields();
        const globalScanData = {
            personaDescription: fields.persona, characterDescription: fields.description,
            characterPersonality: fields.personality, characterDepthPrompt: fields.charDepthPrompt,
            scenario: fields.scenario, creatorNotes: fields.creatorNotes, trigger: type,
        };
        const chat = input.map(message => world_info_include_names ? `${message.name}: ${message.mes}` : message.mes).reverse();
        let sorted = null;
        let recovered = null;
        const capture = args => {
            if (args.sortedEntries === parentEntries) return;
            guard();
            if (sorted && sorted !== args.sortedEntries) throw new WorldbookError('原生恢复期间出现了另一轮世界书扫描。');
            sorted = args.sortedEntries;
            const lastLoop = !args.state.next || (world_info_max_recursion_steps > 0 && args.state.loopCount >= world_info_max_recursion_steps);
            if (!lastLoop) return;
            recovered = [...args.activated.entries.values()];
            args.activated.entries.clear();
        };
        this.recovering = true;
        context.eventSource.on(context.eventTypes.WORLDINFO_SCAN_DONE, capture);
        try {
            const native = await checkWorldInfo(chat, contextSize, false, globalScanData);
            guard();
            if (sorted && recovered === null) throw new WorldbookError('原生恢复没有返回完整的世界书扫描结果。');
            return recovered || [...native.allActivatedEntries];
        } finally {
            context.eventSource.removeListener(context.eventTypes.WORLDINFO_SCAN_DONE, capture);
            this.recovering = false;
        }
    }

    async books(options = {}) {
        const records = await this.directory(options);
        const associations = this.associations();
        const raw = this.getContext().extensionSettings[MODULE]?.books;
        const managed = new Set(Array.isArray(raw) ? raw : []);
        return records.map(record => {
            const association = associations.get(record.name);
            const inheritedMount = record.schedulingSource && associations.has(record.schedulingSource);
            return {
                ...record, priority: association?.priority ?? 4,
                source: association ? association.labels.join(' · ')
                    : inheritedMount ? '未直接挂载 · 调度沿用原书挂载' : '未挂载到当前聊天',
                mounted: Boolean(association), managed: managed.has(record.name),
            };
        }).sort((a, b) => a.priority - b.priority || a.name.localeCompare(b.name));
    }

    async assertExists(name, { signal } = {}) {
        const records = await this.directory({ fresh: true, signal });
        if (!records.some(record => record.name === name)) {
            throw new WorldbookError('来源世界书已被删除或改名。草稿保留，不会重新创建同名空书。', { code: 'missing_book' });
        }
    }

    async readBook(name, { fresh = false, signal, requireExisting = true } = {}) {
        if (requireExisting) await this.assertExists(name, { signal });
        // Warm reads reuse the native accessor. Cold reads are abortable and do not let an
        // old load overwrite a newer acknowledged native cache while the popup is closing.
        const data = !fresh && worldInfoCache.has(name) ? await loadWorldInfo(name) : await this.request('get', { name }, { signal });
        if (signal?.aborted) throw signal.reason || new DOMException('读取已取消', 'AbortError');
        if (!object(data) || !object(data.entries)) {
            throw new WorldbookError('世界书不是有效的原生 entries 对象，请检查原书格式。', { code: 'format' });
        }
        return clone(data);
    }

    cachedBook(name) {
        return worldInfoCache.has(name) ? clone(worldInfoCache.get(name)) : null;
    }

    acceptRead(name, data) {
        worldInfoCache.set(name, clone(data));
        this.getContext().reloadWorldInfoEditor?.(name);
    }

    invalidateReadCache(name) {
        // A dispatched write may have reached disk even when its response was lost.
        worldInfoCache.delete(name);
    }

    template() {
        const temporary = { entries: {} };
        const entry = createWorldInfoEntry('', temporary);
        if (!entry) throw new WorldbookError('无法创建原生条目模板。');
        const result = clone(entry);
        delete result.uid;
        return result;
    }

    create(data, desiredUid) {
        const entry = createWorldInfoEntry('', data);
        if (!entry) throw new WorldbookError('无法分配新条目 ID，请检查条目数量。');
        const provisional = entry.uid;
        if (desiredUid !== provisional) {
            if (Object.hasOwn(data.entries, String(desiredUid))) {
                delete data.entries[provisional];
                throw new WorldbookError('新条目 ID 已被使用，请重新读取原书。', { code: 'conflict' });
            }
            delete data.entries[provisional];
            entry.uid = desiredUid;
            data.entries[desiredUid] = entry;
        }
        return entry;
    }

    parseKeywords(text) {
        return splitKeywordsAndRegexes(String(text));
    }

    defaultValue(field) {
        return clone(this.definition[field]?.default);
    }

    async createBook(input, { signal } = {}) {
        const name = input.trim();
        if (!name || name === '.' || name === '..') {
            throw new WorldbookError('请输入有效的世界书名称。', { code: 'book_name' });
        }
        const filename = `${name}.json`;
        if (await getSanitizedFilename(filename) !== filename) {
            throw new WorldbookError('酒馆无法使用这个书名。请去掉特殊字符或缩短名称。', { code: 'book_name' });
        }

        const context = this.getContext();
        const records = await this.directory({ fresh: true, signal });
        const key = value => value.normalize('NFC').toLowerCase();
        const nameKey = key(name);
        // Native edit is an upsert, not an atomic create-if-absent operation.
        if (records.some(record => key(record.name) === nameKey) || context.getWorldInfoNames().some(existing => key(existing) === nameKey)) {
            throw new WorldbookError(`《${name}》与现有世界书重名，请换一个名称。`, { code: 'book_exists' });
        }

        const data = { entries: {} };
        try {
            signal?.throwIfAborted();
            const response = await this.request('edit', { name, data }, { signal, write: true });
            if (response?.ok !== true) throw new WorldbookError('后台未确认写入。', { uncertain: true });
        } catch (cause) {
            if (!cause?.uncertain) throw cause;
            throw new WorldbookError(`未能确认《${name}》是否已创建。请先刷新书库核对，再决定是否重试。`, {
                code: 'book_create_unverified', uncertain: true, cause,
            });
        }

        worldInfoCache.set(name, clone(data));
        let warning = '';
        try {
            await context.updateWorldInfoList();
            if (!context.getWorldInfoNames().includes(name)) throw new Error('酒馆书库尚未显示新书。');
        } catch (error) {
            console.warn('[回声书台] 世界书已创建，但酒馆书库未能刷新', error);
            warning = `《${name}》已创建，但酒馆书库未能刷新。可稍后刷新书库。`;
        }
        this.records.set(name, { name, displayName: name });
        return { name, data, warning };
    }

    async createSchedulingCopy(source, data, { signal } = {}) {
        const name = schedulingCopyName(source);
        const filename = `${name}.json`;
        const copy = makeSchedulingCopy(source, data);
        if (await getSanitizedFilename(filename) !== filename) {
            throw new WorldbookError(`酒馆无法按《${name}》保存文件，请缩短或修改原书名后再整理。`, { code: 'copy_name' });
        }
        // The host's edit API is an upsert. Reject name collisions before dispatch, including
        // case variants on case-insensitive filesystems, rather than treating them as copies.
        const records = await this.directory({ fresh: true, signal });
        const key = value => value.normalize('NFC').toLowerCase();
        if (records.some(record => key(record.name) === key(name))) {
            throw new WorldbookError(`《${name}》已存在，未覆盖。请重新打开整理页。`, { code: 'copy_exists' });
        }
        let saved;
        try {
            signal?.throwIfAborted();
            const response = await this.request('edit', { name, data: copy }, { signal, write: true });
            if (response?.ok !== true) throw new Error('后台未确认写入。');
            saved = await this.readBook(name, { fresh: true, signal });
            if (!sameValue(saved, copy)) throw new Error('磁盘副本与创建时的内容不同。');
        } catch (cause) {
            if (signal?.aborted) throw cause;
            throw new WorldbookError(`未能确认调度副本《${name}》，原书未改动。请刷新世界书列表后重试。`, { code: 'copy_unverified', cause });
        }
        try { await this.getContext().updateWorldInfoList?.(); }
        catch (error) { console.warn('[回声书台] 调度副本已创建，但酒馆书库未能刷新', error); }
        return saved;
    }

    async createOrganizationBackup(book, data, { signal } = {}) {
        if (!object(data) || !object(data.entries)) throw new WorldbookError('副本格式异常，无法创建整理备份。', { code: 'backup_format' });
        const original = clone(data);
        const records = await this.directory({ fresh: true, signal });
        const taken = new Set([String(book), ...records.map(record => record.name)].map(name => name.toLowerCase()));
        if (!globalThis.crypto?.getRandomValues) throw new WorldbookError('无法生成安全的整理备份名称。', { code: 'backup_name' });
        const time = new Date().toISOString().replace(/[-:.]/g, '').toLowerCase();
        const prefix = 'echo-org-backup-';
        const slug = String(book).normalize('NFKD').replace(/\p{M}/gu, '').replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-+|-+$/g, '').toLowerCase();
        let name;
        for (let attempt = 0; attempt < 5; attempt++) {
            const random = globalThis.crypto.getRandomValues(new Uint8Array(12));
            const nonce = Array.from(random, byte => byte.toString(16).padStart(2, '0')).join('');
            const suffix = `-${time}-${nonce}`;
            // Bound the entire ASCII filename, including the host-appended .json.
            // Stay well below the filesystem's component limit for nested Windows paths.
            const capacity = 96 - prefix.length - suffix.length - '.json'.length;
            const label = slug.slice(0, capacity).replace(/-+$/g, '') || 'book';
            const candidate = `${prefix}${label}${suffix}`;
            if (!taken.has(candidate.toLowerCase())) { name = candidate; break; }
        }
        if (!name) throw new WorldbookError('找不到不冲突的整理备份名称。', { code: 'backup_name' });
        try {
            signal?.throwIfAborted();
            // The native endpoint is an upsert; only use it for the unused random name.
            const response = await this.request('edit', { name, data: original }, { signal, write: true });
            if (response?.ok !== true) throw new Error('后台未确认写入。');
            const saved = await this.readBook(name, { fresh: true, signal });
            if (!sameValue(saved, original)) throw new Error('重新读取的完整备份与待整理的副本不同。');
        } catch (cause) {
            if (signal?.aborted) throw cause;
            throw new WorldbookError(`整理备份《${name}》未能确认；未写回调度副本，请检查目录后重试。`, { code: 'backup_unverified', uncertain: true, cause });
        }
        return name;
    }

    async writeBook(name, data, { signal } = {}) {
        await this.assertExists(name, { signal });
        const response = await this.request('edit', { name, data }, { signal, write: true });
        if (response?.ok !== true) {
            throw new WorldbookError('后端没有确认世界书保存，结果暂不确定。草稿已保留。', { code: 'response', uncertain: true });
        }
        return this.acceptSaved(name, data);
    }

    async acceptSaved(name, data) {
        const context = this.getContext();
        // Cache is updated only after acknowledgment, and never shares the editor draft.
        worldInfoCache.set(name, clone(data));
        let warning = '';
        try {
            if (context.eventTypes.WORLDINFO_UPDATED) {
                await context.eventSource.emit(context.eventTypes.WORLDINFO_UPDATED, name, clone(data), { source: MODULE });
            }
            context.reloadWorldInfoEditor?.(name);
        } catch (error) {
            console.warn('[回声书台] 世界书已保存，但界面同步失败', error);
            warning = '世界书已保存，但部分界面同步失败，请手动刷新目录。';
        }
        return { data: clone(data), warning };
    }

    async refreshDirectory() {
        await this.getContext().updateWorldInfoList?.();
        return this.books({ fresh: true });
    }
}
