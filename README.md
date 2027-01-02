# Bench

Bench is a timed coding interview workbench built with React, Monaco, Yjs, Express and SQLite. The [standalone HTML prototype](bench_hybrid_ai_mock_coding_interview_workbench.html) remains the UI reference. It contains demo fixtures. Serve the built application only.

## Run the internal arena

Use a disposable Linux x86-64 VM or Docker Desktop in Linux container mode with cgroup v2, BuildKit, Compose and Node 22.15+ in the 22.x line. **Piston runs privileged. Only use code and testers you trust.** Keep credentials and production data off the runner host. The app binds to loopback. The runner has no published port, application volume or external network.

From the root, set a stable random `USAGE_HMAC_SECRET` in your environment or an ignored root `.env` file. In PowerShell you can set it for the current session with the following command.

```powershell
$env:USAGE_HMAC_SECRET = node -p "require('node:crypto').randomBytes(32).toString('hex')"
```

Keep the same value across restarts so IP quotas carry over.

```sh
node runner/fetch.mjs
docker compose -f docker-compose.yml -f arena.compose.yml build app piston
docker compose -f docker-compose.yml -f arena.compose.yml up -d --no-build app
```

Open [localhost:3318](http://localhost:3318). Use exactly this origin for room creation, WebSockets and the secure resume cookie. Select one of three Debug or two Classic rounds, choose JavaScript or Python, and set a 30- or 45-minute timer. **Run** checks visible samples. **Submit** freezes your solution and grades it once against the entire case set. **Open debrief** shows the deterministic checklist. Use **History** to resume a round or review a result in the same browser. Leaving the editor does not pause the timer.

Stop the stack after practicing. This preserves the named SQLite volume.

```sh
docker compose -f docker-compose.yml -f arena.compose.yml down
```

## Phase 2 feedback

The test checklist and **Export Markdown** work with AI disabled. In a Debug round, open **Partner** to request a hint, explain a failing sample or check complexity. Run the current revision before asking for a failure explanation. Classic has no partner while solving. After grading either mode, **Open debrief** reads the checklist and any saved feedback. **Generate feedback** explicitly requests a review. **Regenerate with my key** uses your personal key. If it fails, the last successful review remains available.

The server calls [OpenAI's Responses API](https://developers.openai.com/api/docs/quickstart) using [GPT-5.4 mini](https://developers.openai.com/api/docs/models/gpt-5.4-mini) and [structured outputs](https://developers.openai.com/api/docs/guides/structured-outputs). Remove sensitive content from code before asking for feedback. Requests include problem context, code and failed visible sample summaries. Reviews use frozen code and sanitized grading outcomes. The adapter excludes private fixtures, passing output, stderr and credentials from the prompt. It uses a conservative UTF-8 byte bound for the 6,000-token input budget, marks shortened code and limits output to 600 tokens.

### Hosted calls

Hosted requests charge the operator's API account. Leave them disabled for an untrusted environment. Set these values only in runtime configuration, never in the frontend, Git, Dockerfile or problem files. Restart the app after changing them.

| Setting | Purpose |
| --- | --- |
| `BENCH_OPENAI_API_KEY` | Explicit opt-in for Compose. It supplies `OPENAI_API_KEY` to the app container only. Use `OPENAI_API_KEY` directly for a standalone backend. |
| `FREE_AI_DAILY_GLOBAL_CAP` | Maximum hosted requests across the app per rolling 24 hours. Missing, invalid or zero disables hosted calls. |
| `FREE_AI_PER_MIN_CAP` | Maximum hosted requests across the app per rolling minute. Defaults to 30. |
| `USAGE_HMAC_SECRET` | Keep stable between restarts so the 20-call rolling IP limit remains effective. |

One room can reserve five interactive calls and one separate review. The database records reservations before dispatch, including calls that later time out. Opening or exporting a review spends nothing. After an interrupted dispatch, Bench will not send it again automatically. Regeneration requires an explicit action and is limited to three requests per room and ten per IP each minute. Personal-key requests do not consume the hosted allowance.

### Personal keys and HTTPS

Personal keys require HTTPS from the browser to Bench. For Docker, set `TLS_CERT_FILE` and `TLS_KEY_FILE` to a trusted localhost PEM certificate and its private key outside the repository. Set `USAGE_HMAC_SECRET` as above. After building the images, start the app with the TLS override.

```sh
docker compose -f docker-compose.yml -f arena.compose.yml -f arena.https.yml up -d --no-build app
```

Open [the HTTPS arena](https://localhost:3318) and use **Settings**. For standalone Node, set the same certificate paths and set `APP_ORIGIN=https://localhost:3000`. The HTTP and HTTPS origins have separate browser history and storage. Personal keys stay in tab memory unless you explicitly choose to remember one. A saved key can be read by scripts running on that origin. Use **Forget key** to clear it. **Clear local history** only clears round summaries.

## Phase 3 browser folder sync

1. Use the [HTTPS setup](#personal-keys-and-https) and a Chromium browser that supports directory access. Open a Debug round and select **Partner → Folder sync → Sync to Local Folder**. Choose a dedicated empty subfolder and grant read/write permission. Classic rooms skip the feature.
2. Wait for **Folder connected**. Open your agent in that subfolder, alongside `AGENTS.md`. Review the instructions before allowing edits. The agent can read the problem, visible samples and latest sample report. Only edit `02-workspace/solution.js` or `solution.py` and `04-debrief/debrief.md`. Use UTF-8 and keep each file within 64 KiB. Bench restores its other files. Keep credentials out of the workspace.
3. Changes sync while the arena is open, even with the drawer closed. Optional **Auto-run sample tests on agent edit** waits 1.5 seconds and runs the merged revision if the editor is still on it. Submission locks the solution. Notes sync until the room expires and appear in **Open debrief** after successful grading.
4. **Disconnect** stops sync. To resume, use the same browser profile and HTTPS origin, open the room from History, then choose **Reconnect Folder**. Confirm **Take over sync** only to replace another client. A lease lasts 15 seconds without a heartbeat. A sleeping or offline tab may need to reconnect.
5. If edits overlap or the saved revision falls outside the last ten published revisions, check both drafts and choose **Keep local**, **Keep server** or **Merge manually**. Replaced drafts receive timestamped conflict copies alongside the file. Pause external edits while resolving. File access cannot lock out a separate editor.

Bench saves the directory handle and confirmed hashes and revision in IndexedDB. **Forget folder** removes that link and baseline. **Clear local history** removes only the round shortcuts. Neither action deletes files, backups or exports on disk. Expired links are pruned on startup.

For a native import check, start [Claude Code](https://code.claude.com/docs/en/memory) and [Gemini CLI](https://geminicli.com/docs/cli/gemini-md/) separately in the newly seeded folder. Inspect loaded instructions using `/memory` and `/memory show`, respectively. Check that the debugging, conflict and debrief rules from `AGENTS.md` are present. The browser smoke test resolves both relative pointers in an isolated Chromium directory. It uses a test directory picker and does not launch either agent.

## Phase 4 providers and CLI

### Cloud feedback

Choose **Settings → Provider**. Hosted calls still use OpenAI. Every other cloud option needs its own personal key over HTTPS. Changing providers clears unsaved input and loads only the selected provider's saved key. **Forget key** removes the selected credential. When a provider fails, the checklist, agent notes and any previous successful review remain available. Bench never automatically switches to a different account or provider.

| Provider | Model | API |
| --- | --- | --- |
| OpenAI | `gpt-5.4-mini` | [Responses](https://developers.openai.com/api/docs/guides/structured-outputs) |
| Gemini | `gemini-3.1-flash-lite` | [OpenAI compatibility](https://ai.google.dev/gemini-api/docs/openai) |
| Anthropic | `claude-haiku-5-5` | [Messages with structured output](https://platform.claude.com/docs/en/build-with-claude/structured-outputs) |
| Groq | `openai/gpt-oss-20b` | [Chat Completions](https://console.groq.com/docs/structured-outputs) |
| OpenRouter | `openai/gpt-4.1-mini` | [Chat Completions](https://openrouter.ai/docs/guides/features/structured-outputs) |

### Direct Ollama

Install a local model with [Ollama](https://docs.ollama.com/). Start the service on the computer running the browser. Set [OLLAMA_ORIGINS](https://docs.ollama.com/faq) to the exact Bench origin including scheme and port. Restart an existing Ollama service after changing its environment. For the local HTTPS stack use this shell command.

```sh
OLLAMA_ORIGINS="https://localhost:3318" ollama serve
```

In PowerShell use the equivalent two commands.

```powershell
$env:OLLAMA_ORIGINS = "https://localhost:3318"
ollama serve
```

Select **Local Ollama → Connect to Ollama**, grant local network access if prompted, choose an installed model, then **Save**. The browser lists models using [GET /api/tags](https://docs.ollama.com/api/tags) and sends explicit requests to [POST /api/chat](https://docs.ollama.com/api/chat) at `http://localhost:11434`. Bench prepares a filtered prompt from the current server revision or frozen submission. Local reviews stay in the dialog. Export before closing.

For a deployed instance, repeat the connection and hint check from its actual HTTPS origin. If access is blocked, check the Ollama service, browser site permissions and the origin allowlist. Keep Ollama on loopback. Switch providers explicitly or continue with samples and the deterministic checklist.

### Command-line folder sync

Use Node 22.15+ and a trusted HTTPS arena. In a Debug room, disconnect browser sync and open **Partner → Folder sync → Sync from the command line**. After submission, use **Folder sync** directly. Download `sync.mjs` into a private parent directory. It has no npm dependencies. From that directory, run the displayed command with the exact room UUID and app origin.

```powershell
$env:BENCH_ORIGIN = "https://localhost:3318"
node sync.mjs <roomId>
```

In a POSIX shell use `BENCH_ORIGIN=https://localhost:3318 node sync.mjs <roomId>`. Replace the placeholder including angle brackets. For a private certificate authority, configure `NODE_EXTRA_CA_CERTS` with its trusted PEM file before launching Node. Keep certificate verification on.

1. Click **Copy sync token** and paste into the hidden prompt. Clear the clipboard afterward. For automation, inject `SYNC_TOKEN` through your secret manager. Never include it in arguments or workspace files. The token can read the room folder and edit the solution and notes. It cannot execute code, submit or call providers.
2. Open your agent inside the generated `arena-room-<roomId>` directory. The CLI watches every 1.5 seconds. Run samples and submit from Bench. After submission, only agent notes remain editable.
3. Use **Ctrl+C** to disconnect. Restart from the same parent to reconcile offline work. Type **YES** only to take over another active writer. The CLI stores hashes, revision and expiry under `~/.bench-sync` outside the workspace. Use a private OS profile. Expired state is pruned on launch. Disconnecting leaves your files intact.
4. In a conflict, review the changed lines in a private terminal. Choose **l** for local, **s** for server, **m** to edit a separate merge file and type **APPLY**, or **q** to disconnect. Replaced drafts get timestamped backups. A noninteractive session stops on conflict. Reconnect in a terminal to resolve it. Links in managed paths are refused.

## Phase 5 staging

Start with the [isolated staging foundation](deploy/README.md#staging-without-consuming-credits) to prepare the VPC, two private subnets and an empty container repository. The GitHub publisher and the running environment are separate stacks. Manual releases default to verification only. Leave image publication and the compute stack off to preserve AWS credits.

Use the [IP certificate procedure](deploy/README.md#https-without-a-domain) to serve HTTPS and WSS on the staging IP without buying a domain. The optional HTTP validation rule is off by default. CloudWatch receives up to ten custom metrics for one environment. The remaining counters stay in aggregate logs. Running AWS resources consumes credits and depends on the account staying on its Free Plan.

**Free Plan staging** — Both hosts use `t3.small` with standard CPU credits. The [preflight and cleanup guide](deploy/README.md#free-plan-rehearsal) covers plan expiration, credits, image eligibility and retained resources. The staging app uses `BENCH_AI_MODE=local`. It offers only direct Ollama and rejects hosted and personal-key provider requests. The grading checklist works without any model. The development server still supports provider testing.

Bench has a [two-host staging runbook](deploy/README.md). The app host terminates HTTPS and WebSockets at Nginx and stores SQLite on encrypted EBS. It sends bounded execution requests over mutual TLS to a separate private gateway. Only the gateway shares Piston's network. The [staging template](deploy/staging.yml) requires prepared images, identity volumes and an operator IP. The [manual release workflow](.github/workflows/release.yml) publishes the tested images to ECR after environment approval. It does not change running hosts.

**Launch status** — The local release rehearsal and trusted main push checks exercise the staging Nginx configuration, IP certificate rotation, WebSocket sessions and runner recovery on disposable Docker networks. Keep access restricted to trusted testers pending live staging verification. The public repository includes the example assessments and their grading fixtures.

**Retention** — Rooms and grading records expire after 24 hours. Quota counters are pruned daily after 48 hours. The staging maintenance job takes hourly encrypted snapshots and rotates them after 24 hours. An expired room can remain in a prior snapshot for up to another day under normal operation. Restores clean up expired rooms before use. Local sync files and exported Markdown remain under your control.

## Verification

Use a clean stack with port 3318 free. The regular suite uses an injected executor. The private Docker checks run all trusted fixtures on the pinned runtimes and repeat the browser flow against the app container. See the [runner notes](runner/README.md) for isolation checks and resource budgets.

```sh
npm ci --prefix Backend
npm ci --prefix Frontend
npm run lint --prefix Frontend
npm run build --prefix Frontend
npm test --prefix Backend
npm run smoke --prefix Backend
npm run smoke:feedback --prefix Backend
npm run smoke:sync --prefix Backend
npm run smoke:providers --prefix Backend
node runner/fetch.mjs
docker compose build piston verify problems
node runner/check.mjs --problems
docker build -f dockerfile -t bench-arena:local .
node runner/smoke.mjs
node deploy/check.mjs
node --test deploy/free-plan.test.mjs
bash deploy/test-ip-https.sh
docker build -f runner/gateway.Dockerfile -t bench-gateway:verify .
docker build -f dockerfile -t bench-app:verify .
node runner/releaseSmoke.mjs
```

The browser suite uses installed Chrome on Windows. Elsewhere run `npx playwright install --with-deps chromium` in `Backend` first. The feedback tests use OpenSSL from PATH or Git for Windows to generate disposable localhost certificates. They simulate OpenAI responses without spending credits. The arena tests edit the code, run samples, submit, check results and debrief, reload, resume and clear history. The Docker smoke test creates its own Compose project with a temporary database and removes it on exit.

The app can run without Docker for editor work. Start `npm start --prefix Backend` after the frontend build and open [localhost:3000](http://localhost:3000). For hot reload use `APP_ORIGIN=http://localhost:5173` in the backend environment and `npm run dev --prefix Frontend`. Execution requires the private Compose network. There is no fallback that runs submitted source on the host.

## Persistence and recovery

- A single server owns `Backend/data/arena.sqlite` with versioned migrations, foreign keys, WAL and synchronous FULL. Every accepted edit is saved before broadcast. The server checks the acknowledged revision on Run and Submit.
- The editor locks at the server deadline. Samples stop then. The server accepts in-flight edits for another 15 seconds, then atomically freezes the canonical text. Startup applies overdue deadlines and reclaims interrupted grading attempts.
- Three slots are shared. Grading has priority. A busy sample request returns HTTP 503 with a two-second retry delay. Runner failures back off from 2 to 30 seconds. Ten unsuccessful attempts require **Retry grading**, which keeps the original submission ID and frozen code. Completed results are immutable.
- Rooms expire after 24 hours. Room tokens stay in memory, resume cookies are scoped and HttpOnly, and only digests are persisted. Resuming rotates the bearer token and disconnects the previous editor. Local history keeps at most 20 summaries without code or credentials. Clearing it removes the local shortcuts. Server data expires independently.
- Classic rooms reject active assistance and folder routes. The original trusted local stack connects to Piston directly. The [release rehearsal](deploy/verify.compose.yml) uses the mutual TLS gateway with disposable certificates on port 3319.

## Phase 0 workbench

The editor still uses the authenticated `/yjs|<roomId>` namespace, an isolated validation document and 64 KiB source, 256 KiB update and 512 KiB state limits. Monaco workers and font assets are bundled locally. A JavaScript diagnostics request checks the worker under CSP. Python checks highlighting. The editor is lazy-loaded when a round opens. Vite still reports a large Monaco chunk.
