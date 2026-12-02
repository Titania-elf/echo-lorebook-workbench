import { WORKBENCH_SETTINGS } from '../workbench/workbench-state.js';

export const ECHO_CARD_META = 'echo-card-meta';
export const ECHO_PATCH_FORMAT = 'echo-card-patch';
export const ECHO_PATCH_VERSION = 1;

const PNG_SIG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const isObject = value => Boolean(value && typeof value === 'object' && !Array.isArray(value));

const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    CRC_TABLE[i] = c >>> 0;
}

function crc32(bytes) {
    let crc = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
    return (crc ^ 0xffffffff) >>> 0;
}

function concatBytes(parts) {
    const total = parts.reduce((sum, part) => sum + part.length, 0);
    const out = new Uint8Array(total);
    let offset = 0;
    for (const part of parts) {
        out.set(part, offset);
        offset += part.length;
    }
    return out;
}

function bytesToBase64(bytes) {
    let binary = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
        binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
    }
    return btoa(binary);
}

function base64ToBytes(base64) {
    const binary = atob(base64);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
    return out;
}

function utf8ToBase64(text) {
    return bytesToBase64(encoder.encode(String(text)));
}

function asciiBytes(text) {
    const out = new Uint8Array(text.length);
    for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i) & 0xff;
    return out;
}

function makePngChunk(type, data) {
    const typeBytes = asciiBytes(type);
    const len = new Uint8Array(4);
    new DataView(len.buffer).setUint32(0, data.length, false);
    const crcInput = concatBytes([typeBytes, data]);
    const crcBuf = new Uint8Array(4);
    new DataView(crcBuf.buffer).setUint32(0, crc32(crcInput), false);
    return concatBytes([len, crcInput, crcBuf]);
}

function makeTextChunk(keyword, value) {
    return makePngChunk('tEXt', concatBytes([asciiBytes(keyword), new Uint8Array([0]), asciiBytes(value)]));
}

export function parsePngChunks(bytes) {
    if (!(bytes instanceof Uint8Array) || bytes.length < 8) throw new Error('无效的 PNG 图片数据。');
    for (let i = 0; i < 8; i++) if (bytes[i] !== PNG_SIG[i]) throw new Error('文件不是有效的 PNG 格式。');
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const chunks = [];
    let offset = 8;
    while (offset + 12 <= bytes.length) {
        const length = view.getUint32(offset, false);
        const type = String.fromCharCode(bytes[offset + 4], bytes[offset + 5], bytes[offset + 6], bytes[offset + 7]);
        const start = offset + 8;
        const end = start + length;
        if (end + 4 > bytes.length) throw new Error('PNG 数据块不完整。');
        chunks.push({ type, data: bytes.subarray(start, end) });
        offset = end + 4;
        if (type === 'IEND') break;
    }
    return chunks;
}

export function extractCardJsonFromPngBytes(bytes) {
    const chunks = parsePngChunks(bytes);
    const found = new Map();
    for (const chunk of chunks) {
        if (chunk.type !== 'tEXt') continue;
        const sep = chunk.data.indexOf(0);
        if (sep === -1) continue;
        const kw = String.fromCharCode(...chunk.data.subarray(0, sep)).toLowerCase();
        if (kw === 'chara' || kw === 'ccv3') {
            found.set(kw, String.fromCharCode(...chunk.data.subarray(sep + 1)));
        }
    }
    const b64 = found.get('ccv3') || found.get('chara');
    if (!b64) throw new Error('PNG 中未找到角色卡元数据。');
    return JSON.parse(decoder.decode(base64ToBytes(b64)));
}

export function convertWorldbookToCharacterBook(bookName, bookData) {
    if (!bookName || !isObject(bookData) || !isObject(bookData.entries)) return null;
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
    const extensions = {};
    if (isObject(bookData.extensions?.[WORKBENCH_SETTINGS])) {
        extensions[WORKBENCH_SETTINGS] = bookData.extensions[WORKBENCH_SETTINGS];
    }
    return { name: bookName, entries, extensions };
}

export function buildCharacterPngBytes(imagePngBytes, cardData, { worldbookName = '', worldbookData = null, embedWorldbook = false } = {}) {
    const chunks = parsePngChunks(imagePngBytes);
    const cardId = cardData.extensions?.[ECHO_CARD_META]?.cardId
        || globalThis.crypto?.randomUUID?.()
        || `card-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
    const version = String(cardData.character_version || '1.0.0').trim() || '1.0.0';

    const extensions = {
        ...(isObject(cardData.extensions) ? cardData.extensions : {}),
        [ECHO_CARD_META]: {
            cardId,
            version,
            updatedAt: new Date().toISOString(),
        },
    };
    if (worldbookName) extensions.world = worldbookName;
    else delete extensions.world;

    const characterBook = embedWorldbook && worldbookName && worldbookData
        ? convertWorldbookToCharacterBook(worldbookName, worldbookData)
        : (cardData.character_book || undefined);

    const data = {
        name: String(cardData.name || '').trim(),
        description: String(cardData.description || ''),
        personality: String(cardData.personality || ''),
        scenario: String(cardData.scenario || ''),
        first_mes: String(cardData.first_mes || ''),
        mes_example: String(cardData.mes_example || ''),
        creator_notes: String(cardData.creator_notes || ''),
        system_prompt: String(cardData.system_prompt || ''),
        post_history_instructions: String(cardData.post_history_instructions || ''),
        alternate_greetings: Array.isArray(cardData.alternate_greetings) ? cardData.alternate_greetings.map(String) : [],
        tags: Array.isArray(cardData.tags) ? cardData.tags.map(t => String(t).trim()).filter(Boolean) : [],
        creator: String(cardData.creator || ''),
        character_version: version,
        extensions,
        ...(characterBook ? { character_book: characterBook } : {}),
    };

    const v2 = {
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
        data: { ...data, modification_date: Math.floor(Date.now() / 1000) },
    };

    const v2B64 = utf8ToBase64(JSON.stringify(v2));
    const v3B64 = utf8ToBase64(JSON.stringify(v3));
    const parts = [PNG_SIG];
    let inserted = false;
    for (const chunk of chunks) {
        if (chunk.type === 'tEXt') {
            const sep = chunk.data.indexOf(0);
            const kw = sep !== -1 ? String.fromCharCode(...chunk.data.subarray(0, sep)).toLowerCase() : '';
            if (kw === 'chara' || kw === 'ccv3') continue;
        }
        if (chunk.type === 'IEND' && !inserted) {
            parts.push(makeTextChunk('chara', v2B64));
            parts.push(makeTextChunk('ccv3', v3B64));
            inserted = true;
        }
        parts.push(makePngChunk(chunk.type, chunk.data));
    }
    if (!inserted) {
        parts.push(makeTextChunk('chara', v2B64));
        parts.push(makeTextChunk('ccv3', v3B64));
        parts.push(makePngChunk('IEND', new Uint8Array(0)));
    }
    return { bytes: concatBytes(parts), cardId, version };
}

async function deriveAesKey(passphrase, salt) {
    const subtle = globalThis.crypto?.subtle;
    if (!subtle) throw new Error('当前浏览器环境不支持 Web Crypto 加密，请使用 HTTPS 或 localhost 访问酒馆。');
    const baseKey = await subtle.importKey('raw', encoder.encode(passphrase), 'PBKDF2', false, ['deriveKey']);
    return subtle.deriveKey(
        { name: 'PBKDF2', salt, iterations: 120000, hash: 'SHA-256' },
        baseKey,
        { name: 'AES-GCM', length: 256 },
        false,
        ['encrypt', 'decrypt'],
    );
}

/** Build a lightweight .echo-patch JSON string, optionally encrypted with AES-256-GCM. */
export async function createEchoPatch({
    cardId,
    characterName,
    avatarFilename = '',
    cardVersion = '1.0.0',
    changelog = '',
    scopes = { core: true, greetings: true, worldbook: false },
    characterPayload = {},
    worldbookName = '',
    worldbookData = null,
    passphrase = '',
}) {
    const payload = {};
    if (scopes.core) {
        payload.core = {
            name: String(characterPayload.name || characterName || ''),
            description: String(characterPayload.description || ''),
            personality: String(characterPayload.personality || ''),
            scenario: String(characterPayload.scenario || ''),
            mes_example: String(characterPayload.mes_example || ''),
            system_prompt: String(characterPayload.system_prompt || ''),
            post_history_instructions: String(characterPayload.post_history_instructions || ''),
            creator_notes: String(characterPayload.creator_notes || ''),
            creator: String(characterPayload.creator || ''),
            tags: Array.isArray(characterPayload.tags) ? characterPayload.tags : [],
        };
    }
    if (scopes.greetings) {
        payload.greetings = {
            first_mes: String(characterPayload.first_mes || ''),
            alternate_greetings: Array.isArray(characterPayload.alternate_greetings) ? characterPayload.alternate_greetings.map(String) : [],
        };
    }
    if (scopes.worldbook && worldbookName && isObject(worldbookData)) {
        payload.worldbook = {
            name: worldbookName,
            data: worldbookData,
        };
    }

    const envelope = {
        format: ECHO_PATCH_FORMAT,
        patchVersion: ECHO_PATCH_VERSION,
        cardId: String(cardId || ''),
        characterName: String(characterName || ''),
        avatarFilename: String(avatarFilename || ''),
        cardVersion: String(cardVersion || '1.0.0'),
        changelog: String(changelog || '').trim(),
        createdAt: new Date().toISOString(),
        scopes: {
            core: Boolean(payload.core),
            greetings: Boolean(payload.greetings),
            worldbook: Boolean(payload.worldbook),
        },
        encrypted: false,
    };

    const secret = String(passphrase || '').trim();
    if (secret) {
        const salt = globalThis.crypto.getRandomValues(new Uint8Array(16));
        const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
        const key = await deriveAesKey(secret, salt);
        const cipherBuf = await globalThis.crypto.subtle.encrypt(
            { name: 'AES-GCM', iv },
            key,
            encoder.encode(JSON.stringify(payload)),
        );
        envelope.encrypted = true;
        envelope.crypto = {
            alg: 'AES-256-GCM',
            kdf: 'PBKDF2-SHA256',
            salt: bytesToBase64(salt),
            iv: bytesToBase64(iv),
            ciphertext: bytesToBase64(new Uint8Array(cipherBuf)),
        };
    } else {
        envelope.payload = payload;
    }

    return JSON.stringify(envelope, null, 2);
}

export function inspectEchoPatch(rawText) {
    let parsed;
    try { parsed = JSON.parse(String(rawText || '')); }
    catch { throw new Error('补丁文件不是有效的 JSON 格式。'); }
    if (!isObject(parsed) || parsed.format !== ECHO_PATCH_FORMAT) {
        throw new Error('这不是有效的回声角色卡更新补丁（.echo-patch）文件。');
    }
    return parsed;
}

export async function decryptEchoPatch(envelope, passphrase = '') {
    if (!envelope.encrypted) {
        if (!isObject(envelope.payload)) throw new Error('补丁内容缺失。');
        return envelope.payload;
    }
    const secret = String(passphrase || '').trim();
    if (!secret) throw new Error('这个更新补丁已加密，请输入作者提供的解压口令。');
    const c = envelope.crypto;
    if (!isObject(c) || !c.salt || !c.iv || !c.ciphertext) throw new Error('加密补丁元数据损坏。');
    try {
        const key = await deriveAesKey(secret, base64ToBytes(c.salt));
        const plainBuf = await globalThis.crypto.subtle.decrypt(
            { name: 'AES-GCM', iv: base64ToBytes(c.iv) },
            key,
            base64ToBytes(c.ciphertext),
        );
        return JSON.parse(decoder.decode(new Uint8Array(plainBuf)));
    } catch {
        throw new Error('解压口令不正确，或补丁文件已损坏。');
    }
}