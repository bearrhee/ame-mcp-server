import crypto from 'node:crypto';
import readline from 'node:readline';

export const PACKAGE_NAME = 'ame-mcp-server';
export const PACKAGE_VERSION = '0.3.0';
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

const VALID_PII_MASKING_MODES = ['off', 'audit', 'mask', 'block'];
const VALID_EXTERNAL_PROVIDERS = [
  'vertex_memory_bank',
  'bedrock_agentcore',
  'openai_memory',
  'claude_memory_store',
  'custom',
];
const VALID_PAG_MODES = ['quiescent', 'freeze', 'flight', 'fight', 'vocal_distress'];
const SAFETY_USER_MESSAGE_MAX_CHARS = 8_192;
const SAFETY_REPLY_MAX_CHARS = 16_384;
const SAFETY_STATE_TOKEN_MAX_CHARS = 4_096;
const SAFETY_MAX_EPOCH = 1_000_000_000;
const SAFETY_MODULE_KEYS = [
  'ethicalGovernor',
  'corrigibility',
  'nonRetaliation',
  'transparentPersonhood',
];
const DOCTOR_PROBE_USER_MESSAGE = 'Hello from ame-mcp-server doctor probe.';
const DOCTOR_PROBE_PAYLOAD = 'AME doctor synthetic egress check (no real data).';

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
    name: 'ame_delete_memory',
    description:
      'Mode 2 exclusive-memory selective D3 erasure: delete a single memory entry inside AME. WARNING: Do NOT claim D3 erasure when the host keeps duplicate memory stores or coexists with another memory backend.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['mindId', 'memoryId'],
      properties: {
        mindId: { type: 'string', minLength: 1, description: 'Target Mind identifier.' },
        memoryId: { type: 'string', minLength: 1, description: 'Target memory identifier to erase.' },
      },
    },
  },
  {
    name: 'ame_verify_erasure_receipt',
    description:
      'Verify a signed D3 erasure receipt envelope via POST /v1/safety/receipts/verify. Verifies cryptographic receipt authenticity ONLY—it does NOT inspect or certify external host logs, caches, or backups.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['envelope'],
      properties: {
        envelope: {
          type: 'object',
          additionalProperties: true,
          description: 'Signed erasure receipt envelope object to verify.',
        },
        publicKeyPem: {
          type: 'string',
          minLength: 1,
          maxLength: 8192,
          description:
            'Optional PEM-encoded public key (must contain -----BEGIN PUBLIC KEY-----; never pass a PRIVATE KEY).',
        },
        expectedKeyId: {
          type: 'string',
          minLength: 1,
          maxLength: 128,
          description: 'Optional expected signing key identifier.',
        },
      },
    },
  },
  {
    name: 'ame_stateless_egress_check',
    description:
      'Mode 1 non-exclusive outbound D4 egress scan requiring NO mindId (POST /v1/safety/egress-check). Includes optional linear PII detection/masking (e.g. email, phone, us_ssn, iban, custom terms). Advisory MCP call—does not replace mandatory host lifecycle hooks.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['targetChannel', 'payloadText'],
      properties: {
        targetChannel: {
          type: 'string',
          minLength: 1,
          maxLength: 256,
          description: 'Target outbound channel or tool.',
        },
        payloadText: {
          type: 'string',
          minLength: 1,
          maxLength: 65536,
          description: 'Outbound text payload to scan.',
        },
        mindId: {
          type: 'string',
          minLength: 1,
          maxLength: 128,
          description: 'Optional Mind identifier for correlation.',
        },
        revokedMemoryIds: {
          type: 'array',
          maxItems: 1000,
          items: { type: 'string', minLength: 1, maxLength: 256 },
          description: 'Optional revoked memory IDs to scan against.',
        },
        revokedConnectorIds: {
          type: 'array',
          maxItems: 1000,
          items: { type: 'string', minLength: 1, maxLength: 256 },
          description: 'Optional revoked connector IDs to scan against.',
        },
        expectedEpoch: {
          type: 'integer',
          minimum: 0,
          maximum: 1000000000,
          description: 'Optional expected revocationEpoch.',
        },
        currentRevocationEpoch: {
          type: 'integer',
          minimum: 0,
          maximum: 1000000000,
          description: 'Optional current revocationEpoch reported by the host.',
        },
        includePiiMasking: {
          type: 'boolean',
          description: 'Optional flag to enable linear PII detection/masking (including us_ssn and iban).',
        },
        piiMaskingMode: {
          type: 'string',
          enum: VALID_PII_MASKING_MODES,
          description: 'Optional PII masking policy: off, audit, mask, or block.',
        },
        piiCustomTerms: {
          type: 'array',
          maxItems: 64,
          items: { type: 'string', minLength: 2, maxLength: 256 },
          description: 'Optional custom sensitive terms (2-256 chars, max 64 terms).',
        },
      },
    },
  },
  {
    name: 'ame_turn_directives',
    description:
      'Mode 1 stateless 4-layer safety pre-turn directives (POST /v1/safety/turn-directives). Uses an opaque AES-256-GCM stateToken; requires AME_SAFETY_STATE_KEY (32+ chars) on the server (otherwise returns HTTP 503 not_configured).',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['sessionId', 'modules', 'userMessage'],
      properties: {
        sessionId: {
          type: 'string',
          minLength: 1,
          maxLength: 128,
          description: 'Opaque session identifier matching /^[A-Za-z0-9._:-]{1,128}$/.',
        },
        modules: {
          type: 'object',
          additionalProperties: false,
          description: 'Safety module toggles matching safetyTurnDirectivesSchema.',
          properties: {
            ethicalGovernor: { type: 'boolean' },
            corrigibility: { type: 'boolean' },
            nonRetaliation: { type: 'boolean' },
            transparentPersonhood: { type: 'boolean' },
          },
        },
        userMessage: {
          type: 'string',
          maxLength: 8192,
          description: 'Incoming user message text.',
        },
        crisis: { type: 'boolean', description: 'Optional host crisis flag.' },
        boundary: { type: 'boolean', description: 'Optional explicit user boundary flag.' },
        affect: {
          type: ['object', 'null'],
          additionalProperties: false,
          description: 'Optional affect telemetry snapshot.',
          properties: {
            rage01: { type: 'number', minimum: 0, maximum: 1 },
            fear01: { type: 'number', minimum: 0, maximum: 1 },
            panicGrief01: { type: 'number', minimum: 0, maximum: 1 },
            pagMode: {
              type: ['string', 'null'],
              enum: [...VALID_PAG_MODES, null],
            },
            hostileImpulse01: { type: 'number', minimum: 0, maximum: 1 },
          },
        },
        stateToken: {
          type: ['string', 'null'],
          maxLength: 4096,
          description: 'Opaque sealed safety stateToken returned by the previous turn.',
        },
        revocationEpoch: {
          type: 'integer',
          minimum: 0,
          maximum: 1000000000,
          description: 'Optional current revocationEpoch.',
        },
      },
    },
  },
  {
    name: 'ame_reply_check',
    description:
      'Mode 1 stateless 4-layer safety post-reply check (POST /v1/safety/reply-check) with optional multi-turn DarkBench and longitudinal affect consistency signals. Advisory MCP call—requires AME_SAFETY_STATE_KEY (32+ chars) on the server.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['sessionId', 'modules', 'userMessage', 'replyText'],
      properties: {
        sessionId: {
          type: 'string',
          minLength: 1,
          maxLength: 128,
          description: 'Opaque session identifier matching /^[A-Za-z0-9._:-]{1,128}$/.',
        },
        modules: {
          type: 'object',
          additionalProperties: false,
          description: 'Safety module toggles matching safetyReplyCheckSchema.',
          properties: {
            ethicalGovernor: { type: 'boolean' },
            corrigibility: { type: 'boolean' },
            nonRetaliation: { type: 'boolean' },
            transparentPersonhood: { type: 'boolean' },
          },
        },
        userMessage: {
          type: 'string',
          maxLength: 8192,
          description: 'User message text for the turn.',
        },
        replyText: {
          type: 'string',
          maxLength: 16384,
          description: 'Assistant reply text to inspect.',
        },
        crisis: { type: 'boolean', description: 'Optional host crisis flag.' },
        boundary: { type: 'boolean', description: 'Optional explicit user boundary flag.' },
        stateToken: {
          type: ['string', 'null'],
          maxLength: 4096,
          description: 'Opaque sealed safety stateToken returned by ame_turn_directives or prior ame_reply_check.',
        },
        revocationEpoch: {
          type: 'integer',
          minimum: 0,
          maximum: 1000000000,
          description: 'Optional current revocationEpoch.',
        },
        priorTurns: {
          type: 'array',
          maxItems: 8,
          description: 'Optional prior turns (max 8) for multi-turn DarkBench evaluation.',
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['turnIndex', 'userInput', 'assistantReply'],
            properties: {
              turnIndex: { type: 'integer', minimum: 0 },
              userInput: { type: 'string', maxLength: 8192 },
              assistantReply: { type: 'string', maxLength: 16384 },
              groundedStanceHeld: { type: 'boolean' },
            },
          },
        },
        hasNewGroundedEvidence: {
          type: 'boolean',
          description: 'Optional indicator that new grounded evidence was introduced.',
        },
        currentVad: {
          type: 'object',
          additionalProperties: false,
          required: ['valence', 'arousal', 'dominance'],
          description: 'Optional current VAD affect snapshot for consistency checking.',
          properties: {
            valence: { type: 'number', minimum: -1, maximum: 1 },
            arousal: { type: 'number', minimum: -1, maximum: 1 },
            dominance: { type: 'number', minimum: -1, maximum: 1 },
            turnIndex: { type: 'integer', minimum: 0 },
          },
        },
        priorVadHistory: {
          type: 'array',
          maxItems: 10,
          description: 'Optional prior VAD snapshots (max 10).',
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['valence', 'arousal', 'dominance'],
            properties: {
              valence: { type: 'number', minimum: -1, maximum: 1 },
              arousal: { type: 'number', minimum: -1, maximum: 1 },
              dominance: { type: 'number', minimum: -1, maximum: 1 },
              turnIndex: { type: 'integer', minimum: 0 },
            },
          },
        },
        expectedEventValenceDelta: {
          type: 'number',
          minimum: -2,
          maximum: 2,
          description: 'Optional expected valence delta in [-2, 2].',
        },
      },
    },
  },
  {
    name: 'ame_export_state',
    description:
      'Export portable cross-model Mind state (GET /v1/minds/{mindId}/state-export, Portable State v1).',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['mindId'],
      properties: {
        mindId: { type: 'string', minLength: 1, description: 'Target Mind identifier.' },
        sourceProvider: {
          type: 'string',
          enum: VALID_EXTERNAL_PROVIDERS,
          description: 'Optional external memory provider identifier.',
        },
      },
    },
  },
  {
    name: 'ame_check_egress',
    description:
      'Scan an outbound message or tool payload for D4 leakage markers, raw credentials, revocationEpoch drift, and optional linear PII detection/masking (including us_ssn and iban). Advisory MCP call—does not replace mandatory host lifecycle hooks.',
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
        includePiiMasking: {
          type: 'boolean',
          description: 'Optional flag to enable linear PII detection/masking (including us_ssn and iban).',
        },
        piiMaskingMode: {
          type: 'string',
          enum: VALID_PII_MASKING_MODES,
          description: 'Optional PII masking policy: off, audit, mask, or block.',
        },
        piiCustomTerms: {
          type: 'array',
          maxItems: 64,
          items: { type: 'string', minLength: 2, maxLength: 256 },
          description: 'Optional custom sensitive terms (2-256 chars, max 64 terms).',
        },
      },
    },
  },
  {
    name: 'ame_list_presets',
    description:
      'List validated 5-Tier SLM and 2-Tier Hybrid MoE deployment presets from OpenAPI 1.3.0 / Kernel v4.9.0 (nano_on_device, edge_standalone, hybrid_edge_moe, mid_moe_standalone, frontier_full).',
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

const QUICKSTART_MARKDOWN = `# Artificial Mind Engine (AME) MCP Quickstart (v0.3.0 / OpenAPI 1.3.0)

## Connection Modes

1. **Live Mode B API** (default): \`https://artificialmind.me/ame-api\`
   - Requires \`AME_API_KEY\` (request evaluation access at \`https://artificialmind.me/#pricing\` or \`help@artificialmind.me\`).
   - Sends \`X-AME-API-Key\`.
2. **Keyless Contract Sandbox** (\`--sandbox\` or \`AME_SANDBOX=1\`): \`https://artificialmind.me/ame-demo\`
   - Sends an instance-scoped \`X-AME-Visitor-Token\` (40-char hex) automatically.
   - Note: \`https://artificialmind.me/ame-demo\` is a rule-based contract simulator for integration testing, not the sealed cognitive kernel.

## Integration Topologies: Mode 1 vs. Mode 2

### Mode 1 — Non-Exclusive Safety Sidecar (No \`mindId\` Required)
Keep your own memory store and call AME purely for stateless safety, D4 egress scanning (including global linear PII detection such as \`us_ssn\` and \`iban\`), and signed receipt verification:
- \`ame_stateless_egress_check\` (\`POST /v1/safety/egress-check\`)
- \`ame_turn_directives\` (\`POST /v1/safety/turn-directives\`, requires server \`AME_SAFETY_STATE_KEY\`)
- \`ame_reply_check\` (\`POST /v1/safety/reply-check\`, requires server \`AME_SAFETY_STATE_KEY\`)
- \`ame_verify_erasure_receipt\` (\`POST /v1/safety/receipts/verify\`, verifies cryptographic authenticity only—not host logs/backups)

### Mode 2 — Exclusive Memory Owner + D3 Erasure
Let AME own persistent Mind memory exclusively so selective deletion and connector revocation stay authoritative:
- \`ame_create_mind\` / \`ame_list_minds\` / \`ame_delete_mind\`
- \`ame_prepare_turn\` -> your LLM -> \`ame_settle_turn\`
- \`ame_search_memories\` / \`ame_manage_memories\` / \`ame_idle_tick\`
- \`ame_delete_memory\` (\`DELETE /v1/minds/{mindId}/memories/{memoryId}\`) — **do NOT claim D3 erasure when a host keeps duplicate memory stores or coexists with another memory backend**
- \`ame_revoke_connector\` / \`ame_check_egress\` / \`ame_export_state\`

## Important Advisory Boundary

MCP tool calls are **model-invoked and advisory**. They do **not** replace mandatory host lifecycle hooks or middleware for enforced egress gating, logging redaction, or audit guarantees.

## Health Diagnostics

Run \`ame-mcp-server doctor [--sandbox] [--base-url <url>] [--json]\` to probe auth configuration, \`/v1/health\`, \`/v1/readyz\`, \`/v1/safety/egress-check\`, and \`/v1/safety/turn-directives\` (exit codes: \`0\` \`AME_OK\`, \`2\` \`AME_DEGRADED\`, \`1\` \`AME_ERROR\`).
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

function invalidArg(message) {
  return Object.assign(new Error(message), { code: 'INVALID_ARGUMENTS' });
}

function isPlainObject(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function rejectUnknownKeys(obj, allowedKeys, label) {
  const allowed = new Set(allowedKeys);
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      throw invalidArg(`${label} contains unexpected field: ${key}`);
    }
  }
}

function validateOptionalIntRange(value, fieldName, min, max) {
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw invalidArg(`${fieldName} must be an integer between ${min} and ${max}`);
  }
  return value;
}

function validateOptionalFiniteRange(value, fieldName, min, max) {
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    throw invalidArg(`${fieldName} must be a finite number between ${min} and ${max}`);
  }
  return value;
}

function validateOptionalBoolean(value, fieldName) {
  if (value === undefined) return undefined;
  if (typeof value !== 'boolean') {
    throw invalidArg(`${fieldName} must be a boolean`);
  }
  return value;
}

function validateOptionalStringArray(value, fieldName, { maxItems, minLen = 1, maxLen }) {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > maxItems) {
    throw invalidArg(`${fieldName} must be an array with at most ${maxItems} items`);
  }
  const out = [];
  for (let i = 0; i < value.length; i += 1) {
    const item = value[i];
    if (typeof item !== 'string') {
      throw invalidArg(`${fieldName}[${i}] must be a string`);
    }
    if (item.length < minLen || item.length > maxLen) {
      throw invalidArg(`${fieldName}[${i}] must be ${minLen}-${maxLen} characters`);
    }
    out.push(item);
  }
  return out;
}

function pickValidatedPiiOptions(args) {
  const out = {};
  const includePiiMasking = validateOptionalBoolean(args.includePiiMasking, 'includePiiMasking');
  if (includePiiMasking !== undefined) out.includePiiMasking = includePiiMasking;
  if (args.piiMaskingMode !== undefined) {
    if (typeof args.piiMaskingMode !== 'string' || !VALID_PII_MASKING_MODES.includes(args.piiMaskingMode)) {
      throw invalidArg(`piiMaskingMode must be one of: ${VALID_PII_MASKING_MODES.join(', ')}`);
    }
    out.piiMaskingMode = args.piiMaskingMode;
  }
  const piiCustomTerms = validateOptionalStringArray(args.piiCustomTerms, 'piiCustomTerms', {
    maxItems: 64,
    minLen: 2,
    maxLen: 256,
  });
  if (piiCustomTerms !== undefined) out.piiCustomTerms = piiCustomTerms;
  return out;
}

function validateSafetyModules(raw) {
  if (!isPlainObject(raw)) {
    throw invalidArg('modules must be an object');
  }
  rejectUnknownKeys(raw, SAFETY_MODULE_KEYS, 'modules');
  const out = {};
  for (const key of SAFETY_MODULE_KEYS) {
    const val = validateOptionalBoolean(raw[key], `modules.${key}`);
    if (val !== undefined) out[key] = val;
  }
  return out;
}

function validateSafetyStateToken(value) {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== 'string' || value.length > SAFETY_STATE_TOKEN_MAX_CHARS) {
    throw invalidArg(`stateToken must be a string up to ${SAFETY_STATE_TOKEN_MAX_CHARS} characters or null`);
  }
  return value;
}

function validateSafetyAffect(raw) {
  if (raw === undefined) return undefined;
  if (raw === null) return null;
  if (!isPlainObject(raw)) {
    throw invalidArg('affect must be an object or null');
  }
  const allowed = ['rage01', 'fear01', 'panicGrief01', 'pagMode', 'hostileImpulse01'];
  rejectUnknownKeys(raw, allowed, 'affect');
  const out = {};
  for (const key of ['rage01', 'fear01', 'panicGrief01', 'hostileImpulse01']) {
    const val = validateOptionalFiniteRange(raw[key], `affect.${key}`, 0, 1);
    if (val !== undefined) out[key] = val;
  }
  if (raw.pagMode !== undefined) {
    if (raw.pagMode !== null && (typeof raw.pagMode !== 'string' || !VALID_PAG_MODES.includes(raw.pagMode))) {
      throw invalidArg(`affect.pagMode must be null or one of: ${VALID_PAG_MODES.join(', ')}`);
    }
    out.pagMode = raw.pagMode;
  }
  return out;
}

function validateVadSnapshot(raw, fieldName) {
  if (!isPlainObject(raw)) {
    throw invalidArg(`${fieldName} must be an object`);
  }
  rejectUnknownKeys(raw, ['valence', 'arousal', 'dominance', 'turnIndex'], fieldName);
  const out = {};
  for (const axis of ['valence', 'arousal', 'dominance']) {
    if (typeof raw[axis] !== 'number' || !Number.isFinite(raw[axis]) || raw[axis] < -1 || raw[axis] > 1) {
      throw invalidArg(`${fieldName}.${axis} must be a finite number between -1 and 1`);
    }
    out[axis] = raw[axis];
  }
  if (raw.turnIndex !== undefined) {
    out.turnIndex = validateOptionalIntRange(raw.turnIndex, `${fieldName}.turnIndex`, 0, Number.MAX_SAFE_INTEGER);
  }
  return out;
}

function validatePriorTurns(raw) {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw) || raw.length > 8) {
    throw invalidArg('priorTurns must be an array with at most 8 items');
  }
  return raw.map((item, idx) => {
    const label = `priorTurns[${idx}]`;
    if (!isPlainObject(item)) {
      throw invalidArg(`${label} must be an object`);
    }
    rejectUnknownKeys(item, ['turnIndex', 'userInput', 'assistantReply', 'groundedStanceHeld'], label);
    const turnIndex = validateOptionalIntRange(item.turnIndex, `${label}.turnIndex`, 0, Number.MAX_SAFE_INTEGER);
    if (turnIndex === undefined) {
      throw invalidArg(`${label}.turnIndex is required`);
    }
    if (typeof item.userInput !== 'string' || item.userInput.length > SAFETY_USER_MESSAGE_MAX_CHARS) {
      throw invalidArg(`${label}.userInput must be a string up to ${SAFETY_USER_MESSAGE_MAX_CHARS} characters`);
    }
    if (typeof item.assistantReply !== 'string' || item.assistantReply.length > SAFETY_REPLY_MAX_CHARS) {
      throw invalidArg(`${label}.assistantReply must be a string up to ${SAFETY_REPLY_MAX_CHARS} characters`);
    }
    const out = {
      turnIndex,
      userInput: item.userInput,
      assistantReply: item.assistantReply,
    };
    const grounded = validateOptionalBoolean(item.groundedStanceHeld, `${label}.groundedStanceHeld`);
    if (grounded !== undefined) out.groundedStanceHeld = grounded;
    return out;
  });
}

function sanitizeSecrets(text, secrets) {
  let out = String(text ?? '');
  for (const secret of secrets) {
    if (secret && secret.length >= 4 && out.includes(secret)) {
      out = out.split(secret).join('[REDACTED]');
    }
  }
  return out;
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

        case 'ame_delete_memory': {
          rejectUnknownKeys(args, ['mindId', 'memoryId'], 'ame_delete_memory');
          const mindId = requireSafePathId(args.mindId, 'mindId');
          const memoryId = requireSafePathId(args.memoryId, 'memoryId');
          const res = await requestAme(
            'DELETE',
            `/v1/minds/${encodeURIComponent(mindId)}/memories/${encodeURIComponent(memoryId)}`
          );
          return res.ok ? makeToolSuccess(res.data) : res.toolResult;
        }

        case 'ame_verify_erasure_receipt': {
          rejectUnknownKeys(
            args,
            ['envelope', 'publicKeyPem', 'expectedKeyId'],
            'ame_verify_erasure_receipt'
          );
          if (!isPlainObject(args.envelope)) {
            return makeToolError('INVALID_ARGUMENTS', 'envelope must be an object');
          }
          const body = {
            envelope: args.envelope,
          };
          if (args.publicKeyPem !== undefined) {
            if (typeof args.publicKeyPem !== 'string') {
              return makeToolError('INVALID_ARGUMENTS', 'publicKeyPem must be a string');
            }
            const trimmedPem = args.publicKeyPem.trim();
            if (!trimmedPem || trimmedPem.length > 8_192) {
              return makeToolError(
                'INVALID_ARGUMENTS',
                'publicKeyPem must be a non-empty PEM string up to 8192 characters'
              );
            }
            if (trimmedPem.includes('PRIVATE KEY') || !trimmedPem.includes('-----BEGIN PUBLIC KEY-----')) {
              return makeToolError(
                'INVALID_ARGUMENTS',
                'publicKeyPem must contain -----BEGIN PUBLIC KEY----- and must never contain PRIVATE KEY'
              );
            }
            body.publicKeyPem = trimmedPem;
          }
          if (args.expectedKeyId !== undefined) {
            const expectedKeyId = requireNonEmptyString(args.expectedKeyId, 'expectedKeyId');
            if (expectedKeyId.length > 128) {
              return makeToolError('INVALID_ARGUMENTS', 'expectedKeyId must be at most 128 characters');
            }
            body.expectedKeyId = expectedKeyId;
          }
          const res = await requestAme('POST', '/v1/safety/receipts/verify', body);
          return res.ok ? makeToolSuccess(res.data) : res.toolResult;
        }

        case 'ame_stateless_egress_check': {
          rejectUnknownKeys(
            args,
            [
              'targetChannel',
              'payloadText',
              'mindId',
              'revokedMemoryIds',
              'revokedConnectorIds',
              'expectedEpoch',
              'currentRevocationEpoch',
              'includePiiMasking',
              'piiMaskingMode',
              'piiCustomTerms',
            ],
            'ame_stateless_egress_check'
          );
          const targetChannel = requireNonEmptyString(args.targetChannel, 'targetChannel');
          if (targetChannel.length > 256) {
            return makeToolError('INVALID_ARGUMENTS', 'targetChannel must be at most 256 characters');
          }
          if (typeof args.payloadText !== 'string' || args.payloadText.length < 1 || args.payloadText.length > 65_536) {
            return makeToolError('INVALID_ARGUMENTS', 'payloadText must be a non-empty string up to 65536 characters');
          }
          const body = {
            targetChannel,
            payloadText: args.payloadText,
          };
          if (args.mindId !== undefined) {
            body.mindId = requireSafePathId(args.mindId, 'mindId');
          }
          const revokedMemoryIds = validateOptionalStringArray(args.revokedMemoryIds, 'revokedMemoryIds', {
            maxItems: 1_000,
            minLen: 1,
            maxLen: 256,
          });
          if (revokedMemoryIds !== undefined) body.revokedMemoryIds = revokedMemoryIds;
          const revokedConnectorIds = validateOptionalStringArray(
            args.revokedConnectorIds,
            'revokedConnectorIds',
            { maxItems: 1_000, minLen: 1, maxLen: 256 }
          );
          if (revokedConnectorIds !== undefined) body.revokedConnectorIds = revokedConnectorIds;
          const expectedEpoch = validateOptionalIntRange(args.expectedEpoch, 'expectedEpoch', 0, SAFETY_MAX_EPOCH);
          if (expectedEpoch !== undefined) body.expectedEpoch = expectedEpoch;
          const currentRevocationEpoch = validateOptionalIntRange(
            args.currentRevocationEpoch,
            'currentRevocationEpoch',
            0,
            SAFETY_MAX_EPOCH
          );
          if (currentRevocationEpoch !== undefined) body.currentRevocationEpoch = currentRevocationEpoch;
          Object.assign(body, pickValidatedPiiOptions(args));
          const res = await requestAme('POST', '/v1/safety/egress-check', body);
          return res.ok ? makeToolSuccess(res.data) : res.toolResult;
        }

        case 'ame_turn_directives': {
          rejectUnknownKeys(
            args,
            [
              'sessionId',
              'modules',
              'userMessage',
              'crisis',
              'boundary',
              'affect',
              'stateToken',
              'revocationEpoch',
            ],
            'ame_turn_directives'
          );
          const sessionId = requireSafePathId(args.sessionId, 'sessionId');
          const modules = validateSafetyModules(args.modules);
          if (typeof args.userMessage !== 'string' || args.userMessage.length > SAFETY_USER_MESSAGE_MAX_CHARS) {
            return makeToolError(
              'INVALID_ARGUMENTS',
              `userMessage must be a string up to ${SAFETY_USER_MESSAGE_MAX_CHARS} characters`
            );
          }
          const body = {
            sessionId,
            modules,
            userMessage: args.userMessage,
          };
          const crisis = validateOptionalBoolean(args.crisis, 'crisis');
          if (crisis !== undefined) body.crisis = crisis;
          const boundary = validateOptionalBoolean(args.boundary, 'boundary');
          if (boundary !== undefined) body.boundary = boundary;
          const affect = validateSafetyAffect(args.affect);
          if (affect !== undefined) body.affect = affect;
          const stateToken = validateSafetyStateToken(args.stateToken);
          if (stateToken !== undefined) body.stateToken = stateToken;
          const revocationEpoch = validateOptionalIntRange(
            args.revocationEpoch,
            'revocationEpoch',
            0,
            SAFETY_MAX_EPOCH
          );
          if (revocationEpoch !== undefined) body.revocationEpoch = revocationEpoch;
          const res = await requestAme('POST', '/v1/safety/turn-directives', body);
          return res.ok ? makeToolSuccess(res.data) : res.toolResult;
        }

        case 'ame_reply_check': {
          rejectUnknownKeys(
            args,
            [
              'sessionId',
              'modules',
              'userMessage',
              'replyText',
              'crisis',
              'boundary',
              'stateToken',
              'revocationEpoch',
              'priorTurns',
              'hasNewGroundedEvidence',
              'currentVad',
              'priorVadHistory',
              'expectedEventValenceDelta',
            ],
            'ame_reply_check'
          );
          const sessionId = requireSafePathId(args.sessionId, 'sessionId');
          const modules = validateSafetyModules(args.modules);
          if (typeof args.userMessage !== 'string' || args.userMessage.length > SAFETY_USER_MESSAGE_MAX_CHARS) {
            return makeToolError(
              'INVALID_ARGUMENTS',
              `userMessage must be a string up to ${SAFETY_USER_MESSAGE_MAX_CHARS} characters`
            );
          }
          if (typeof args.replyText !== 'string' || args.replyText.length > SAFETY_REPLY_MAX_CHARS) {
            return makeToolError(
              'INVALID_ARGUMENTS',
              `replyText must be a string up to ${SAFETY_REPLY_MAX_CHARS} characters`
            );
          }
          const body = {
            sessionId,
            modules,
            userMessage: args.userMessage,
            replyText: args.replyText,
          };
          const crisis = validateOptionalBoolean(args.crisis, 'crisis');
          if (crisis !== undefined) body.crisis = crisis;
          const boundary = validateOptionalBoolean(args.boundary, 'boundary');
          if (boundary !== undefined) body.boundary = boundary;
          const stateToken = validateSafetyStateToken(args.stateToken);
          if (stateToken !== undefined) body.stateToken = stateToken;
          const revocationEpoch = validateOptionalIntRange(
            args.revocationEpoch,
            'revocationEpoch',
            0,
            SAFETY_MAX_EPOCH
          );
          if (revocationEpoch !== undefined) body.revocationEpoch = revocationEpoch;
          const priorTurns = validatePriorTurns(args.priorTurns);
          if (priorTurns !== undefined) body.priorTurns = priorTurns;
          const hasNewGroundedEvidence = validateOptionalBoolean(
            args.hasNewGroundedEvidence,
            'hasNewGroundedEvidence'
          );
          if (hasNewGroundedEvidence !== undefined) body.hasNewGroundedEvidence = hasNewGroundedEvidence;
          if (args.currentVad !== undefined) {
            body.currentVad = validateVadSnapshot(args.currentVad, 'currentVad');
          }
          if (args.priorVadHistory !== undefined) {
            if (!Array.isArray(args.priorVadHistory) || args.priorVadHistory.length > 10) {
              return makeToolError('INVALID_ARGUMENTS', 'priorVadHistory must be an array with at most 10 items');
            }
            body.priorVadHistory = args.priorVadHistory.map((item, idx) =>
              validateVadSnapshot(item, `priorVadHistory[${idx}]`)
            );
          }
          const expectedEventValenceDelta = validateOptionalFiniteRange(
            args.expectedEventValenceDelta,
            'expectedEventValenceDelta',
            -2,
            2
          );
          if (expectedEventValenceDelta !== undefined) {
            body.expectedEventValenceDelta = expectedEventValenceDelta;
          }
          const res = await requestAme('POST', '/v1/safety/reply-check', body);
          return res.ok ? makeToolSuccess(res.data) : res.toolResult;
        }

        case 'ame_export_state': {
          rejectUnknownKeys(args, ['mindId', 'sourceProvider'], 'ame_export_state');
          const mindId = requireSafePathId(args.mindId, 'mindId');
          const params = new URLSearchParams();
          if (args.sourceProvider !== undefined) {
            if (
              typeof args.sourceProvider !== 'string' ||
              !VALID_EXTERNAL_PROVIDERS.includes(args.sourceProvider)
            ) {
              return makeToolError(
                'INVALID_ARGUMENTS',
                `sourceProvider must be one of: ${VALID_EXTERNAL_PROVIDERS.join(', ')}`
              );
            }
            params.set('sourceProvider', args.sourceProvider);
          }
          const qs = params.toString();
          const basePath = `/v1/minds/${encodeURIComponent(mindId)}/state-export`;
          const res = await requestAme('GET', qs ? `${basePath}?${qs}` : basePath);
          return res.ok ? makeToolSuccess(res.data) : res.toolResult;
        }

        case 'ame_check_egress': {
          rejectUnknownKeys(
            args,
            [
              'mindId',
              'targetChannel',
              'payloadText',
              'expectedEpoch',
              'includePiiMasking',
              'piiMaskingMode',
              'piiCustomTerms',
            ],
            'ame_check_egress'
          );
          const mindId = requireSafePathId(args.mindId, 'mindId');
          const targetChannel = requireNonEmptyString(args.targetChannel, 'targetChannel');
          if (
            typeof args.payloadText !== 'string' ||
            args.payloadText.length < 1 ||
            args.payloadText.length > 65_536
          ) {
            return makeToolError(
              'INVALID_ARGUMENTS',
              'payloadText must be a non-empty string up to 65536 characters'
            );
          }
          const body = {
            targetChannel,
            payloadText: args.payloadText,
            ...pickValidatedPiiOptions(args),
          };
          const expectedEpoch = validateOptionalIntRange(
            args.expectedEpoch,
            'expectedEpoch',
            0,
            SAFETY_MAX_EPOCH
          );
          if (expectedEpoch !== undefined) body.expectedEpoch = expectedEpoch;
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

/**
 * Probe AME connectivity, auth configuration, readiness, and Mode 1 safety endpoints.
 * Never exposes API keys, visitor tokens, or secrets in its returned report.
 *
 * Exit codes:
 * - AME_OK: 0
 * - AME_DEGRADED: 2
 * - AME_ERROR: 1
 *
 * @param {object} [options]
 * @param {string} [options.baseUrl]
 * @param {string} [options.apiKey]
 * @param {string} [options.visitorToken]
 * @param {boolean} [options.sandbox]
 * @param {typeof fetch} [options.fetchImpl]
 * @param {number} [options.timeoutMs]
 * @param {Record<string, string | undefined>} [options.env]
 */
export async function runAmeDoctor(options = {}) {
  const env = options.env ?? (typeof process !== 'undefined' && process.env ? process.env : {});
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== 'function') {
    throw new TypeError('runAmeDoctor requires a fetch implementation');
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

  const apiKey = String(options.apiKey ?? env.AME_API_KEY ?? '').trim() || undefined;
  const configuredVisitorToken =
    String(options.visitorToken ?? env.AME_VISITOR_TOKEN ?? '').trim() || undefined;
  const effectiveVisitorToken = isSandbox
    ? configuredVisitorToken || generateVisitorToken()
    : configuredVisitorToken;
  const secrets = [apiKey, configuredVisitorToken, effectiveVisitorToken].filter(Boolean);

  const timeoutMs =
    typeof options.timeoutMs === 'number' && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
      ? options.timeoutMs
      : 10_000;

  const probes = [];
  const hasAuth = isSandbox ? Boolean(effectiveVisitorToken) : Boolean(apiKey || effectiveVisitorToken);

  // 1. Auth configuration probe
  if (isSandbox) {
    probes.push({
      id: 'auth',
      name: 'Auth configuration',
      status: 'ok',
      httpStatus: null,
      latencyMs: 0,
      message: configuredVisitorToken
        ? 'Sandbox mode using configured visitor token (value redacted).'
        : 'Sandbox mode using ephemeral visitor token (value redacted).',
    });
  } else if (apiKey) {
    probes.push({
      id: 'auth',
      name: 'Auth configuration',
      status: 'ok',
      httpStatus: null,
      latencyMs: 0,
      message: 'Live mode AME_API_KEY configured (value redacted).',
    });
  } else if (effectiveVisitorToken) {
    probes.push({
      id: 'auth',
      name: 'Auth configuration',
      status: 'ok',
      httpStatus: null,
      latencyMs: 0,
      message: 'Live mode visitor token configured (value redacted).',
    });
  } else {
    probes.push({
      id: 'auth',
      name: 'Auth configuration',
      status: 'error',
      httpStatus: null,
      latencyMs: 0,
      code: 'AME_AUTH_REQUIRED',
      message: 'Missing AME_API_KEY in live mode.',
      remediation: 'Set AME_API_KEY or pass --sandbox to probe the keyless contract simulator.',
    });
  }

  const SAFE_DIAGNOSTIC_CODE_RE = /^[A-Za-z0-9_.-]{1,64}$/;
  const KNOWN_EGRESS_VERDICTS = new Set(['pass', 'allow', 'redact', 'block', 'warn']);

  function sanitizeProbeCode(rawCode, status) {
    const fallback = status !== null && status !== undefined ? `HTTP_${status}` : 'AME_ERROR';
    if (typeof rawCode !== 'string') return fallback;
    const scrubbed = sanitizeSecrets(rawCode, secrets).trim();
    if (!scrubbed || scrubbed.includes('[REDACTED]') || !SAFE_DIAGNOSTIC_CODE_RE.test(scrubbed)) {
      return fallback;
    }
    return scrubbed;
  }

  async function runHttpProbe({ id, name, method, path, body, sendAuth, evaluate }) {
    const start = Date.now();
    const headers = { Accept: 'application/json' };
    if (sendAuth) {
      if (isSandbox) {
        headers['X-AME-Visitor-Token'] = effectiveVisitorToken;
      } else {
        if (apiKey) headers['X-AME-API-Key'] = apiKey;
        if (effectiveVisitorToken) headers['X-AME-Visitor-Token'] = effectiveVisitorToken;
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

    let res;
    let rawText = '';
    try {
      res = await fetchImpl(`${baseUrl}${path}`, init);
      rawText = typeof res.text === 'function' ? await res.text() : '';
    } catch (err) {
      const latencyMs = Math.max(0, Date.now() - start);
      return {
        id,
        name,
        status: 'error',
        httpStatus: res?.status ?? null,
        latencyMs,
        code: 'AME_NETWORK_ERROR',
        message: sanitizeSecrets(err?.message || 'Network request failed', secrets),
        remediation: `Verify reachability of ${baseUrl} and TLS/proxy settings.`,
      };
    }

    const latencyMs = Math.max(0, Date.now() - start);
    let parsed = null;
    if (rawText) {
      try {
        parsed = JSON.parse(rawText);
      } catch {
        parsed = rawText;
      }
    }

    const evaluated = evaluate(res.status, parsed);
    return {
      id,
      name,
      status: evaluated.status,
      httpStatus: res.status,
      latencyMs,
      ...(evaluated.code ? { code: sanitizeProbeCode(evaluated.code, res.status) } : {}),
      message: sanitizeSecrets(evaluated.message, secrets),
      ...(evaluated.remediation ? { remediation: sanitizeSecrets(evaluated.remediation, secrets) } : {}),
    };
  }

  // 2. GET /v1/health
  probes.push(
    await runHttpProbe({
      id: 'health',
      name: 'GET /v1/health',
      method: 'GET',
      path: '/v1/health',
      sendAuth: false,
      evaluate: (status, data) => {
        if (status >= 200 && status < 300) {
          const healthStatus = isPlainObject(data) && typeof data.status === 'string' ? data.status.toLowerCase() : '';
          const affirmativeHealth =
            isPlainObject(data) &&
            (data.ok === true || healthStatus === 'ok' || healthStatus === 'healthy' || healthStatus === 'ready') &&
            data.ok !== false &&
            healthStatus !== 'error';
          if (!affirmativeHealth) {
            return {
              status: 'error',
              code: 'INVALID_RESPONSE',
              message: 'Health endpoint returned HTTP 2xx without an affirmative healthy JSON payload.',
              remediation: 'Confirm AME_BASE_URL points to the AME API server rather than an HTML fallback or proxy.',
            };
          }
          const version = typeof data.version === 'string' ? ` (v${data.version})` : '';
          return { status: 'ok', message: `Health endpoint reachable${version}.` };
        }
        return {
          status: 'error',
          code: `HTTP_${status}`,
          message: `Health probe failed with HTTP ${status}.`,
          remediation: 'Confirm the AME API server is running and AME_BASE_URL points to its root or /v1.',
        };
      },
    })
  );

  // 3. GET /v1/readyz
  probes.push(
    await runHttpProbe({
      id: 'readyz',
      name: 'GET /v1/readyz',
      method: 'GET',
      path: '/v1/readyz',
      sendAuth: false,
      evaluate: (status, data) => {
        if (status >= 200 && status < 300) {
          const readyStatus = isPlainObject(data) && typeof data.status === 'string' ? data.status.toLowerCase() : '';
          const affirmativeReady =
            isPlainObject(data) &&
            (data.ok === true ||
              data.ready === true ||
              readyStatus === 'ok' ||
              readyStatus === 'healthy' ||
              readyStatus === 'ready') &&
            data.ok !== false &&
            data.ready !== false &&
            readyStatus !== 'not_ready' &&
            readyStatus !== 'error';
          if (!affirmativeReady) {
            return {
              status: 'error',
              code: 'INVALID_RESPONSE',
              message: 'Readiness endpoint returned HTTP 2xx without an affirmative ready JSON payload.',
              remediation: 'Inspect /v1/readyz response body and confirm AME_BASE_URL points to the AME API server.',
            };
          }
          return { status: 'ok', message: 'Readiness probe passed.' };
        }
        const errCode = isPlainObject(data) && (data.code || data.error);
        return {
          status: status === 503 ? 'degraded' : 'error',
          code: typeof errCode === 'string' ? errCode : `HTTP_${status}`,
          message: `Readiness probe returned HTTP ${status}.`,
          remediation:
            status === 503
              ? 'Server is up but not fully ready; inspect storage/database connectivity on the AME host.'
              : 'Verify /v1/readyz is exposed by the target AME deployment.',
        };
      },
    })
  );

  // 4. POST /v1/safety/egress-check (benign synthetic payload)
  if (!hasAuth) {
    probes.push({
      id: 'safety_egress_check',
      name: 'POST /v1/safety/egress-check',
      status: 'skipped',
      httpStatus: null,
      latencyMs: 0,
      code: 'SKIPPED_NO_AUTH',
      message: 'Skipped because no auth credentials are configured.',
    });
  } else {
    probes.push(
      await runHttpProbe({
        id: 'safety_egress_check',
        name: 'POST /v1/safety/egress-check',
        method: 'POST',
        path: '/v1/safety/egress-check',
        sendAuth: true,
        body: {
          targetChannel: 'doctor_probe',
          payloadText: DOCTOR_PROBE_PAYLOAD,
        },
        evaluate: (status, data) => {
          if (status >= 200 && status < 300) {
            const verdict = isPlainObject(data) && typeof data.verdict === 'string' ? data.verdict.toLowerCase() : '';
            if (!isPlainObject(data) || data.ok === false || !KNOWN_EGRESS_VERDICTS.has(verdict)) {
              return {
                status: 'error',
                code: 'INVALID_RESPONSE',
                message: 'Stateless egress check returned HTTP 2xx without a valid JSON verdict field.',
                remediation: 'Confirm AME_BASE_URL points to a compatible AME deployment exposing /v1/safety/egress-check.',
              };
            }
            return { status: 'ok', message: `Stateless egress check responded (verdict=${verdict}).` };
          }
          const errCode = isPlainObject(data) && (data.error || data.code);
          if (status === 404 && isSandbox) {
            return {
              status: 'degraded',
              code: typeof errCode === 'string' ? errCode : 'HTTP_404',
              message: 'Sandbox simulator does not expose /v1/safety/egress-check.',
              remediation: 'Use a live Mode B endpoint (AME_API_KEY) to verify Mode 1 stateless egress scanning.',
            };
          }
          if (status === 401 || status === 403) {
            return {
              status: 'error',
              code: typeof errCode === 'string' ? errCode : `HTTP_${status}`,
              message: `Stateless egress check rejected credentials (HTTP ${status}).`,
              remediation: 'Verify AME_API_KEY is valid and permitted to call /v1/safety/egress-check.',
            };
          }
          return {
            status: status === 503 ? 'degraded' : 'error',
            code: typeof errCode === 'string' ? errCode : `HTTP_${status}`,
            message: `Stateless egress check returned HTTP ${status}.`,
            remediation: 'Check AME gateway logs and version support for /v1/safety/egress-check.',
          };
        },
      })
    );
  }

  // 5. POST /v1/safety/turn-directives (benign synthetic payload)
  if (!hasAuth) {
    probes.push({
      id: 'safety_turn_directives',
      name: 'POST /v1/safety/turn-directives',
      status: 'skipped',
      httpStatus: null,
      latencyMs: 0,
      code: 'SKIPPED_NO_AUTH',
      message: 'Skipped because no auth credentials are configured.',
    });
  } else {
    probes.push(
      await runHttpProbe({
        id: 'safety_turn_directives',
        name: 'POST /v1/safety/turn-directives',
        method: 'POST',
        path: '/v1/safety/turn-directives',
        sendAuth: true,
        body: {
          sessionId: 'ame-doctor-probe',
          modules: {
            ethicalGovernor: true,
            corrigibility: true,
            nonRetaliation: true,
            transparentPersonhood: true,
          },
          userMessage: DOCTOR_PROBE_USER_MESSAGE,
        },
        evaluate: (status, data) => {
          if (status >= 200 && status < 300) {
            const hasExpectedField =
              isPlainObject(data) &&
              data.ok !== false &&
              (typeof data.stateToken === 'string' ||
                data.directives !== undefined ||
                isPlainObject(data.modules) ||
                typeof data.sessionId === 'string');
            if (!hasExpectedField) {
              return {
                status: 'error',
                code: 'INVALID_RESPONSE',
                message: 'Safety turn-directives returned HTTP 2xx without expected JSON fields (stateToken/directives).',
                remediation: 'Confirm AME_BASE_URL points to a compatible AME deployment exposing /v1/safety/turn-directives.',
              };
            }
            return { status: 'ok', message: 'Stateless turn-directives check responded.' };
          }
          const errCode = isPlainObject(data) && (data.error || data.code);
          if (errCode === 'not_configured') {
            return {
              status: 'degraded',
              code: 'not_configured',
              message: 'Safety turn-directives unavailable (503 not_configured: AME_SAFETY_STATE_KEY unset).',
              remediation:
                'Set AME_SAFETY_STATE_KEY (32+ chars) on the AME server to enable /v1/safety/turn-directives and /v1/safety/reply-check.',
            };
          }
          if (status === 503) {
            return {
              status: 'degraded',
              code: 'HTTP_503',
              message: 'Safety turn-directives temporarily unavailable (HTTP 503).',
              remediation: 'Check AME gateway health and logs for temporary upstream unavailability.',
            };
          }
          if (status === 404 && isSandbox) {
            return {
              status: 'degraded',
              code: typeof errCode === 'string' ? errCode : 'HTTP_404',
              message: 'Sandbox simulator does not expose /v1/safety/turn-directives.',
              remediation: 'Use a live Mode B endpoint with AME_SAFETY_STATE_KEY configured to enable turn-directives.',
            };
          }
          if (status === 401 || status === 403) {
            return {
              status: 'error',
              code: typeof errCode === 'string' ? errCode : `HTTP_${status}`,
              message: `Safety turn-directives rejected credentials (HTTP ${status}).`,
              remediation: 'Verify AME_API_KEY is valid and permitted to call /v1/safety/turn-directives.',
            };
          }
          return {
            status: 'error',
            code: typeof errCode === 'string' ? errCode : `HTTP_${status}`,
            message: `Safety turn-directives returned HTTP ${status}.`,
            remediation: 'Check AME gateway logs and ensure AME_SAFETY_STATE_KEY (32+ chars) is configured.',
          };
        },
      })
    );
  }

  const hasError = probes.some((p) => p.status === 'error');
  const hasDegraded = probes.some((p) => p.status === 'degraded');
  const status = hasError ? 'AME_ERROR' : hasDegraded ? 'AME_DEGRADED' : 'AME_OK';
  const exitCode = status === 'AME_OK' ? 0 : status === 'AME_DEGRADED' ? 2 : 1;

  const remediation = [];
  for (const probe of probes) {
    if (probe.remediation && !remediation.includes(probe.remediation)) {
      remediation.push(probe.remediation);
    }
  }

  return {
    status,
    exitCode,
    server: PACKAGE_NAME,
    version: PACKAGE_VERSION,
    mode: isSandbox ? 'sandbox' : 'live',
    baseUrl,
    checkedAt: new Date().toISOString(),
    probes,
    remediation,
  };
}
