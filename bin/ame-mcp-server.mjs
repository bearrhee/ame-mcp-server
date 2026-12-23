#!/usr/bin/env node

import {
  createAmeMcpServer,
  runAmeDoctor,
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
  ame-mcp-server doctor [--sandbox] [--base-url <url>] [--json]

Commands:
  doctor                    Probe auth config, /v1/health, /v1/readyz, and /v1/safety/* (exit: 0 OK, 2 DEGRADED, 1 ERROR)

Options:
  --sandbox                 Use keyless contract simulator (${DEFAULT_SANDBOX_BASE_URL})
  --base-url <url>          Override AME API base URL (default: ${DEFAULT_LIVE_BASE_URL})
  --default-domain <domain> Default Mind domain (personal_agent, companion_chat, game_npc, counseling_coach, custom)
  --json                    Emit machine-readable JSON output (doctor subcommand)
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

function formatDoctorReport(report) {
  const lines = [
    `${report.status} (${report.server} v${report.version}, mode=${report.mode})`,
    `Target: ${report.baseUrl}`,
    '',
  ];
  for (const probe of report.probes) {
    const tag = probe.status.toUpperCase().padEnd(8, ' ');
    const statusInfo = probe.httpStatus !== null ? ` [HTTP ${probe.httpStatus}]` : '';
    const timing = probe.latencyMs > 0 ? ` (${probe.latencyMs}ms)` : '';
    lines.push(`  ${tag} ${probe.name}${statusInfo}${timing}: ${probe.message}`);
  }
  if (report.remediation.length > 0) {
    lines.push('', 'Remediation:');
    for (const item of report.remediation) {
      lines.push(`  - ${item}`);
    }
  }
  return `${lines.join('\n')}\n`;
}

function scrubEnvSecrets(text) {
  let out = String(text ?? '');
  for (const raw of [process.env.AME_API_KEY, process.env.AME_VISITOR_TOKEN]) {
    const secret = String(raw ?? '').trim();
    if (secret.length >= 4 && out.includes(secret)) {
      out = out.split(secret).join('[REDACTED]');
    }
  }
  return out;
}

function parseArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === 'doctor' && !opts.command) {
      opts.command = 'doctor';
    } else if (arg === '-h' || arg === '--help') {
      opts.help = true;
    } else if (arg === '-v' || arg === '--version') {
      opts.version = true;
    } else if (arg === '--sandbox') {
      opts.sandbox = true;
    } else if (arg === '--json') {
      opts.json = true;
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

if (parsed.command === 'doctor') {
  try {
    const report = await runAmeDoctor({
      sandbox: parsed.sandbox,
      baseUrl: parsed.baseUrl,
    });
    if (parsed.json) {
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    } else {
      process.stdout.write(formatDoctorReport(report));
    }
    process.exit(report.exitCode);
  } catch (err) {
    process.stderr.write(`Error: ${scrubEnvSecrets(err?.message || err)}\n`);
    process.exit(1);
  }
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
