# CLAUDE.md — Chains API

## Project Overview

Chains API is a Node.js service that aggregates blockchain chain data from five external sources, maintains an in-memory index, and exposes it via a REST API (Fastify), MCP stdio server, and MCP HTTP server. No database — data is fetched from remote JSON/Markdown sources, indexed in memory, and optionally cached to disk for stale-first startup.

**Single data source per container:** `server.js` runs the REST API and the MCP HTTP server in **one process** (default `npm start` / Docker `CMD`). Both surfaces read the same module-level in-memory store (`src/store/`), and only the REST side starts the refreshers — so a container never refreshes the same public RPC endpoint twice. `index.js` (REST only) and `mcp-server-http.js` (MCP only) remain runnable standalone for local/dev use. The MCP tool surface in `mcp-tools.js` mirrors the REST read endpoints (chains, search, relations, endpoints, clients, scaling, slip44, status-pages, stats, keywords, rpc-monitor, refresher, validate, live-incidents, forum-news).

**Upstream feed services (separate deployables):** live incidents, forum news and ecosystem news do **not** come from the five data sources — they are served by three sibling Node services with their own repos, releases, and containers:

| Service | Feeds | Consumed via |
|---------|-------|--------------|
| `chains-status-news` | Chain + RPC-provider status pages → incidents, scheduled maintenance | `LIVE_INCIDENTS_URL` |
| `chains-forum-news` | Official community/governance forums, keyed by chain ID | `FORUM_NEWS_URL` |
| `chains-news` | Curated ecosystem publishers (project blogs = `primary`, news desks = `secondary`) | `WEB3_NEWS_URL` |
| `chains-client-feed` | Blockchain client releases/changelogs → hard-fork activations; client → networks index built from `GET /repositories` (research + hardware links + the curated `data/client-registry-overrides.json`, and client lineage families/links from `data/client-lineage.json`; the feed bundles no registry of its own) | `CLIENT_FEED_URL` (optional): `/forks`, `/client-releases*` proxy (dashboard Releases view + chain-drawer Clients), `get_client_releases` (with `since`/`until`) / `get_latest_release` (`/client-releases/latest`: one repo's latest version + link, hard fork, mandatory, security — advisory or notes —, flag/config changes; `null` = unknown) / `get_network_clients` / `get_client_activity` (with `lineage`) |

Forks are the one view built from **all** feeds (plus chains-client-feed when `CLIENT_FEED_URL` is set): `src/sources/forkFeeds.js` fetches each with `?fork=true` (falling back to an unfiltered fetch where a deployment rejects the param), and every service's enrichment carries the same `fork = {name, network, activationAt, activationBlock, state}` object that `src/domain/forks.js` groups on. `src/services/timeline.js` (`/timeline`, `get_timeline`) joins those forks with provider windows (`/upgrades`), non-fork client releases and news into events — hardfork / software_update / maintenance — and is the per-chain hardfork history. Whether a status event is planned work or an incident is decided in one place, `src/domain/plannedWork.js` (status OR confident class), shared by upgrades, providerStats, chainIncidents and (mirrored) the dashboard.

The wire contract shared by all three services — addressing, health/readiness, versioning, collection envelopes, error shape, WebSocket framing, timestamps, auth — is specified in [`docs/SERVICE-CONTRACT.md`](docs/SERVICE-CONTRACT.md). Read it before changing any cross-service payload.

All three are **independent git repos**, so they are often checked out next to this one in the same working tree (`chains-status-news/`, `chains-forum-news/`, `chains-news/`) — useful for cross-checking a feed's payload against a consumer here. They are versioned and released separately from this project, and the paths in this document, in `package.json`, and in `.github/workflows/` are all relative to *this* project's root.

Each is consumed on **two independent paths**, which is easy to miss:

1. **Server-side** — `src/sources/liveIncidents.js`, `src/sources/forumNews.js` and `src/sources/web3News.js` poll the feeds' REST endpoints behind a short in-memory cache, so the MCP tools (`get_live_incidents`, `get_forum_news`, `get_web3_news`) and the assistant have the same data. `forumNews.js` is WebSocket-first (lazy persistent `/ws` subscription, REST only to seed or when the socket is down); `web3News.js` is REST-only. `src/sources/forkFeeds.js` is a fourth, separate reader of all three (see above).
2. **Client-side** — the dashboard (`public/app.js`) connects to the same services' `/ws` **directly from the browser**, with the hosts hardcoded as `STATUS_NEWS_BASE` / `FORUM_NEWS_BASE` / `NEWS_BASE`. Changing a feed host therefore needs edits in *both* `config.js` (server) and `public/app.js` (dashboard).

`chains-status-news` can also stream a second-phase `status.enrichment` message per event (LLM classification: `class`, `severity`, `confidence`, `summary`, `context.actionRequired`) keyed by the raw `eventId`; the dashboard upgrades incident cards in place when it arrives. Events also carry a normalized lifecycle `status` and an `ongoing` boolean — prefer those over parsing incident text.

**Assistant (optional):** `POST /assistant/chat` runs an LLM tool-use loop (`src/services/assistant.js`) over the same tool registry, against any OpenAI-compatible server (Ollama). Disabled unless `ASSISTANT_LLM_URL` is set; an optional fallback provider (`ASSISTANT_FALLBACK_LLM_URL`) takes over mid-run when the primary fails. The dashboard consumes it via a floating chat overlay (corner button, available on every view); the harness disambiguates mainnet/testnet and live-vs-static questions, asking the user back when unclear.

## Quick Reference

```bash
npm install          # Install dependencies (Node >=22.15 required)
npm start            # Start combined server: REST API (3000) + MCP HTTP (3001), one process
npm run start:rest   # Start ONLY the REST API on port 3000 (node index.js)
npm run dev          # Start combined server with --watch for auto-reload
npm run mcp          # Start MCP stdio server
npm run mcp:http     # Start ONLY the MCP HTTP server on port 3001
npm test             # Run all tests (vitest run)
npm run test:watch   # Run tests in watch mode
npm run test:coverage # Run tests with v8 coverage report
npm run lint         # ESLint on src/
npm run openapi      # Regenerate public/openapi.json from the route schemas
```

**Dashboard:** `public/` is a dependency-free vanilla-JS dashboard (no build step, no framework). The running server mounts it at **`/ui/`** — not `/` (which returns the API info JSON), so browse `http://localhost:3000/ui/`. The same directory is published to GitHub Pages by `static.yml`, which is how it reaches production; a dashboard-only change still needs a release to appear on the Pages site.

**API docs:** Every route's JSON Schema feeds `@fastify/swagger` — interactive Swagger UI at `/docs`, raw spec at `/openapi.json`. Routes are auto-tagged by path (no per-route `tags` needed). `npm run openapi` writes `public/openapi.json`; CI regenerates it for the GitHub Pages reference (`/api-docs.html`, Redoc) and fails the build if the committed copy is stale.

## Architecture

The codebase is organized into a layered `src/` structure. Legacy root-level files (`dataService.js`, `index.js`, `mcp-tools.js`, etc.) remain as thin facades that re-export from `src/` so older imports and tests keep working.

```
External HTTP sources
        ↓
src/transport/fetch.js          ← proxy-aware fetch wrapper
        ↓
src/sources/{l2beat,slip44,defillama,growthepie}.js ← per-source parsers / fetchers
        ↓
src/store/                      ← in-memory index + disk cache
  ├─ indexer.js                 (build indexed.byChainId / byName / all)
  ├─ queries.js                 (search, getChain, getRelations, …)
  ├─ cache.js                   (stale-first disk persistence)
  └─ snapshot.js                (export / reload coordination)
        ↓
src/domain/                     ← pure business logic
  ├─ relations.js               (l2Of, testnetOf, parentOf, mainnetOf)
  └─ keywords.js                (search keyword index)
        ↓
src/services/                   ← background tasks
  ├─ chainRefresher.js          (unified rolling RPC + L2BEAT refresher)
  ├─ rpcHealth.js               (RPC liveness checks)
  ├─ l2beatRefresher.js         (legacy shim → chainRefresher)
  ├─ validation.js              (21 cross-source validation rules)
  ├─ assistant.js               (LLM tool-use harness for /assistant/chat)
  ├─ assistantTools.js          (mcp-tools → OpenAI tools adapter + AJV arg validation)
  └─ loader.js                  (initial data load)
        ↓
src/http/                       ← Fastify routes
  ├─ app.js                     (Fastify factory)
  └─ routes/*.js                (one file per resource)
```

## Tech Stack

- **Runtime:** Node.js >=22.15, ES Modules (`"type": "module"`)
- **HTTP:** Fastify v5 (REST API), Express v5 (MCP HTTP server)
- **MCP SDK:** `@modelcontextprotocol/sdk` v1.26+
- **Logging:** pino structured JSON logs (no `console.*` in src/)
- **Validation:** AJV via Fastify's JSON Schema, with `ajv-errors` for friendly messages
- **Testing:** Vitest v4 with `@vitest/coverage-v8`, `fast-check` for property-based fuzz tests
- **Linting:** ESLint v10 (`eslint.config.js`, flat config)
- **CI/CD:** GitHub Actions — lint, tests and OpenAPI check on pull requests; Argo builds the image; SonarQube scans main every night (https://sonar.johnaverse.cc)
- **Containerization:** Docker (node:22-alpine, pinned by digest), Docker Compose

## Data Sources

1. **TheGraph Networks Registry** — Network/subgraph endpoint data
2. **Chainlist** — RPC endpoint lists (`rpcs.json`)
3. **Chain ID Network** — Basic chain metadata (`chains.json`)
4. **SLIP-0044** — Coin type registry (parsed from Markdown table)
5. **L2BEAT** — L2 classification (stage, category, stack, DA layer, TVS, activity); live API (`api.ethbeat.org`, L2BEAT's new name) with checked-in fallback at `data/l2beat-fallback.json` (regenerate with `node scripts/refresh-l2beat-fallback.mjs`); `data/l2beat-chain-map.json` overrides the chain ID L2BEAT states. The project record attached to a chain (`l2Beat`) carries all L2BEAT says about it (risks, review state, badges, host chain, …). The rest of their data (history of value secured and activity, tokens, contracts, transfers between chains, DeFi and CROPS reviews) is `src/sources/l2beatData.js`: **our own copy, never a pass-through**. A collector started in `app.js` (and by the standalone MCP entry points) reads one dataset at a time on its own schedule (`L2BEAT_COLLECT_INTERVAL_MS` apart, 429 pauses it, a failed read keeps the last copy and backs off), normalizes it into our format (histories as daily columns: read in full the first time and weekly, the last 30 days merged in between) and keeps it in memory and under `L2BEAT_COLLECT_DIR`. The readers are synchronous and only look at the copy: a visitor's request never reaches L2BEAT and never changes what is collected. Not collected yet is 503 (`L2BeatDataUnavailable`), nothing at L2BEAT is 404; it never degrades `/health`. History, tokens and contracts are collected for current layer 2s and 3s only. Served at `/scaling/history`, `/scaling/:id/{history,tokens,contracts}`, `/scaling/projects`, `/interop/*`, `/reviews/*`, by the `get_l2beat_data` MCP tool, and by `public/l2beat.js` on the dashboard, **on a network's profile only** (the overview, the Networks table, the chain drawer and the Relationships view show nothing from L2BEAT). Tests fill the copy with `collectAll` from `tests/fixtures/l2beatData.js` after `_resetL2BeatDataForTests()`. Credit L2BEAT on any new surface
6. **DefiLlama** — static chain metadata attached as `defillama` (website, X/Twitter, GitHub orgs, CoinGecko/CMC ids, categories, parent chain, deprecation), joined by chainId; keyless `/config` endpoint with checked-in fallback at `data/defillama-fallback.json` (regenerate with `node scripts/refresh-defillama-fallback.mjs`). Supplementary: it never degrades `/health`
7. **Network research** — static, checked-in dataset `data/network-research.json` (no fetch), converted once from the network research and verification workbook: per-chain `family`, node/client `repositories` (normalized `kind`), `papers`, sourced `features`, each with `status`/`audit`/`evidence`; only checked/partial, non-unresolved items. `src/sources/networkResearch.js` stamps `family` (free text, ~2,000 distinct labels, so the `?family=` filter on `/chains` and `get_chains` is a case-insensitive substring match) and applies the 17 website corrections (a different registrable domain, or a missing site) to `infoURL` only while the registry still lists the replaced site (`infoURLSource: 'research'`, original in `registryInfoURL`). The full `research` block is served only by `getChainDetail` (`/chains/:id`, `get_chain_by_id`), and only when it has at least one item — never on the list or search projections, which would grow by ~2MB. Stale-first boot re-runs the attach pass on the loaded snapshot (`loader.js`). To update it, regenerate the JSON from a new workbook export and commit it
8. **Forum research** — static, checked-in `data/forum-research.json` (no fetch), converted from the network forum links export: per chain, the audited `forums[]` the research tied to it (`type`, `relationship`, `scope`, `access`, `activity`, `verification`, `evidence`); only confirmed/qualified records, repurposed destinations dropped. Loaded by the same `networkResearch.js` module and merged into the `research` block as `forums` (+ `forumsCheckedAt`), so it too is served only on `/chains/:id` / `get_chain_by_id`. **It never feeds `forumUrl` or `data/forums.json`**: that curated registry is what `chains-forum-news` polls (and it also picks up every `forumUrl` the `/chains` list exposes), so promoting research forums into it means more boards polled and more LLM enrichment — a deliberate, separate change
9. **Node hardware research** — static, checked-in `data/node-hardware.json` (no fetch), converted from the node hardware requirements export: per chain, documented sizing `profiles[]` (role × tier × client, `scope` exact-network vs project-family, `deployment`, `verification`) each with `requirements[]` in the publisher's **original units** — never convert GB/GiB, Mbps/MB/s or cores/vCPU, and never render a missing component as zero. The **full list**: all ~3,100 researched networks — those with no profile keep the research `status` (`not_found` / `inaccessible`), `notes` and the `sources` it read, which `get_node_requirements` relays as `researchNotes` / `sourcesChecked` — and every profile, `unresolved` ones included (sorted last and labelled unverified by the tool). A profile with `requiredWhen` is an extra component (OP Mainnet's l2geth for pre-Bedrock state) and is kept even with no `requirements` when its `sizing` is `not_established` (the old import dropped every requirement-less profile); `snapshotArtifact` sizes are downloads, and `dependencies[]` are other services (L1 RPC, blob archive). The tool de-duplicates `dependencies` across the returned profiles. Same loader module, merged into the `research` block as `hardware: { identityStatus, checkedAt, profiles }` on `/chains/:id`. **Not rendered in the dashboard** (by decision): it exists so the assistant / MCP clients can answer "what do I need to run a node for X". The LLM path is the dedicated `get_node_requirements` tool (compact, role/level filters, requirements rendered as strings with the published unit, plus a `software` block: research `repositories` and the clients observed live on the chain's RPC endpoints via `clientsView`), because the assistant truncates tool results at `ASSISTANT_TOOL_RESULT_MAX_CHARS` (8000) and a full chain detail with 25 profiles runs past that; `get_chain_by_id` strips `research.hardware` and points to the tool
10. **Communication channel research** — static, checked-in `data/channel-research.json` (no fetch), converted from the network communication channels export: per chain, the public Discord / Telegram / X / email / Slack / other routes a primary project source links (`platform`, `mode`, `relationship`, `scope`, `access`, `invitation`, `verification`, `evidence`), sorted exact-network and official first; only confirmed/qualified records, repurposed links dropped, URLs limited to http(s) and `mailto:`. Same loader module, merged into the `research` block as `channels` (+ `channelsCheckedAt`) on `/chains/:id`. Nothing was joined or contacted, so it is a discovery list, never proof a channel is active or answered. `get_chain_by_id` sends at most 12 compacted channels (each platform gets a slot before any repeats, so one platform can't fill the cap) plus `channelsTotal` and per-platform `channelsByPlatform` (a chain can list 40+, past the assistant's tool-result cap); the dashboard drawer shows 8 and reveals the rest with a "Show N more" button
11. **growthepie** — Ethereum L2 fundamentals, fees, economics, blockspace and DA usage from the public growthepie API (`src/sources/growthepie.js`), ~26 chains joined by EVM chain ID. Not part of the main load: eight files each re-read on their own cadence by a background timer started in `app.js` (and lazily by the async reads, for the MCP-only process); a failed file keeps its last copy, a never-read one is served from `data/growthepie-fallback.json` (`node scripts/update-growthepie-fallback.mjs`). **Attribution to growthepie is required by their usage rules** — every response carries `attribution`; keep it on any new surface. Served at `/l2-metrics*`, as the compact `l2Metrics` block on `getChainDetail` (sync and fetch-free, so tests never hit the network) and via the `get_l2_metrics` MCP tool. Supplementary: it never degrades `/health`
12. **web3icons** — network icons (MIT, `0xa3k5/web3icons`) attached as `icon` (`id`, `url`, per-variant `variants` URLs, `source`), joined by chainId from its `networks.json`; live file with checked-in fallback at `data/web3icons-fallback.json` (regenerate with `node scripts/refresh-web3icons-fallback.mjs`). The icon file is the entry's `filePath`, not its id (Sepolia is drawn with `network:ethereum`, Shibarium with `token:SHIB` from the tokens directory). `indexWeb3IconsSource` refuses a listed icon when the two names share no distinctive word (reused chain IDs: 10001 is EthereumPoW there, Smart Bitcoin Cash Testnet here); a chain web3icons does not list borrows one, marked `inheritedFrom` + `via` — `testnetOf` (its main network) or `family` (its research family, only when the family's listed chains share one icon; a non-testnet must also share a name word with the lender, since a family can be a stack like "OP Stack"). Only a direct match adds 'web3icons' to `sources`. SVGs are served from `WEB3ICONS_SVG_BASE_URL` (jsDelivr by default), never proxied. DefiLlama's names count toward name agreement only when they agree with the registry's own (it is joined by chain ID unchecked). The dashboard draws the icon beside the name in the Networks table, the chain drawer and the profile page (`chainIcon()` in `public/app.js`): `/summary` ships the URL alone as `icon`, and the `/ui` CSP's `img-src` allows that URL's origin (derived from the env var in `src/http/app.js`; keep `scripts/verify-ui-csp.mjs` in step). Supplementary: it never degrades `/health`

13. **OP superchain-registry** — the chain list (`chainList.json`) of `ethereum-optimism/superchain-registry`, whose `superchain/configs/<network>/<chain>.toml` hold each listed chain's `[hardforks]` activation times (`src/sources/superchainRegistry.js`). Not part of the main load and not attached to chains: `GET /repositories` links the repository to every listed chain the registry knows (`kind: 'other'`, `source: 'superchain-registry'`, the chain's config file as evidence), so chains-client-feed's fork-source search finds a node-reported activation time in the chain's own config when its op-geth fork holds none. The list is read again every `SUPERCHAIN_REGISTRY_REFRESH_MS` (timer started in `app.js`), with checked-in fallback `data/superchain-registry-fallback.json` (`node scripts/refresh-superchain-registry-fallback.mjs`); a failed read keeps the last list, and a changed list rebuilds the `/repositories` response. The registry override marks the repository `poll: false`: it is never polled for releases. Supplementary: it never degrades `/health`
14. **Source availability research** — static, checked-in `data/source-research.json` (no fetch): per reviewed network, `status` (`open_source` / `open_stack` / `closed_source` / `unknown`), the `software` it runs and the `basis` a reader can check, from a review of the live networks with no client repository linked (their sites, docs, GitHub/GitLab organisations, node-setup guides and RPC client strings). `getSourceStatus` (`src/sources/networkResearch.js`) ranks a public repository first: a research repository link whose client registry review role is `client` / `client-fork` / `node-packaging` (or, unreviewed, whose kind is node / execution / consensus / rollup / packaging), after the review's `exclude` / `keep` / `drop` / `add` (an `add` without a role counts by the kind given per chain), or the chain's file in the OP superchain-registry, makes it `open_source`; otherwise a linked repository the review marks `binaries: true` (a binary distribution, not the source tree) makes it `closed_source`; otherwise the review's status; otherwise `unknown`. Every chain projection carries `sourceStatus` (`/chains?source=` filters on it; the list memo is keyed on the superchain list's version too), and `getChainDetail` adds the full `source` block. Add a reviewed network by adding its entry; linking a node repository in the research makes it `open_source` without one
15. **Post-quantum cryptography research** — static, checked-in `data/pqc-research.json` (no fetch): per network (EVM or not), `status` (`supported` / `partial` / `planned` / `discussed` / `not_supported`), a `summary`, `since`, `evidence` links and `schemes[]` (`scheme` in standard names, `family`, `use`, `stage`), classified from the forum, news and client-release archives and the networks' own docs, proposals and release notes. `src/sources/pqcResearch.js` maps it onto chains through each network's `chainIds` (only the network's own chain ids, mainnet and testnets; a chain no network claims is `unknown`). Every chain projection carries `pqcStatus` (`/chains?pqc=` filters on it; the list memo is keyed on the dataset date), `getChainDetail` adds the `pqc` block, `/pqc` lists every network (filters `status`, `scheme`) `/pqc/:id` adds `recentPosts`, and `/pqc/discussions` groups every PQC forum and news post by chain (with its status, counts and latest posts; `?since=`). Posts come from the feeds' `topic=pqc` filter, which chains-forum-news and chains-news answer from their **whole MariaDB archive** (`src/sources/topicNews.js`, cached 5 min; the pattern `PQC_TERMS` is mirrored in each feed's `src/topics.js`); a feed without the filter (400) falls back to matching the posts held in memory. `getForumNews` / `getWeb3News` and the `get_forum_news` / `get_web3_news` tools take the same `topic`. MCP: `get_pqc_status`. Dashboard: `/summary` ships `pqc` per chain (omitted when `unknown`), so the Networks view filters on it (chips, plus a Post-quantum column shown while filtering or sorting on it); the chain drawer and profile page render `/pqc/:id`; the Overview's two PQC cards read `/pqc` (readiness per status, each bar filtering Networks) and `/pqc/discussions`. `not_supported` means reviewed with nothing found: a network entry saying why (a mention that was not about the chain's own cryptography), or the `screened` chain ids written by `node scripts/pqc-screen.mjs --write`, which reads every live chain's website, lists the sites naming a post-quantum term for review (classify each into `networks`) and records the clean ones; unreachable sites stay `unknown`. Add or update a network by editing its entry; rerun the screen after adding networks so new chains get reviewed
16. **Cryptographic primitives research** — static, checked-in `data/crypto-research.json` (no fetch; reference data, no route reads it). `networks[]`: per network or stack (stable `id`), `accountSignatures`, `consensusSignatures`, `hashes`, `transport` (node-to-node encryption), `zkProofs`, `pqcStatus`, `sources` and `confidence`, with `verified[]` recording each claim checked against a fetched source, pinned to a commit where it is code (`confirmed` / `corrected` / `unconfirmed`); `repo-*` rows are networks running their own node implementation, described from that repository's code. `chainIds` on a network lists chains reviewed directly. `chains[]` links every other chain that has a client repository in `data/network-research.json` to a network: `basis` `repository` (the repository's fork parent, module path or direct dependencies name the stack), `repository-review` (its code was read) or `relation` (testnet/mainnet of a reviewed chain), with the repository, commit, `evidence` links and, for Ethereum execution-client forks, the `client` and `consensusEngine`. `unassigned[]` lists the chains whose repositories are not node software or could not be read, with the reason. A chain id appears once across `networks[].chainIds` and `chains[]`. Chains with no repository in the research are not covered.

Source URLs are configurable via `DATA_SOURCE_*` environment variables (see `config.js`).

## Testing

**Framework:** Vitest with globals enabled (no explicit imports needed for `describe`, `it`, `expect`).

```
tests/
├── unit/
│   ├── store/         (indexer, cache, queries)
│   ├── sources/       (l2beat, slip44)
│   ├── services/      (chainRefresher, l2beatRefresher, validation)
│   ├── domain/        (relations)
│   ├── http/          (admin, metrics, helpers)
│   ├── transport/     (fetch)
│   ├── dataService.test.js   (legacy facade)
│   └── index.test.js          (legacy facade)
├── integration/       (full API + api.fuzz.test.js property tests)
├── fixtures/          (shared test data)
└── helpers/           (test utilities)
```

**Conventions:**
- New tests live under `tests/unit/<layer>/` matching the source path
- Test timeout: 30 seconds (configured in `vitest.config.js`)
- Coverage target: ≥80% line coverage (a target: `npm run test:coverage` shows it, no check enforces it)
- All tests must pass before Docker image is built in CI

**Running a single test file:**
```bash
npx vitest run tests/unit/store/indexer-l2beat.test.js
```

## Code Conventions

- **ES Modules only** — `import`/`export`, not `require`
- **No build step** — source files run directly with Node
- **Config via environment** — all tunables go through `config.js` with typed parsing
- **Structured logging** — `import { logger } from '../util/logger.js'`; never `console.log` in `src/`
- **Schema-first routes** — every Fastify route declares a JSON Schema for `querystring`/`params`/`body`; typos like `?tags=` (vs `?tag=`) return 400
- **Rate limiting** — global, search, and reload endpoints each have separate limits
- **Operator routes** — a route that changes what the service holds, or exists for operators and not visitors, is registered through `src/http/routes/operations.js` so it moves to the admin port with `ADMIN_PORT`; add its path to `OPERATOR_PATHS`. A public route must never trigger an upstream call on request (SERVICE-CONTRACT §10)

## Environment Variables

Copy `.env.example` to `.env` for local configuration. Key variables:

| Variable | Default | Purpose |
|----------|---------|---------|
| `PORT` | `3000` | REST API port |
| `MCP_PORT` | `3001` | MCP HTTP server port |
| `ADMIN_PORT` | (none) | Admin listener (`src/http/adminApp.js`): set, `POST /reload`, `GET /export` and `GET /metrics` are served on this port alone and `PORT` answers 404 for them. `ADMIN_HOST` is its host. `ADMIN_TOKEN` is what `/reload` asks for in `x-admin-token`: required on the admin port (404 while unset), and on `PORT` too once set |
| `CORS_ORIGIN` | `*` | Allowed CORS origins |
| `PROXY_URL` | (empty) | HTTP/HTTPS proxy URL |
| `DATA_CACHE_ENABLED` | `true` | Enable disk caching |
| `DATA_CACHE_FILE` | `.cache/chains-api-data.json` | Cache file path |
| `LOG_LEVEL` | `info` | pino log level |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | (empty) | OpenTelemetry tracing (`src/util/telemetry.js`): OTLP/HTTP collector; empty = off. Server spans for REST and MCP requests, and the outbound HTTP / JSON-RPC / model / database calls made inside them; background jobs are one span each. No client address, raw path, query, body, prompt or key goes on a span. Also `OTEL_SERVICE_NAME`, `OTEL_TRACES_SAMPLER_ARG`, `OTEL_SDK_DISABLED` |
| `CHAIN_REFRESHER_TICK_MS` | `1000` | Unified refresher tick interval |
| `DATA_SOURCE_L2BEAT_API` | `https://api.ethbeat.org/v1/projects?isArchived=false` | L2BEAT endpoint |
| `L2BEAT_DATA_MAX_AGE_MS` | `1209600000` | `/health` is `degraded` when the L2BEAT data served is older than this (14 days) |
| `L2BEAT_FETCH_TIMEOUT_MS` | `10000` | L2BEAT live fetch timeout |
| `L2BEAT_COLLECT_INTERVAL_MS` | `2000` | Pause between two requests of the L2BEAT collector (`src/sources/l2beatData.js`); `L2BEAT_COLLECT_ENABLED=false` turns it off, `L2BEAT_COLLECT_DIR` is its copy on disk |
| `RPC_MONITOR_LOOP` | `false` | Enable continuous RPC monitoring (legacy; superseded by chainRefresher) |
| `SOURCE_FETCH_MAX_RETRIES` | `3` | Attempts per source fetch before it's treated as failed |
| `SOURCE_FETCH_RETRY_BASE_MS` | `500` | Backoff base for source-fetch retries (`base × 2^(attempt-1)`) |
| `SOURCE_REFRESH_INTERVAL_MS` | `900000` | Self-heal interval: re-fetch sources if any failed to load (0 disables) |
| `RPC_DEAD_AFTER_MS` | `259200000` | How long every endpoint of a chain must fail (nothing answering) before validation rule 18 reports it |
| `CLIENT_FEED_CACHE_MAX_BYTES` | `33554432` | Total size of client-feed responses kept in memory (oldest evicted first, besides the 200-entry cap) |
| `REGISTRY_MAX_AGE_MS` | `21600000` | Reload the chain registries once they are this old, so the learned index follows upstream (0: reload only on failure) |
| `FETCH_POOL_MAX_AGE_MS` | `600000` | Replace fetch's connection pools this often (`src/transport/connectionPools.js`): through Node 22 a pool is kept for every host ever contacted (~26 KB each, ~3,400 RPC hosts), which filled the heap. 0 keeps them; values under a minute run as a minute |
| `ASSISTANT_LLM_URL` | (empty) | OpenAI-compatible LLM server (e.g. Ollama `http://localhost:11434`); empty disables the assistant |
| `ASSISTANT_LLM_API_KEY` | (empty) | Bearer token for key-protected LLM servers (OpenAI, OpenRouter, …) |
| `ASSISTANT_MODEL` | `qwen3` | Model name for `/v1/chat/completions` |
| `ASSISTANT_TOPIC_GUARD` | `true` | Pre-classification call that refuses off-topic questions before the tool loop |
| `ASSISTANT_FALLBACK_LLM_URL` | (empty) | Optional backup LLM server; runs switch to it (sticky) when the primary fails |
| `X402_ENABLED` | `false` | x402 pay-per-call for MCP tools (`src/auth/x402.js`): with `X402_PAY_TO`, `X402_NETWORK`, `X402_PRICE_USD`, `X402_FACILITATOR_URL`; payers connect to `/mcp/pay` (`/mcp` keeps the licence 401); requests to `X402_DOMAINS` (default `PUBLIC_ORIGIN`'s host) are always charged, and any other request is free only when it reached the pod straight from a private address with no Cloudflare or proxy header (fail-closed: in-cluster calls are free, unknown origins pay); payments are recorded in the shared `x402_payments` ledger, and a settlement whose outcome is lost is withheld and recovered with the same payment (on-chain check via `src/auth/x402Chain.js`, through `X402_RPC_URLS` when set, else the registry's healthy endpoints), never asked for again; licensees never pay |
| `LIVE_INCIDENTS_URL` | `https://chains-status-news.johnaverse.cc` | Live incident feed used by the `get_live_incidents` tool |
| `FORUM_NEWS_URL` | `https://chains-forum-news.johnaverse.cc` | Forum/governance news feed used by the `get_forum_news` tool |

See `config.js` and `.env.example` for the full list.

## CI/CD Pipeline

GitHub Actions workflows in `.github/workflows/`:

1. **`docker-build.yml`** — On pull requests: runs `npm ci`, `npm run lint`, `npm run test:coverage` and checks that `public/openapi.json` is up to date
2. **`static.yml`** — Deploys `public/` to GitHub Pages on push to main

**Quality targets:** Coverage ≥80%, duplication ≤3%, no critical security vulnerabilities.

## Releasing / Deploying

Merging to `main` does **not** deploy. Flux rolls out only when a **new** semver tag appears, and the cluster's Argo release workflow derives that tag from `package.json` — so if the version already equals the latest tag, a merge produces no tag and nothing ships. Cutting a release:

1. Bump `version` in `package.json` (`npm version patch --no-git-tag-version`).
2. Run **`npm run openapi`** and commit the result. `public/openapi.json` embeds `pkg.version`, and `docker-build.yml` regenerates it and **fails the build** if the committed copy differs — so every version bump also changes that file.
3. Open a PR: `main` is branch-protected, so a direct `git push origin main` is rejected. Merge it, and the Argo release workflow tags the merge `vX.Y.Z` → Docker image (built only for the tagged commit) → Flux.

Note the two deploy paths move at different speeds: `static.yml` publishes the dashboard as soon as `main` moves, while API/MCP changes wait on the image build plus Flux reconciliation. A `/ui/` fix can therefore be live while the API is still on the previous version.

## Docker

```bash
docker compose up             # Start both REST API and MCP HTTP server
docker compose up chains-api  # Start only the REST API
```

Services: `chains-api` (port 3000) and `chains-api-mcp` (port 3001). Both have health checks on `/health`.

## API Endpoints (REST)

| Method | Path | Description |
|--------|------|-------------|
| GET | `/` | API info |
| GET | `/health` | Per-source freshness + per-refresher status + overall `ok`/`degraded`/`down` |
| GET | `/sources` | Data source loaded state |
| GET | `/chains` | All chains (optional `?tag=`, `?family=`, `?source=`, `?pqc=`) |
| GET | `/chains/:id` | Chain by ID, plus its `research` block |
| GET | `/pqc` | Post-quantum cryptography readiness per network (`?status=`, `?scheme=`) |
| GET | `/pqc/:id` | One chain's PQC block plus recent PQC forum/news posts |
| GET | `/search?q=` | Search chains |
| GET | `/endpoints` | All endpoints |
| GET | `/endpoints/:id` | Endpoints by chain |
| GET | `/relations` | All chain relations |
| GET | `/relations/:id` | Relations by chain |
| GET | `/relations/:id/graph` | Relation subgraph for chain |
| GET | `/slip44` | All SLIP-0044 coin types |
| GET | `/slip44/:coinType` | Coin type by ID |
| GET | `/scaling` | L2BEAT projects |
| GET | `/scaling/:id` | L2BEAT project by chain ID |
| GET | `/scaling/status` | L2BEAT refresh status, and the collector's progress (`collector`) |
| GET | `/scaling/projects` | Every project L2BEAT tracks, current and archived |
| GET | `/scaling/history`, `/scaling/:id/history` | Value secured and activity per day, all layer 2s and 3s or one network (`?range=30d\|90d\|1y\|max`) |
| GET | `/scaling/:id/tokens`, `/scaling/:id/contracts` | Tokens behind a network's value secured; its contracts |
| GET | `/interop/chains`, `/interop/chains/:id`, `/interop/bridges` | Transfers between chains, last 24 hours |
| GET | `/reviews/defi`, `/reviews/crops` (`/:id` for one) | L2BEAT's DeFi and CROPS reviews |
| GET | `/l2-metrics` | growthepie L2 metrics, every covered chain (compact) + all-L2 aggregate |
| GET | `/l2-metrics/:chainId` | One chain from growthepie in full (`?series=false` drops daily history) |
| GET | `/l2-metrics/da` | Data-availability layers (blobs, Celestia, EigenDA) |
| GET | `/l2-metrics/eth-supply` | ETH supply and issuance |
| GET | `/l2-metrics/status` | growthepie per-file freshness |
| GET | `/status-pages` | Curated operator status/incident pages (chains + coins) |
| GET | `/status-pages/:id` | Status page for a chain (by chainId) |
| GET | `/status-pages/symbol/:symbol` | Status page for a coin not keyed by chainId (e.g. `SOL`) |
| GET | `/clients` | Execution-client registry |
| GET | `/clients/:id` | Client by id |
| GET | `/rpc-monitor` | RPC health results |
| GET | `/rpc-monitor/:id` | RPC results by chain |
| GET | `/keywords` | Indexed search keywords |
| GET | `/stats` | Aggregate counts: totals by tag, plus `byStatus` / `activeChains` / `deprecatedChains` and RPC health |
| GET | `/summary` | Slim dashboard projection (chains + L2BEAT headline), ETag/304 |
| GET | `/validate` | Run 21 cross-source validation rules |
| GET | `/validate/summary` | The validation counts alone (what the dashboard reads) |
| GET | `/validate/incidents` | Contradictions in the copy of the live incident feed the service holds; never fetches |
| GET | `/export` | Export cached data (admin port only when `ADMIN_PORT` is set) |
| GET | `/metrics` | Prometheus exposition (counters + gauges; admin port only when `ADMIN_PORT` is set) |
| GET | `/refresher` | Unified refresher cursor + queue depth |
| GET | `/assistant` | Assistant availability probe (`{enabled, model}`) |
| POST | `/assistant/chat` | LLM chat over the registry + live incidents (stateless; 200 inline or 202 + job id for slow runs) |
| GET | `/assistant/chat/:jobId` | Poll an async assistant job (running/done/error) |
| GET | `/docs` | Interactive API reference (Swagger UI) |
| GET | `/openapi.json` | OpenAPI 3 specification (machine-readable) |
| POST | `/reload` | Reload all data sources (admin port only, with `ADMIN_TOKEN`, when `ADMIN_PORT` is set) |

## Common Tasks

**Add a new API endpoint:** Create or edit a file in `src/http/routes/`, declare the JSON Schema, register the route. Add tests in `tests/unit/http/` and/or `tests/integration/api.test.js`.

**Add a new MCP tool:** Define schema and handler in `mcp-tools.js`. Both MCP servers (`mcp-server.js`, `mcp-server-http.js`) consume tools from this shared module, and `src/services/assistantTools.js` adapts the same registry into OpenAI tool definitions for the assistant — so a new tool reaches all three surfaces at once. Tool *descriptions* are prompt surface: the assistant relies on them (plus the rules in `buildSystemPrompt`) to pick a tool, so state what a field means and when to use it.

**Sizing tool responses:** the registry holds ~3000 chains, and dumping a full collection into an LLM's context makes it lose track of totals. List-style tools therefore return a **capped sample plus honest counts** — `get_chains` defaults to 50 (max 200) and returns `totalMatched` / `count` / `truncated`, and its description tells the model to say it is showing a subset. Keep that shape for any new collection tool, and put exact aggregates in `get_stats` (which reports `totalChains`, `byStatus`, `activeChains`, `deprecatedChains` and RPC health) rather than making the model count rows.

**Add a new data source:** Add a fetcher under `src/sources/`, an indexer pass in `src/store/indexer.js`, wire it into `src/services/loader.js`, expose any user-facing data via a new route in `src/http/routes/`. Update `config.js` for the source URL and add tests under `tests/unit/sources/` and `tests/unit/store/`.

**Modify environment config:** Edit `config.js` using the existing `parseIntEnv`/`parseStringEnv`/`parseBooleanEnv` helpers. Update `.env.example` with the new variable and default.

**Add a validation rule:** Add the rule to `src/services/validation.js`, increment the rule count in tests, expose a per-rule counter via `src/util/metrics.js` so `/metrics` tracks it.
