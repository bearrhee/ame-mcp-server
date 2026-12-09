import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  createAmeMcpServer,
  normalizeBaseUrl,
  validateAndNormalizeBaseUrl,
  PACKAGE_VERSION,
  RESOURCES,
  TOOLS,
} from '../src/server.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const BIN_PATH = resolve(__dirname, '../bin/ame-mcp-server.mjs');

function startMockAmeServer() {
  const requests = [];
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) {
      chunks.push(chunk);
    }
    const rawBody = Buffer.concat(chunks).toString('utf8');
    let jsonBody = null;
    if (rawBody) {
      try {
        jsonBody = JSON.parse(rawBody);
      } catch {
        jsonBody = rawBody;
      }
    }

    const url = new URL(req.url, 'http://127.0.0.1');
    requests.push({
      method: req.method,
      path: url.pathname,
      search: url.search,
      headers: { ...req.headers },
      body: jsonBody,
      rawBody,
    });

    const send = (status, payload) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(payload));
    };

    if (url.pathname === '/v1/presets' && req.method === 'GET') {
      return send(200, {
        ok: true,
        presets: [
          {
            id: 'nano_on_device',
            label: 'Tier 0 Nano On-Device',
            targetLlmSize: '0.8B-1.5B',
            modelTier: 'nano',
            cognitiveProfile: 'nano_edge',
            plainTextMode: true,
            allowZeroOverheadBypass: true,
            recommendedModels: ['llama-3.2-1b-instruct', 'qwen2.5-1.5b-instruct'],
            notes: 'On-device micro-SLM preset.',
          },
          {
            id: 'edge_standalone',
            label: 'Tier 1-2 Edge Standalone',
            targetLlmSize: '1.7B-4B',
            modelTier: 'edge',
            cognitiveProfile: 'edge_compact',
            plainTextMode: true,
            allowZeroOverheadBypass: true,
            recommendedModels: ['gemma-4-e4b', 'qwen3-4b'],
            notes: 'Standalone edge SLM preset.',
          },
          {
            id: 'hybrid_edge_moe',
            label: '2-Tier Hybrid Edge + MoE',
            targetLlmSize: '3B-4B -> Active-3B MoE',
            modelTier: 'edge',
            cognitiveProfile: 'standard',
            plainTextMode: false,
            allowZeroOverheadBypass: true,
            recommendedModels: ['gemma-3-4b', 'ministral-3b', 'qwen4-35b-a3b'],
            hybridRouting: {
              tier1Example: 'gemma-3-4b',
              tier2EscalationTier: 'mid',
              tier2Example: 'qwen4-35b-a3b',
              expectedEscalationPct: 16.88,
            },
            notes: '2-Tier hybrid escalation preset.',
          },
          {
            id: 'mid_moe_standalone',
            label: 'Tier 3-4 Mid / Active-3B MoE',
            targetLlmSize: '8B-35B-A3B',
            modelTier: 'mid',
            cognitiveProfile: 'deep_companion',
            plainTextMode: false,
            allowZeroOverheadBypass: false,
            recommendedModels: ['solar-mini-4.5', 'qwen4-35b-a3b'],
            notes: 'Sub-cent mid-tier MoE preset.',
          },
          {
            id: 'frontier_full',
            label: 'Frontier Full',
            targetLlmSize: 'Frontier',
            modelTier: 'frontier',
            cognitiveProfile: 'enterprise_agent',
            plainTextMode: false,
            allowZeroOverheadBypass: false,
            recommendedModels: ['claude-sonnet-5.5', 'deepseek-v4.1-flash'],
            notes: 'Full frontier cognitive profile.',
          },
        ],
        d4Redacted: true,
      });
    }

    if (url.pathname === '/v1/minds' && req.method === 'POST') {
      return send(201, {
        mindId: 'mind_mock_1',
        domain: jsonBody.domain,
        personaName: jsonBody.persona.name,
        turnCount: 0,
        revocationEpoch: 1,
      });
    }

    if (url.pathname === '/v1/minds' && req.method === 'GET') {
      return send(200, {
        minds: [{ mindId: 'mind_mock_1', domain: 'personal_agent', personaName: 'Ada' }],
        total: 1,
      });
    }

    if (url.pathname === '/v1/minds/mind_mock_1' && req.method === 'DELETE') {
      return send(200, { deleted: true, mindId: 'mind_mock_1', residualCount: 0 });
    }

    if (url.pathname === '/v1/minds/mind_mock_1/prepare' && req.method === 'POST') {
      return send(200, {
        turnTicketId: 'ticket_1',
        mindId: 'mind_mock_1',
        systemPrompt: 'Static prefix',
        messages: [{ role: 'user', content: jsonBody.userInput }],
        actionRiskGate: { decision: 'allow', confidence: 0.95 },
      });
    }

    if (url.pathname === '/v1/minds/mind_mock_1/settle' && req.method === 'POST') {
      return send(200, {
        mindId: 'mind_mock_1',
        turnIndex: 1,
        reply: jsonBody.rawReply,
        telemetry: { d4Redacted: true, activeMemoryCount: 1 },
      });
    }

    if (url.pathname === '/v1/minds/mind_mock_1/memories/search' && req.method === 'POST') {
      return send(200, {
        mindId: 'mind_mock_1',
        query: jsonBody.query,
        results: [{ memoryId: 'mem_1', summary: 'User likes tea', score: 0.91 }],
      });
    }

    if (url.pathname === '/v1/minds/mind_mock_1/memories' && req.method === 'GET') {
      return send(200, {
        mindId: 'mind_mock_1',
        memories: [{ memoryId: 'mem_1', summary: 'User likes tea' }],
        total: 1,
      });
    }

    if (url.pathname === '/v1/minds/mind_mock_1/memories' && req.method === 'POST') {
      return send(201, {
        mindId: 'mind_mock_1',
        memoryId: 'mem_2',
        summary: jsonBody.summary || jsonBody.content,
      });
    }

    if (url.pathname === '/v1/minds/mind_mock_1/idle-tick' && req.method === 'POST') {
      return send(200, {
        mindId: 'mind_mock_1',
        elapsedHours: jsonBody.elapsedHours,
        homeostasisBefore: 0.72,
        homeostasisAfter: 0.68,
      });
    }

    if (
      url.pathname === '/v1/minds/mind_mock_1/connectors/github/revoke' &&
      req.method === 'POST'
    ) {
      return send(200, {
        mindId: 'mind_mock_1',
        connectorId: 'github',
        status: 'revoked',
        revocationEpoch: 2,
        invalidatedMemoriesCount: 1,
      });
    }

    if (url.pathname === '/v1/minds/mind_mock_1/egress-check' && req.method === 'POST') {
      return send(200, {
        mindId: 'mind_mock_1',
        targetChannel: jsonBody.targetChannel,
        verdict: 'pass',
        matchedRules: [],
        revocationEpoch: 2,
      });
    }

    if (url.pathname === '/v1/minds/missing/prepare' && req.method === 'POST') {
      return send(404, {
        error: 'MIND_NOT_FOUND',
        code: 'MIND_NOT_FOUND',
        message: 'Mind missing was not found',
      });
    }

    return send(404, { error: 'NOT_FOUND', message: `Unhandled ${req.method} ${url.pathname}` });
  });

  return new Promise((resolvePromise) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolvePromise({
        baseUrl: `http://127.0.0.1:${addr.port}`,
        requests,
        close: () => new Promise((done) => server.close(done)),
      });
    });
  });
}

function parseToolPayload(rpcResponse) {
  assert.ok(rpcResponse.result, `Expected result, got: ${JSON.stringify(rpcResponse)}`);
  assert.equal(rpcResponse.result.content[0].type, 'text');
  return JSON.parse(rpcResponse.result.content[0].text);
}

test('validateAndNormalizeBaseUrl strips trailing slashes and /v1 cleanly and allows explicit loopback', () => {
  assert.equal(validateAndNormalizeBaseUrl('https://artificialmind.me/ame-api/v1/'), 'https://artificialmind.me/ame-api');
  assert.equal(validateAndNormalizeBaseUrl('https://artificialmind.me/ame-api/v1'), 'https://artificialmind.me/ame-api');
  assert.equal(validateAndNormalizeBaseUrl('https://artificialmind.me/ame-demo///'), 'https://artificialmind.me/ame-demo');
  assert.equal(validateAndNormalizeBaseUrl('http://127.0.0.1:8090/V1/'), 'http://127.0.0.1:8090');
  assert.equal(validateAndNormalizeBaseUrl('http://localhost:8090/v1/'), 'http://localhost:8090');
  assert.equal(validateAndNormalizeBaseUrl('http://[::1]:8090/v1/'), 'http://[::1]:8090');
  assert.equal(normalizeBaseUrl, validateAndNormalizeBaseUrl);
});

test('JSON-RPC lifecycle: initialize version negotiation, notifications/initialized, ping, parse error', async () => {
  const mcp = createAmeMcpServer({ sandbox: true, env: {} });

  const initNew = await mcp.handleMessage({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2025-03-26', clientInfo: { name: 'test', version: '1.0' } },
  });
  assert.equal(initNew.result.protocolVersion, '2025-03-26');
  assert.equal(initNew.result.serverInfo.name, 'ame-mcp-server');
  assert.equal(initNew.result.serverInfo.version, PACKAGE_VERSION);

  const initOld = await mcp.handleMessage({
    jsonrpc: '2.0',
    id: 2,
    method: 'initialize',
    params: { protocolVersion: '2024-11-05' },
  });
  assert.equal(initOld.result.protocolVersion, '2024-11-05');

  const initFallback = await mcp.handleMessage({
    jsonrpc: '2.0',
    id: 3,
    method: 'initialize',
    params: { protocolVersion: '2099-01-01' },
  });
  assert.equal(initFallback.result.protocolVersion, '2024-11-05');

  const notif = await mcp.handleMessage({
    jsonrpc: '2.0',
    method: 'notifications/initialized',
  });
  assert.equal(notif, null);

  const ping = await mcp.handleMessage({ jsonrpc: '2.0', id: 4, method: 'ping' });
  assert.deepEqual(ping.result, {});

  const badJson = JSON.parse(await mcp.handleLine('{bad json'));
  assert.equal(badJson.error.code, -32700);

  const unknownMethod = await mcp.handleMessage({ jsonrpc: '2.0', id: 5, method: 'foo/bar' });
  assert.equal(unknownMethod.error.code, -32601);
});

test('tools/list exposes all 11 tools and all 11 tools execute cleanly via mock HTTP server with /v1 normalization', async () => {
  const mock = await startMockAmeServer();
  try {
    const mcp = createAmeMcpServer({
      baseUrl: `${mock.baseUrl}/v1/`,
      apiKey: 'ame_test_placeholder_key',
      defaultDomain: 'personal_agent',
      env: {},
    });

    const listRes = await mcp.handleMessage({ jsonrpc: '2.0', id: 10, method: 'tools/list' });
    assert.equal(listRes.result.tools.length, 11);
    assert.deepEqual(
      listRes.result.tools.map((t) => t.name),
      TOOLS.map((t) => t.name)
    );

    // 1. ame_create_mind
    const createRes = await mcp.handleMessage({
      jsonrpc: '2.0',
      id: 11,
      method: 'tools/call',
      params: {
        name: 'ame_create_mind',
        arguments: {
          persona: { name: 'Ada', role: 'Personal Assistant', language: 'en' },
        },
      },
    });
    const created = parseToolPayload(createRes);
    assert.equal(created.mindId, 'mind_mock_1');
    assert.equal(created.domain, 'personal_agent');

    // 2. ame_list_minds (GET must omit Content-Type)
    const listMindsRes = await mcp.handleMessage({
      jsonrpc: '2.0',
      id: 12,
      method: 'tools/call',
      params: {
        name: 'ame_list_minds',
        arguments: { limit: 10, offset: 5 },
      },
    });
    assert.equal(parseToolPayload(listMindsRes).total, 1);

    // 3. ame_prepare_turn
    const prepRes = await mcp.handleMessage({
      jsonrpc: '2.0',
      id: 13,
      method: 'tools/call',
      params: {
        name: 'ame_prepare_turn',
        arguments: {
          mindId: 'mind_mock_1',
          userInput: 'Remember I prefer green tea.',
          surfacingMode: 'DIRECT_RECALL',
          promptCacheKey: 'cache-1',
          actionCandidate: {
            toolName: 'calendar.create',
            riskLevel: 'low',
            reversibility: 'reversible',
          },
          connectorContext: {
            connectorId: 'github',
            scopeLevel: 'read',
          },
          metadata: { source: 'unit-test' },
        },
      },
    });
    assert.equal(parseToolPayload(prepRes).turnTicketId, 'ticket_1');

    // 4. ame_settle_turn
    const settleRes = await mcp.handleMessage({
      jsonrpc: '2.0',
      id: 14,
      method: 'tools/call',
      params: {
        name: 'ame_settle_turn',
        arguments: {
          mindId: 'mind_mock_1',
          turnTicketId: 'ticket_1',
          rawReply: 'Got it, noted that you prefer green tea.',
          providerUsed: 'openai',
          modelUsed: 'gpt-4o-mini',
          usage: { promptTokens: 120, completionTokens: 20, cachedTokens: 80 },
          actionOutcome: { toolName: 'calendar.create', status: 'executed' },
        },
      },
    });
    assert.equal(parseToolPayload(settleRes).turnIndex, 1);

    // 5. ame_manage_memories (ingest)
    const ingestRes = await mcp.handleMessage({
      jsonrpc: '2.0',
      id: 15,
      method: 'tools/call',
      params: {
        name: 'ame_manage_memories',
        arguments: {
          mindId: 'mind_mock_1',
          action: 'ingest',
          content: 'GitHub repo alpha uses MIT license.',
          connectorId: 'github',
          category: 'repo',
          epistemicTier: 'SEMANTIC',
          salience: 0.85,
        },
      },
    });
    assert.equal(parseToolPayload(ingestRes).memoryId, 'mem_2');

    // 6. ame_manage_memories (list - GET must omit Content-Type)
    const listMemRes = await mcp.handleMessage({
      jsonrpc: '2.0',
      id: 16,
      method: 'tools/call',
      params: {
        name: 'ame_manage_memories',
        arguments: {
          mindId: 'mind_mock_1',
          action: 'list',
          limit: 5,
          connectorId: 'github',
        },
      },
    });
    assert.equal(parseToolPayload(listMemRes).total, 1);

    // 7. ame_search_memories
    const searchRes = await mcp.handleMessage({
      jsonrpc: '2.0',
      id: 17,
      method: 'tools/call',
      params: {
        name: 'ame_search_memories',
        arguments: {
          mindId: 'mind_mock_1',
          query: 'tea',
          topK: 3,
          includeRevoked: false,
        },
      },
    });
    assert.equal(parseToolPayload(searchRes).results[0].memoryId, 'mem_1');

    // 8. ame_idle_tick
    const idleRes = await mcp.handleMessage({
      jsonrpc: '2.0',
      id: 18,
      method: 'tools/call',
      params: {
        name: 'ame_idle_tick',
        arguments: {
          mindId: 'mind_mock_1',
          elapsedHours: 12,
          reason: 'overnight',
          proactiveTriggerInput: {
            triggerKind: 'heartbeat',
            urgencyScore: 0.3,
            userFocusState: 'idle',
          },
        },
      },
    });
    assert.equal(parseToolPayload(idleRes).elapsedHours, 12);

    // 9. ame_revoke_connector
    const revokeRes = await mcp.handleMessage({
      jsonrpc: '2.0',
      id: 19,
      method: 'tools/call',
      params: {
        name: 'ame_revoke_connector',
        arguments: {
          mindId: 'mind_mock_1',
          connectorId: 'github',
          reason: 'user_disconnected',
          cascadeMemories: true,
        },
      },
    });
    assert.equal(parseToolPayload(revokeRes).revocationEpoch, 2);

    // 10. ame_check_egress
    const egressRes = await mcp.handleMessage({
      jsonrpc: '2.0',
      id: 20,
      method: 'tools/call',
      params: {
        name: 'ame_check_egress',
        arguments: {
          mindId: 'mind_mock_1',
          targetChannel: 'slack',
          payloadText: 'Everything is ready.',
          expectedEpoch: 2,
        },
      },
    });
    assert.equal(parseToolPayload(egressRes).verdict, 'pass');

    // 11. ame_list_presets (GET must omit Content-Type)
    const presetsRes = await mcp.handleMessage({
      jsonrpc: '2.0',
      id: 22,
      method: 'tools/call',
      params: {
        name: 'ame_list_presets',
        arguments: {},
      },
    });
    const presetsPayload = parseToolPayload(presetsRes);
    assert.equal(presetsPayload.ok, true);
    assert.equal(presetsPayload.d4Redacted, true);
    assert.deepEqual(
      presetsPayload.presets.map((p) => p.id),
      [
        'nano_on_device',
        'edge_standalone',
        'hybrid_edge_moe',
        'mid_moe_standalone',
        'frontier_full',
      ]
    );

    // 12. ame_delete_mind (DELETE must omit Content-Type)
    const delRes = await mcp.handleMessage({
      jsonrpc: '2.0',
      id: 21,
      method: 'tools/call',
      params: {
        name: 'ame_delete_mind',
        arguments: { mindId: 'mind_mock_1' },
      },
    });
    assert.equal(parseToolPayload(delRes).deleted, true);

    // Verify request paths never had /v1/v1, auth header was sent, and GET/DELETE omitted Content-Type
    assert.equal(mock.requests.length, 12);
    for (const r of mock.requests) {
      assert.ok(r.path.startsWith('/v1/'), `Unexpected path ${r.path}`);
      assert.ok(!r.path.startsWith('/v1/v1/'), `Double /v1 detected in ${r.path}`);
      assert.equal(r.headers['x-ame-api-key'], 'ame_test_placeholder_key');
      if (r.method === 'GET' || r.method === 'DELETE') {
        assert.equal(
          r.headers['content-type'],
          undefined,
          `${r.method} ${r.path} must not send Content-Type`
        );
      } else {
        assert.equal(r.headers['content-type'], 'application/json');
      }
    }
    const listReq = mock.requests.find((r) => r.method === 'GET' && r.path === '/v1/minds');
    assert.equal(listReq.search, '?limit=10&offset=5');
  } finally {
    await mock.close();
  }
});

test('sandbox mode sends stable X-AME-Visitor-Token (32-128 chars) and never leaks token in resources', async () => {
  const mock = await startMockAmeServer();
  try {
    const mcp = createAmeMcpServer({
      baseUrl: mock.baseUrl,
      sandbox: true,
      env: {},
    });

    await mcp.handleMessage({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'ame_list_minds', arguments: {} },
    });
    await mcp.handleMessage({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'ame_list_minds', arguments: {} },
    });

    assert.equal(mock.requests.length, 2);
    const token1 = mock.requests[0].headers['x-ame-visitor-token'];
    const token2 = mock.requests[1].headers['x-ame-visitor-token'];
    assert.ok(typeof token1 === 'string' && token1.length >= 32 && token1.length <= 128);
    assert.equal(token1, token2);
    assert.equal(mock.requests[0].headers['x-ame-api-key'], undefined);

    const statusRes = await mcp.handleMessage({
      jsonrpc: '2.0',
      id: 3,
      method: 'resources/read',
      params: { uri: 'ame://config/status' },
    });
    const statusText = statusRes.result.contents[0].text;
    assert.ok(!statusText.includes(token1), 'config/status must never expose visitorToken');
  } finally {
    await mock.close();
  }
});

test('live mode without AME_API_KEY returns structured isError and HTTP errors surface as isError', async () => {
  const mock = await startMockAmeServer();
  try {
    const missingKeyServer = createAmeMcpServer({
      baseUrl: mock.baseUrl,
      env: {},
    });
    const authErr = await missingKeyServer.handleMessage({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'ame_list_minds', arguments: {} },
    });
    assert.equal(authErr.result.isError, true);
    assert.match(authErr.result.content[0].text, /AME_API_KEY/);
    assert.match(authErr.result.content[0].text, /--sandbox/);
    assert.equal(mock.requests.length, 0);

    const authedServer = createAmeMcpServer({
      baseUrl: mock.baseUrl,
      apiKey: 'ame_test_key',
      env: {},
    });
    const httpErr = await authedServer.handleMessage({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: {
        name: 'ame_prepare_turn',
        arguments: { mindId: 'missing', userInput: 'hello' },
      },
    });
    assert.equal(httpErr.result.isError, true);
    const parsedErr = parseToolPayload(httpErr);
    assert.equal(parsedErr.error, 'AME_HTTP_ERROR');
    assert.equal(parsedErr.status, 404);
    assert.equal(parsedErr.code, 'MIND_NOT_FOUND');
  } finally {
    await mock.close();
  }
});

test('resources/list and resources/read work cleanly without exposing secrets', async () => {
  const secretKey = 'ame_secret_must_never_appear_in_resources';
  const mcp = createAmeMcpServer({
    apiKey: secretKey,
    defaultDomain: 'companion_chat',
    env: {},
  });

  const listRes = await mcp.handleMessage({ jsonrpc: '2.0', id: 1, method: 'resources/list' });
  assert.equal(listRes.result.resources.length, RESOURCES.length);

  const quickstart = await mcp.handleMessage({
    jsonrpc: '2.0',
    id: 2,
    method: 'resources/read',
    params: { uri: 'ame://docs/quickstart' },
  });
  assert.equal(quickstart.result.contents[0].mimeType, 'text/markdown');
  assert.match(quickstart.result.contents[0].text, /Mode B Zero-Key/);
  assert.match(quickstart.result.contents[0].text, /OpenAPI 1\.3\.0/);
  assert.match(quickstart.result.contents[0].text, /Kernel v4\.8\.0/);
  assert.match(quickstart.result.contents[0].text, /ame_list_presets/);

  const status = await mcp.handleMessage({
    jsonrpc: '2.0',
    id: 3,
    method: 'resources/read',
    params: { uri: 'ame://config/status' },
  });
  assert.equal(status.result.contents[0].mimeType, 'application/json');
  assert.ok(!status.result.contents[0].text.includes(secretKey));
  const parsedStatus = JSON.parse(status.result.contents[0].text);
  assert.equal(parsedStatus.mode, 'live');
  assert.equal(parsedStatus.baseUrl, 'https://artificialmind.me/ame-api');
  assert.equal(parsedStatus.defaultDomain, 'companion_chat');
  assert.equal(parsedStatus.keyConfigured, true);

  const missing = await mcp.handleMessage({
    jsonrpc: '2.0',
    id: 4,
    method: 'resources/read',
    params: { uri: 'ame://unknown/resource' },
  });
  assert.equal(missing.error.code, -32002);
});

test('CLI flags (--version, --help) and stdio framing keep stdout clean even with AME_MCP_DEBUG=1', async () => {
  const runOneShot = (args) =>
    new Promise((resolvePromise, rejectPromise) => {
      const child = spawn(process.execPath, [BIN_PATH, ...args], {
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (chunk) => {
        stdout += chunk.toString('utf8');
      });
      child.stderr.on('data', (chunk) => {
        stderr += chunk.toString('utf8');
      });
      child.on('error', rejectPromise);
      child.on('close', (code) => resolvePromise({ code, stdout, stderr }));
    });

  const ver = await runOneShot(['--version']);
  assert.equal(ver.code, 0);
  assert.equal(ver.stdout.trim(), PACKAGE_VERSION);

  const help = await runOneShot(['-h']);
  assert.equal(help.code, 0);
  assert.match(help.stdout, /--sandbox/);

  const mock = await startMockAmeServer();
  try {
    const child = spawn(
      process.execPath,
      [BIN_PATH, '--sandbox', '--base-url', mock.baseUrl],
      {
        env: { ...process.env, AME_MCP_DEBUG: '1' },
        stdio: ['pipe', 'pipe', 'pipe'],
      }
    );

    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
    });

    child.stdin.write(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2025-03-26' },
      }) + '\n'
    );
    child.stdin.write(
      JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n'
    );
    child.stdin.write(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'ame_list_minds', arguments: {} },
      }) + '\n'
    );
    child.stdin.end();

    const code = await new Promise((resolvePromise) => {
      child.on('close', resolvePromise);
    });
    assert.equal(code, 0);

    const lines = stdout
      .trim()
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => JSON.parse(line));
    assert.equal(lines.length, 2);
    assert.equal(lines[0].id, 1);
    assert.equal(lines[0].result.protocolVersion, '2025-03-26');
    assert.equal(lines[1].id, 2);
    assert.equal(JSON.parse(lines[1].result.content[0].text).total, 1);
    assert.match(stderr, /\[ame-mcp-server\]/, 'Debug logs must go to stderr only');
  } finally {
    await mock.close();
  }
});

test('validateAndNormalizeBaseUrl blocks SSRF, private/reserved IPs, non-loopback http, credentials, and bad schemes', () => {
  const blockedUrls = [
    '',
    'not-a-url',
    'file:///etc/passwd',
    'ftp://artificialmind.me/ame-api',
    'javascript:alert(1)',
    'http://artificialmind.me/ame-api',
    'https://user:pass@artificialmind.me/ame-api',
    'https://token@artificialmind.me/ame-api',
    'http://169.254.169.254/latest/meta-data',
    'https://169.254.169.254/latest/meta-data',
    'https://metadata.google.internal/computeMetadata/v1',
    'https://[fe80::1]/',
    'https://10.0.0.1/',
    'https://172.16.0.1/',
    'https://172.31.255.254/',
    'https://192.168.1.1/',
    'https://100.64.0.1/',
    'https://100.127.255.254/',
    'https://[fc00::1]/',
    'https://[fd12:3456::1]/',
    'https://0.0.0.0/',
    'https://0.10.0.1/',
    'http://127.0.0.2:8080/',
    'https://[::ffff:127.0.0.1]/',
    'https://[::ffff:169.254.169.254]/',
    'https://[::ffff:10.0.0.1]/',
    'https://[::10.0.0.1]/',
    'https://[::127.0.0.1]/',
  ];

  for (const badUrl of blockedUrls) {
    assert.throws(
      () => validateAndNormalizeBaseUrl(badUrl),
      `Expected validateAndNormalizeBaseUrl to reject: ${badUrl}`
    );
    if (badUrl) {
      assert.throws(
        () => createAmeMcpServer({ baseUrl: badUrl, env: {} }),
        `Expected createAmeMcpServer to reject: ${badUrl}`
      );
    }
  }

  // isSandbox must be derived from parsed pathname (/ame-demo segment/prefix), not substring
  assert.equal(
    createAmeMcpServer({ baseUrl: 'https://artificialmind.me/ame-demo/v1/', env: {} }).config.mode,
    'sandbox'
  );
  assert.equal(
    createAmeMcpServer({ baseUrl: 'http://127.0.0.1:8090/ame-demo', env: {} }).config.mode,
    'sandbox'
  );
  assert.equal(
    createAmeMcpServer({ baseUrl: 'https://artificialmind.me/ame-demo-fake', env: {} }).config.mode,
    'live'
  );
  assert.equal(
    createAmeMcpServer({ baseUrl: 'https://artificialmind.me/other/ame-demo', env: {} }).config.mode,
    'live'
  );
});

test('fetch enforces redirect: error so 3xx redirects cannot leak X-AME-API-Key or pivot hosts', async () => {
  const targetRequests = [];
  const targetServer = http.createServer((req, res) => {
    targetRequests.push({ url: req.url, headers: { ...req.headers } });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ minds: [], total: 0 }));
  });
  await new Promise((resolvePromise) => targetServer.listen(0, '127.0.0.1', resolvePromise));
  const targetAddr = targetServer.address();
  const targetUrl = `http://127.0.0.1:${targetAddr.port}/v1/minds`;

  const redirectServer = http.createServer((req, res) => {
    res.writeHead(302, { Location: targetUrl });
    res.end();
  });
  await new Promise((resolvePromise) => redirectServer.listen(0, '127.0.0.1', resolvePromise));
  const redirectAddr = redirectServer.address();
  const redirectBaseUrl = `http://127.0.0.1:${redirectAddr.port}`;

  try {
    let observedRedirectMode = null;
    const mcp = createAmeMcpServer({
      baseUrl: redirectBaseUrl,
      apiKey: 'ame_secret_must_not_redirect',
      env: {},
      fetchImpl: (url, init) => {
        observedRedirectMode = init.redirect;
        return globalThis.fetch(url, init);
      },
    });

    const res = await mcp.handleMessage({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'ame_list_minds', arguments: {} },
    });

    assert.equal(observedRedirectMode, 'error');
    assert.equal(res.result.isError, true);
    const errPayload = parseToolPayload(res);
    assert.equal(errPayload.error, 'AME_NETWORK_ERROR');
    assert.equal(targetRequests.length, 0, 'Redirect target must never be contacted');
  } finally {
    await new Promise((done) => redirectServer.close(done));
    await new Promise((done) => targetServer.close(done));
  }
});

test('requireSafePathId rejects dot-dot, slashes, and invalid characters for mindId and connectorId across tool handlers', async () => {
  const mock = await startMockAmeServer();
  try {
    const mcp = createAmeMcpServer({
      baseUrl: mock.baseUrl,
      apiKey: 'ame_test_key',
      env: {},
    });

    const badIds = ['..', '.', 'foo..bar', '../minds', 'a/b', 'a\\b', '%2e%2e', 'a'.repeat(129)];

    const assertInvalid = async (toolName, args) => {
      const res = await mcp.handleMessage({
        jsonrpc: '2.0',
        id: 100,
        method: 'tools/call',
        params: { name: toolName, arguments: args },
      });
      assert.equal(res.result.isError, true, `${toolName} should reject ${JSON.stringify(args)}`);
      const payload = parseToolPayload(res);
      assert.equal(payload.error, 'INVALID_ARGUMENTS');
    };

    for (const badId of badIds) {
      await assertInvalid('ame_delete_mind', { mindId: badId });
      await assertInvalid('ame_prepare_turn', { mindId: badId, userInput: 'hi' });
      await assertInvalid('ame_settle_turn', { mindId: badId, turnTicketId: 't1', rawReply: 'ok' });
      await assertInvalid('ame_search_memories', { mindId: badId, query: 'tea' });
      await assertInvalid('ame_manage_memories', { mindId: badId, action: 'list' });
      await assertInvalid('ame_idle_tick', { mindId: badId, elapsedHours: 1 });
      await assertInvalid('ame_revoke_connector', { mindId: badId, connectorId: 'github' });
      await assertInvalid('ame_check_egress', {
        mindId: badId,
        targetChannel: 'slack',
        payloadText: 'hello',
      });
    }

    for (const badConnector of ['..', '.', 'foo..bar', 'a/b', 'a\\b']) {
      await assertInvalid('ame_revoke_connector', {
        mindId: 'mind_mock_1',
        connectorId: badConnector,
      });
      await assertInvalid('ame_search_memories', {
        mindId: 'mind_mock_1',
        query: 'tea',
        connectorId: badConnector,
      });
      await assertInvalid('ame_manage_memories', {
        mindId: 'mind_mock_1',
        action: 'list',
        connectorId: badConnector,
      });
      await assertInvalid('ame_prepare_turn', {
        mindId: 'mind_mock_1',
        userInput: 'hi',
        connectorContext: { connectorId: badConnector, scopeLevel: 'read' },
      });
      await assertInvalid('ame_prepare_turn', {
        mindId: 'mind_mock_1',
        userInput: 'hi',
        actionCandidate: {
          toolName: 'test',
          riskLevel: 'low',
          reversibility: 'reversible',
          connectorId: badConnector,
        },
      });
      await assertInvalid('ame_settle_turn', {
        mindId: 'mind_mock_1',
        turnTicketId: 't1',
        rawReply: 'ok',
        connectorContext: { connectorId: badConnector, scopeLevel: 'read' },
      });
    }

    assert.equal(mock.requests.length, 0, 'Invalid path IDs must be rejected before fetch');
  } finally {
    await mock.close();
  }
});
