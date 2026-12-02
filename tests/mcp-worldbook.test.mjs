import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createMcpServer } from '../mcp-worldbook/server.mjs';
import { WORKBENCH_NAMESPACE } from '../mcp-worldbook/worldbook-ops.mjs';

async function withServer(run) {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'echo-worldbook-mcp-'));
    const secret = 'test-secret-token';
    const server = createMcpServer({ worldsDir: tmpDir, secret });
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
        await run({ tmpDir, endpoint, rpc, port });
    } finally {
        await new Promise(resolve => server.close(resolve));
        await fs.rm(tmpDir, { recursive: true, force: true });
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
        assert.equal(listed.body.result.tools.length, 9);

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