import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { resolveBookPath, WORKBENCH_NAMESPACE } from './worldbook-ops.mjs';

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const INVALID_CHARS = /[<>:"/\\|?*\x00-\x1f]/;
const isObject = value => Boolean(value && typeof value === 'object' && !Array.isArray(value));

// Precompute IEEE CRC32 table for PNG chunks.
const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    CRC_TABLE[i] = c >>> 0;
}

function crc32(buffer) {
    let crc = 0xffffffff;
    for (let i = 0; i < buffer.length; i++) {
        crc = CRC_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
}

function makeChunk(type, data) {
    const typeBuf = Buffer.from(type, 'ascii');
    const lenBuf = Buffer.alloc(4);
    lenBuf.writeUInt32BE(data.length, 0);
    const crcInput = Buffer.concat([typeBuf, data]);
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32(crcInput), 0);
    return Buffer.concat([lenBuf, crcInput, crcBuf]);
}

function makeTextChunk(keyword, text) {
    return makeChunk('tEXt', Buffer.concat([Buffer.from(keyword, 'latin1'), Buffer.from([0]), Buffer.from(text, 'latin1')]));
}

function parsePngChunks(buffer) {
    if (!Buffer.isBuffer(buffer) || buffer.length < 8 || !buffer.subarray(0, 8).equals(PNG_SIGNATURE)) {
        throw new Error('文件不是有效的 PNG 角色卡。');
    }
    const chunks = [];
    let offset = 8;
    while (offset + 12 <= buffer.length) {
        const length = buffer.readUInt32BE(offset);
        const type = buffer.subarray(offset + 4, offset + 8).toString('ascii');
        const dataStart = offset + 8;
        const dataEnd = dataStart + length;
        if (dataEnd + 4 > buffer.length) throw new Error('PNG 角色卡数据块不完整。');
        chunks.push({ type, data: buffer.subarray(dataStart, dataEnd) });
        offset = dataEnd + 4;
        if (type === 'IEND') break;
    }
    return chunks;
}

function extractCardJsonFromPng(buffer) {
    const chunks = parsePngChunks(buffer);
    const texts = new Map();
    for (const chunk of chunks) {
        if (chunk.type !== 'tEXt') continue;
        const sep = chunk.data.indexOf(0);
        if (sep === -1) continue;
        const keyword = chunk.data.subarray(0, sep).toString('latin1').toLowerCase();
        if (keyword === 'chara' || keyword === 'ccv3') {
            texts.set(keyword, chunk.data.subarray(sep + 1).toString('latin1'));
        }
    }
    const rawBase64 = texts.get('ccv3') || texts.get('chara');
    if (!rawBase64) throw new Error('这张 PNG 图片不包含角色卡元数据（chara / ccv3）。');
    const jsonText = Buffer.from(rawBase64, 'base64').toString('utf8');
    const parsed = JSON.parse(jsonText);
    if (!isObject(parsed)) throw new Error('角色卡元数据格式无效。');
    return parsed;
}

function writeCardJsonToPng(originalBuffer, v2Card, v3Card) {
    const chunks = parsePngChunks(originalBuffer);
    const output = [PNG_SIGNATURE];
    const v2B64 = Buffer.from(JSON.stringify(v2Card), 'utf8').toString('base64');
    const v3B64 = Buffer.from(JSON.stringify(v3Card), 'utf8').toString('base64');

    let inserted = false;
    for (const chunk of chunks) {
        if (chunk.type === 'tEXt') {
            const sep = chunk.data.indexOf(0);
            const kw = sep !== -1 ? chunk.data.subarray(0, sep).toString('latin1').toLowerCase() : '';
            if (kw === 'chara' || kw === 'ccv3') continue;
        }
        if (chunk.type === 'IEND' && !inserted) {
            output.push(makeTextChunk('chara', v2B64));
            output.push(makeTextChunk('ccv3', v3B64));
            inserted = true;
        }
        output.push(makeChunk(chunk.type, chunk.data));
    }
    if (!inserted) {
        output.push(makeTextChunk('chara', v2B64));
        output.push(makeTextChunk('ccv3', v3B64));
        output.push(makeChunk('IEND', Buffer.alloc(0)));
    }
    return Buffer.concat(output);
}

/** Generate a clean, valid 128x128 violet-to-teal gradient PNG for newly created characters. */
function createDefaultAvatarPng() {
    const width = 128;
    const height = 128;
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(width, 0);
    ihdr.writeUInt32BE(height, 4);
    ihdr[8] = 8; // bit depth
    ihdr[9] = 2; // RGB
    ihdr[10] = 0;
    ihdr[11] = 0;
    ihdr[12] = 0;

    const raw = Buffer.alloc((width * 3 + 1) * height);
    for (let y = 0; y < height; y++) {
        const rowOffset = y * (width * 3 + 1);
        raw[rowOffset] = 0; // filter none
        for (let x = 0; x < width; x++) {
            const t = (x + y) / (width + height);
            const r = Math.round(131 * (1 - t) + 46 * t);
            const g = Math.round(96 * (1 - t) + 191 * t);
            const b = Math.round(195 * (1 - t) + 145 * t);
            const px = rowOffset + 1 + x * 3;
            raw[px] = r;
            raw[px + 1] = g;
            raw[px + 2] = b;
        }
    }
    const idat = zlib.deflateSync(raw);
    return Buffer.concat([
        PNG_SIGNATURE,
        makeChunk('IHDR', ihdr),
        makeChunk('IDAT', idat),
        makeChunk('IEND', Buffer.alloc(0)),
    ]);
}

export function resolveCharactersDir(worldsDir, charactersDir = '') {
    if (charactersDir && String(charactersDir).trim()) return path.resolve(charactersDir);
    return path.resolve(worldsDir, '..', 'characters');
}

function validateCharacterFilename(input) {
    const raw = String(input || '').trim().replace(/\.png$/i, '');
    if (!raw || raw === '.' || raw === '..' || INVALID_CHARS.test(raw)) {
        throw new Error('角色卡名称无效，请避免包含路径分隔符或特殊字符。');
    }
    return raw;
}

function resolveCharacterPath(charactersDir, nameOrFile) {
    const base = validateCharacterFilename(nameOrFile);
    const root = path.resolve(charactersDir);
    const file = path.resolve(root, `${base}.png`);
    if (path.dirname(file) !== root) throw new Error('非法角色卡路径。');
    return { base, filename: `${base}.png`, file };
}

function normalizeCardData(rawCard) {
    const baseData = isObject(rawCard?.data) ? { ...rawCard.data } : {};
    const pick = (key, fallback = '') => (baseData[key] !== undefined ? baseData[key] : (rawCard?.[key] !== undefined ? rawCard[key] : fallback));
    const data = {
        ...baseData,
        name: String(pick('name', '')),
        description: String(pick('description', '')),
        personality: String(pick('personality', '')),
        scenario: String(pick('scenario', '')),
        first_mes: String(pick('first_mes', '')),
        mes_example: String(pick('mes_example', '')),
        creator_notes: String(pick('creator_notes', '')),
        system_prompt: String(pick('system_prompt', '')),
        post_history_instructions: String(pick('post_history_instructions', '')),
        alternate_greetings: Array.isArray(pick('alternate_greetings', [])) ? pick('alternate_greetings', []).map(String) : [],
        tags: Array.isArray(pick('tags', [])) ? pick('tags', []).map(item => String(item).trim()).filter(Boolean) : [],
        creator: String(pick('creator', '')),
        character_version: String(pick('character_version', '')),
        extensions: isObject(baseData.extensions) ? { ...baseData.extensions } : {},
    };
    return data;
}

function buildDualSpecs(originalRaw, data) {
    const base = isObject(originalRaw) ? { ...originalRaw } : {};
    const v2 = {
        ...base,
        name: data.name,
        description: data.description,
        personality: data.personality,
        scenario: data.scenario,
        first_mes: data.first_mes,
        mes_example: data.mes_example,
        creatorcomment: data.creator_notes,
        tags: data.tags,
        spec: 'chara_card_v2',
        spec_version: '2.0',
        data,
    };
    const v3 = {
        ...v2,
        spec: 'chara_card_v3',
        spec_version: '3.0',
        data: {
            ...data,
            modification_date: Math.floor(Date.now() / 1000),
        },
    };
    return { v2, v3 };
}

async function readCharacterFile(charactersDir, nameOrFile) {
    const { base, filename, file } = resolveCharacterPath(charactersDir, nameOrFile);
    let buffer;
    try {
        buffer = await fs.readFile(file);
    } catch (error) {
        if (error.code === 'ENOENT') throw new Error(`未找到角色卡「${filename}」。`);
        throw error;
    }
    const rawCard = extractCardJsonFromPng(buffer);
    const data = normalizeCardData(rawCard);
    return { base, filename, file, buffer, rawCard, data };
}

async function writeCharacterAtomic(charactersDir, filename, file, nextBuffer, previousBuffer = null) {
    if (previousBuffer) {
        const backupDir = path.join(path.resolve(charactersDir), '.echo-mcp-backups');
        await fs.mkdir(backupDir, { recursive: true });
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        await fs.writeFile(path.join(backupDir, `${filename.replace(/\.png$/i, '')}.${stamp}.png`), previousBuffer);
    }
    const tempFile = `${file}.${crypto.randomUUID()}.tmp`;
    await fs.writeFile(tempFile, nextBuffer);
    await fs.rename(tempFile, file);
}

function summarizeCard(filename, data) {
    const embeddedEntries = Array.isArray(data.character_book?.entries)
        ? data.character_book.entries.length
        : (isObject(data.character_book?.entries) ? Object.keys(data.character_book.entries).length : 0);
    return {
        filename,
        name: data.name || filename.replace(/\.png$/i, ''),
        creator: data.creator,
        tags: data.tags,
        boundWorldbook: typeof data.extensions?.world === 'string' ? data.extensions.world : '',
        alternateGreetingCount: data.alternate_greetings.length,
        hasEmbeddedWorldbook: Boolean(data.character_book),
        embeddedWorldbookEntries: embeddedEntries,
    };
}

export async function listCharacters(charactersDir) {
    const root = path.resolve(charactersDir);
    await fs.mkdir(root, { recursive: true });
    const items = await fs.readdir(root, { withFileTypes: true });
    const characters = [];
    for (const item of items) {
        if (!item.isFile() || !item.name.toLowerCase().endsWith('.png') || item.name.startsWith('.')) continue;
        try {
            const { data } = await readCharacterFile(root, item.name);
            characters.push(summarizeCard(item.name, data));
        } catch {
            characters.push({ filename: item.name, name: item.name.replace(/\.png$/i, ''), error: '无法解析角色卡元数据' });
        }
    }
    characters.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
    return { charactersDir: root, count: characters.length, characters };
}

export async function readCharacter(charactersDir, nameOrFile) {
    const { filename, data } = await readCharacterFile(charactersDir, nameOrFile);
    const embeddedEntries = Array.isArray(data.character_book?.entries)
        ? data.character_book.entries.length
        : (isObject(data.character_book?.entries) ? Object.keys(data.character_book.entries).length : 0);
    return {
        filename,
        name: data.name,
        description: data.description,
        personality: data.personality,
        scenario: data.scenario,
        first_mes: data.first_mes,
        mes_example: data.mes_example,
        alternate_greetings: data.alternate_greetings,
        system_prompt: data.system_prompt,
        post_history_instructions: data.post_history_instructions,
        creator_notes: data.creator_notes,
        creator: data.creator,
        character_version: data.character_version,
        tags: data.tags,
        bound_worldbook: typeof data.extensions?.world === 'string' ? data.extensions.world : '',
        embedded_worldbook: data.character_book ? { name: data.character_book.name || '', entryCount: embeddedEntries } : null,
    };
}

export async function createCharacter(charactersDir, params) {
    const root = path.resolve(charactersDir);
    await fs.mkdir(root, { recursive: true });
    const displayName = String(params.name || '').trim();
    if (!displayName) throw new Error('请填写角色名称。');
    const { filename, file } = resolveCharacterPath(root, params.filename || displayName);
    try {
        await fs.access(file);
        throw new Error(`角色卡「${filename}」已经存在，请使用 update_character 更新或换一个文件名。`);
    } catch (error) {
        if (error.code !== 'ENOENT') throw error;
    }

    const data = normalizeCardData({
        data: {
            name: displayName,
            description: params.description ?? '',
            personality: params.personality ?? '',
            scenario: params.scenario ?? '',
            first_mes: params.first_mes ?? '',
            mes_example: params.mes_example ?? '',
            alternate_greetings: Array.isArray(params.alternate_greetings) ? params.alternate_greetings : [],
            system_prompt: params.system_prompt ?? '',
            post_history_instructions: params.post_history_instructions ?? '',
            creator_notes: params.creator_notes ?? '',
            creator: params.creator ?? '',
            character_version: params.character_version ?? '1.0',
            tags: Array.isArray(params.tags) ? params.tags : [],
            extensions: params.worldbook ? { world: String(params.worldbook).trim() } : {},
        },
    });
    const { v2, v3 } = buildDualSpecs({}, data);
    const pngBuffer = writeCardJsonToPng(createDefaultAvatarPng(), v2, v3);
    await writeCharacterAtomic(root, filename, file, pngBuffer, null);
    return { created: true, ...summarizeCard(filename, data) };
}

export async function updateCharacter(charactersDir, params) {
    const root = path.resolve(charactersDir);
    const { filename, file, buffer, rawCard, data } = await readCharacterFile(root, params.character);

    const textFields = [
        'name', 'description', 'personality', 'scenario',
        'first_mes', 'mes_example', 'system_prompt',
        'post_history_instructions', 'creator_notes', 'creator', 'character_version',
    ];
    for (const field of textFields) {
        if (params[field] !== undefined) data[field] = String(params[field]);
    }
    if (params.alternate_greetings !== undefined) {
        data.alternate_greetings = Array.isArray(params.alternate_greetings) ? params.alternate_greetings.map(String) : [];
    }
    if (params.tags !== undefined) {
        data.tags = Array.isArray(params.tags) ? params.tags.map(item => String(item).trim()).filter(Boolean) : [];
    }
    if (params.worldbook !== undefined) {
        const wb = String(params.worldbook || '').trim();
        if (wb) data.extensions.world = wb;
        else delete data.extensions.world;
    }

    const { v2, v3 } = buildDualSpecs(rawCard, data);
    const nextBuffer = writeCardJsonToPng(buffer, v2, v3);
    await writeCharacterAtomic(root, filename, file, nextBuffer, buffer);
    return { updated: true, backedUp: true, ...summarizeCard(filename, data) };
}

export async function manageGreetings(charactersDir, params) {
    const root = path.resolve(charactersDir);
    const { filename, file, buffer, rawCard, data } = await readCharacterFile(root, params.character);
    const action = params.action;

    if (action === 'set_first') {
        if (params.text === undefined) throw new Error('请提供要设置的主开场白内容（text）。');
        data.first_mes = String(params.text);
    } else if (action === 'add_alternate') {
        if (!String(params.text || '').trim()) throw new Error('请提供要新增的备选开场白内容（text）。');
        data.alternate_greetings.push(String(params.text));
    } else if (action === 'update_alternate') {
        const idx = Number(params.index) - 1;
        if (!Number.isInteger(idx) || idx < 0 || idx >= data.alternate_greetings.length) {
            throw new Error(`备选开场白编号无效（当前共有 ${data.alternate_greetings.length} 条，请使用 1 开始的编号）。`);
        }
        data.alternate_greetings[idx] = String(params.text ?? '');
    } else if (action === 'remove_alternate') {
        const idx = Number(params.index) - 1;
        if (!Number.isInteger(idx) || idx < 0 || idx >= data.alternate_greetings.length) {
            throw new Error(`备选开场白编号无效（当前共有 ${data.alternate_greetings.length} 条）。`);
        }
        data.alternate_greetings.splice(idx, 1);
    } else {
        throw new Error(`不支持的操作：${action}`);
    }

    const { v2, v3 } = buildDualSpecs(rawCard, data);
    const nextBuffer = writeCardJsonToPng(buffer, v2, v3);
    await writeCharacterAtomic(root, filename, file, nextBuffer, buffer);
    return {
        filename,
        action,
        firstMesLength: data.first_mes.length,
        alternateGreetingCount: data.alternate_greetings.length,
        backedUp: true,
    };
}

export async function embedWorldbookIntoCharacter(worldsDir, charactersDir, { character, book, bind_worldbook = true }) {
    const { name: bookName, file: bookFile } = resolveBookPath(worldsDir, book);
    let bookData;
    try {
        bookData = JSON.parse(await fs.readFile(bookFile, 'utf8'));
    } catch {
        throw new Error(`无法读取世界书《${bookName}》。`);
    }
    if (!isObject(bookData) || !isObject(bookData.entries)) {
        throw new Error(`世界书《${bookName}》格式无效。`);
    }

    const root = path.resolve(charactersDir);
    const { filename, file, buffer, rawCard, data } = await readCharacterFile(root, character);

    const entries = Object.entries(bookData.entries).map(([key, raw]) => {
        const entry = isObject(raw) ? raw : {};
        return {
            id: entry.uid ?? Number(key),
            keys: Array.isArray(entry.key) ? entry.key : [],
            secondary_keys: Array.isArray(entry.keysecondary) ? entry.keysecondary : [],
            comment: String(entry.comment || ''),
            content: String(entry.content || ''),
            constant: Boolean(entry.constant),
            selective: entry.selective ?? true,
            insertion_order: entry.order ?? 100,
            enabled: !entry.disable,
            position: entry.position === 0 ? 'before_char' : 'after_char',
            use_regex: true,
            extensions: {
                position: entry.position ?? 1,
                exclude_recursion: Boolean(entry.excludeRecursion),
                display_index: entry.displayIndex ?? entry.uid ?? Number(key),
                probability: entry.probability ?? 100,
                useProbability: entry.useProbability ?? true,
                depth: entry.depth ?? 4,
                selectiveLogic: entry.selectiveLogic ?? 0,
                group: entry.group ?? '',
                group_override: Boolean(entry.groupOverride),
                group_weight: entry.groupWeight ?? 100,
                prevent_recursion: Boolean(entry.preventRecursion),
                delay_until_recursion: Boolean(entry.delayUntilRecursion),
                scan_depth: entry.scanDepth ?? null,
                match_whole_words: entry.matchWholeWords ?? null,
                use_group_scoring: entry.useGroupScoring ?? null,
                case_sensitive: entry.caseSensitive ?? null,
                automation_id: entry.automationId ?? '',
                role: entry.role ?? 0,
                vectorized: false,
                sticky: entry.sticky ?? 0,
                cooldown: entry.cooldown ?? 0,
                delay: entry.delay ?? 0,
            },
        };
    });

    const bookExtensions = {};
    if (isObject(bookData.extensions?.[WORKBENCH_NAMESPACE])) {
        bookExtensions[WORKBENCH_NAMESPACE] = bookData.extensions[WORKBENCH_NAMESPACE];
    }

    data.character_book = {
        name: bookName,
        entries,
        extensions: bookExtensions,
    };
    if (bind_worldbook) {
        data.extensions.world = bookName;
    }

    const { v2, v3 } = buildDualSpecs(rawCard, data);
    const nextBuffer = writeCardJsonToPng(buffer, v2, v3);
    await writeCharacterAtomic(root, filename, file, nextBuffer, buffer);
    return {
        filename,
        embeddedBook: bookName,
        entryCount: entries.length,
        boundWorldbook: data.extensions.world || '',
        backedUp: true,
    };
}