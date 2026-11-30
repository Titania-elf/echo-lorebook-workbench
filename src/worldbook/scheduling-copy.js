import { clone, WORKBENCH_SETTINGS } from '../workbench/workbench-state.js';
import { organizationBackupName, readOrganizationIndex } from './organization-index.js';

const record = value => value && typeof value === 'object' && !Array.isArray(value);

export const schedulingCopyName = source => `${source}_回声调度版`;

/** A suffix alone does not identify a copy, and a renamed backup isn't a working copy. */
export function schedulingCopySource(data, book) {
    const source = data?.extensions?.[WORKBENCH_SETTINGS]?.schedulingCopyOf;
    return typeof source === 'string' && source && schedulingCopyName(source) === book ? source : '';
}

/** The original and its copy are aliases for the same scheduler source. */
export function resolveSchedulingBindings(books, records, mounted) {
    const bindings = [];
    for (const managed of [...new Set(books)].sort()) {
        const source = records.get(managed)?.schedulingSource || managed;
        const target = schedulingCopyName(source);
        const validCopy = records.get(target)?.schedulingSource === source;
        const copyMount = validCopy ? mounted.get(target) : null;
        const binding = copyMount || mounted.get(source);
        if (binding) bindings.push({ managed, source, target, scanKey: binding.scanKey, nativeCopy: Boolean(copyMount), validCopy });
    }
    return bindings;
}

export function makeSchedulingCopy(source, data) {
    const updated = clone(data);
    const extensions = updated.extensions ?? {};
    const namespace = extensions[WORKBENCH_SETTINGS] ?? {};
    if (!record(extensions) || !record(namespace)) throw new Error('原书扩展元数据格式异常，无法安全创建调度副本。');
    updated.name = schedulingCopyName(source);
    updated.extensions = { ...extensions, [WORKBENCH_SETTINGS]: { ...namespace, schedulingCopyOf: source } };
    return updated;
}

export function readSchedulingIndex(data, book) {
    // An original organized by an older version can carry a directory of its own.
    // Do not activate that inherited directory before a write to this copy.
    return schedulingCopySource(data, book) && organizationBackupName(data, book) ? readOrganizationIndex(data) : null;
}
