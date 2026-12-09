import crypto from 'node:crypto';
import readline from 'node:readline';

export const PACKAGE_NAME = 'ame-mcp-server';
export const PACKAGE_VERSION = '0.2.1';
export const DEFAULT_LIVE_BASE_URL = 'https://artificialmind.me/ame-api';
export const DEFAULT_SANDBOX_BASE_URL = 'https://artificialmind.me/ame-demo';
export const DEFAULT_DOMAIN = 'personal_agent';
export const SUPPORTED_PROTOCOL_VERSIONS = new Set(['2025-03-26', '2024-11-05']);
export const FALLBACK_PROTOCOL_VERSION = '2024-11-05';

const VALID_DOMAINS = [
  'personal_agent',
  'companion_chat',
  'game_npc',
  'counseling_coach',
  'custom',
];

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
const SAFE_PATH_ID_RE = /^[A-Za-z0-9._:-]{1,128}$/;

function parseIpv4Octets(host) {
  const parts = host.split('.');
  if (parts.length !== 4) return null;
  const octets = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) return null;
    octets.push(n);
  }
  return octets;
}

function isBlockedIpv4Octets([a, b]) {
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8 (RFC1918)
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (CGNAT)
  if (a === 127) return true; // 127.0.0.0/8 (loopback)
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 (link-local / metadata)
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 (RFC1918)
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 (RFC1918)
  if (a >= 224) return true; // multicast / reserved
  return false;
}

function parseIpv6Words(bracketedHost) {
  let addr = bracketedHost.slice(1, -1).toLowerCase();
  if (!addr || addr.includes('%')) return null;

  const lastColon = addr.lastIndexOf(':');
  if (lastColon !== -1 && addr.slice(lastColon + 1).includes('.')) {
    const octets = parseIpv4Octets(addr.slice(lastColon + 1));
    if (!octets) return null;
    const hi = ((octets[0] << 8) | octets[1]).toString(16);
    const lo = ((octets[2] << 8) | octets[3]).toString(16);
    addr = `${addr.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const doubleColonParts = addr.split('::');
  if (doubleColonParts.length > 2) return null;

  const parseGroups = (part) => {
    if (!part) return [];
    const groups = part.split(':');
    const out = [];
    for (const g of groups) {
      if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
      out.push(Number.parseInt(g, 16));
    }
    return out;
  };

  if (doubleColonParts.length === 1) {
    const groups = parseGroups(doubleColonParts[0]);
    return groups && groups.length === 8 ? groups : null;
  }

  const left = parseGroups(doubleColonParts[0]);
  const right = parseGroups(doubleColonParts[1]);
  if (!left || !right) return null;
  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;
  return [...left, ...Array(missing).fill(0), ...right];
}

function isBlockedIpv6(bracketedHost) {
  const words = parseIpv6Words(bracketedHost);
  if (!words) return true;

  if (words.every((w) => w === 0)) return true; // :: unspecified

  const isLoopback = words.slice(0, 7).every((w) => w === 0) && words[7] === 1;
  if (isLoopback) return false;

  if ((words[0] & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if ((words[0] & 0xfe00) === 0xfc00) return true; // fc00::/7 ULA
  if ((words[0] & 0xff00) === 0xff00) return true; // ff00::/8 multicast

  const isV4Mapped =
    words[0] === 0 &&
    words[1] === 0 &&
    words[2] === 0 &&
    words[3] === 0 &&
    words[4] === 0 &&
    words[5] === 0xffff;
  const isV4Compatible =
    words[0] === 0 &&
    words[1] === 0 &&
    words[2] === 0 &&
    words[3] === 0 &&
    words[4] === 0 &&
    words[5] === 0;
  const isV4Translated =
    words[0] === 0 &&
    words[1] === 0 &&
    words[2] === 0 &&
    words[3] === 0 &&
    words[4] === 0xffff &&
    words[5] === 0;
  const isNat64 =
    words[0] === 0x0064 &&
    words[1] === 0xff9b &&
    words[2] === 0 &&
    words[3] === 0 &&
    words[4] === 0 &&
    words[5] === 0;

  if (isV4Mapped || isV4Compatible || isV4Translated || isNat64) {
    const octets = [
      (words[6] >> 8) & 0xff,
      words[6] & 0xff,
      (words[7] >> 8) & 0xff,
      words[7] & 0xff,
    ];
    if (isBlockedIpv4Octets(octets)) return true;
  }

  if (words[0] === 0x2002) {
    const octets = [
      (words[1] >> 8) & 0xff,
      words[1] & 0xff,
      (words[2] >> 8) & 0xff,
      words[2] & 0xff,
    ];
    if (isBlockedIpv4Octets(octets)) return true;
  }

  return false;
}

/**
 * Validate an AME base URL against SSRF/scheme/credential rules and strip trailing slashes / /v1.
 * @param {string} rawUrl
 * @returns {string}
 */
export function validateAndNormalizeBaseUrl(rawUrl) {
  const trimmed = String(rawUrl ?? '').trim();
  if (!trimmed) {
    throw new Error('AME base URL must not be empty');
  }

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`Invalid AME base URL: ${trimmed}`);
  }

  if (parsed.username || parsed.password) {
    throw new Error('AME base URL must not embed username or password');
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error(`Unsupported AME base URL scheme: ${parsed.protocol}`);
  }

  const host = parsed.hostname.toLowerCase();
  const bareHost = host.endsWith('.') ? host.slice(0, -1) : host;
  const isExplicitLoopback = LOOPBACK_HOSTS.has(host);

  if (parsed.protocol === 'http:' && !isExplicitLoopback) {
    throw new Error('http:// AME base URL is allowed only for explicit loopback hosts');
  }

  if (bareHost === 'metadata.google.internal' || bareHost.endsWith('.internal')) {
    throw new Error(`Blocked internal AME base URL host: ${host}`);
  }

  if (bareHost.startsWith('[') && bareHost.endsWith(']')) {
    if (isBlockedIpv6(bareHost)) {
      throw new Error(`Blocked IPv6 AME base URL host: ${host}`);
    }
  } else {
    const octets = parseIpv4Octets(bareHost);
    if (octets && !isExplicitLoopback && isBlockedIpv4Octets(octets)) {
      throw new Error(`Blocked private/reserved IPv4 AME base URL host: ${host}`);
    }
  }

  let pathname = parsed.pathname.replace(/\/+$/, '');
  pathname = pathname.replace(/\/v1$/i, '');
  pathname = pathname.replace(/\/+$/, '');
  return `${parsed.origin}${pathname}`;
}

export const normalizeBaseUrl = validateAndNormalizeBaseUrl;

/**
 * Generate a 40-char URL-safe hex visitor token for sandbox sessions.
 * @returns {string}
 */
export function generateVisitorToken() {
  return crypto.randomBytes(20).toString('hex');
}

export const TOOLS = [
  {
    name: 'ame_create_mind',
    description:
      'Create a persistent AME Mind with a cognitive domain profile and persona.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['persona'],
      properties: {
        domain: {
          type: 'string',
          enum: VALID_DOMAINS,
          description:
            'Built-in cognitive domain profile. Defaults to AME_DEFAULT_DOMAIN or "personal_agent".',
        },
        persona: {
          type: 'object',
          additionalProperties: false,
          required: ['name', 'role'],
          properties: {
            name: { type: 'string', minLength: 1, description: 'Mind persona display name.' },
            role: { type: 'string', minLength: 1, description: 'Role or occupation of the Mind.' },
            backstory: { type: 'string', description: 'Optional persona backstory.' },
            language: { type: 'string', description: 'Preferred language code (e.g. "en", "ko").' },
            traits: {
              type: 'object',
              description: 'Optional numeric trait weights in [0, 1].',
              additionalProperties: { type: 'number' },
            },
          },
        },
      },
    },
  },
  {
    name: 'ame_list_minds',
    description: 'List persistent Minds owned by the configured API key or sandbox visitor token.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 200,
          description: 'Maximum number of Minds to return.',
        },
        offset: {
          type: 'integer',
          minimum: 0,
          description: 'Pagination offset.',
        },
      },
    },
  },
  {
    name: 'ame_delete_mind',
    description: 'Delete a Mind and purge its stored state (D3 erasure).',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['mindId'],
      properties: {
        mindId: { type: 'string', minLength: 1, description: 'Target Mind identifier.' },
      },
    },
  },
  {
    name: 'ame_prepare_turn',
    description:
      'Prepare a Mode B Zero-Key turn: compiles static prefix, volatile cognitive state tail, provider cache hints, and ActionRiskGate verdict.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['mindId', 'userInput'],
      properties: {
        mindId: { type: 'string', minLength: 1, description: 'Target Mind identifier.' },
        userInput: { type: 'string', description: 'Incoming user message for this turn.' },
        surfacingMode: {
          type: 'string',
          enum: ['IMPLICIT_COLOR', 'CASUAL_ALLUSION', 'DIRECT_RECALL'],
          description: 'Optional memory surfacing style.',
        },
        promptCacheKey: {
          type: 'string',
          description: 'Optional sticky prefix cache key for the downstream LLM provider.',
        },
        actionCandidate: {
          type: 'object',
          additionalProperties: false,
          required: ['toolName', 'riskLevel', 'reversibility'],
          properties: {
            toolName: { type: 'string', minLength: 1 },
            riskLevel: { type: 'string', enum: ['low', 'medium', 'high', 'irreversible'] },
            reversibility: { type: 'string', enum: ['reversible', 'compensatable', 'irreversible'] },
            targetSummary: { type: 'string' },
            connectorId: { type: 'string' },
          },
          description: 'Optional proposed action for pre-execution ActionRiskGate evaluation.',
        },
        connectorContext: {
          type: 'object',
          additionalProperties: false,
          required: ['connectorId', 'scopeLevel'],
          properties: {
            connectorId: { type: 'string', minLength: 1 },
            scopeLevel: { type: 'string', enum: ['read', 'write', 'admin'] },
            tokenSurrogateRef: { type: 'string' },
            delegatedScope: { type: 'string' },
          },
          description: 'Optional OAuth/MCP connector metadata (never include raw credentials).',
        },
        metadata: {
          type: 'object',
          additionalProperties: true,
          description: 'Optional turn metadata object.',
        },
      },
    },
  },
  {
    name: 'ame_settle_turn',
    description:
      'Settle a prepared Mode B turn with the LLM reply to update 4-path hybrid memory, homeostasis, and affect state.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['mindId', 'turnTicketId', 'rawReply'],
      properties: {
        mindId: { type: 'string', minLength: 1, description: 'Target Mind identifier.' },
        turnTicketId: {
          type: 'string',
          minLength: 1,
          description: 'Ticket ID returned by ame_prepare_turn.',
        },
        rawReply: { type: 'string', description: 'Raw assistant reply from the downstream LLM.' },
        providerUsed: { type: 'string', description: 'Optional LLM provider identifier.' },
        modelUsed: { type: 'string', description: 'Optional LLM model identifier.' },
        usage: {
          type: 'object',
          additionalProperties: false,
          properties: {
            promptTokens: { type: 'integer', minimum: 0 },
            completionTokens: { type: 'integer', minimum: 0 },
            cachedTokens: { type: 'integer', minimum: 0 },
            latencyMs: { type: 'number', minimum: 0 },
          },
        },
        actionOutcome: {
          type: 'object',
          additionalProperties: true,
          properties: {
            toolName: { type: 'string' },
            status: {
              type: 'string',
              enum: ['executed', 'cancelled', 'hitl_pending', 'failed', 'blocked'],
            },
            summary: { type: 'string' },
          },
        },
        connectorContext: {
          type: 'object',
          additionalProperties: false,
          required: ['connectorId', 'scopeLevel'],
          properties: {
            connectorId: { type: 'string', minLength: 1 },
            scopeLevel: { type: 'string', enum: ['read', 'write', 'admin'] },
            tokenSurrogateRef: { type: 'string' },
            delegatedScope: { type: 'string' },
          },
        },
      },
    },
  },
  {
    name: 'ame_search_memories',
    description: 'Run turn-neutral hybrid search across stored episodic and semantic memories.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['mindId', 'query'],
      properties: {
        mindId: { type: 'string', minLength: 1, description: 'Target Mind identifier.' },
        query: { type: 'string', minLength: 1, description: 'Search query text.' },
        topK: {
          type: 'integer',
          minimum: 1,
          maximum: 100,
          description: 'Maximum number of matching memories to return.',
        },
        connectorId: { type: 'string', description: 'Optional connector filter.' },
        category: { type: 'string', description: 'Optional category filter.' },
        epistemicTier: { type: 'string', description: 'Optional epistemic tier filter.' },
        includeRevoked: {
          type: 'boolean',
          description: 'Whether to include revoked memories in results.',
        },
      },
    },
  },
  {
    name: 'ame_manage_memories',
    description:
      'List stored memories or ingest an external memory entry for a Mind without advancing turn count.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['mindId', 'action'],
      properties: {
        mindId: { type: 'string', minLength: 1, description: 'Target Mind identifier.' },
        action: {
          type: 'string',
          enum: ['list', 'ingest'],
          description: '"list" reads GET /v1/minds/{mindId}/memories; "ingest" writes POST /v1/minds/{mindId}/memories.',
        },
        limit: { type: 'integer', minimum: 1, maximum: 200 },
        content: { type: 'string', description: 'Memory content text (required when action="ingest").' },
        summary: { type: 'string', description: 'Optional short memory summary.' },
        connectorId: { type: 'string', description: 'Optional connector identifier.' },
        category: { type: 'string', description: 'Optional memory category.' },
        epistemicTier: { type: 'string', description: 'Optional epistemic tier.' },
        salience: {
          type: 'number',
          minimum: 0,
          maximum: 1,
          description: 'Optional memory salience score in [0, 1].',
        },
      },
    },
  },
  {
    name: 'ame_idle_tick',
    description:
      'Advance offline idle homeostasis (D2) for a Mind and evaluate optional proactive triggers.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['mindId', 'elapsedHours'],
      properties: {
        mindId: { type: 'string', minLength: 1, description: 'Target Mind identifier.' },
        elapsedHours: {
          type: 'number',
          minimum: 0,
          maximum: 720,
          description: 'Simulated offline hours elapsed (0 to 720).',
        },
        reason: { type: 'string', description: 'Optional reason for the idle tick.' },
        proactiveTriggerInput: {
          type: 'object',
          additionalProperties: false,
          required: ['triggerKind', 'urgencyScore'],
          properties: {
            triggerKind: {
              type: 'string',
              enum: ['calendar_due', 'inbox_urgent', 'goal_stall', 'followup_window', 'heartbeat'],
            },
            urgencyScore: { type: 'number', minimum: 0, maximum: 1 },
            userFocusState: {
              type: 'string',
              enum: ['deep_work', 'idle', 'sleeping', 'meeting'],
            },
          },
        },
      },
    },
  },
  {
    name: 'ame_revoke_connector',
    description:
      'Cascade D3 revocation of connector-scoped memories inside AME and advance revocationEpoch.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['mindId', 'connectorId'],
      properties: {
        mindId: { type: 'string', minLength: 1, description: 'Target Mind identifier.' },
        connectorId: { type: 'string', minLength: 1, description: 'Connector identifier to revoke.' },
        reason: { type: 'string', description: 'Optional revocation reason.' },
        cascadeMemories: {
          type: 'boolean',
          description: 'Whether to cascade revocation to derived memories (defaults to true).',
        },
      },
    },
  },
  {
    name: 'ame_check_egress',
    description:
      'Scan an outbound message or tool payload for D4 leakage markers, raw credentials, and revocationEpoch drift.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['mindId', 'targetChannel', 'payloadText'],
      properties: {
        mindId: { type: 'string', minLength: 1, description: 'Target Mind identifier.' },
        targetChannel: { type: 'string', minLength: 1, description: 'Target outbound channel or tool.' },
        payloadText: { type: 'string', minLength: 1, description: 'Outbound text payload to scan.' },
        expectedEpoch: {
          type: 'integer',
          minimum: 0,
          description: 'Optional expected revocationEpoch to guard against stale context.',
        },
      },
    },
  },
  {
    name: 'ame_list_presets',
    description:
      'List validated 5-Tier SLM and 2-Tier Hybrid MoE deployment presets from OpenAPI 1.3.0 / Kernel v4.8.0 (nano_on_device, edge_standalone, hybrid_edge_moe, mid_moe_standalone, frontier_full).',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {},
    },
  },
];

export const RESOURCES = [
  {
    uri: 'ame://docs/quickstart',
    name: 'AME Quickstart Guide',
    description:
      'Mode B Zero-Key workflow, live vs. keyless sandbox configuration, and MCP tool reference.',
    mimeType: 'text/markdown',
  },
  {
    uri: 'ame://config/status',
    name: 'AME Server Configuration Status',
    description:
      'Current runtime mode, normalized baseUrl, defaultDomain, and credential configuration flags (never exposes secrets).',
    mimeType: 'application/json',
  },
];

const QUICKSTART_MARKDOWN = `# Artificial Mind Engine (AME) MCP Quickstart (OpenAPI 1.3.0 / Kernel v4.8.0)

## Modes

1. **Live Mode B API** (default): \`https://artificialmind.me/ame-api\`
   - Requires \`AME_API_KEY\` (request evaluation access at \`https://artificialmind.me/#pricing\` or \`help@artificialmind.me\`).
   - Sends \`X-AME-API-Key\`.
2. **Keyless Contract Sandbox** (\`--sandbox\` or \`AME_SANDBOX=1\`): \`https://artificialmind.me/ame-demo\`
   - Sends an instance-scoped \`X-AME-Visitor-Token\` (40-char hex) automatically.
   - Note: \`https://artificialmind.me/ame-demo\` is a rule-based contract simulator for integration testing, not the sealed cognitive kernel.

## Typical Mode B Zero-Key Flow

1. \`ame_list_presets\` -> inspects the 5 canonical OpenAPI 1.3.0 / Kernel v4.8.0 deployment presets (\`nano_on_device\`, \`edge_standalone\`, \`hybrid_edge_moe\`, \`mid_moe_standalone\`, \`frontier_full\`).
2. \`ame_create_mind\` -> creates a persistent \`mindId\`.
3. \`ame_prepare_turn\` -> returns \`turnTicketId\`, prefix-aligned \`systemPrompt\`, \`messages\`, and \`actionRiskGate\`.
4. Generate the reply using your own LLM (LLM keys never cross the AME boundary).
5. \`ame_settle_turn\` -> persists memory, homeostasis, and affect state.
6. \`ame_search_memories\` / \`ame_manage_memories\` / \`ame_idle_tick\` / \`ame_revoke_connector\` / \`ame_check_egress\` -> inspect, advance offline state, cascade D3 revocation, and verify D4 egress safety.
7. \`ame_delete_mind\` -> erase Mind state when finished.
`;

function pickDefined(obj, keys) {
  const out = {};
  for (const key of keys) {
    if (obj && obj[key] !== undefined) {
      out[key] = obj[key];
    }
  }
  return out;
}

function makeToolError(errorCode, message, extra = {}) {
  return {
    content: [
      {
        type: 'text',
        text: JSON.stringify(
          {
            error: errorCode,
            message,
            ...extra,
          },
          null,
          2
        ),
      },
    ],
    isError: true,
  };
}

function makeToolSuccess(payload) {
  return {
    content: [
      {
        type: 'text',
        text: JSON.stringify(payload, null, 2),
      },
    ],
  };
}

function requireNonEmptyString(value, fieldName) {
  if (typeof value !== 'string' || !value.trim()) {
    throw Object.assign(new Error(`${fieldName} must be a non-empty string`), {
      code: 'INVALID_ARGUMENTS',
    });
  }
  return value.trim();
}

function requireSafePathId(value, fieldName) {
  if (
    typeof value !== 'string' ||
    value === '.' ||
    value === '..' ||
    value.includes('..') ||
    value.includes('/') ||
    value.includes('\\') ||
    !SAFE_PATH_ID_RE.test(value)
  ) {
    throw Object.assign(
      new Error(
        `${fieldName} must match /^[A-Za-z0-9._:-]{1,128}$/ and must not contain ".", "..", "/", or "\\"`
      ),
      { code: 'INVALID_ARGUMENTS' }
    );
  }
  return value;
}

function makeJsonRpcResult(id, result) {
  return {
    jsonrpc: '2.0',
    id,
    result,
  };
}

function makeJsonRpcError(id, code, message, data) {
  return {
    jsonrpc: '2.0',
    id,
    error: {
      code,
      message,
      ...(data !== undefined ? { data } : {}),
    },
  };
}

/**
 * Create an Artificial Mind Engine MCP server instance (pure ESM, zero runtime deps).
 *
 * @param {object} [options]
 * @param {string} [options.baseUrl]
 * @param {string} [options.apiKey]
 * @param {string} [options.visitorToken]
 * @param {boolean} [options.sandbox]
 * @param {string} [options.defaultDomain]
 * @param {typeof fetch} [options.fetchImpl]
 * @param {number} [options.timeoutMs]
 * @param {boolean} [options.debug]
 * @param {(msg: string) => void} [options.logger]
 * @param {Record<string, string | undefined>} [options.env]
 */
export function createAmeMcpServer(options = {}) {
  const env = options.env ?? (typeof process !== 'undefined' && process.env ? process.env : {});
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== 'function') {
    throw new TypeError('createAmeMcpServer requires a fetch implementation');
  }

  const rawEnvSandbox = String(env.AME_SANDBOX ?? '').trim().toLowerCase();
  const envSandbox = rawEnvSandbox === '1' || rawEnvSandbox === 'true';
  const requestedSandbox = options.sandbox !== undefined ? Boolean(options.sandbox) : envSandbox;

  const explicitBaseUrl = String(options.baseUrl ?? env.AME_BASE_URL ?? '').trim();
  const defaultBase = requestedSandbox ? DEFAULT_SANDBOX_BASE_URL : DEFAULT_LIVE_BASE_URL;
  const baseUrl = validateAndNormalizeBaseUrl(explicitBaseUrl || defaultBase);
  const basePathname = new URL(baseUrl).pathname;
  const isSandbox =
    requestedSandbox || basePathname === '/ame-demo' || basePathname.startsWith('/ame-demo/');

  const rawDomain = String(options.defaultDomain ?? env.AME_DEFAULT_DOMAIN ?? '').trim();
  const defaultDomain = VALID_DOMAINS.includes(rawDomain) ? rawDomain : DEFAULT_DOMAIN;

  const apiKey = String(options.apiKey ?? env.AME_API_KEY ?? '').trim() || undefined;
  const configuredVisitorToken =
    String(options.visitorToken ?? env.AME_VISITOR_TOKEN ?? '').trim() || undefined;
  const effectiveVisitorToken = isSandbox
    ? configuredVisitorToken || generateVisitorToken()
    : configuredVisitorToken;

  const timeoutMs =
    typeof options.timeoutMs === 'number' && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
      ? options.timeoutMs
      : 30_000;

  const debugEnv = String(env.AME_MCP_DEBUG ?? '').trim().toLowerCase();
  const debug = options.debug !== undefined ? Boolean(options.debug) : debugEnv === '1' || debugEnv === 'true';
  const log =
    typeof options.logger === 'function'
      ? options.logger
      : (message) => {
          if (debug && typeof process !== 'undefined' && process.stderr) {
            process.stderr.write(`[ame-mcp-server] ${message}\n`);
          }
        };

  const config = {
    server: PACKAGE_NAME,
    version: PACKAGE_VERSION,
    mode: isSandbox ? 'sandbox' : 'live',
    baseUrl,
    defaultDomain,
    keyConfigured: Boolean(apiKey),
    visitorTokenConfigured: Boolean(effectiveVisitorToken),
  };

  async function requestAme(method, path, body) {
    if (!isSandbox && !apiKey && !effectiveVisitorToken) {
      return {
        ok: false,
        toolResult: makeToolError(
          'AME_AUTH_REQUIRED',
          'Missing AME_API_KEY in live mode. Set AME_API_KEY from https://artificialmind.me/#pricing or pass --sandbox (or AME_SANDBOX=1) for the keyless simulator at https://artificialmind.me/ame-demo.'
        ),
      };
    }

    const headers = {
      Accept: 'application/json',
    };

    if (isSandbox) {
      headers['X-AME-Visitor-Token'] = effectiveVisitorToken;
    } else {
      if (apiKey) {
        headers['X-AME-API-Key'] = apiKey;
      }
      if (effectiveVisitorToken) {
        headers['X-AME-Visitor-Token'] = effectiveVisitorToken;
      }
    }

    const init = {
      method,
      headers,
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    };

    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body);
    }

    const url = `${baseUrl}${path}`;
    if (debug) {
      log(`${method} ${url}`);
    }

    let res;
    try {
      res = await fetchImpl(url, init);
    } catch (err) {
      return {
        ok: false,
        toolResult: makeToolError('AME_NETWORK_ERROR', err?.message || 'Network request failed', {
          method,
          path,
        }),
      };
    }

    const rawText = typeof res.text === 'function' ? await res.text() : '';
    let parsed = null;
    if (rawText) {
      try {
        parsed = JSON.parse(rawText);
      } catch {
        parsed = rawText;
      }
    }

    if (!res.ok) {
      const errObj = typeof parsed === 'object' && parsed !== null ? parsed : null;
      const errMessage =
        errObj?.message ||
        errObj?.error ||
        (typeof parsed === 'string' && parsed.slice(0, 300)) ||
        `AME API request failed with HTTP ${res.status}`;
      return {
        ok: false,
        toolResult: makeToolError('AME_HTTP_ERROR', errMessage, {
          status: res.status,
          code: errObj?.code || `HTTP_${res.status}`,
          method,
          path,
          ...(parsed !== null ? { details: parsed } : {}),
        }),
      };
    }

    return {
      ok: true,
      data: parsed ?? { ok: true, status: res.status },
    };
  }

  async function callTool(name, rawArgs) {
    const args = rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs) ? rawArgs : {};

    try {
      switch (name) {
        case 'ame_create_mind': {
          const persona = args.persona;
          if (!persona || typeof persona !== 'object' || Array.isArray(persona)) {
            return makeToolError('INVALID_ARGUMENTS', 'persona object with name and role is required');
          }
          const personaName = requireNonEmptyString(persona.name, 'persona.name');
          const personaRole = requireNonEmptyString(persona.role, 'persona.role');
          const domain = args.domain ? String(args.domain) : defaultDomain;
          if (!VALID_DOMAINS.includes(domain)) {
            return makeToolError(
              'INVALID_ARGUMENTS',
              `domain must be one of: ${VALID_DOMAINS.join(', ')}`
            );
          }
          const body = {
            domain,
            persona: {
              name: personaName,
              role: personaRole,
              ...pickDefined(persona, ['backstory', 'language', 'traits']),
            },
          };
          const res = await requestAme('POST', '/v1/minds', body);
          return res.ok ? makeToolSuccess(res.data) : res.toolResult;
        }

        case 'ame_list_minds': {
          const params = new URLSearchParams();
          if (args.limit !== undefined) params.set('limit', String(args.limit));
          if (args.offset !== undefined) params.set('offset', String(args.offset));
          const qs = params.toString();
          const res = await requestAme('GET', qs ? `/v1/minds?${qs}` : '/v1/minds');
          return res.ok ? makeToolSuccess(res.data) : res.toolResult;
        }

        case 'ame_delete_mind': {
          const mindId = requireSafePathId(args.mindId, 'mindId');
          const res = await requestAme('DELETE', `/v1/minds/${encodeURIComponent(mindId)}`);
          return res.ok ? makeToolSuccess(res.data) : res.toolResult;
        }

        case 'ame_prepare_turn': {
          const mindId = requireSafePathId(args.mindId, 'mindId');
          if (typeof args.userInput !== 'string') {
            return makeToolError('INVALID_ARGUMENTS', 'userInput must be a string');
          }
          if (args.actionCandidate?.connectorId !== undefined) {
            requireSafePathId(args.actionCandidate.connectorId, 'actionCandidate.connectorId');
          }
          if (args.connectorContext?.connectorId !== undefined) {
            requireSafePathId(args.connectorContext.connectorId, 'connectorContext.connectorId');
          }
          const body = {
            userInput: args.userInput,
            ...pickDefined(args, [
              'surfacingMode',
              'promptCacheKey',
              'actionCandidate',
              'connectorContext',
              'metadata',
            ]),
          };
          const res = await requestAme(
            'POST',
            `/v1/minds/${encodeURIComponent(mindId)}/prepare`,
            body
          );
          return res.ok ? makeToolSuccess(res.data) : res.toolResult;
        }

        case 'ame_settle_turn': {
          const mindId = requireSafePathId(args.mindId, 'mindId');
          const turnTicketId = requireNonEmptyString(args.turnTicketId, 'turnTicketId');
          if (typeof args.rawReply !== 'string') {
            return makeToolError('INVALID_ARGUMENTS', 'rawReply must be a string');
          }
          if (args.connectorContext?.connectorId !== undefined) {
            requireSafePathId(args.connectorContext.connectorId, 'connectorContext.connectorId');
          }
          const body = {
            turnTicketId,
            rawReply: args.rawReply,
            ...pickDefined(args, [
              'providerUsed',
              'modelUsed',
              'usage',
              'actionOutcome',
              'connectorContext',
            ]),
          };
          const res = await requestAme(
            'POST',
            `/v1/minds/${encodeURIComponent(mindId)}/settle`,
            body
          );
          return res.ok ? makeToolSuccess(res.data) : res.toolResult;
        }

        case 'ame_search_memories': {
          const mindId = requireSafePathId(args.mindId, 'mindId');
          const query = requireNonEmptyString(args.query, 'query');
          if (args.connectorId !== undefined) {
            requireSafePathId(args.connectorId, 'connectorId');
          }
          const body = {
            query,
            ...pickDefined(args, [
              'topK',
              'connectorId',
              'category',
              'epistemicTier',
              'includeRevoked',
            ]),
          };
          const res = await requestAme(
            'POST',
            `/v1/minds/${encodeURIComponent(mindId)}/memories/search`,
            body
          );
          return res.ok ? makeToolSuccess(res.data) : res.toolResult;
        }

        case 'ame_manage_memories': {
          const mindId = requireSafePathId(args.mindId, 'mindId');
          const action = requireNonEmptyString(args.action, 'action');
          if (args.connectorId !== undefined) {
            requireSafePathId(args.connectorId, 'connectorId');
          }
          const basePath = `/v1/minds/${encodeURIComponent(mindId)}/memories`;

          if (action === 'list') {
            const params = new URLSearchParams();
            if (args.limit !== undefined) params.set('limit', String(args.limit));
            if (args.connectorId !== undefined) params.set('connectorId', String(args.connectorId));
            if (args.category !== undefined) params.set('category', String(args.category));
            if (args.epistemicTier !== undefined) {
              params.set('epistemicTier', String(args.epistemicTier));
            }
            const qs = params.toString();
            const res = await requestAme('GET', qs ? `${basePath}?${qs}` : basePath);
            return res.ok ? makeToolSuccess(res.data) : res.toolResult;
          }

          if (action === 'ingest') {
            const content = requireNonEmptyString(args.content, 'content');
            const body = {
              content,
              ...pickDefined(args, [
                'summary',
                'connectorId',
                'category',
                'epistemicTier',
                'salience',
              ]),
            };
            const res = await requestAme('POST', basePath, body);
            return res.ok ? makeToolSuccess(res.data) : res.toolResult;
          }

          return makeToolError('INVALID_ARGUMENTS', 'action must be "list" or "ingest"');
        }

        case 'ame_idle_tick': {
          const mindId = requireSafePathId(args.mindId, 'mindId');
          if (
            typeof args.elapsedHours !== 'number' ||
            !Number.isFinite(args.elapsedHours) ||
            args.elapsedHours < 0 ||
            args.elapsedHours > 720
          ) {
            return makeToolError(
              'INVALID_ARGUMENTS',
              'elapsedHours must be a finite number between 0 and 720'
            );
          }
          const body = {
            elapsedHours: args.elapsedHours,
            ...pickDefined(args, ['reason', 'proactiveTriggerInput']),
          };
          const res = await requestAme(
            'POST',
            `/v1/minds/${encodeURIComponent(mindId)}/idle-tick`,
            body
          );
          return res.ok ? makeToolSuccess(res.data) : res.toolResult;
        }

        case 'ame_revoke_connector': {
          const mindId = requireSafePathId(args.mindId, 'mindId');
          const connectorId = requireSafePathId(args.connectorId, 'connectorId');
          const body = pickDefined(args, ['reason', 'cascadeMemories']);
          const res = await requestAme(
            'POST',
            `/v1/minds/${encodeURIComponent(mindId)}/connectors/${encodeURIComponent(connectorId)}/revoke`,
            body
          );
          return res.ok ? makeToolSuccess(res.data) : res.toolResult;
        }

        case 'ame_check_egress': {
          const mindId = requireSafePathId(args.mindId, 'mindId');
          const targetChannel = requireNonEmptyString(args.targetChannel, 'targetChannel');
          const payloadText = requireNonEmptyString(args.payloadText, 'payloadText');
          const body = {
            targetChannel,
            payloadText,
            ...pickDefined(args, ['expectedEpoch']),
          };
          const res = await requestAme(
            'POST',
            `/v1/minds/${encodeURIComponent(mindId)}/egress-check`,
            body
          );
          return res.ok ? makeToolSuccess(res.data) : res.toolResult;
        }

        case 'ame_list_presets': {
          const res = await requestAme('GET', '/v1/presets');
          return res.ok ? makeToolSuccess(res.data) : res.toolResult;
        }

        default:
          return makeToolError('UNKNOWN_TOOL', `Unknown tool: ${name}`);
      }
    } catch (err) {
      if (err?.code === 'INVALID_ARGUMENTS') {
        return makeToolError('INVALID_ARGUMENTS', err.message);
      }
      return makeToolError('INTERNAL_ERROR', err?.message || 'Tool execution failed');
    }
  }

  function readResource(uri) {
    if (uri === 'ame://docs/quickstart') {
      return {
        contents: [
          {
            uri,
            mimeType: 'text/markdown',
            text: QUICKSTART_MARKDOWN,
          },
        ],
      };
    }

    if (uri === 'ame://config/status') {
      return {
        contents: [
          {
            uri,
            mimeType: 'application/json',
            text: JSON.stringify(config, null, 2),
          },
        ],
      };
    }

    return null;
  }

  async function handleMessage(msg) {
    if (!msg || typeof msg !== 'object' || Array.isArray(msg) || msg.jsonrpc !== '2.0') {
      return makeJsonRpcError(null, -32600, 'Invalid Request');
    }

    const hasId = Object.prototype.hasOwnProperty.call(msg, 'id') && msg.id !== undefined;
    const id = hasId ? msg.id : null;
    const method = msg.method;

    if (typeof method !== 'string' || !method) {
      return hasId ? makeJsonRpcError(id, -32600, 'Invalid Request') : null;
    }

    if (method === 'notifications/initialized' || method.startsWith('notifications/')) {
      if (debug) {
        log(`notification: ${method}`);
      }
      return null;
    }

    switch (method) {
      case 'initialize': {
        const requestedVersion = msg.params?.protocolVersion;
        const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.has(requestedVersion)
          ? requestedVersion
          : FALLBACK_PROTOCOL_VERSION;
        return makeJsonRpcResult(id, {
          protocolVersion,
          capabilities: {
            tools: {},
            resources: {},
          },
          serverInfo: {
            name: PACKAGE_NAME,
            version: PACKAGE_VERSION,
          },
        });
      }

      case 'ping':
        return makeJsonRpcResult(id, {});

      case 'tools/list':
        return makeJsonRpcResult(id, { tools: TOOLS });

      case 'tools/call': {
        const toolName = msg.params?.name;
        if (typeof toolName !== 'string' || !toolName) {
          return makeJsonRpcError(id, -32602, 'Invalid params: tool name is required');
        }
        const result = await callTool(toolName, msg.params?.arguments);
        return hasId ? makeJsonRpcResult(id, result) : null;
      }

      case 'resources/list':
        return makeJsonRpcResult(id, { resources: RESOURCES });

      case 'resources/read': {
        const uri = msg.params?.uri;
        if (typeof uri !== 'string' || !uri) {
          return makeJsonRpcError(id, -32602, 'Invalid params: resource uri is required');
        }
        const resource = readResource(uri);
        if (!resource) {
          return makeJsonRpcError(id, -32002, `Resource not found: ${uri}`);
        }
        return makeJsonRpcResult(id, resource);
      }

      default:
        return hasId ? makeJsonRpcError(id, -32601, `Method not found: ${method}`) : null;
    }
  }

  async function handleLine(rawLine) {
    const trimmed = String(rawLine ?? '').trim();
    if (!trimmed) {
      return null;
    }

    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      return JSON.stringify(makeJsonRpcError(null, -32700, 'Parse error'));
    }

    const response = await handleMessage(parsed);
    return response ? JSON.stringify(response) : null;
  }

  function startStdio({
    input = process.stdin,
    output = process.stdout,
  } = {}) {
    const rl = readline.createInterface({
      input,
      crlfDelay: Infinity,
    });

    // Serialize line handling to preserve message ordering over stdio.
    let chain = Promise.resolve();
    const enqueue = (line) => {
      chain = chain
        .then(async () => {
          const reply = await handleLine(line);
          if (reply !== null) {
            output.write(`${reply}\n`);
          }
        })
        .catch((err) => {
          if (debug) {
            log(`Unhandled stdio error: ${err?.message || err}`);
          }
        });
    };

    rl.on('line', enqueue);

    const closed = new Promise((resolve) => {
      rl.on('close', () => {
        chain.finally(resolve);
      });
    });

    if (debug) {
      log(`started (${config.mode}) -> ${config.baseUrl}`);
    }

    return {
      close: () => rl.close(),
      closed,
    };
  }

  return {
    config,
    tools: TOOLS,
    resources: RESOURCES,
    handleMessage,
    handleLine,
    startStdio,
  };
}
