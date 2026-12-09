#!/usr/bin/env node

import {
  createAmeMcpServer,
  PACKAGE_NAME,
  PACKAGE_VERSION,
  DEFAULT_LIVE_BASE_URL,
  DEFAULT_SANDBOX_BASE_URL,
} from '../src/server.mjs';

function printHelp() {
  process.stdout.write(`${PACKAGE_NAME} v${PACKAGE_VERSION}
Official MCP stdio server for Artificial Mind Engine (AME) Mode B OpenAPI 3.1

Usage:
  ame-mcp-server [options]

Options:
  --sandbox                 Use keyless contract simulator (${DEFAULT_SANDBOX_BASE_URL})
  --base-url <url>          Override AME API base URL (default: ${DEFAULT_LIVE_BASE_URL})
  --default-domain <domain> Default Mind domain (personal_agent, companion_chat, game_npc, counseling_coach, custom)
  -v, --version             Print version and exit
  -h, --help                Print this help message and exit

Environment Variables:
  AME_API_KEY               Mode B API key for live endpoint (X-AME-API-Key)
  AME_BASE_URL              Override base URL (trailing /v1 is normalized automatically)
  AME_SANDBOX=1             Enable keyless sandbox mode (auto-generates X-AME-Visitor-Token)
  AME_VISITOR_TOKEN         Optional explicit sandbox visitor token (32-128 URL-safe chars)
  AME_DEFAULT_DOMAIN        Default domain profile (default: personal_agent)
  AME_MCP_DEBUG=1           Emit diagnostic logs to stderr only (never stdout)
`);
}

function parseArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      opts.help = true;
    } else if (arg === '-v' || arg === '--version') {
      opts.version = true;
    } else if (arg === '--sandbox') {
      opts.sandbox = true;
    } else if (arg === '--base-url') {
      const next = argv[i + 1];
      if (!next || next.startsWith('-')) {
        throw new Error('--base-url requires a URL argument');
      }
      opts.baseUrl = next;
      i += 1;
    } else if (arg.startsWith('--base-url=')) {
      opts.baseUrl = arg.slice('--base-url='.length);
    } else if (arg === '--default-domain') {
      const next = argv[i + 1];
      if (!next || next.startsWith('-')) {
        throw new Error('--default-domain requires a domain argument');
      }
      opts.defaultDomain = next;
      i += 1;
    } else if (arg.startsWith('--default-domain=')) {
      opts.defaultDomain = arg.slice('--default-domain='.length);
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }
  return opts;
}

let parsed;
try {
  parsed = parseArgs(process.argv.slice(2));
} catch (err) {
  process.stderr.write(`Error: ${err.message}\n`);
  process.exit(1);
}

if (parsed.help) {
  printHelp();
  process.exit(0);
}

if (parsed.version) {
  process.stdout.write(`${PACKAGE_VERSION}\n`);
  process.exit(0);
}

const server = createAmeMcpServer({
  sandbox: parsed.sandbox,
  baseUrl: parsed.baseUrl,
  defaultDomain: parsed.defaultDomain,
});

const handle = server.startStdio();

const shutdown = () => {
  handle.close();
};

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
