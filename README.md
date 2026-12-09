# ame-mcp-server

[![npm version](https://img.shields.io/npm/v/ame-mcp-server.svg)](https://www.npmjs.com/package/ame-mcp-server)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Artificial Mind Engine (AME) MCP on mcprush](https://mcprush.com/badge/artificial-mind-engine-ame-mcp/score.svg)](https://mcprush.com/to/artificial-mind-engine-ame-mcp?ref=badge)

Official **100% MIT open-source** Model Context Protocol (MCP) stdio server (`v0.2.0`) for **Artificial Mind Engine (AME)** (`OpenAPI v1.3.0` GA, Kernel `v4.8.0`).

## Complete Open-Source MCP Server Implementation

This repository contains the complete, self-contained, zero-dependency Node.js MCP `stdio` server implementation at the repository root—intended for direct local execution (`npx` / `node`) and containerized hosting via the root `Dockerfile`:

- [`bin/ame-mcp-server.mjs`](./bin/ame-mcp-server.mjs) — CLI entrypoint (`--sandbox`, `--base-url`, `--default-domain`, `-v/--version`, `-h/--help`)
- [`src/server.mjs`](./src/server.mjs) — Complete JSON-RPC 2.0 / MCP (`2025-03-26` & `2024-11-05`) server implementation (`1,018` lines, zero runtime dependencies) exposing all 11 tools and 2 resources
- [`test/mcp-server.test.mjs`](./test/mcp-server.test.mjs) — Standalone unit and mock-HTTP integration test suite (`node --test`)
- [`Dockerfile`](./Dockerfile) — Reproducible `node:20-alpine` container build (`ENTRYPOINT ["node", "/app/bin/ame-mcp-server.mjs"]`)
- [`glama.json`](./glama.json) · [`server.json`](./server.json) · [`smithery.yaml`](./smithery.yaml) · [`package.json`](./package.json)

Just like official open-source MCP servers for Stripe, GitHub, and Notion, the entire MCP protocol server in this repository is MIT-licensed open source and communicates over HTTPS with the upstream hosted **AME Mode B REST API** (`https://artificialmind.me/ame-api/v1`) or the keyless **contract sandbox** (`https://artificialmind.me/ame-demo`) when `--sandbox` is passed. (Only the upstream hosted AME cognitive engine service is closed-source; all MCP server code here is open source.)

> **Scope & Pricing Notice**: Hosted Mode B plans (**0 signed B2B contracts today**): **Open (`$0`)** (`10K` eval turns/mo), **Pro (`$49/mo`)** (PayPal USD checkout + automatic `X-AME-API-Key` issuance at [artificialmind.me/#pricing](https://artificialmind.me/#pricing)), and **Enterprise (`$2,000+/mo`)** (VPC / custom SLAs via `help@artificialmind.me`). Keyless sandbox mode (`--sandbox`) targets `https://artificialmind.me/ame-demo` with no API key required.

---

## Why AME MCP Server?

Unlike stateless vector stores or prompt-head memory injections that mutate system prompt prefixes and invalidate provider KV caches on every turn, AME separates a **static KV-cacheable prompt prefix** from a **volatile memory and cognitive-state tail** (`Mode B Zero-Key`: `/prepare` -> your LLM -> `/settle`) while providing pre-action `ActionRiskGate` governance, one-call OAuth/MCP connector D3 memory revocation (`/connectors/{id}/revoke`), offline homeostasis (`/idle-tick`), 5-tier adaptive SLM / Hybrid MoE presets (`/v1/presets`), and outbound D4 egress checking (`/egress-check`).

## Tools (11)

| Tool | Endpoint | Purpose |
| :--- | :--- | :--- |
| `ame_list_presets` | `GET /v1/presets` | Retrieve the 5 canonical AME v4.8.0 deployment presets (`nano_on_device`, `edge_standalone`, `hybrid_edge_moe`, `mid_moe_standalone`, `frontier_full`) for 5-Tier Adaptive SLM and 2-Tier Hybrid MoE routing. |
| `ame_create_mind` | `POST /v1/minds` | Create a persistent Mind with a domain profile (`personal_agent`, `companion_chat`, `game_npc`, `counseling_coach`, `custom`) and persona. |
| `ame_list_minds` | `GET /v1/minds` | List Minds belonging to the configured API key or sandbox visitor token. |
| `ame_delete_mind` | `DELETE /v1/minds/{mindId}` | Delete a Mind and purge its stored state (`D3` erasure). |
| `ame_prepare_turn` | `POST /v1/minds/{mindId}/prepare` | Compile static cacheable prefix, volatile state tail, provider cache hints, and pre-action `ActionRiskGate` verdict. |
| `ame_settle_turn` | `POST /v1/minds/{mindId}/settle` | Settle a prepared turn with the LLM reply to update 4-path memory, homeostasis, and affect state. |
| `ame_search_memories` | `POST /v1/minds/{mindId}/memories/search` | Run turn-neutral hybrid search across stored episodic and semantic memories. |
| `ame_manage_memories` | `GET` / `POST /v1/minds/{mindId}/memories` | List stored memories or ingest external memory entries without advancing turn count. |
| `ame_idle_tick` | `POST /v1/minds/{mindId}/idle-tick` | Advance offline idle homeostasis (`D2`) and evaluate optional proactive wake-up triggers. |
| `ame_revoke_connector` | `POST /v1/minds/{mindId}/connectors/{connectorId}/revoke` | Cascade `D3` revocation of connector-scoped memories inside AME and advance `revocationEpoch` (does not delete originals on external OAuth/MCP services). |
| `ame_check_egress` | `POST /v1/minds/{mindId}/egress-check` | Scan outbound tool or message payloads for `D4` leakage markers, raw credentials, and `revocationEpoch` drift (`pass` / `redact` / `block`). |

## Resources (2)

- `ame://docs/quickstart` (`text/markdown`): Mode B Zero-Key workflow and sandbox vs. live usage.
- `ame://config/status` (`application/json`): Sanitized runtime mode, normalized `baseUrl`, `defaultDomain`, and `keyConfigured` boolean (never exposes keys or tokens).

## Quickstart

### Install via npm

```bash
npm install -g ame-mcp-server@0.2.0
```

### 1. Keyless Sandbox (Zero Config)

Run directly via `npx` without requesting an API key:

```json
{
  "mcpServers": {
    "artificial-mind-engine-sandbox": {
      "command": "npx",
      "args": ["-y", "ame-mcp-server@0.2.0", "--sandbox"]
    }
  }
}
```

### 2. Live Mode B API (`https://artificialmind.me/ame-api/v1`)

Paste into `claude_desktop_config.json` or `.cursor/mcp.json` (provision `AME_API_KEY` at [artificialmind.me/#pricing](https://artificialmind.me/#pricing)):

```json
{
  "mcpServers": {
    "artificial-mind-engine": {
      "command": "npx",
      "args": ["-y", "ame-mcp-server@0.2.0"],
      "env": {
        "AME_API_KEY": "YOUR_AME_API_KEY",
        "AME_BASE_URL": "https://artificialmind.me/ame-api/v1",
        "AME_DEFAULT_DOMAIN": "personal_agent"
      }
    }
  }
}
```

### 3. Build & Run Locally or via Docker

```bash
# Run test suite (zero dependencies, Node.js >= 20)
npm test

# Start MCP stdio server directly
npm run start:sandbox

# Or build and run with Docker
docker build -t ame-mcp-server .
docker run --rm -i ame-mcp-server --sandbox
```

## Environment Variables & CLI Flags

- `AME_API_KEY`: Mode B API key (`X-AME-API-Key`). Never commit real keys.
- `AME_BASE_URL`: Override API base URL (defaults to `https://artificialmind.me/ame-api`, or `https://artificialmind.me/ame-demo` in `--sandbox` mode; trailing `/v1` is normalized cleanly).
- `AME_SANDBOX=1` or `--sandbox`: Enable keyless sandbox mode (`X-AME-Visitor-Token` auto-generated per server instance).
- `AME_VISITOR_TOKEN`: Optional explicit sandbox visitor token (32-128 URL-safe characters).
- `AME_DEFAULT_DOMAIN`: One of `personal_agent` (default), `companion_chat`, `game_npc`, `counseling_coach`, `custom`.
- `AME_MCP_DEBUG=1`: Emit diagnostic logs to `stderr` only (`stdout` is reserved exclusively for JSON-RPC framing).

## Benchmarks & Scope

> All figures below are **self-run on own harness, not a ranking**, and governance checks are **D3/D4 self-tests, not compliance certifications**. **Mode B API is live; 0 signed B2B contracts today.**

- **AME v4.8 SLM & Hybrid MoE (Paper 2, self-run own-harness)**: Eliminates small-LLM wrapper collapse (`O5` HealthBench `46.04% -> 70.29%` [+24.25pp], `O2` Temporal `+34.45pp` vs Bare to `65.45%`, `-19.5%` O1 prompt tokens, `3.4 ms` p50 prepare, `0/550` D4 boundary leaks across 16 configurations): `$0` on-device `Gemma 4 E4B` `71.18%` (`U4` Stroop `97.50%`), `Solar Mini 4.5` `80.10%` (`$0.0176`), 2-Tier Hybrid MoE keeps `>83%` turns local (`+10.67pp`, `0` fallbacks), `Qwen4 35B-A3B` `82.97%`, and `$0.54` `AME-LoRA` doubles 1B safety (`31.25% -> 62.50%`).
- **Production Dual-Router (`Mode A`, self-run harness)**: `79.81%` on LoCoMo (`n=1,986`; Cat 1-4 `77.21%`) at `$0.0092`/answered question; `80.20%` on LongMemEval_S (`n=500`) at `$0.0381`/answered question.
- **Sealed Kernel Mode B (`v4.5.0`, separate configuration)**: `68.58%` (Claude Sonnet 5.5) and `68.23%` (DeepSeek V4.1 Flash, `$0.60` run spend, `689 ms` p50, `-49.9%` mean tokens) on LoCoMo `n=1,986`.
- **Self-Tests (Not Compliance Certifications)**: `D3` designated canary purge `0/30` (Mode A) and `0/12` (Mode B connector revocation); `D4` request string scan `0/12,109` (AME arm) and `0/550` in AME v4.8 probes.

## Research Papers & Ecosystem Links

- **Paper 2 (AME v4.8 SLM & Hybrid MoE — Zenodo DOI):** https://doi.org/10.5281/zenodo.24991140 (`v4.8.0`: https://doi.org/10.5281/zenodo.24991141)
- **Paper 2 (alphaXiv Preprint):** https://www.alphaxiv.org/abs/2612.ame-persistent-cognitive-agents-edge-models
- **Paper 1 (Foundational — Zenodo DOI):** https://doi.org/10.5281/zenodo.24652170
- **Paper 1 (alphaXiv Preprint):** https://www.alphaxiv.org/abs/2611.stateful-cognition-long-horizon-memory
- **Press Teaser & Overview:** https://artificialmind.me/press-teaser.html
- **Interactive API Manual:** https://artificialmind.me/api-manual.html
- **Keyless Contract Simulator:** https://artificialmind.me/ame-demo
- **Open Interface & Benchmark Suite Repo (SDKs, OpenAPI 1.3.0 Spec, Harnesses):** https://github.com/bearrhee/artificial-mind-engine

## License

MIT (`./LICENSE`).
