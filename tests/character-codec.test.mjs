import test from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import {
    buildCharacterPngBytes,
    extractCardJsonFromPngBytes,
    createEchoPatch,
    inspectEchoPatch,
    decryptEchoPatch,
    ECHO_CARD_META,
} from '../src/character/character-codec.js';

function minimalPng() {
    const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const table = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
        let c = i;
        for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
        table[i] = c >>> 0;
    }
    const crc = buf => {
        let x = 0xffffffff;
        for (const b of buf) x = table[(x ^ b) & 0xff] ^ (x >>> 8);
        return (x ^ 0xffffffff) >>> 0;
    };
    const chunk = (type, data) => {
        const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
        const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
        const c = Buffer.alloc(4); c.writeUInt32BE(crc(body), 0);
        return Buffer.concat([len, body, c]);
    };
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(1, 0); ihdr.writeUInt32BE(1, 4); ihdr[8] = 8; ihdr[9] = 2;
    const idat = zlib.deflateSync(Buffer.from([0, 120, 90, 180]));
    return new Uint8Array(Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', Buffer.alloc(0))]));
}

test('buildCharacterPngBytes writes V2/V3 chunks with echo-card-meta and embedded worldbook', () => {
    const basePng = minimalPng();
    const { bytes, cardId, version } = buildCharacterPngBytes(
        basePng,
        {
            name: '林深',
            description: '档案馆夜班抄录员',
            first_mes: '你好',
            alternate_greetings: ['雨夜问候'],
            character_version: '1.0.0',
        },
        {
            worldbookName: '雾都编年史',
            worldbookData: { entries: { 0: { uid: 0, comment: '雾巷', key: ['雾巷'], content: '旧运河街区', constant: false } } },
            embedWorldbook: true,
        },
    );
    assert.ok(cardId);
    assert.equal(version, '1.0.0');
    const parsed = extractCardJsonFromPngBytes(bytes);
    assert.equal(parsed.spec, 'chara_card_v3');
    assert.equal(parsed.data.name, '林深');
    assert.equal(parsed.data.extensions[ECHO_CARD_META].cardId, cardId);
    assert.equal(parsed.data.extensions.world, '雾都编年史');
    assert.equal(parsed.data.character_book.entries.length, 1);
});

test('createEchoPatch and decryptEchoPatch support plain and AES-256-GCM encrypted patches', async () => {
    const plainRaw = await createEchoPatch({
        cardId: 'card-1',
        characterName: '林深',
        cardVersion: '1.1.0',
        changelog: '新增开场白',
        scopes: { core: true, greetings: true, worldbook: false },
        characterPayload: { name: '林深', description: '新版人设', first_mes: '主开场', alternate_greetings: ['备选一'] },
    });
    const plainEnv = inspectEchoPatch(plainRaw);
    assert.equal(plainEnv.encrypted, false);
    const plainPayload = await decryptEchoPatch(plainEnv);
    assert.equal(plainPayload.core.description, '新版人设');
    assert.equal(plainPayload.greetings.alternate_greetings[0], '备选一');

    const encRaw = await createEchoPatch({
        cardId: 'card-1',
        characterName: '林深',
        cardVersion: '1.2.0',
        changelog: '加密更新',
        scopes: { core: false, greetings: true, worldbook: true },
        characterPayload: { first_mes: '密文主开场', alternate_greetings: ['密文备选'] },
        worldbookName: '雾都编年史',
        worldbookData: { entries: {} },
        passphrase: 'secret-pass',
    });
    const encEnv = inspectEchoPatch(encRaw);
    assert.equal(encEnv.encrypted, true);
    assert.equal(encEnv.payload, undefined);
    await assert.rejects(() => decryptEchoPatch(encEnv, 'wrong-pass'), /口令不正确/);
    const decPayload = await decryptEchoPatch(encEnv, 'secret-pass');
    assert.equal(decPayload.greetings.first_mes, '密文主开场');
    assert.equal(decPayload.worldbook.name, '雾都编年史');
});