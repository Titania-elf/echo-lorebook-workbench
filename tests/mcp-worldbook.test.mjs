import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createMcpServer } from '../mcp-worldbook/server.mjs';
import { WORKBENCH_NAMESPACE } from '../mcp-worldbook/worldbook-ops.mjs';

async function withServer(run) {
    const tmpBase = await fs.mkdtemp(path.join(os.tmpdir(), 'echo-worldbook-mcp-'));
    const tmpDir = path.join(tmpBase, 'worlds');
    const charsDir = path.join(tmpBase, 'characters');
    await fs.mkdir(tmpDir, { recursive: true });
    await fs.mkdir(charsDir, { recursive: true });
    const secret = 'test-secret-token';
    const server = createMcpServer({ worldsDir: tmpDir, charactersDir: charsDir, secret });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    const endpoint = `http://127.0.0.1:${port}/mcp/${secret}`;

    async function rpc(method, params = {}, id = 1) {
        const res = await fetch(endpoint, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
        });
        return { status: res.status, headers: res.headers, body: await res.json() };
    }

    try {
        await run({ tmpDir, charsDir, endpoint, rpc, port });
    } finally {
        await new Promise(resolve => server.close(resolve));
        await fs.rm(tmpBase, { recursive: true, force: true });
    }
}

test('MCP Streamable HTTP handshake, secret protection, and full worldbook CRUD with nested folders', async () => {
    await withServer(async ({ tmpDir, port, rpc }) => {
        const badRes = await fetch(`http://127.0.0.1:${port}/mcp/wrong`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
        });
        assert.equal(badRes.status, 404);

        const init = await rpc('initialize', { protocolVersion: '2025-03-26' });
        assert.equal(init.status, 200);
        assert.equal(init.body.result.serverInfo.name, 'echo-worldbook-mcp');
        assert.ok(init.headers.get('mcp-session-id'));

        const listed = await rpc('tools/list');
        assert.equal(listed.body.result.tools.length, 18);

        const createdBook = await rpc('tools/call', { name: 'create_worldbook', arguments: { book: '雾都编年史' } });
        assert.equal(createdBook.body.result.isError, false);
        assert.equal(createdBook.body.result.structuredContent.book, '雾都编年史');

        const createdEntry = await rpc('tools/call', {
            name: 'create_entry',
            arguments: {
                book: '雾都编年史',
                title: '下城区雾巷',
                content: '终年弥漫灰雾的旧运河街区。',
                mode: 'green',
                keys: ['雾巷', '下城区'],
                folder_path: '世界观/地理与城邦',
            },
        });
        assert.equal(createdEntry.body.result.isError, false);
        assert.equal(createdEntry.body.result.structuredContent.uid, 0);
        assert.equal(createdEntry.body.result.structuredContent.folderPath, '世界观/地理与城邦');

        const raw = JSON.parse(await fs.readFile(path.join(tmpDir, '雾都编年史.json'), 'utf8'));
        const ns = raw.extensions[WORKBENCH_NAMESPACE];
        assert.equal(ns.categories.length, 2);
        assert.equal(ns.categories[0].name, '世界观');
        assert.equal(ns.categories[1].name, '地理与城邦');
        assert.equal(ns.categories[1].parentId, ns.categories[0].id);
        assert.equal(ns.entryCategories['0'], ns.categories[1].id);
        assert.equal(raw.entries['0'].vectorized, false);

        const tree = await rpc('tools/call', { name: 'get_worldbook_tree', arguments: { book: '雾都编年史' } });
        assert.equal(tree.body.result.structuredContent.folders[0].subfolders[0].entries[0].title, '下城区雾巷');

        const found = await rpc('tools/call', { name: 'search_entries', arguments: { book: '雾都编年史', query: '运河' } });
        assert.equal(found.body.result.structuredContent.count, 1);

        const full = await rpc('tools/call', { name: 'read_entries', arguments: { book: '雾都编年史', uids: [0] } });
        assert.equal(full.body.result.structuredContent.entries[0].content, '终年弥漫灰雾的旧运河街区。');

        const updated = await rpc('tools/call', {
            name: 'update_entry',
            arguments: { book: '雾都编年史', uid: 0, mode: 'blue', folder_path: '世界观/核心规则' },
        });
        assert.equal(updated.body.result.structuredContent.mode, 'blue');
        assert.equal(updated.body.result.structuredContent.folderPath, '世界观/核心规则');

        const deleted = await rpc('tools/call', { name: 'delete_entry', arguments: { book: '雾都编年史', uid: 0 } });
        assert.equal(deleted.body.result.structuredContent.backedUp, true);
        const backups = await fs.readdir(path.join(tmpDir, '.echo-mcp-backups'));
        assert.ok(backups.length >= 1);
    });
});

test('MCP character card V2/V3 PNG creation, updates, multi-greetings, and worldbook embedding', async () => {
    await withServer(async ({ charsDir, rpc }) => {
        await rpc('tools/call', { name: 'create_worldbook', arguments: { book: '雾都编年史' } });
        await rpc('tools/call', {
            name: 'create_entry',
            arguments: {
                book: '雾都编年史',
                title: '钟楼议会',
                content: '十二名议员隐居在大钟楼顶层。',
                mode: 'green',
                keys: ['钟楼议会'],
                folder_path: '世界观/势力',
            },
        });

        const created = await rpc('tools/call', {
            name: 'create_character',
            arguments: {
                name: '林深',
                description: '档案馆夜班抄录员，实际隶属夜巡局。',
                personality: '克制、敏锐、不轻易表露情绪。',
                scenario: '雾潮降临前的子夜档案馆。',
                first_mes: '煤气灯微微晃动，他合上手里的黑皮笔记。',
                tags: ['蒸汽朋克', '悬疑'],
                worldbook: '雾都编年史',
            },
        });
        assert.equal(created.body.result.isError, false);
        assert.equal(created.body.result.structuredContent.filename, '林深.png');
        assert.equal(created.body.result.structuredContent.boundWorldbook, '雾都编年史');

        // Verify valid PNG magic bytes
        const pngBytes = await fs.readFile(path.join(charsDir, '林深.png'));
        assert.deepEqual([...pngBytes.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

        // List & read character
        const list = await rpc('tools/call', { name: 'list_characters', arguments: {} });
        assert.equal(list.body.result.structuredContent.count, 1);

        // Manage multi-greetings
        const g1 = await rpc('tools/call', {
            name: 'manage_greetings',
            arguments: { character: '林深', action: 'add_alternate', text: '雨夜的雾巷尽头，他递来一把铜钥匙。' },
        });
        assert.equal(g1.body.result.structuredContent.alternateGreetingCount, 1);

        await rpc('tools/call', {
            name: 'manage_greetings',
            arguments: { character: '林深', action: 'update_alternate', index: 1, text: '雨夜雾巷尽头，他递来一枚温热的铜怀表。' },
        });

        // Update character fields
        await rpc('tools/call', {
            name: 'update_character',
            arguments: { character: '林深', creator: '回声作者', creator_notes: '适合悬疑向慢热扮演' },
        });

        // Embed worldbook into character PNG
        const embedded = await rpc('tools/call', {
            name: 'embed_worldbook',
            arguments: { character: '林深', book: '雾都编年史', bind_worldbook: true },
        });
        assert.equal(embedded.body.result.isError, false);
        assert.equal(embedded.body.result.structuredContent.entryCount, 1);

        const card = await rpc('tools/call', { name: 'read_character', arguments: { character: '林深' } });
        const content = card.body.result.structuredContent;
        assert.equal(content.creator, '回声作者');
        assert.equal(content.alternate_greetings[0], '雨夜雾巷尽头，他递来一枚温热的铜怀表。');
        assert.equal(content.embedded_worldbook.name, '雾都编年史');
        assert.equal(content.embedded_worldbook.entryCount, 1);

        const charBackups = await fs.readdir(path.join(charsDir, '.echo-mcp-backups'));
        assert.ok(charBackups.length >= 1);
    });
});

test('MCP organization tools prepare copy/backup, validate literal splits, build scheduling index, and restore backup', async () => {
    await withServer(async ({ rpc }) => {
        await rpc('tools/call', { name: 'create_worldbook', arguments: { book: '杂乱设定集' } });
        await rpc('tools/call', {
            name: 'create_entry',
            arguments: {
                book: '杂乱设定集',
                title: '综合笔记',
                content: '灰雾是旧历留下的以太残响。\n钟楼议会由十二名议员组成。',
                mode: 'green',
                keys: ['综合'],
            },
        });

        const prep = await rpc('tools/call', { name: 'prepare_organization', arguments: { book: '杂乱设定集' } });
        assert.equal(prep.body.result.isError, false);
        assert.equal(prep.body.result.structuredContent.copyBook, '杂乱设定集_回声调度版');
        assert.equal(prep.body.result.structuredContent.items.length, 1);

        const applied = await rpc('tools/call', {
            name: 'apply_organization_batch',
            arguments: {
                book: '杂乱设定集',
                items: [{
                    id: '0',
                    parts: [
                        { title: '灰雾源质', category: '世界观', keywords: ['灰雾', '以太'], summary: '旧历遗留的以太残响' },
                        { title: '钟楼议会', category: '势力', keywords: ['钟楼议会', '议员'], summary: '十二名议员组成的治理机构', startsWith: '钟楼议会由十二名议员组成。' },
                    ],
                }],
            },
        });
        assert.equal(applied.body.result.isError, false);
        assert.equal(applied.body.result.structuredContent.totalEntries, 2);
        assert.equal(applied.body.result.structuredContent.schedulingIndexReady, true);

        const restored = await rpc('tools/call', { name: 'restore_organization_backup', arguments: { book: '杂乱设定集' } });
        assert.equal(restored.body.result.isError, false);
        assert.equal(restored.body.result.structuredContent.entryCount, 1);
    });
});