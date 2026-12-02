import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
    listWorldbooks,
    getWorldbookTree,
    searchEntries,
    readEntries,
    createWorldbook,
    createFolder,
    createEntry,
    updateEntry,
    deleteEntry,
} from './worldbook-ops.mjs';

const SUPPORTED_PROTOCOLS = new Set(['2025-06-18', '2025-03-26', '2024-11-05']);
const DEFAULT_PROTOCOL = '2025-03-26';
const MAX_BODY_BYTES = 2 * 1024 * 1024;

const SERVER_INSTRUCTIONS = [
    'Echo Worldbook MCP manages local SillyTavern worldbook JSON files with multi-level folder hierarchies compatible with Echo Workbench.',
    'Always inspect the directory with list_worldbooks or get_worldbook_tree before creating or updating entries so folder paths and naming stay consistent.',
    'Use slash-separated folder_path values such as "世界观/地理与城邦". Trigger mode supports only "green" (keyword-triggered) or "blue" (constant).',
    'Never write without user agreement during brainstorming; once the user approves, call create_entry / update_entry / create_folder directly.',
].join(' ');

export const TOOLS = [
    {
        name: 'list_worldbooks',
        description: 'List all SillyTavern worldbooks in the configured worlds directory with entry and folder counts.',
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    {
        name: 'get_worldbook_tree',
        description: 'Read a worldbook multi-level folder tree and entry outlines (uid, title, green/blue mode, keys, length) without full content.',
        inputSchema: {
            type: 'object',
            properties: {
                book: { type: 'string', description: 'Worldbook name (without .json).' },
            },
            required: ['book'],
            additionalProperties: false,
        },
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    {
        name: 'search_entries',
        description: 'Search entries in a worldbook by keyword/text, optionally scoped to a folder_path prefix.',
        inputSchema: {
            type: 'object',
            properties: {
                book: { type: 'string', description: 'Worldbook name.' },
                query: { type: 'string', description: 'Text to search in title, keywords, or content.' },
                folder_path: { type: 'string', description: 'Optional folder path prefix, e.g. "世界观/地理".' },
            },
            required: ['book', 'query'],
            additionalProperties: false,
        },
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    {
        name: 'read_entries',
        description: 'Read full content and metadata for up to 10 entries by UID.',
        inputSchema: {
            type: 'object',
            properties: {
                book: { type: 'string', description: 'Worldbook name.' },
                uids: { type: 'array', items: { anyOf: [{ type: 'integer' }, { type: 'string' }] }, description: 'List of entry UIDs to read.' },
            },
            required: ['book', 'uids'],
            additionalProperties: false,
        },
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    {
        name: 'create_worldbook',
        description: 'Create a new empty SillyTavern worldbook file.',
        inputSchema: {
            type: 'object',
            properties: {
                book: { type: 'string', description: 'New worldbook name (without .json).' },
            },
            required: ['book'],
            additionalProperties: false,
        },
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    {
        name: 'create_folder',
        description: 'Create a folder or nested subfolder in a worldbook (compatible with Echo Workbench multi-level folders).',
        inputSchema: {
            type: 'object',
            properties: {
                book: { type: 'string', description: 'Worldbook name.' },
                name: { type: 'string', description: 'New folder name (1-32 chars).' },
                parent_path: { type: 'string', description: 'Optional parent folder path, e.g. "世界观" or "世界观/地理".' },
            },
            required: ['book', 'name'],
            additionalProperties: false,
        },
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    {
        name: 'create_entry',
        description: 'Create a new worldbook entry with title, content, green/blue mode, keywords, and optional multi-level folder_path (missing folders are created automatically).',
        inputSchema: {
            type: 'object',
            properties: {
                book: { type: 'string', description: 'Worldbook name.' },
                title: { type: 'string', description: 'Entry title (comment).' },
                content: { type: 'string', description: 'Full entry lore text.' },
                mode: { type: 'string', enum: ['green', 'blue'], description: '"green" for keyword-triggered, "blue" for constant.' },
                keys: { type: 'array', items: { type: 'string' }, description: 'Primary trigger keywords (for green entries).' },
                folder_path: { type: 'string', description: 'Optional multi-level folder path, e.g. "世界观/地理与城邦".' },
                order: { type: 'integer', description: 'Optional insertion order (default 100).' },
                position: { type: 'integer', description: 'Optional SillyTavern insertion position enum (default 1).' },
            },
            required: ['book', 'title', 'content', 'mode'],
            additionalProperties: false,
        },
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    {
        name: 'update_entry',
        description: 'Update specific fields of an existing worldbook entry (title, content, mode, keys, folder_path, order, position, disable).',
        inputSchema: {
            type: 'object',
            properties: {
                book: { type: 'string', description: 'Worldbook name.' },
                uid: { anyOf: [{ type: 'integer' }, { type: 'string' }], description: 'Target entry UID.' },
                title: { type: 'string', description: 'Updated title.' },
                content: { type: 'string', description: 'Updated full content.' },
                mode: { type: 'string', enum: ['green', 'blue'], description: 'Updated trigger mode.' },
                keys: { type: 'array', items: { type: 'string' }, description: 'Updated primary keywords.' },
                folder_path: { type: 'string', description: 'Move entry to this folder path (empty string for uncategorized).' },
                order: { type: 'integer', description: 'Updated order.' },
                position: { type: 'integer', description: 'Updated position.' },
                disable: { type: 'boolean', description: 'Enable (false) or disable (true) entry.' },
            },
            required: ['book', 'uid'],
            additionalProperties: false,
        },
        annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    {
        name: 'delete_entry',
        description: 'Delete an entry by UID from a worldbook (creates a backup snapshot first).',
        inputSchema: {
            type: 'object',
            properties: {
                book: { type: 'string', description: 'Worldbook name.' },
                uid: { anyOf: [{ type: 'integer' }, { type: 'string' }], description: 'Target entry UID.' },
            },
            required: ['book', 'uid'],
            additionalProperties: false,
        },
        annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    },
];

async function executeTool(worldsDir, name, args = {}) {
    switch (name) {
        case 'list_worldbooks': return listWorldbooks(worldsDir);
        case 'get_worldbook_tree': return getWorldbookTree(worldsDir, args.book);
        case 'search_entries': return searchEntries(worldsDir, args.book, args.query, args.folder_path);
        case 'read_entries': return readEntries(worldsDir, args.book, args.uids);
        case 'create_worldbook': return createWorldbook(worldsDir, args.book);
        case 'create_folder': return createFolder(worldsDir, args.book, args.name, args.parent_path);
        case 'create_entry': return createEntry(worldsDir, args.book, args);
        case 'update_entry': return updateEntry(worldsDir, args.book, args);
        case 'delete_entry': return deleteEntry(worldsDir, args.book, args.uid);
        default: throw new Error(`未知工具：${name}`);
    }
}

function sendJson(res, status, payload, extraHeaders = {}) {
    const body = JSON.stringify(payload);
    res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, Accept, Mcp-Session-Id, MCP-Protocol-Version, Authorization',
        'Access-Control-Expose-Headers': 'Mcp-Session-Id',
        ...extraHeaders,
    });
    res.end(body);
}

function readBody(req) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        let size = 0;
        req.on('data', chunk => {
            size += chunk.length;
            if (size > MAX_BODY_BYTES) {
                reject(new Error('请求体超出大小限制。'));
                req.destroy();
                return;
            }
            chunks.push(chunk);
        });
        req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
        req.on('error', reject);
    });
}

function timingSafeMatch(a, b) {
    const left = Buffer.from(String(a || ''));
    const right = Buffer.from(String(b || ''));
    if (left.length !== right.length) return false;
    return crypto.timingSafeEqual(left, right);
}

export function createMcpServer({ worldsDir, secret = '' }) {
    const sessions = new Set();

    async function handleRpc(message) {
        if (!message || typeof message !== 'object' || message.jsonrpc !== '2.0') {
            return { jsonrpc: '2.0', id: message?.id ?? null, error: { code: -32600, message: 'Invalid JSON-RPC request' } };
        }
        const { id, method, params = {} } = message;
        // Notifications have no id and require no JSON-RPC body.
        if (id === undefined) return null;

        if (method === 'initialize') {
            const requested = params?.protocolVersion;
            const protocolVersion = SUPPORTED_PROTOCOLS.has(requested) ? requested : DEFAULT_PROTOCOL;
            return {
                jsonrpc: '2.0',
                id,
                result: {
                    protocolVersion,
                    capabilities: { tools: { listChanged: false } },
                    serverInfo: { name: 'echo-worldbook-mcp', version: '0.1.0' },
                    instructions: SERVER_INSTRUCTIONS,
                },
            };
        }

        if (method === 'ping') {
            return { jsonrpc: '2.0', id, result: {} };
        }

        if (method === 'tools/list') {
            return { jsonrpc: '2.0', id, result: { tools: TOOLS } };
        }

        if (method === 'tools/call') {
            try {
                const data = await executeTool(worldsDir, params?.name, params?.arguments || {});
                return {
                    jsonrpc: '2.0',
                    id,
                    result: {
                        content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
                        structuredContent: data,
                        isError: false,
                    },
                };
            } catch (error) {
                return {
                    jsonrpc: '2.0',
                    id,
                    result: {
                        content: [{ type: 'text', text: String(error?.message || '工具执行失败') }],
                        isError: true,
                    },
                };
            }
        }

        return { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } };
    }

    return http.createServer(async (req, res) => {
        const url = new URL(req.url || '/', 'http://localhost');
        const pathname = url.pathname.replace(/\/+$/, '') || '/';

        if (req.method === 'OPTIONS') {
            res.writeHead(204, {
                'Access-Control-Allow-Origin': '*',
                'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
                'Access-Control-Allow-Headers': 'Content-Type, Accept, Mcp-Session-Id, MCP-Protocol-Version, Authorization',
                'Access-Control-Expose-Headers': 'Mcp-Session-Id',
            });
            res.end();
            return;
        }

        if (req.method === 'GET' && pathname === '/health') {
            sendJson(res, 200, { ok: true, server: 'echo-worldbook-mcp' });
            return;
        }

        const expectedPath = secret ? `/mcp/${secret}` : '/mcp';
        if (!timingSafeMatch(pathname, expectedPath)) {
            sendJson(res, 404, { error: 'Not Found' });
            return;
        }

        if (req.method === 'DELETE') {
            const sessionId = req.headers['mcp-session-id'];
            if (typeof sessionId === 'string') sessions.delete(sessionId);
            res.writeHead(204, { 'Access-Control-Allow-Origin': '*' });
            res.end();
            return;
        }

        if (req.method === 'GET') {
            res.writeHead(405, {
                Allow: 'POST, DELETE, OPTIONS',
                'Access-Control-Allow-Origin': '*',
            });
            res.end('Method Not Allowed');
            return;
        }

        if (req.method !== 'POST') {
            sendJson(res, 405, { error: 'Method Not Allowed' });
            return;
        }

        let payload;
        try {
            const raw = await readBody(req);
            payload = JSON.parse(raw);
        } catch {
            sendJson(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
            return;
        }

        const extraHeaders = {};
        const incomingSession = req.headers['mcp-session-id'];
        if (payload?.method === 'initialize') {
            const sessionId = crypto.randomUUID();
            sessions.add(sessionId);
            extraHeaders['Mcp-Session-Id'] = sessionId;
        } else if (typeof incomingSession === 'string' && incomingSession) {
            extraHeaders['Mcp-Session-Id'] = incomingSession;
        }

        if (Array.isArray(payload)) {
            const responses = (await Promise.all(payload.map(item => handleRpc(item)))).filter(Boolean);
            if (!responses.length) {
                res.writeHead(202, { 'Access-Control-Allow-Origin': '*', ...extraHeaders });
                res.end();
                return;
            }
            sendJson(res, 200, responses, extraHeaders);
            return;
        }

        const response = await handleRpc(payload);
        if (response === null) {
            res.writeHead(202, { 'Access-Control-Allow-Origin': '*', ...extraHeaders });
            res.end();
            return;
        }
        sendJson(res, 200, response, extraHeaders);
    });
}

async function resolveSecret(moduleDir) {
    if (process.env.MCP_SECRET) return process.env.MCP_SECRET.trim();
    const secretFile = path.join(moduleDir, '.mcp-secret');
    try {
        const existing = (await fs.readFile(secretFile, 'utf8')).trim();
        if (existing) return existing;
    } catch { /* generate on first run */ }
    const generated = crypto.randomBytes(24).toString('base64url');
    await fs.writeFile(secretFile, `${generated}\n`, 'utf8');
    return generated;
}

function parseCliArgs(argv) {
    const out = {};
    for (let i = 0; i < argv.length; i++) {
        if (argv[i] === '--worlds' && argv[i + 1]) out.worldsDir = argv[++i];
        else if (argv[i] === '--port' && argv[i + 1]) out.port = Number(argv[++i]);
        else if (argv[i] === '--host' && argv[i + 1]) out.host = argv[++i];
    }
    return out;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
    const moduleDir = path.dirname(fileURLToPath(import.meta.url));
    const cli = parseCliArgs(process.argv.slice(2));
    const worldsDir = cli.worldsDir || process.env.WORLDS_DIR || '';
    if (!worldsDir) {
        console.error('请通过环境变量 WORLDS_DIR 或命令行参数 --worlds 指定 SillyTavern 的 worlds 目录。');
        console.error('示例：node mcp-worldbook/server.mjs --worlds "D:\\SillyTavern\\data\\default-user\\worlds"');
        process.exit(1);
    }
    const host = cli.host || process.env.HOST || '127.0.0.1';
    const port = cli.port || Number(process.env.PORT) || 3789;
    const secret = await resolveSecret(moduleDir);
    const server = createMcpServer({ worldsDir, secret });
    server.listen(port, host, () => {
        console.log('[Echo Worldbook MCP] 服务已启动');
        console.log(`  世界书目录 : ${path.resolve(worldsDir)}`);
        console.log(`  本地端点   : http://${host}:${port}/mcp/${secret}`);
        console.log('  配合隧道   : cloudflared tunnel --url http://127.0.0.1:' + port);
        console.log(`  ChatGPT 填写地址 : https://<你的隧道域名>/mcp/${secret}`);
    });
}