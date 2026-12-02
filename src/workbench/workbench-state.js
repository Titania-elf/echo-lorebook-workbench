import { MODULE } from '../scheduler/core.js';

export const WORKBENCH_SETTINGS = `${MODULE}-workbench`;
export const THEMES = Object.freeze(['tavern', 'light', 'dark']);
export const UID_LIMIT = 1000000;

const record = value => value && typeof value === 'object' && !Array.isArray(value);
const validWatermark = value => Number.isInteger(value) && value >= -1 && value < UID_LIMIT;
const templateNameKey = name => name.trim().normalize('NFC').toLowerCase();
const DEFAULT_CONTENT_TEMPLATES = [
    { name: '简洁说明', text: '概述：\n\n详细说明：\n\n补充信息：\n' },
    { name: '分段资料', text: '【基本信息】\n\n【详细描述】\n\n【相关关系】\n\n【备注】\n' },
];

export function bookWatermark(data) {
    const native = data.extensions?.[WORKBENCH_SETTINGS]?.uidWatermark;
    const original = data.originalData?.extensions?.[WORKBENCH_SETTINGS]?.uidWatermark;
    return Math.max(validWatermark(native) ? native : -1, validWatermark(original) ? original : -1);
}

/** Identity retirement is committed atomically with the entry change, not only via UI debounce. */
export function reserveBookWatermark(data, uid) {
    if (!validWatermark(uid) || uid < 0) throw new Error('条目身份超出原生安全范围。');
    const write = target => {
        if (target.extensions != null && !record(target.extensions)) throw new Error('世界书 extensions 格式异常，未覆盖其原始数据。');
        const extensions = target.extensions || {};
        const namespace = extensions[WORKBENCH_SETTINGS];
        if (namespace != null && !record(namespace)) throw new Error('世界书身份元数据命名空间冲突，未覆盖原始数据。');
        if (namespace && Object.hasOwn(namespace, 'uidWatermark') && !validWatermark(namespace.uidWatermark)) throw new Error('世界书身份水位无效，请检查原书元数据。');
        target.extensions = { ...extensions, [WORKBENCH_SETTINGS]: {
            ...(namespace || {}), uidWatermark: Math.max(namespace?.uidWatermark ?? -1, uid),
        } };
    };
    write(data);
    if (Array.isArray(data.originalData?.entries) && (data.originalData.extensions == null || record(data.originalData.extensions))) write(data.originalData);
}

/** UI preferences never pass through the scheduler's settings normalizer. */
export class WorkbenchSettings {
    constructor(getContext) {
        this.getContext = getContext;
    }

    get value() {
        const raw = this.getContext().extensionSettings[WORKBENCH_SETTINGS];
        return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    }

    get theme() {
        return THEMES.includes(this.value.theme) ? this.value.theme : 'tavern';
    }

    setTheme(theme) {
        if (!THEMES.includes(theme)) return;
        this.write({ theme });
    }

    get contentTemplates() {
        const saved = this.value.contentTemplates;
        if (!Array.isArray(saved)) return clone(DEFAULT_CONTENT_TEMPLATES);
        return saved.filter(item => typeof item?.name === 'string' && item.name.trim() && typeof item.text === 'string')
            .map(({ name, text }) => ({ name, text }));
    }

    get hiddenContentTemplates() {
        const saved = this.value.hiddenContentTemplates;
        if (!Array.isArray(saved)) return [];
        const valid = new Set(this.contentTemplates.map(item => item.name));
        return [...new Set(saved.filter(name => typeof name === 'string' && valid.has(name)))];
    }

    isContentTemplateVisible(name) {
        return !this.hiddenContentTemplates.includes(name);
    }

    get visibleContentTemplates() {
        const hidden = new Set(this.hiddenContentTemplates);
        return this.contentTemplates.filter(item => !hidden.has(item.name));
    }

    setContentTemplateVisible(name, visible) {
        const templates = this.contentTemplates;
        if (!templates.some(item => item.name === name)) return;
        const hidden = new Set(this.hiddenContentTemplates);
        if (visible) hidden.delete(name);
        else hidden.add(name);
        this.write({ hiddenContentTemplates: [...hidden] });
    }

    setVisibleContentTemplates(names) {
        const keep = new Set(Array.isArray(names) ? names : []);
        const hidden = this.contentTemplates.filter(item => !keep.has(item.name)).map(item => item.name);
        this.write({ hiddenContentTemplates: hidden });
    }

    saveContentTemplate(name, text, previousName = null) {
        name = name.trim();
        if (!name) throw new Error('请输入模板名称。');
        if (!text.trim()) throw new Error('请输入模板内容。');
        const templates = this.contentTemplates;
        const index = previousName === null ? templates.length : templates.findIndex(item => item.name === previousName);
        if (index === -1) throw new Error('这个模板已不在模板库。');
        const key = templateNameKey(name);
        if (templates.some((item, i) => i !== index && templateNameKey(item.name) === key)) {
            throw new Error('已有同名模板，请换一个名称。');
        }
        templates[index] = { name, text };
        const patch = { contentTemplates: templates };
        if (previousName !== null && previousName !== name && Array.isArray(this.value.hiddenContentTemplates)) {
            patch.hiddenContentTemplates = this.value.hiddenContentTemplates.map(item => item === previousName ? name : item);
        }
        this.write(patch);
    }

    removeContentTemplate(name) {
        const templates = this.contentTemplates;
        const index = templates.findIndex(item => item.name === name);
        if (index === -1) throw new Error('这个模板已不在模板库。');
        templates.splice(index, 1);
        const patch = { contentTemplates: templates };
        if (Array.isArray(this.value.hiddenContentTemplates)) {
            patch.hiddenContentTemplates = this.value.hiddenContentTemplates.filter(item => item !== name);
        }
        this.write(patch);
    }

    watermark(book) {
        const key = JSON.stringify([book]);
        const table = this.value.uidWatermarks;
        const value = table && typeof table === 'object' && Object.hasOwn(table, key) ? table[key] : -1;
        return Number.isInteger(value) && value >= -1 && value < UID_LIMIT ? value : -1;
    }

    reserve(book, uid) {
        if (!Number.isInteger(uid) || uid < 0 || uid >= UID_LIMIT) return;
        const key = JSON.stringify([book]);
        const raw = this.value.uidWatermarks;
        const table = raw && typeof raw === 'object' && !Array.isArray(raw) ? { ...raw } : {};
        table[key] = Math.max(this.watermark(book), uid);
        this.write({ uidWatermarks: table });
    }

    write(patch) {
        const context = this.getContext();
        context.extensionSettings[WORKBENCH_SETTINGS] = { ...this.value, ...patch };
        context.saveSettingsDebounced();
    }
}

export function clone(value) {
    return value === undefined ? undefined : structuredClone(value);
}

function canonical(value) {
    if (Array.isArray(value)) return value.map(canonical);
    if (value && typeof value === 'object') {
        return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
    }
    return value;
}

export function sameValue(left, right) {
    return JSON.stringify(canonical(left)) === JSON.stringify(canonical(right));
}

export function contextKey(context) {
    return JSON.stringify([context.groupId ?? null, context.characterId ?? null, context.chatId ?? null]);
}
