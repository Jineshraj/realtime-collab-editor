# Hybrid AI-Enabled Mock Coding Interview Platform — Master Plan v7.3

**Goal** — Practice a timed coding interview in the browser, then get feedback grounded in test results. In a debugging round, use the built-in assistant or connect a local coding agent through an empty folder.

**What changed in v7.3** — SQLite now stores room state, grading and quotas. The public runner moves to a dedicated VM. Folder sync uses exact revisions, AI generation requires an explicit action and public release follows the deployment and recovery checks.

## 1. Product scope and release sequence

Build on the existing React, Monaco, Yjs, Socket.IO and Express 5 editor. Replace the shared `monaco` room and hardcoded localhost connection with an authenticated room per attempt and a same-origin connection.

| Round | Problems | Starting point | Assistance |
| --- | ---: | --- | --- |
| Debug | 3 | Working input parser with deliberately buggy logic | Hints, sample failure explanations and optional agent sync |
| Classic | 2 | Input parser and a blank solution | No in-app assistance or folder sync during solving. Post-round feedback is allowed. |

Both modes support JavaScript (Node.js) and Python, for ten starter templates. Classic mode enforces the rules inside the app. Use of other tools outside the app remains on the honor system.

### Delivery order

The first milestone is a complete attempt from room creation through grading and a deterministic debrief. Each subsequent phase adds a capability that can be tested independently.

| Phase | Deliverable | Rough full-time solo estimate |
| --- | --- | ---: |
| 0 | Verify execution limits, isolation and socket authentication | 1–2 days |
| 1 | Internal arena with five problems, SQLite, timer and grading | 7–12 days |
| 2 | One cloud provider, hints and explicit AI debrief generation | 3–5 days |
| 3 | Browser folder sync with revision-based conflict handling | 5–10 days |
| 4 | Additional cloud providers, direct Ollama and fallback CLI | 3–5 days |
| 5 | Production deployment, monitoring, recovery drills and public v1 | 3–5 days |

These are planning estimates for one developer with AI assistance. Use the acceptance criteria in section 7 to decide readiness. Keep Phases 0–4 restricted to trusted testers. Defer multiplayer, remote MCP, additional runtimes, custom problem packs and cross-device accounts to v2.

## 2. Architecture and deployment

```text
Browser
  React + Monaco + Yjs ── optional local folder or Ollama
          │ HTTPS / WSS
          ▼
Application VM (EC2)
  Reverse proxy → Express + Socket.IO → SQLite on persistent local storage
                         ├─ approved cloud AI endpoints
                         └─ private authenticated execution requests
                                          │
                                          ▼
Dedicated runner VM (EC2, private subnet)
  Runner gateway → Piston → isolated Node.js or Python job
```

### Hosting and trust boundaries

- **Local development** — Docker Compose may run the app and Piston on one disposable development VM with trusted code. Use an `internal: true` network for Piston, publish no Piston port, and mount no application data there. Give the app a separate network for its UI and provider requests.
- **Public v1** — Use Amazon ECR for versioned images and two EC2 instances in one VPC. Keep one application process and one persistent encrypted EBS volume for SQLite. Use a separate, replaceable runner VM for privileged Piston. Update the README's ECR/ECS deployment description when deploying this topology. ECS remains a future option.
- **Runner boundary** — [Docker privileged mode](https://docs.docker.com/engine/containers/run/#runtime-privilege-and-linux-capabilities) grants extensive host access. Treat the entire runner VM as disposable. Give it no public IP, application credentials, database access, Docker socket mount or instance role with application permissions. Provision the pinned runtime image before accepting jobs.
- **Traffic** — Allow only the app's [security group](https://docs.aws.amazon.com/vpc/latest/userguide/security-group-rules.html#security-group-referencing) to reach the private runner gateway. Authenticate the connection with mutual TLS. Expose only health and bounded execution operations. Keep Piston management private. Disable job networking and verify jobs cannot reach the internet, DNS, instance metadata, the gateway or app services. Deny runner-initiated connections to the app.
- **Data minimization** — Send only the runtime, submitted source, one test input and enforced limits to the runner. Compare expected output on the app VM. Keep the test bank, reference solutions, token material and provider keys off the runner. Discard job files after execution.
- **Build hygiene** — Exclude `Backend/data/`, SQLite database and sidecar files, local secrets and nested dependency folders from Git and Docker build contexts. Use explicit production copy paths, lockfile installs and separate app and runner images. Keep reference and partial solutions in the verification job only.

### Room access and UI safety

- `POST /api/rooms` creates a UUID, a random `roomToken` and an absolute `expiresAt` 24 hours after creation. Bind the selected problem, problem version, language, round type and server deadline to the room. Issue a scoped `syncToken` only for debug rooms when sync is enabled.
- Require a room-bound bearer token on private REST routes except the dedicated cookie-based renewal endpoint. The sync token permits only `GET /api/rooms/:id/icm` and `POST /api/rooms/:id/sync/*`, including leases. It cannot run code, submit, request hints or generate a debrief. Never put credentials in URLs or generated files.
- Authenticate `socket.handshake.auth = { roomId, token: roomToken }` against the requested namespace before sending any document or awareness data. Restrict origins, reject cross-room joins and disconnect expired sessions. Keep room and sync tokens in memory. Support browser resume until room expiry with an opaque, revocable `Secure`, `HttpOnly`, `SameSite=Strict` cookie that authorizes same-origin token renewal. Check the origin on renewal. Revoke tokens and clear the cookie on expiry or sign-out. Store only non-secret history metadata across sessions.
- Derive Classic rules from persisted room state. Reject AI assistance and all folder routes with `403` for Classic rooms. Authorize post-round debrief routes separately after grading. Disable the corresponding UI controls, including direct Ollama, during a Classic attempt.
- Render Markdown with `react-markdown`, raw HTML disabled and `rehype-sanitize`. Use Helmet CSP, same-origin assets and WebSockets, and allow only the required Monaco worker sources. Add the loopback Ollama connection when that feature ships. Restrict remote images and untrusted links.
- Keep secrets in runtime configuration. Redact authentication headers, cookies, tokens, code, test contents, prompts and provider replies from app, proxy, runner and error logs. Configure Express to trust only the actual reverse proxy and have it replace forwarded client IP headers. Use HMAC-SHA256 with `USAGE_HMAC_SECRET` to key IP counters. Limit room creation to 10 per hour per IP.

## 3. Persistence, submissions and execution

### SQLite as the source of truth

Use `Backend/data/arena.sqlite` on a persistent local volume from Phase 1. Run versioned migrations, enable foreign keys on each connection and use [WAL with synchronous FULL](https://www.sqlite.org/wal.html#performance_considerations). Keep transactions short and perform external calls outside them.

| Records | Stored state and invariant |
| --- | --- |
| `rooms` | ID, token and resume-session digests, problem version, language, mode, deadline, expiry, status, Yjs state and current revision |
| `submissions` | Unique `roomId`, stable `submissionId`, frozen code, language, problem version, grading state, attempt count, next retry and sanitized result |
| `usage` | Atomic reservations and timestamped counters by room, HMAC IP and global scope |
| `debriefs` | Submission ID, source, generation status, request ID, cached sections and last successful version |
| `workspace_revisions` and `sync_leases` | Immutable text and hash per published revision, plus one active lease per room, introduced in Phase 3 |

- Cap solution and debrief files at 64 KiB each, incoming Yjs updates at 256 KiB and compacted Yjs state at 512 KiB. Validate the resulting state before publishing changes.
- Checkpoint dirty editor state every two seconds. Persist acknowledged sync revisions and the submission snapshot immediately. Commit metadata changes independently of editor changes, including retries, results, quota reservations and debrief updates. Prevent delayed checkpoints from overwriting newer revisions or frozen state.
- On restart, restore active documents, enforce overdue deadlines before accepting edits and resume outstanding work. A reconnect may merge edits only into an active room. Report the server revision to sync clients without resetting their disk baseline.

### Run, Submit and recovery

1. **Timekeeping** — Send `{ serverNow, endsAt }` on join. Display the server-adjusted countdown and lock the editor at `endsAt`. Allow 15 seconds for final in-flight updates, then freeze at `endsAt + 15s`. Document this effective server cutoff. Check it on every write and run request, even if a timer fires late.
2. **Run** — `POST /api/run` with `mode: "sample"` runs visible cases only. Update `03-evaluation/latest-run.md` and the Explain Failure context from this report. Limit sample runs to 15/minute per HMAC IP and 20/minute per room. Share three execution slots. When all slots are busy, return `503` and `Retry-After: 2` for sample runs.
3. **Submit** — Manual `mode: "submit"` and automatic expiry use the same per-room operation. Serialize with accepted edits. In one transaction, persist the canonical Yjs text as `frozenCode`, mark the room submitted and insert a `pending` submission. Acknowledge only after commit. Duplicate submissions return the existing ID and status. Reject further sample runs and workspace uploads with `410` and block live edits. Grade only the frozen input.
4. **Grade** — Give pending submissions priority for the next free slot. Run sample and hidden cases. Claim a job with a conditional `pending → running` update and a unique attempt ID. Commit results and `done` together only if the current attempt still owns the row. Never replace a completed result. A crash may repeat execution. Each submission has one durable result.
5. **Recover** — Retry transient runner failures after 2, 4, 8 seconds and so on, capped at 30 seconds with ten attempts per retry cycle. Persist the retry schedule. On single-process startup reclaim interrupted `running` jobs and resume `pending` work. Leave `done` and `failed` untouched. A rate-limited, authenticated manual retry requeues only a failed submission with the same ID and frozen code. A wrong answer or user timeout is a grading result.
6. **Present results** — Show `grading_pending` or `grading_failed` with retry until grading finishes. For hidden cases expose only `{ id, isHidden: true, passed, elapsedMs }` plus optional `status: "not_run"`. Strip input, expected output, stdout, stderr and stack traces from all responses, events, exports and AI context. Release checklist feedback only after grading succeeds.

### Execution limits

- Pin the [Piston image and runtime packages](https://github.com/engineer-man/piston). Preinstall Node and Python at build time. Verify the [configuration names](https://github.com/engineer-man/piston/blob/master/api/src/config.js) against that pin and enforce limits in both the gateway and Piston. Accept no client-selected runtime versions, commands or resource overrides.
- Start with `PISTON_RUN_TIMEOUT=2000` ms, `PISTON_RUN_MEMORY_LIMIT=134217728` bytes and `PISTON_MAX_PROCESS_COUNT=64`. Verify Node under 128 MiB and use a tested 256 MiB Node override if necessary. Also bound runner CPU, memory, disk and concurrent jobs at the host level.
- Set `PISTON_OUTPUT_MAX_SIZE=1048576` (1 MiB per stream). The rate-limiter example can print 599,999 ASCII bytes for 100,000 `false` values plus an optional newline. Verify the largest legal output for every problem against the pinned runner, gateway and response limits. Bound UI previews separately. Treat output overflow as `output_limit` and never compare truncated output as a pass.
- Run cases sequentially with a 10-second cumulative execution budget. Bound each case by the lesser of two seconds and the remaining budget. Mark skipped cases `{ passed: false, elapsedMs: 0, status: "not_run" }` with their IDs and visibility.
- Track idle time separately for Node and Python. Allow up to 15 seconds for cold HTTP startup and emit `warming_up` at 2.5 seconds. Keep execution limits active throughout. Distinguish `queued`, `compile_error`, `timeout`, `runtime_error`, `output_limit` and `sandbox_unavailable`. Report runner readiness separately from app liveness.

## 4. Problem contract and verification

### Standard input, output and public fields
- Every problem sets `"executionContract": "stdin-stdout"` with working `stdin` parsers (`fs.readFileSync(0)` in JS, `sys.stdin` in Python) and trimmed line-by-line `stdout` comparison.
- Every `promptMarkdown` explicitly documents both `## Input Format` and `## Output Format` alongside boundary rules.
- Keep verification fixtures outside served paths.
  - Full reference solutions live in `Backend/problems/reference/<id>.js|py`.
  - Partial-fix solutions (fixing only the sample-visible bug in `debug` problems) live in `Backend/problems/partial/<id>.js|py`.
- Build public responses from an explicit field list.
  - The problem objects in `GET /api/problems` and room responses expose only `id`, `title`, `difficulty`, `roundType`, `tags`, `promptMarkdown`, `constraints`, `starterCode`, and `testCases`. For visible samples expose `id`, `isHidden: false`, `input` and `expectedOutput`. Hidden tests contribute **only** `{ id, isHidden: true }`. Expose checklist results only through the completed debrief. Use opaque hidden IDs in public payloads so internal labels such as `tc-boundary` cannot reveal the case category.
  - Test the allowlist by adding an unapproved field to a fixture and verifying that it never appears in served payloads.

### Verification gate in `Backend/scripts/verifyProblems.mjs`
Run these checks in JavaScript and Python before Phase 1 completes and on each subsequent problem or runtime change.
1. Reference solution (`Backend/problems/reference/<id>.js|py`) passes **100%** of sample and hidden test cases.
2. Every `debug` starter passes **`>= 1` sample test**, fails **`>= 1` sample test**, and fails **`>= 1` hidden test** of **each declared `bugClass`**.
3. Every `debug` `partialFix` (`Backend/problems/partial/<id>.js|py`) passes **100% of sample tests** and still fails **`>= 1` hidden test** belonging to the unfixed `bugClass`.
4. Every hidden test includes at least one distinctive value (`input` or `expectedOutput`, `>= 24` chars, not present in any sample test) for automated leakage verification.
5. Generate maximum-size valid cases, measure UTF-8 output bytes including separators and final newline, and run both references through the actual sandbox. Fail verification if correct output is truncated or exceeds the configured budget.

### Example entry in `Backend/problems.json`

This excerpt illustrates the schema. Complete the parsers and buggy logic before running verification.
```json
{
  "id": "rate-limiter-bug",
  "title": "Fix Sliding Window Rate Limiter",
  "difficulty": "Medium",
  "roundType": "debug",
  "executionContract": "stdin-stdout",
  "tags": ["Hash Map", "Queue", "Debugging"],
  "promptMarkdown": "## Problem\nImplement a sliding-window rate limiter allowing at most `K` requests in any `W`-millisecond window. A request at timestamp `t` expires any prior request at timestamp `<= t - W`.\n\n## Input Format\nLine 1: `K W` (max requests `K`, window `W` in ms)\nLine 2: Space-separated integer timestamps `t_1 t_2 ... t_n`\n\n## Output Format\nSingle line of `n` space-separated booleans (`true` or `false`) indicating whether each request is allowed.",
  "constraints": ["1 <= K <= 10^4", "1 <= W <= 10^6", "1 <= n <= 10^5", "Timestamps are non-decreasing integers in ms"],
  "starterCode": {
    "javascript": "const fs = require('fs');\n// Working stdin parser + buggy limit & boundary logic...\n",
    "python": "import sys\n# Working stdin parser + buggy limit & boundary logic...\n"
  },
  "testCases": [
    { "id": "tc-sample-1", "input": "3 1000\n100 200 300", "expectedOutput": "true true true", "isHidden": false },
    { "id": "tc-sample-bug", "bugClass": "limit", "input": "2 1000\n100 150 200", "expectedOutput": "true true false", "isHidden": false },
    { "id": "tc-boundary", "bugClass": "boundary", "input": "2 1000\n100 100 1100 1100 2100 2100", "expectedOutput": "true true true true true true", "isHidden": true },
    { "id": "tc-burst", "bugClass": "limit", "input": "3 500\n10 20 30 40 50 60 70 80", "expectedOutput": "true true true false false false false false", "isHidden": true }
  ],
  "debriefChecklist": [
    { "type": "deterministic", "linkedTestId": "tc-boundary", "label": "Correctly expires timestamps at exact window boundary" },
    { "type": "deterministic", "linkedTestId": "tc-burst", "label": "Enforces request limit under dense consecutive arrivals" },
    { "type": "ai", "label": "Evicts expired timestamps in O(1) amortized time instead of O(N) filtering" }
  ]
}
```

## 5. AI assistance and folder sync

### Interactive assistance and spend limits

Phase 2 ships one configured cloud provider behind `aiPartner.js`. Offer **Request Hint**, **Explain Failure** and **Check Complexity** for active debug rounds. Send non-streaming JSON. Before sending code, identify the provider and warn users to remove secrets. Show deterministic results even when AI is disabled or unavailable.

- **Free tier** — Reserve at most five interactive calls and one separate debrief call per room. Count both against 20 calls per HMAC IP per rolling 24 hours, `FREE_AI_PER_MIN_CAP` (default 30 globally) and a required `FREE_AI_DAILY_GLOBAL_CAP`. Disable free calls when the daily ceiling is missing.
- **Accounting** — Check every applicable cap and reserve the call in one SQLite transaction before dispatch. Use a unique request ID and share an in-flight promise for concurrent duplicates. Meter usage from the provider response when available. BYOK and agent-written feedback consume no free quota.
- **Context** — Budget 6,000 input and 600 output tokens. Keep instructions, constraints, current code and failed sample summaries in that order. Omit passed logs, shorten narrative first and visibly flag truncated code. Use frozen code and sanitized grading results for post-round feedback.
- **Cloud keys** — Keep BYOK keys in browser memory by default. Offer explicit opt-in saving only with a warning about [browser storage risks](https://cheatsheetseries.owasp.org/cheatsheets/HTML5_Security_Cheat_Sheet.html#local-storage) and a **Forget key** action. Send `x-ai-key` only on explicit provider requests over HTTPS. Never persist it on the server. Use fixed allowlisted HTTPS endpoints, disable redirects and reject user-supplied base URLs.
- **Phase 4** — Extend the adapter interface to support OpenAI, Gemini, Anthropic, Groq and OpenRouter. Call Ollama directly from the browser at `http://localhost:11434` with an explicit connect action. Document `OLLAMA_ORIGINS="<app-origin>" ollama serve`, test the deployed origin and show a fallback when browser permissions or CORS block access.

### Post-round debrief API

All paths below are relative to `/api/rooms/:id` and require the master room token. Reject pre-submit access. While grading is pending or failed, GET returns only that status and POST returns `409`. Enable generation when grading reaches `done` in either mode.

| Method and path | Behavior |
| --- | --- |
| `GET /debrief` | Read the deterministic checklist and any cached or agent-written feedback. Refreshes, previews and polling never dispatch an AI request or consume quota. |
| `POST /debrief/generate` | On an explicit click, return existing agent feedback or cached sections first. Otherwise use the supplied BYOK key or reserve the room's free call. Return `unavailable_quota` alongside the checklist if capped. |
| `POST /debrief/regenerate` | Require BYOK and a new explicit request. Rate-limit by room and IP. Replace only generated sections after success. Preserve the previous result on failure and keep agent notes separate. |

Require an idempotency key on both POST routes. Deduplicate by submission and key, with at most one generation in progress per submission. Persist the reservation and request state before dispatch. Save the final response and completion state together in SQLite. If the app stops after dispatch and the provider outcome is unknown, mark the request interrupted on recovery. Never automatically spend another call. A user can explicitly regenerate with BYOK.

Render **Approach & Complexity**, **Edge Cases & Verification** and **Actionable Next Step** as sanitized Markdown alongside the deterministic checklist. Label the source and support Markdown export.

### Local agent workspace

In Phase 3, offer **Sync to Local Folder** for debug rooms on supported Chromium browsers over HTTPS. Ask the user to pick an empty subfolder and open their agent there. Feature-detect the File System Access API. Phase 4 adds `sync.mjs` for unsupported browsers.

```text
arena-room-<id>/
├── AGENTS.md                  # Full behavioral, 3-way conflict & debrief rules (Read-Only)
├── CLAUDE.md                  # Native Claude Code import: "@./AGENTS.md" (Read-Only)
├── GEMINI.md                  # Native Gemini CLI import: "@./AGENTS.md" (Read-Only)
├── 01-problem/
│   ├── prompt.md              # Problem statement, constraints, input/output format, boundary rules (Read-Only)
│   └── sample-cases.json      # Visible sample test cases (Read-Only)
├── 02-workspace/
│   └── solution.<ext>         # Live code synced via revision-based three-way merge (Read/Write)
├── 03-evaluation/
│   └── latest-run.md          # Sample-test report updated on Run (Read-Only)
└── 04-debrief/
    └── debrief.md             # Polled & synced to server for DebriefModal rendering (Read/Write)
```

The prompt, samples, pointer files and latest sample report are server-owned. Restore them from the server on changes. Only the solution and agent debrief are writable. Limit each to 64 KiB. Never place credentials, hidden cases or reference solutions in the workspace.

### Sync protocol

All sync paths below are relative to `/api/rooms/:id`. A valid lease is required for file writes.

1. **Lease** — `POST /sync/lease` accepts `{ action, clientKind, syncLeaseId?, takeover? }` for acquire, renew or release. Issue one random 15-second lease per room. Require the current ID for renewal, release and writes. A confirmed takeover immediately invalidates the old ID. Clients stop scheduled writes on expiry, connectivity loss or `409 lease_lost`.
2. **Read** — `GET /icm` supports `If-None-Match` and returns file hashes plus changed files, including `{ revision, hash, text }` for the solution. Validate `x-sync-lease-id` and renew the lease even on `304`. Revalidate before disk writes after a pause. Keep the ETag separate from the solution revision because reports and notes also change.
3. **Record the base** — Publish immutable solution revisions in SQLite. Retain the ten most recent published versions per room. Store the exact revision and SHA-256 hash of the UTF-8 bytes last confirmed on disk. Persist the browser baseline and directory handle in IndexedDB. The CLI stores its baseline in a private per-user state directory outside the workspace. A server poll alone never advances the disk baseline. On first connection, seed an empty workspace from the server and verify the write before recording its revision.
4. **Ingest** — `POST /sync/workspace` accepts `{ content, baseRevision, baseHash, syncLeaseId }`. Verify the lease, room, deadline, revision and hash. Reject a missing or mismatched base. Merge the current Yjs text and incoming content with `node-diff3` using the exact server-stored base. Serialize the merge against editor changes, recheck the lease before commit and apply clean deltas via `fast-diff` to `Y.Text` with origin `agent`. Persist and return the new revision, text and hash.
5. **Resolve** — If the baseline is missing, corrupt or expired, or edits overlap, pause both directions and preserve the disk draft and server version. Return `409 base_unavailable` or `409 merge_conflict` when detected by the server. Show a diff and offer **Keep local**, **Keep server** or **Merge manually**. Save a timestamped conflict copy before replacing local content. Recheck the server revision before applying a choice. Never guess the base from edit distance or overwrite either version silently.
6. **Debrief** — `POST /sync/debrief` accepts `{ content, syncLeaseId }` for agent notes. Permit notes after submission until room expiry. Freeze solution writes at submission. Render notes only after successful grading.
7. **Optional auto-run** — After a clean pre-submit agent merge, debounce sample-only Run by 1.5 seconds. This is a browser action authorized with the master token. The CLI sync token grants no execution rights.

### Disk handling and reconnects

- Use one serialized disk writer in each client. Poll browser files every 750 ms. Require stable modification time across two ticks, with a five-second hash check for coarse timestamps. Ignore editor temporary files and retry a missing file after an atomic rename. Suppress echoes whose hash matches the last confirmed write.
- Debounce browser writes by one second. Both clients must re-read the disk file immediately before replacing it and ingest any new draft first. Verify the resulting hash before advancing the baseline. If the file changes during the write, stop and preserve the recoverable drafts. External editors do not participate in the lease, so a concurrent filesystem write remains possible.
- On **Reconnect Folder**, reacquire permission and the lease, then compare the disk, stored baseline and server hashes before writing. Upload offline edits against their recorded revision. If both copies already match, record the confirmed server revision. If copies differ and the baseline is unknown, enter conflict resolution.
- Ship a dependency-free `Frontend/public/cli/sync.mjs` in the frontend build. Run `node sync.mjs <roomId>` with a hidden token prompt or `SYNC_TOKEN`. Use a configured HTTPS app origin, poll every 1.5 seconds and enforce the same lease, conflict and pre-write checks as the browser. Validate workspace paths and refuse symlinks outside the chosen directory.

## 6. Repository layout and operations

### Planned file ownership

```text
Docker-AWS/
├── .github/workflows/
│   ├── ci.yml                     # Lint, tests, problem verification and image builds
│   └── release.yml                # Publish pinned images, deploy and smoke-test
├── .dockerignore
├── .gitignore
├── dockerfile                     # Frontend dist → Backend/public
├── docker-compose.yml             # Trusted local development
├── piston.Dockerfile              # Offline Node and Python runtimes
├── runner/                        # Private gateway and runner configuration
├── deploy/                        # AWS topology, rollout and rollback runbooks
├── Backend/
│   ├── server.js                  # Wire HTTP, sockets, dependencies and shutdown
│   ├── routes/                    # rooms.js, execution.js, ai.js, debrief.js, sync.js
│   ├── middleware/                # auth.js, rateLimit.js, roundPolicy.js
│   ├── services/
│   │   ├── roomManager.js         # Yjs lifecycle, room timers and freeze
│   │   ├── executionService.js    # Bounded runner client and queue
│   │   ├── gradingService.js      # Recovery, retries and result publication
│   │   ├── aiPartner.js           # Provider adapters, context and spending
│   │   ├── debriefService.js      # Checklist and generation records
│   │   └── syncService.js         # Folder files, revisions, leases and merge
│   ├── database/                  # Connection, migrations and repositories
│   ├── data/                      # Persistent SQLite volume, excluded from builds and Git
│   ├── problems.json
│   ├── problems/                  # reference/ and partial/ for verification
│   ├── scripts/verifyProblems.mjs
│   └── tests/                     # API, sockets, persistence and runner integration
├── Frontend/
│   ├── public/cli/sync.mjs
│   └── src/
│       ├── app/                   # App.jsx and App.css for the split-pane arena
│       ├── components/            # ProblemPanel, TestConsole, AiDrawer,
│       │                          # AiSettingsModal, DebriefModal and conflict UI
│       └── utils/                 # localFolderSync.js and directOllama.js
└── tests/e2e/                     # Browser workflows across frontend and backend
```

### Retention and deletion

| Data | Rule |
| --- | --- |
| Rooms and submissions | Reject access at the 24-hour expiry. An hourly sweep deletes room records, token digests, code, grading results, leases, revisions and cached feedback through cascading deletes. Clean up on startup too. |
| Quota records | Keep only the counters needed for enforcement. Prune records older than 48 hours daily. Deleting a room must preserve shared IP and global limits. |
| Browser and CLI state | On expiry, forget tokens, handles and sync baselines on the next client launch or active cleanup. Keep at most 20 local history summaries without code. Offer **Clear history** and **Forget key**. |
| User-owned files | Disconnect stops synchronization. Leave local solutions, notes, conflict copies and Markdown exports under user control. Explain this distinction before connecting. |
| Backups | Use SQLite-consistent encrypted backups with a 24-hour rotation. Reapply expiry cleanup before serving restored data. Document the extra backup retention window in the privacy notice. |

### CI/CD and monitoring

- **Pull requests** — Run GitHub Actions for dependency installation from lockfiles, lint, unit and integration tests, browser smoke tests and both Docker builds. Run the pinned sandbox verification suite on disposable isolated infrastructure without deployment credentials. Never give untrusted PR jobs a privileged runner on the application host.
- **Release** — Publish tested image digests to ECR from a trusted release workflow. Back up SQLite before migrations, deploy compatible runner and app versions, then smoke-test both languages, a WebSocket join and a complete submission. Retain the previous digests and rehearse a schema-compatible rollback or database restore.
- **Operations** — Track queue depth and wait time, execution latency by runtime, timeouts, sandbox health, grading retries and failures, sync conflicts, database disk usage, AI calls, tokens, estimated cost and quota denials. Use aggregate metrics without user code or secrets. Alert on runner outages, growing backlog, finalization failures, low disk space and approaching AI budget limits. Document how to pause executions or paid calls independently.

## 7. Phased build plan and acceptance criteria

### Phase 0 — Verify the highest-risk dependencies

- [x] Pin Piston and both runtimes. Run warm and cold stdin/stdout checks, including maximum legal output, memory, process and time limits. Verify submitted parameters cannot raise gateway or runner limits. See [runner results](runner/README.md#recorded-results) and [gateway tests](runner/gateway.test.mjs).
- [x] Confirm job network isolation, no exposed Piston port and no access to application data. Record the tested limits, image digest and host requirements. See [runner verification](runner/README.md).
- [x] Verify `y-socket.io` namespace authorization before sync, payload limits, frozen snapshot independence and Monaco worker compatibility with CSP. See [socket integration tests](Backend/tests/rooms.test.js) and the [browser check](README.md#phase-0-workbench).

**Exit when** both runtimes complete trivial warm jobs within two seconds, resource limits hold and unauthorized clients receive no document data.

### Phase 1 — Internal arena

- [x] Build SQLite migrations, room access, a server timer, sample Run, Submit, grading recovery and read-only deterministic debrief. Add CI and Git/Docker exclusions before creating local data.
- [x] Author all five problems and ten starters with reference and partial solutions. Run the verification gate. Build the split-pane editor, problem panel, test console and local history.
- [x] Automate room creation → edit → sample Run → Submit → result → debrief in both languages. Test timer expiry, simultaneous Submit and expiry, stale socket edits and an overdue room after restart.
- [x] Kill the server before execution, after runner completion but before result commit, and after commit. Verify recovery with unchanged editor text, one frozen submission and one durable result. Verify failed jobs wait for explicit retry.
- [x] Assert exact public and hidden field sets and scan REST, Socket.IO and exported data for distinctive hidden values. Extend this check to AI payloads and folder files as they ship.

**Local verification** — The [Docker browser test](runner/smoke.mjs) completed JavaScript Debug and Python Classic rounds with active and graded resume. The [problem gate](runner/README.md#phase-1-problem-verification) passed both languages. The [room tests](Backend/tests/rooms.test.js) and [restart tests](Backend/tests/recovery.test.js) cover access, grading and recovery. The [browser suite](Backend/scripts/smoke.mjs) checks built assets and stored history. Extend coverage to Markdown exports, AI requests and folder files in their respective phases.

**Exit when** both round types work without AI, correct maximum-size answers pass, hidden data stays private and the crash tests pass.

### Phase 2 — One provider and AI feedback

- [x] Add the first provider, hint drawer, BYOK settings, quota reservations, explicit debrief actions and Markdown export. Verify Classic restrictions and all three debrief routes.
- [x] Test repeated GETs, concurrent POSTs, provider timeouts, quota exhaustion, restart after dispatch and BYOK regeneration. Inspect logs and storage for secrets. Test untrusted Markdown.

**Local verification** — The [feedback tests](Backend/tests/feedback.test.js) exercise the OpenAI adapter using simulated responses, including failure and hard-stop recovery. The [HTTPS browser test](Backend/scripts/feedbackSmoke.mjs) checks the partner drawer, personal-key handling, Classic restrictions, cache and Markdown downloads. No live OpenAI request was made. See [setup and limits](README.md#phase-2-feedback).

**Exit when** GET spends nothing, concurrent generation uses at most one reservation and one dispatch, quota limits survive restart and deterministic feedback remains usable during provider failure.

### Phase 3 — Browser folder sync

- [x] Build the folder contract, exact revision tracking, leases, reconnect flow, conflict UI, agent notes and optional sample auto-run.
- [ ] Verify Claude Code and Gemini CLI pointer imports in both native clients with an empty subfolder.
- [x] Test non-overlapping and overlapping changes, offline edits, an evicted revision, a missing baseline, an editor rename and lease takeover. Check that Classic rooms reject sync and debug submissions freeze workspace edits.

**Local verification** — The [sync tests](Backend/tests/sync.test.js) cover leases, scoped access, live Yjs merges, revision retention and sample-only output. [Disk tests](Backend/tests/folderSession.test.js) simulate connectivity loss and edits during a staged write. The [HTTPS browser suite](Backend/scripts/syncSmoke.mjs) uses an isolated Chromium directory in place of the native picker. It resolved both instruction pointers and exercised reconnect, takeover, conflict copies, automatic samples and notes after submission. See the [native import check](README.md#phase-3-browser-folder-sync) for the remaining step.

**Exit when** clean merges preserve both changes, uncertain merges preserve both drafts, stale clients stop on lease loss and only sample results reach the folder.

### Phase 4 — Provider coverage and CLI

- [x] Complete the provider adapters, direct browser Ollama support and the zero-dependency CLI. Document setup, origin permissions and fallback behavior.
- [x] Run the same revision, takeover and conflict tests against the CLI. Verify hidden token entry, private baseline storage, ETag heartbeats and post-submit agent feedback.

**Local verification** — [Feedback tests](Backend/tests/feedback.test.js) exercise the five cloud adapters and local prompt restrictions. [CLI tests](Backend/tests/cli.test.js) cover private state, takeover, stale choices, merge recovery, missing and evicted bases, editor saves and unsafe paths. The [HTTPS browser suite](Backend/scripts/phase4Smoke.mjs) disabled the directory picker, downloaded the [standalone CLI](Frontend/public/cli/sync.mjs) and ran it against the local arena through submission and agent notes. Provider responses and blocked local access were simulated. See [setup and fallback](README.md#phase-4-providers-and-cli).

- [ ] Verify a real Ollama connection from the deployed HTTPS origin once available. Local contract tests do not establish deployed browser permissions or live provider availability.

**Exit when** supported provider paths pass contract tests, provider failures degrade gracefully and the CLI completes a full sync session without browser folder access.

### Phase 5 — Public launch

- [x] Prepare and lint the two-host [staging](deploy/staging.yml) and [registry](deploy/registry.yml) templates. Add gateway mutual TLS, health checks, pause controls, aggregate telemetry, alarms, backup rotation, a [release workflow](.github/workflows/release.yml) and [deployment runbook](deploy/README.md).
- [x] Exercise three busy slots, one bounded browser retry, priority grading, runner outage and spending limits locally. Verify encrypted SQLite restore, expiry cleanup and refusal to overwrite a live database in the [launch checks](Backend/tests/launch.test.js).
- [x] Run [local release images](runner/releaseSmoke.mjs) through Debug and Classic attempts, WebSocket join, restart recovery, browser folder sync, CLI fallback and debrief generation with a simulated local model.
- [ ] Publish the tested digests to ECR, prepare scoped identities and mount points, deploy the two EC2 hosts, verify HTTPS and WSS, confirm dashboards, alerts and backup jobs, and validate the runner boundary in section 2 on AWS.
- [ ] Repeat load, outage, recovery, spending and both browser flows in staging. Rehearse a previous-image rollback with a compatible schema or a restored pre-migration database. Verify live provider access and Ollama browser permissions with the approved domain.

**Public launch gate** — Release only after the dedicated runner is isolated, both language suites and end-to-end tests pass, recovery and deletion are verified, and operators can observe and suspend execution or AI spending.

### Beyond v1

- Remote Streamable HTTP MCP integration for cloud and desktop agents.
- Interviewer and candidate roles with role swapping.
- A larger problem bank, custom JSON imports and C++/Java runtimes.
- Optional accounts and cross-device history. Reassess PostgreSQL before adding multiple application writers.
