import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { resolveBookPath } from './worldbook-ops.mjs';
import { bookCategories, entryCategory } from '../src/worldbook/book-categories.js';
import { organizationBackupName, organizationMetadata, readOrganizationIndex } from '../src/worldbook/organization-index.js';
import { makeSchedulingCopy, readSchedulingIndex, schedulingCopyName, schedulingCopySource } from '../src/worldbook/scheduling-copy.js';
import { materializeOrganization, organizationSources, parseOrganizationBatch } from '../src/worldbook/organization-plan.js';
import { sourceFingerprint } from '../src/scheduler/core.js';

const isObject = value => Boolean(value && typeof value === 'object' && !Array.isArray(value));

async function readJsonFile(file) {
    const raw = await fs.readFile(file, 'utf8');
    const data = JSON.parse(raw);
    if (!isObject(data) || !isObject(data.entries)) throw new Error('世界书 JSON 结构无效。');
    return { raw, data };
}

async function writeJsonAtomic(worldsDir, name, file, data, previousRaw = null) {
    if (previousRaw !== null) {
        const backupDir = path.join(path.resolve(worldsDir), '.echo-mcp-backups');
        await fs.mkdir(backupDir, { recursive: true });
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        await fs.writeFile(path.join(backupDir, `${name}.${stamp}.json`), previousRaw, 'utf8');
    }
    const tempFile = `${file}.${crypto.randomUUID()}.tmp`;
    await fs.writeFile(tempFile, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
    await fs.rename(tempFile, file);
}

async function ensureSchedulingCopyAndBackup(worldsDir, inputBook) {
    const { name: inputName, file: inputFile } = resolveBookPath(worldsDir, inputBook);
    let inputData;
    try {
        ({ data: inputData } = await readJsonFile(inputFile));
    } catch (error) {
        if (error.code === 'ENOENT') throw new Error(`未找到世界书《${inputName}》。`);
        throw error;
    }

    const sourceName = schedulingCopySource(inputData, inputName) || inputName;
    const copyName = schedulingCopyName(sourceName);
    const { file: copyFile } = resolveBookPath(worldsDir, copyName);

    let copyData;
    let copyRaw = null;
    try {
        ({ raw: copyRaw, data: copyData } = await readJsonFile(copyFile));
        if (schedulingCopySource(copyData, copyName) !== sourceName) {
            throw new Error(`《${copyName}》已被其他世界书占用，为防止误覆盖已停止。`);
        }
    } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        const { file: sourceFile } = resolveBookPath(worldsDir, sourceName);
        const { data: sourceData } = await readJsonFile(sourceFile);
        copyData = makeSchedulingCopy(sourceName, sourceData);
        await writeJsonAtomic(worldsDir, copyName, copyFile, copyData, null);
        copyRaw = JSON.stringify(copyData, null, 2);
    }

    let backupName = organizationBackupName(copyData, copyName) || `${sourceName}_回声调度备份`;
    const { file: backupFile } = resolveBookPath(worldsDir, backupName);
    let backupExists = false;
    try {
        await fs.access(backupFile);
        backupExists = true;
    } catch { /* create backup if missing */ }

    if (!backupExists) {
        await writeJsonAtomic(worldsDir, backupName, backupFile, copyData, null);
    }

    return { sourceName, copyName, copyFile, copyData, copyRaw, backupName, backupFile };
}

export async function prepareOrganization(worldsDir, book, { batch_index = 0, batch_size = 10, only_unorganized = false } = {}) {
    const { sourceName, copyName, copyData, backupName } = await ensureSchedulingCopyAndBackup(worldsDir, book);
    const sources = organizationSources(copyData);
    const existingMeta = organizationMetadata(copyData);
    const existingCards = existingMeta?.cards || {};

    const filtered = only_unorganized
        ? sources.filter(src => {
            const card = existingCards[src.uid];
            return !card || card.fingerprint !== sourceFingerprint(src.entry);
        })
        : sources;

    const size = Math.max(1, Math.min(20, Number(batch_size) || 10));
    const totalBatches = Math.max(1, Math.ceil(filtered.length / size));
    const index = Math.max(0, Math.min(totalBatches - 1, Number(batch_index) || 0));
    const slice = filtered.slice(index * size, (index + 1) * size);
    const categories = bookCategories(copyData).map(item => item.name);

    return {
        sourceBook: sourceName,
        copyBook: copyName,
        backupBook: backupName,
        schedulingIndexReady: Boolean(readSchedulingIndex(copyData, copyName)),
        totalEntries: sources.length,
        pendingEntries: filtered.length,
        batchIndex: index,
        totalBatches,
        existingCategories: categories,
        items: slice.map(src => ({
            id: src.uid,
            title: src.title,
            kind: src.kind,
            category: src.category,
            maySplit: !src.restriction,
            restriction: src.restriction || '',
            rewriteKeys: src.rewriteKeys,
            content: src.text,
        })),
    };
}

export async function applyOrganizationBatch(worldsDir, book, items) {
    if (!Array.isArray(items) || !items.length) {
        throw new Error('请提供至少一条待应用的整理方案（items）。');
    }
    const { sourceName, copyName, copyFile, copyData, copyRaw, backupName } = await ensureSchedulingCopyAndBackup(worldsDir, book);
    const sources = organizationSources(copyData);
    const byUid = new Map(sources.map(src => [src.uid, src]));
    const existingMeta = organizationMetadata(copyData);
    const existingCards = existingMeta?.cards || {};
    const existingCategories = new Map(bookCategories(copyData).map(c => [c.id, c.name]));

    const submittedSources = [];
    const submittedItems = [];
    const submittedIds = new Set();
    for (const item of items) {
        const uid = String(item?.id ?? item?.uid ?? '');
        const source = byUid.get(uid);
        if (!source) throw new Error(`整理方案中的条目 ID「${uid}」在调度副本《${copyName}》中不存在。`);
        if (submittedIds.has(uid)) throw new Error(`条目 ID「${uid}」在同一批次中重复出现。`);
        submittedIds.add(uid);
        submittedSources.push(source);
        submittedItems.push({ ...item, id: uid });
    }

    const { plans, failures } = parseOrganizationBatch(JSON.stringify({ items: submittedItems }), submittedSources);
    if (failures.length) {
        const details = failures.map(f => `条目 ${f.uid}: ${f.message}`).join('；');
        throw new Error(`整理方案校验失败：${details}`);
    }

    // Preserve untouched entries (keeping any previously committed organization cards intact).
    for (const source of sources) {
        if (plans.has(source.uid)) continue;
        const prevCard = existingCards[source.uid];
        const prevCat = existingCategories.get(entryCategory(copyData, source.uid)) || '其他';
        const fallbackSummary = (prevCard && prevCard.fingerprint === sourceFingerprint(source.entry) && prevCard.summary)
            ? prevCard.summary
            : (source.title || source.text.replace(/\s+/g, ' ').slice(0, 80) || '待整理条目');
        plans.set(source.uid, [{
            start: 0,
            end: source.text.length,
            title: source.entry.comment || source.title,
            category: prevCat,
            keywords: Array.isArray(source.entry.key) ? source.entry.key : [],
            summary: fallbackSummary.slice(0, 110),
        }]);
    }

    const nextUid = updated => {
        let max = -1;
        for (const key of Object.keys(updated.entries || {})) {
            const n = Number(key);
            if (Number.isInteger(n) && n > max) max = n;
        }
        return max + 1;
    };

    const materialized = materializeOrganization(copyData, sources, plans, {
        book: copyName,
        backupName,
        nextUid,
        synchronize: () => {},
    });
    await writeJsonAtomic(worldsDir, copyName, copyFile, materialized.data, copyRaw);

    const readyIndex = readSchedulingIndex(materialized.data, copyName);
    return {
        sourceBook: sourceName,
        copyBook: copyName,
        backupBook: backupName,
        appliedBatchCount: submittedIds.size,
        totalEntries: Object.keys(materialized.data.entries).length,
        schedulingIndexReady: Boolean(readyIndex),
        validCardCount: readyIndex ? readyIndex.size : (readOrganizationIndex(materialized.data)?.size || 0),
    };
}

export async function restoreOrganizationBackup(worldsDir, book) {
    const { sourceName, copyName, copyFile, copyRaw, backupName, backupFile } = await ensureSchedulingCopyAndBackup(worldsDir, book);
    let backupData;
    try {
        ({ data: backupData } = await readJsonFile(backupFile));
    } catch {
        throw new Error(`未找到可用的备份世界书《${backupName}》。`);
    }
    const restored = makeSchedulingCopy(sourceName, backupData);
    await writeJsonAtomic(worldsDir, copyName, copyFile, restored, copyRaw);
    return {
        sourceBook: sourceName,
        copyBook: copyName,
        restoredFrom: backupName,
        entryCount: Object.keys(restored.entries).length,
    };
}