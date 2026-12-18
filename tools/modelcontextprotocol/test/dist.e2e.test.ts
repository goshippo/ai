// End-to-end test of the bridge as shipped: dist/index.js, the file npm runs
// for `npx @shippo/shippo-mcp`. It builds dist with this package's own tsup
// config, starts dist/index.js over stdio the way an MCP client does, and
// points it at a stub MCP server on 127.0.0.1 built with the bridge's own SDK.
//
// Self-contained by design: no network beyond loopback, no secrets (every
// credential is an all-x placeholder), and HOME points at a temp dir, so the
// real ~/.shippo-mcp is never read or written.
import { after, before, test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type IncomingHttpHeaders } from 'node:http';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { ReadBuffer, serializeMessage } from '@modelcontextprotocol/sdk/shared/stdio.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  McpError,
  type JSONRPCMessage,
  type Tool,
} from '@modelcontextprotocol/sdk/types.js';
import { KEY_DOOR_401_MESSAGE } from '../src/auth.ts';
import { FileStore } from '../src/store.ts';

const PKG_DIR = fileURLToPath(new URL('..', import.meta.url));
const DIST_ENTRY = join(PKG_DIR, 'dist', 'index.js');
const PKG = JSON.parse(readFileSync(join(PKG_DIR, 'package.json'), 'utf8')) as {
  name: string;
  version: string;
};

// Placeholders made only of x after any required prefix. The bridge insists on
// the shippo_test_ prefix; the all-x body keeps every secret scanner quiet.
const API_KEY = 'shippo_test_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx';
const ACCOUNT_ID = 'xxxxxxxxxxxxxxxx';
const STORED_ACCESS_TOKEN = 'xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx';
const CLIENT_INFO = { name: 'bridge-e2e-client', version: '1.2.3' };
const EXPECTED_UA = `${PKG.name}/${PKG.version} (${CLIENT_INFO.name}/${CLIENT_INFO.version})`;
const JSONRPC_INTERNAL_ERROR = -32603;

// The four meta-tools the hosted server lists in production. The schemas are
// the stub's own; the bridge must pass whatever the server says through as is.
const META_TOOLS: Tool[] = [
  {
    name: 'shippo_list_tools',
    description: 'List Shippo operations, optionally filtered by keyword.',
    inputSchema: { type: 'object', properties: { query: { type: 'string' } } },
  },
  {
    name: 'shippo_describe_tool',
    description: 'Describe one Shippo operation and its arguments.',
    inputSchema: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] },
  },
  {
    name: 'shippo_read_execute_tool',
    description: 'Run a read-only Shippo operation by name.',
    inputSchema: {
      type: 'object',
      properties: { name: { type: 'string' }, arguments: { type: 'object' } },
      required: ['name'],
    },
  },
  {
    name: 'shippo_write_execute_tool',
    description: 'Run a Shippo operation that changes data, by name.',
    inputSchema: {
      type: 'object',
      properties: { name: { type: 'string' }, arguments: { type: 'object' } },
      required: ['name'],
    },
  },
];

let tmpRoot = '';

before(
  () => {
    // Build with the package's own tsup and tsup.config.ts, so the file under
    // test is byte for byte what `npm run build` (and so `npm publish`) makes.
    const require = createRequire(import.meta.url);
    const tsupManifest = require.resolve('tsup/package.json');
    const tsupBin = (JSON.parse(readFileSync(tsupManifest, 'utf8')) as { bin: { tsup: string } }).bin
      .tsup;
    const build = spawnSync(process.execPath, [join(dirname(tsupManifest), tsupBin)], {
      cwd: PKG_DIR,
      encoding: 'utf8',
    });
    assert.equal(build.status, 0, `tsup build failed:\n${build.stdout}\n${build.stderr}`);
    tmpRoot = mkdtempSync(join(tmpdir(), 'shippo-mcp-e2e-'));
  },
  { timeout: 120_000 },
);

after(() => {
  if (tmpRoot) rmSync(tmpRoot, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// Stub upstream: a real MCP server (the bridge's own SDK) over streamable HTTP
// on 127.0.0.1, with a random port. It records every HTTP request it receives.

interface RecordedRequest {
  httpMethod: string;
  rpcMethod?: string;
  headers: IncomingHttpHeaders;
}

interface StubOptions {
  // Answer every request with this HTTP status instead of serving MCP.
  rejectAllWith?: number;
  // Serve MCP normally, but answer tools/call with this HTTP status.
  failToolCallsWith?: number;
}

interface Stub {
  url: string;
  requests: RecordedRequest[];
  toolCalls: Array<{ name: string; arguments: unknown }>;
  close(): Promise<void>;
}

async function startStub(opts: StubOptions = {}): Promise<Stub> {
  const requests: RecordedRequest[] = [];
  const toolCalls: Stub['toolCalls'] = [];

  // The low-level Server takes raw JSON Schemas, which a stub of a remote
  // server needs (McpServer would want zod schemas).
  const mcp = new Server({ name: 'shippo-stub', version: '0.0.0' }, { capabilities: { tools: {} } });
  mcp.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: META_TOOLS }));
  mcp.setRequestHandler(CallToolRequestSchema, async (req) => {
    const { name, arguments: args } = req.params;
    toolCalls.push({ name, arguments: args });
    if (name === 'shippo_write_execute_tool') {
      return { isError: true, content: [{ type: 'text', text: 'stub refused the write' }] };
    }
    return { content: [{ type: 'text', text: JSON.stringify({ ran: name, with: args }) }] };
  });
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: () => randomUUID() });
  await mcp.connect(transport);

  const http = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const raw = Buffer.concat(chunks).toString('utf8');
    const body = raw ? (JSON.parse(raw) as { method?: string }) : undefined;
    requests.push({ httpMethod: req.method ?? '', rpcMethod: body?.method, headers: req.headers });

    const reply = (status: number): void => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: `stub answered ${status}` }));
    };
    if (opts.rejectAllWith !== undefined) return reply(opts.rejectAllWith);
    // The stub offers no standalone SSE stream: the client's optional GET gets
    // 405, which the SDK accepts. (A server that holds that stream open keeps
    // the bridge running after stdin closes, until the client sends SIGTERM.)
    if (req.method === 'GET') return reply(405);
    if (body?.method === 'tools/call' && opts.failToolCallsWith !== undefined) {
      return reply(opts.failToolCallsWith);
    }
    await transport.handleRequest(req, res, body);
  });
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));
  const { port } = http.address() as AddressInfo;

  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    toolCalls,
    async close() {
      await transport.close().catch(() => {});
      http.closeAllConnections();
      await new Promise<void>((resolve) => http.close(() => resolve()));
    },
  };
}

// ---------------------------------------------------------------------------
// Downstream: spawn dist/index.js ourselves and speak newline-delimited
// JSON-RPC on its stdio, as an MCP client does. Owning the child (rather than
// using the SDK's StdioClientTransport, which sends SIGTERM if the child is
// slow to exit) lets a test see exactly how the process ends once stdin closes.

class ChildStdioTransport implements Transport {
  onmessage?: Transport['onmessage'];
  onclose?: Transport['onclose'];
  onerror?: Transport['onerror'];
  // stdout lines that were not a JSON-RPC message. stdout must stay a pure MCP
  // channel, so any entry here is a bridge bug.
  readonly strayStdout: string[] = [];
  private readonly buffer = new ReadBuffer();

  constructor(private readonly child: ChildProcessWithoutNullStreams) {}

  async start(): Promise<void> {
    this.child.stdout.on('data', (chunk: Buffer) => {
      this.buffer.append(chunk);
      for (;;) {
        let message: JSONRPCMessage | null;
        try {
          message = this.buffer.readMessage();
        } catch (e) {
          this.strayStdout.push(e instanceof Error ? e.message : String(e));
          continue;
        }
        if (message === null) break;
        this.onmessage?.(message);
      }
    });
    // A write after the bridge died (EPIPE) fails the test, not the runner.
    this.child.stdin.on('error', (e) => this.onerror?.(e));
    this.child.once('close', () => this.onclose?.());
  }

  async send(message: JSONRPCMessage): Promise<void> {
    this.child.stdin.write(serializeMessage(message));
  }

  // Closing an MCP stdio session means closing the server's stdin.
  async close(): Promise<void> {
    this.child.stdin.end();
  }
}

interface Bridge {
  client: Client;
  transport: ChildStdioTransport;
  exited: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
  stderr(): string;
}

// A fresh HOME per bridge. The child gets a minimal env built here, so nothing
// from the caller's shell (CI, SSH_*, a real HOME) leaks into the bridge.
function freshHome(): string {
  return mkdtempSync(join(tmpRoot, 'home-'));
}

function spawnBridge(
  t: TestContext,
  args: string[],
  home: string,
  extraEnv: Record<string, string> = {},
): Bridge {
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH ?? '',
    HOME: home,
    USERPROFILE: home,
    ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
    ...extraEnv,
  };
  const child = spawn(process.execPath, [DIST_ENTRY, ...args], { cwd: home, env, stdio: 'pipe' });
  let stderr = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (d: string) => (stderr += d));
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) =>
    child.once('exit', (code, signal) => resolve({ code, signal })),
  );
  t.after(() => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  });
  const transport = new ChildStdioTransport(child);
  const client = new Client(CLIENT_INFO, { capabilities: {} });
  return { client, transport, exited, stderr: () => stderr };
}

async function useStub(t: TestContext, opts?: StubOptions): Promise<Stub> {
  const stub = await startStub(opts);
  t.after(() => stub.close());
  return stub;
}

// Resolves to 'timed out' instead of hanging the suite when a promise stalls.
function within<T>(p: Promise<T>, ms: number): Promise<T | 'timed out'> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<'timed out'>((resolve) => {
    timer = setTimeout(() => resolve('timed out'), ms);
  });
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
}

// The JSON-RPC methods of the POSTs the stub has seen, sorted. The bridge sends
// each client message as its own POST, so a notification the client does not
// wait on (notifications/initialized) can still be in flight, or land after a
// later request. Waits until `count` POSTs have arrived.
async function postedMethods(stub: Stub, count: number): Promise<Array<string | undefined>> {
  const deadline = Date.now() + 5_000;
  const posts = () => stub.requests.filter((r) => r.httpMethod === 'POST');
  while (posts().length < count && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return posts()
    .map((r) => r.rpcMethod)
    .sort();
}

const RPC_TIMEOUT = { timeout: 15_000 };

// ---------------------------------------------------------------------------

test('lists the four meta-tools the server offers, unchanged', { timeout: 30_000 }, async (t) => {
  const stub = await useStub(t);
  const b = spawnBridge(t, [`--url=${stub.url}`, `--api-key=${API_KEY}`], freshHome());
  await b.client.connect(b.transport, RPC_TIMEOUT);

  const { tools } = await b.client.listTools(undefined, RPC_TIMEOUT);
  assert.deepEqual(tools.map((tool) => tool.name).sort(), [
    'shippo_describe_tool',
    'shippo_list_tools',
    'shippo_read_execute_tool',
    'shippo_write_execute_tool',
  ]);
  assert.deepEqual(tools, META_TOOLS);
  await b.client.close();
});

test('a tools/call round-trips its arguments and its result', { timeout: 30_000 }, async (t) => {
  const stub = await useStub(t);
  const b = spawnBridge(t, [`--url=${stub.url}`, `--api-key=${API_KEY}`], freshHome());
  await b.client.connect(b.transport, RPC_TIMEOUT);

  const readArgs = { name: 'ListShipments', arguments: { results: 2, page: 1, carriers: ['usps'] } };
  const read = await b.client.callTool(
    { name: 'shippo_read_execute_tool', arguments: readArgs },
    undefined,
    RPC_TIMEOUT,
  );
  assert.deepEqual(read.content, [
    { type: 'text', text: JSON.stringify({ ran: 'shippo_read_execute_tool', with: readArgs }) },
  ]);
  assert.notEqual(read.isError, true);

  // A tool-level error is a result the model must see, not a protocol failure.
  const writeArgs = { name: 'CreateShipment', arguments: { async: false } };
  const write = await b.client.callTool(
    { name: 'shippo_write_execute_tool', arguments: writeArgs },
    undefined,
    RPC_TIMEOUT,
  );
  assert.equal(write.isError, true);
  assert.deepEqual(write.content, [{ type: 'text', text: 'stub refused the write' }]);

  assert.deepEqual(stub.toolCalls, [
    { name: 'shippo_read_execute_tool', arguments: readArgs },
    { name: 'shippo_write_execute_tool', arguments: writeArgs },
  ]);
  await b.client.close();
});

test(
  'every upstream request carries the Bearer key, the User-Agent marker and the account header',
  { timeout: 30_000 },
  async (t) => {
    const stub = await useStub(t);
    const b = spawnBridge(
      t,
      [`--url=${stub.url}`, `--api-key=${API_KEY}`, `--shippo-account=${ACCOUNT_ID}`],
      freshHome(),
    );
    await b.client.connect(b.transport, RPC_TIMEOUT);
    await b.client.listTools(undefined, RPC_TIMEOUT);

    assert.deepEqual(await postedMethods(stub, 3), [
      'initialize',
      'notifications/initialized',
      'tools/list',
    ]);
    for (const r of stub.requests) {
      const label = `${r.httpMethod} ${r.rpcMethod ?? ''}`;
      assert.equal(r.headers.authorization, `Bearer ${API_KEY}`, label);
      assert.equal(r.headers['user-agent'], EXPECTED_UA, label);
      assert.equal(r.headers['shippo-account-id'], ACCOUNT_ID, label);
    }
    await b.client.close();
  },
);

test('an upstream 401 reaches the client as an error instead of a hang', { timeout: 30_000 }, async (t) => {
  const stub = await useStub(t, { rejectAllWith: 401 });
  const b = spawnBridge(t, [`--url=${stub.url}`, `--api-key=${API_KEY}`], freshHome());

  await assert.rejects(b.client.connect(b.transport, RPC_TIMEOUT), (e: unknown) => {
    // A hang would end in the client's own request timeout (a different code).
    assert.ok(e instanceof McpError, `expected an McpError, got ${String(e)}`);
    assert.equal(e.code, JSONRPC_INTERNAL_ERROR);
    assert.ok(e.message.includes(KEY_DOOR_401_MESSAGE), e.message);
    return true;
  });
  assert.equal(stub.requests[0]?.rpcMethod, 'initialize');
});

test(
  'an upstream 5xx on a tool call reaches the client with its HTTP status',
  { timeout: 30_000 },
  async (t) => {
    const stub = await useStub(t, { failToolCallsWith: 503 });
    const b = spawnBridge(t, [`--url=${stub.url}`, `--api-key=${API_KEY}`], freshHome());
    await b.client.connect(b.transport, RPC_TIMEOUT);

    await assert.rejects(
      b.client.callTool({ name: 'shippo_list_tools', arguments: {} }, undefined, RPC_TIMEOUT),
      (e: unknown) => {
        assert.ok(e instanceof McpError, `expected an McpError, got ${String(e)}`);
        assert.equal(e.code, JSONRPC_INTERNAL_ERROR);
        assert.deepEqual(e.data, { httpStatus: 503 });
        return true;
      },
    );
    // The session survives a failed call.
    const { tools } = await b.client.listTools(undefined, RPC_TIMEOUT);
    assert.equal(tools.length, META_TOOLS.length);
    await b.client.close();
  },
);

test('exits with code 0 once the client closes stdin', { timeout: 30_000 }, async (t) => {
  const stub = await useStub(t);
  const b = spawnBridge(t, [`--url=${stub.url}`, `--api-key=${API_KEY}`], freshHome());
  await b.client.connect(b.transport, RPC_TIMEOUT);
  await b.client.listTools(undefined, RPC_TIMEOUT);

  await b.client.close();
  assert.deepEqual(await within(b.exited, 10_000), { code: 0, signal: null }, b.stderr());
  assert.deepEqual(b.transport.strayStdout, []);
});

test(
  'default OAuth mode sends the stored access token without opening a browser',
  { timeout: 30_000 },
  async (t) => {
    const stub = await useStub(t);
    const home = freshHome();
    // A token already in the store, where a past sign-in would have left it:
    // ~/.shippo-mcp, one subdirectory per host.
    new FileStore(join(home, '.shippo-mcp'), new URL(stub.url).host).write('tokens', {
      access_token: STORED_ACCESS_TOKEN,
      token_type: 'Bearer',
    });

    // The headless guard refuses OAuth when it thinks no browser exists (CI,
    // or Linux without a display). A browser is never needed here: the store
    // holds a token and the stub never answers 401, so present a display.
    const b = spawnBridge(t, [`--url=${stub.url}`], home, { DISPLAY: ':0' });
    await b.client.connect(b.transport, RPC_TIMEOUT);
    const { tools } = await b.client.listTools(undefined, RPC_TIMEOUT);
    assert.equal(tools.length, META_TOOLS.length);

    assert.deepEqual(await postedMethods(stub, 3), [
      'initialize',
      'notifications/initialized',
      'tools/list',
    ]);
    for (const r of stub.requests) {
      const label = `${r.httpMethod} ${r.rpcMethod ?? ''}`;
      assert.equal(r.headers.authorization, `Bearer ${STORED_ACCESS_TOKEN}`, label);
      assert.equal(r.headers['user-agent'], EXPECTED_UA, label);
      assert.equal(r.headers['shippo-account-id'], undefined, label);
    }
    assert.doesNotMatch(b.stderr(), /opening your browser/);

    await b.client.close();
    assert.deepEqual(await within(b.exited, 10_000), { code: 0, signal: null }, b.stderr());
    assert.deepEqual(b.transport.strayStdout, []);
  },
);
