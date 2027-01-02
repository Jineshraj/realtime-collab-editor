# Bench development log

This is the project's append-only history. Keep earlier lines unchanged. Add each new entry at the end of this file, even when a later decision reverses an earlier one. To correct a mistake, append a correction that names the original entry and explains what changed.

Use [PLAN.md](PLAN.md) for acceptance criteria and the [README](README.md) for current setup instructions. This log records what happened, why decisions were made and how the team checked the results.

## How to add an entry

Copy this format to the bottom. Record checks that actually ran and identify any that are still pending. Keep credentials, private test values and submitted code out of the log.

```md
## YYYY-MM-DD — Phase N — Short description

**Goal** — What were we trying to achieve?
**Work completed** — What changed and where?
**Challenge and decision** — What failed, what caused it and why did we choose this fix?
**Verification** — Which checks ran and what were the results?
**Follow-up** — What remains open, or which earlier entry does this correct?
```

## 001 — Collaborative editor foundation

The initial history below comes from Git. The later entries were reconstructed on 2027-01-01 from the working tree, project notes and local test runs. They use milestone names where a commit date was unavailable.

| Date | Commit | Work completed |
| --- | --- | --- |
| 2026-07-09 | `24a67f1` | Set up the frontend and Express backend, Socket.IO, Yjs synchronization and a health endpoint. |
| 2026-07-12 | `935ff0a` | Added the username entry screen and bound Monaco to a shared Yjs document. |
| 2026-07-13 | `ac45d1c` | Added connected-user presence and updated the user list as people joined or left. |
| 2026-07-17 | `f94c236` | Refined the editor layout and added a multi-stage Docker build that packaged the frontend with the backend. |
| 2026-07-17 | `8de63ad` | Served the built UI through Express, replaced the placeholder root response and updated the page title and favicon. |

**Challenge** — The original client connected to a fixed localhost address and joined one shared `monaco` document. The server allowed any origin. Independent interview attempts needed separate documents, access checks and a reliable way to freeze the exact code being graded.

## 002 — Interview platform plan and HTML prototype

**Work completed** — Reviewed the project plan and revised it to v7.3. Defined Debug rounds with deliberately faulty implementations and Classic rounds with only an input parser. Made a complete timed attempt with deterministic feedback the first product milestone.

**Decisions** — Chose SQLite for a single application process, a private execution service and server-owned deadlines. Deferred AI calls, folder synchronization, CLI support and public deployment to later phases. The public deployment plan calls for a separate runner VM because Piston requires privileged execution.

**Prototype** — Reviewed, corrected and browser-tested the [standalone HTML workbench](bench_hybrid_ai_mock_coding_interview_workbench.html). Adopted its lobby, round setup, Studio and Paper themes, problem pane, editor, test tray, history and debrief as the UI reference.

**Challenge** — The prototype bundled test data and simulated some features. We kept it outside the served application and moved grading, hidden fixtures and reference answers out of the browser. The prototype's Python, AI and folder previews were not evidence that those services worked.

## 003 — Phase 0 — Room isolation and editor reliability

**Work completed** — Replaced the shared document with temporary, authenticated rooms. Added same-origin WebSockets, JavaScript and Python starters, a read-only server snapshot and locally bundled Monaco workers.

| Challenge | Decision and evidence |
| --- | --- |
| A namespace creation check alone could miss a later join to an existing room. | Checked the requested namespace and room credential on every join before sending document data. Tested invalid tokens, cross-room joins and incorrect origins. |
| Initial sync acknowledgments and live updates took different paths. | Validated both against a temporary Yjs document before publishing. Enforced 64 KiB of source, 256 KiB per incoming update and 512 KiB of encoded state. |
| An editor could submit stale text or send another update after freezing. | Compared the requested snapshot with the canonical server text. Verified that late edits and reconnects did not alter the frozen copy. |
| Monaco could request diagnostics before JavaScript finished registering. | Retried the registration race and checked a real worker response under the content security policy. Python used syntax highlighting only. |

**Verification** — Six automated tests passed at this milestone. Browser checks covered fresh loads, editing, freezing, switching themes and opening a Python room. These temporary rooms were replaced by persistent attempts in Phase 1.

## 004 — Phase 0 — Piston and Docker verification

**Work completed** — Pinned the Piston image by digest and verified runtime downloads by checksum. Installed Node 20.11.1 and Python 3.12.0 during the image build. Restricted the gateway to language, source and stdin. Configured two seconds of wall time and CPU time per job, 128 MiB of memory, 64 processes and 1 MiB per output stream.

**Challenges and fixes**

- Recursive ownership changes at startup copied the installed runtime layers. Set package ownership during installation and limited startup changes to writable top-level directories.
- Compose tried to pull locally named images. Set the local services to use explicitly built images and disabled automatic pulls.
- The first memory assertion expected a direct kill signal. Both runtime wrappers reported exit code 137 with a peak of 134,216,000 bytes. Updated the test to require evidence of memory pressure and a compatible termination reason. An arbitrary runtime error cannot pass this check.

**Verification** — After the API became ready, the first and repeat jobs measured 895 ms and 370 ms for JavaScript, and 291 ms and 180 ms for Python. These were individual local observations. Both warm jobs met the two-second target. The suite checked exact multiline output, a 600,000-byte response, overflow, timeout, memory pressure and rejected limit increases.

Docker inspection confirmed an internal network, no published runner port and no application mounts. Jobs saw no external network interface or Docker socket. The [runner notes](runner/README.md) preserve the digest, host requirements and measured results.

## 005 — Phase 1 — Persistent timed interviews

**Work completed** — Added [CI](.github/workflows/ci.yml), Git and Docker exclusions, and [versioned SQLite migrations](Backend/services/database.js). Enabled foreign keys, WAL and synchronous FULL. Added room-bound bearer credentials, scoped resume cookies, token rotation, sign-out, rate limits and 24-hour room expiry.

**Decision** — The plan proposed checkpointing dirty documents every two seconds. For the single-process arena, we saved each accepted edit before broadcasting it. This let the server recover the last acknowledged revision after a crash. The trade-off is more frequent database writes.

**Timer and submission** — Bound the problem version, language, round type and 30- or 45-minute duration when creating the room. Locked the editor and stopped sample runs at the deadline. Allowed 15 seconds for in-flight edits. Manual Submit and automatic expiry use the same transaction to freeze the canonical solution and create one pending submission.

**Recovery** — Added three shared execution slots with grading priority. Each attempt must still own the submission before committing a result. Transient failures retry after increasing delays from 2 to 30 seconds. After ten unsuccessful attempts, the user must explicitly retry. A retry retains the original submission ID and frozen code.

**Verification** — [Room tests](Backend/tests/rooms.test.js) covered authorization, expiry racing with Submit, stale edits, full execution slots and manual retry. [Crash tests](Backend/tests/recovery.test.js) killed a server process before execution, after execution but before commit, and after commit. Each restart preserved the edited text, one frozen submission and one durable result. The committed result was not executed again.

## 006 — Phase 1 — Problem bank and large-input failures

**Work completed** — Adapted the five prototype problems into ten starters and ten reference implementations. Added six partial fixes for the three Debug problems. Removed comments that revealed fixes and added samples and private cases to distinguish incomplete solutions.

| Round | Problem | Behavior checked |
| --- | --- | --- |
| Debug | Sliding window rate limiter | Admission cap and exact expiry boundary |
| Debug | LRU cache eviction | Capacity and recency after a read |
| Debug | Cron next-run scheduler | Hour rollover and midnight |
| Classic | Merge overlapping intervals | Touching, nested and unsorted intervals |
| Classic | Minimum window substring | Missing or repeated characters and earliest ties |

**Challenge** — The largest valid rate-limiter input was about 1.1 MB. It exceeded the original gateway and JSON parser limits. Raising those limits exposed a second failure. A correct solution still returned incomplete output because Piston destroyed its stdin pipe before buffered writes finished.

**Fix** — Capped stdin at 1,200,000 bytes and the encoded JSON request at 8 MiB. Patched the [pinned image](piston.Dockerfile) to let stdin drain. Kept the original time, memory and output budgets.

**Verification** — The [problem verification suite](Backend/scripts/verifyProblems.mjs) passed all five problems in both runtimes. Debug starters passed at least one sample and failed another. Partial fixes passed the visible samples while still failing a hidden case. Both languages returned exact output for every generated maximum-size case. The valid rate-limiter result was 599,999 bytes because the first request was admitted. The earlier all-false transport probe was one byte larger.

## 007 — Phase 1 — Browser workbench and release checks

**Work completed** — Built the React lobby, round filters, language and duration controls, split-pane editor, sample results, console, submission results and read-only checklist. Added active and graded resume. Local history retains at most 20 summaries without code or credentials.

| Challenge | Resolution |
| --- | --- |
| Multiline test input triggered automatic indentation. Windows line endings also put Monaco and Yjs offsets out of agreement. | Simulated a paste without changing the host clipboard, forced LF in the editor and compared the exact saved source with the reference. |
| Vite inlined small font subsets that the content security policy blocked. | Emitted same-origin font files, added a local icon and reran Chrome with console-error checks. |
| The Docker build reported dependency advisories. | Applied compatible updates and overrode Monaco's DOMPurify dependency within version 3. Both npm audits reported zero findings at the time of verification. |
| A test run reached the 20-second harness timeout during a Docker build. | Increased the test harness allowance to 60 seconds and reran the suite. The two-second submitted-code limit stayed unchanged. |

**Verification** — All 14 backend and gateway tests passed. Frontend lint, the production build and the local browser suite passed. Tests checked public field lists and scanned REST responses, Socket.IO payloads and built browser files for private fixture values. The browser suite checked the fields retained in local history.

The [Docker browser test](runner/smoke.mjs) completed JavaScript Debug and Python Classic attempts through the real runner. It covered editing, sample Run, reloading an active room, Submit, grading, debrief, reopening the graded room and clearing history. The temporary containers, networks and database were removed afterward.

**Open at the end of Phase 1** — The arena was verified locally for trusted testers. The privileged runner still requires a dedicated host before public use. Vite still reported a large Monaco chunk after lazy loading. The GitHub Actions workflow was added, with local verification recorded here. AI assistance, Markdown exports, folder sync, CLI support and public deployment remained planned work. Extend the privacy tests as each new output becomes available.

## 008 — 2027-01-01 — Phase 2 — OpenAI partner and debriefs

**Goal** — Let a candidate ask for help during Debug rounds and request feedback on a graded submission in either mode. Keep the test checklist available even when the provider is disabled, the quota runs out or a request fails.

**Work completed** — Used the [HTML prototype](bench_hybrid_ai_mock_coding_interview_workbench.html) as the reference for the right-hand Partner drawer, AI settings and wider review dialog. Added Request hint, Explain failure and Check complexity. Classic hides the drawer and rejects assistance on the server while solving. Both modes offer a post-round checklist and Markdown download. Generating a review is an explicit action.

**Provider decision** — Chose OpenAI's Responses API with GPT-5.4 mini for the first adapter. [aiPartner.js](Backend/services/aiPartner.js) uses a fixed HTTPS endpoint, disallows redirects and asks for structured JSON. Debriefs cover approach and complexity, edge cases and verification, and one actionable next step.

**Challenges and decisions**

- A sample failure can become misleading after an edit. Saved the failed visible sample summaries with the server revision and require a matching revision for an explanation. Reviews use the immutable submission. Only pass, fail and skip information about hidden tests goes to the provider.
- A source file can exceed the context budget. Used a conservative UTF-8 byte bound within the 6,000-token input allowance. Drop the problem narrative first, then shorten source if necessary and show a notice. This can shorten code earlier than a model-specific tokenizer would. Output is capped at 600 tokens.
- The existing local arena used HTTP. Added optional [HTTPS configuration](arena.https.yml) and blocked personal-key requests over HTTP in the client and server. Personal keys stay in tab memory unless the user explicitly opts into browser storage. Settings explains the risk and offers Forget key.
- Provider text can contain HTML, images or unsafe links. The UI sanitizes Markdown and strips active links and images. The export builds a new Markdown file from the displayed text and escapes punctuation so another renderer cannot reactivate the original markup.

## 009 — 2027-01-01 — Phase 2 — Spending limits and recovery

**Challenge** — Simultaneous clicks can submit more than one paid request. A process can also stop after sending a request but before saving the response. Retrying automatically could charge the user twice.

**Work completed** — Added a second [SQLite migration](Backend/services/database.js) and a [feedback service](Backend/services/debriefService.js). The server commits the request ID and all applicable quota reservations in one transaction before dispatch. Concurrent review requests share one pending call. A successful response, version and completion state commit together. Regeneration keeps agent notes separate and replaces the previous generated sections only after success.

**Accounting** — Hosted calls require a configured provider key and positive daily cap. Each room has five interactive calls and one review. Both count against the rolling 20-call IP allowance and global minute and day limits. The server records reported token usage. Personal-key requests skip hosted counters. Explicit regeneration allows three requests per room and ten per IP each minute.

**Recovery** — Opening, refreshing and exporting a review do not dispatch a provider request. A hard stop during dispatch leaves a durable reservation. On restart the server marks the request interrupted and keeps the checklist. A new attempt requires explicit regeneration with a personal key.

**Verification** — All 23 backend and gateway tests passed, including nine [feedback tests](Backend/tests/feedback.test.js). They exercised repeated reads, concurrent writes, exhausted quotas, provider timeouts, interrupted dispatch, failed regeneration, agent notes and secret handling. The [HTTPS browser suite](Backend/scripts/feedbackSmoke.mjs) used disposable certificates and simulated responses to check personal-key storage, Classic restrictions, cache reuse and unsafe Markdown. The original browser suite, lint, production build and Docker image build passed. The [Docker browser test](runner/smoke.mjs) also completed JavaScript Debug and Python Classic rounds against real Piston with hosted AI disabled. It removed its temporary stack and database.

**Follow-up** — No live OpenAI request was made and no provider credit was spent during verification. Live model access, billing and feedback quality remain unverified. [Setup instructions](README.md#phase-2-feedback) cover hosted calls and personal keys. Phase 3 still needs the folder connection, synchronization and conflict handling.


## 010 — 2027-01-01 — Phase 3 — Debug room folder sync

**Goal** — Let a candidate and a local coding agent work on the same solution without losing either draft or sharing hidden tests.

**Work completed** — Added a [SQLite migration](Backend/services/database.js) and the [room sync service](Backend/services/syncService.js). A Debug room has one 15-second lease. A confirmed takeover invalidates its previous ID. Conditional reads renew the lease even when no files changed. The scoped sync token cannot run code, submit, open the editor or call the AI routes. Classic rooms reject folder access.

**Challenges and decisions**

- A new sample report or debrief can change the folder while the solution stays identical. Gave the manifest its own ETag and retained the ten most recent published solution revisions. The browser records the revision and SHA-256 only after verifying the disk bytes.
- The initial three-way merge flagged adjacent line replacements as overlapping. Preserving newline boundaries lets independent edits survive. Clean changes enter Yjs through a delta after SQLite commits. Missing, mismatched and evicted bases require a decision. Concurrent changes to very large files also go to manual review to bound merge work.
- A stale tab or external editor can change a file between polls. The [browser session](Frontend/src/app/folderSession.js) serializes writes, checks stable timestamps and hashes every 750 ms, retries rename gaps, revalidates the lease and checks the file again before closing the write. External editors still control their own writes.
- Submission stops solution updates. Agent notes can continue until expiry. Notes appear in the debrief only after successful grading. The folder receives visible examples and sample reports. Hidden grading results stay out of the folder.

## 011 — 2027-01-01 — Phase 3 — Folder drawer, conflict recovery and verification

**Work completed** — Followed the [HTML workbench](bench_hybrid_ai_mock_coding_interview_workbench.html) for the [Folder sync drawer](Frontend/src/app/FolderSync.jsx), file tree, preview, status and optional sample auto-run. Added HTTPS feature detection, empty-folder setup, IndexedDB reconnect, disconnect, forget and confirmed takeover. The browser can run samples 1.5 seconds after a clean agent merge if the revision still matches.

**Challenge and decision** — An inline diff made short edits hard to read in the narrow drawer. Split it into labeled server and local previews. Keep local, Keep server and Merge manually recheck both versions. Replaced drafts get timestamped backups. If either copy changed while the user was deciding, the drawer requests another review.

**Verification**

- All 28 backend and gateway tests passed, including five [sync integration tests](Backend/tests/sync.test.js). Four additional [folder session tests](Backend/tests/folderSession.test.js) passed separately with simulated network failures and file writes. These include aborting a staged write on connection loss, preserving an external edit with an unchanged timestamp and backing up the server version before keeping local.
- The arena, feedback and [HTTPS folder browser suites](Backend/scripts/syncSmoke.mjs) passed in Chrome. The folder suite used an isolated Chromium filesystem with real handles and IndexedDB, a replacement for the native chooser and a simulated executor. It covered nonempty-folder rejection, both relative instruction paths, takeover, automatic sample Run, read-only restoration, editor rename, disconnected edits, conflicts, stale decisions, backups, missing baseline after resume, frozen code and post-grade notes. Added this suite to CI.
- Frontend lint, the production bundle and the Docker app image build passed. Vite still reports a large Monaco bundle.

**Follow-up** — Automatic approval review hit a usage limit before an additional Chrome network-toggle run. The Node tests cover connection loss. The operating system picker and native agent sessions remain unverified. Claude Code and Gemini CLI were unavailable locally. Both pointers resolved to AGENTS.md in the seeded test folder. The [setup guide](README.md#phase-3-browser-folder-sync) documents the native checks. The standalone sync CLI remains in Phase 4.

## 012 — 2027-01-01 — Phase 4 — Provider selection and direct Ollama

**Goal** — Let candidates choose a feedback provider while keeping cloud credentials separate and preserving the checklist whenever a provider is unavailable.

**Work completed** — Used the [HTML reference](bench_hybrid_ai_mock_coding_interview_workbench.html) for the provider selector, settings fields and partner drawer. Extended the [cloud adapter](Backend/services/aiPartner.js) and [feedback service](Backend/services/debriefService.js) to cover OpenAI, Gemini, Anthropic, Groq and OpenRouter. Kept OpenAI as the hosted default. Other cloud options use a personal key over HTTPS. The provider picker separates saved keys, clears unsaved input on a switch and identifies the selected provider before sending code.

**Challenges and decisions**

- The five cloud APIs use different request formats, authentication headers, completion indicators and usage fields. Adapted a shared prompt to fixed endpoints and normalized the returned sections and usage. Incomplete output leaves the previous review available. No automatic retry or charge to another account occurs.
- A local model needs the same filtered problem context as a cloud request. The server checks the room, revision and grading state before returning a filtered prompt. The [browser client](Frontend/src/app/directOllama.js) connects to localhost only on request. The CSP permits the Ollama loopback origin. Blocked access shows origin and browser permission guidance. Local feedback remains in the review dialog for export and does not replace saved cloud sections.
- The first Chrome test could not locate the new selector with an exact text label because it also contained option text. The test now selects the accessible combobox by name. Reviewed the settings and CLI drawer screenshots and added a shell selector for PowerShell and Bash or zsh.

## 013 — 2027-01-01 — Phase 4 — Standalone folder client and verification

**Work completed** — Shipped [sync.mjs](Frontend/public/cli/sync.mjs) with no npm dependencies. The Debug drawer offers a download, origin and room command, and an explicit scoped token copy action. The CLI accepts a hidden terminal prompt or SYNC_TOKEN. It creates a room subfolder, polls over HTTPS every 1.5 seconds and keeps confirmed revisions, hashes and expiry outside the workspace. Documented [setup, permissions and fallback](README.md#phase-4-providers-and-cli).

**Challenges and decisions**

- Obtaining a credential could disrupt another writer. Separated token issuance from lease acquisition. A busy room requires explicit takeover. Conditional reads renew the lease while the user reviews a conflict. A stale writer loses access.
- A missing baseline, evicted revision or overlapping edit requires review. The CLI offers local, server and manual choices. It rechecks the original files and server revision, saves replaced drafts and verifies the bytes after staged replacement. The path checks reject traversal, links and Windows junctions. The client keeps notes writable after submission while the solution remains frozen.
- Windows sandbox restrictions initially blocked Git OpenSSL and creation of the temporary test junction. The approved test runs used disposable localhost certificates and an isolated test directory. The linked-directory test confirmed that the CLI refused to write outside the workspace.

**Verification** — All 39 backend, gateway and client tests passed, including the [provider contracts](Backend/tests/feedback.test.js) and [CLI tests](Backend/tests/cli.test.js). All four headless Chrome suites passed. The [Phase 4 browser suite](Backend/scripts/phase4Smoke.mjs) disabled browser directory access, checked a blocked Ollama connection, exercised simulated cloud and local feedback, downloaded the standalone client and launched it against the HTTPS app. A real file edit reached Monaco, the sample report returned to disk, the submitted snapshot stayed frozen and agent notes appeared in the debrief. Added the suite to CI. Frontend lint, the production bundle, CLI syntax, Docker image build and Git whitespace checks passed. The source and built CLI hashes matched.

**Follow-up** — The provider tests used simulated responses and the browser tests used an injected runner. No paid model requests were made. Live cloud credentials, a real Ollama installation and browser permissions at the eventual deployed HTTPS origin remain unverified.

## 014 — 2027-01-01 — Phase 5 — Private runner and release rehearsal

**Goal** — Separate the application from privileged Piston and test the launch path with the two supported languages. GitHub Actions had passed the arena and sandbox jobs for the previous main commit df48cda.

**Work completed** — Added a [gateway](runner/server.mjs) and [application client](runner/transport.mjs) with mutual TLS, client certificate pinning, runtime checks and a three-request limit. The release configuration sends only language, code, stdin and a bounded time budget. The gateway returns an allowlisted result. The application exposes separate liveness and readiness checks. The browser retries a busy sample request once after two seconds with the original editor revision. It does not repeat a submission or AI request.

**Challenges and decisions**

- The development Compose stack let the application reach Piston directly. The [release rehearsal](deploy/verify.compose.yml) instead connects the application to the gateway and places Piston on a separate internal network. The AWS design puts the two services on different machines.
- A failed runner must not prevent someone from submitting. The [release smoke test](runner/releaseSmoke.mjs) stopped the gateway, checked the sample failure, queued a submission, restarted the application and verified that grading resumed under the original submission ID. Extended the folder and CLI suites to run against the built images.
- Suspending execution and suspending cloud spending are independent operator actions. Added file-based controls, queued submission timestamps, and aggregate [CloudWatch metrics](Backend/services/operations.js) covering latency, retries, failures, disk availability, conflicts, spending estimates and unpriced calls. The tests check that pausing cloud calls preserves quota.

**Verification** — All 42 backend, gateway and client tests passed. Frontend lint, the production bundle, all four Chrome suites and the app and gateway Docker builds passed. The final isolated release rehearsal completed real Piston JavaScript Debug and Python Classic rounds, WebSocket resume, browser folder sync, CLI fallback, post-submit notes and a simulated local model review. The sandbox suite passed its isolation and resource checks and all five problems in both languages. Temporary Docker projects and their test volumes were removed.

## 015 — 2027-01-01 — Phase 5 — Recovery and restricted staging preparation

**Work completed** — Added [encrypted SQLite backup and restore](Backend/services/backup.js), hourly maintenance units, a retention notice, separate app and runner Compose configurations, an Nginx proxy, restricted [staging infrastructure](deploy/staging.yml) and [ECR resources](deploy/registry.yml). The manual [release workflow](.github/workflows/release.yml) separates privileged verification from the publishing job. The [runbook](deploy/README.md) covers identity disks, prepared machine images, release digests, pause controls, alarms and rollback.

**Challenges and decisions** — Copying an open SQLite file risks losing writes in the WAL. Used a consistent SQLite snapshot and authenticated encryption. Restore checks integrity, removes expired rooms and old counters, invalidates leases and refuses an occupied database path. The first Windows recovery test tried to remove a shared-memory file before the server closed. Reordered teardown and reran successfully. The hourly backups share the retained encrypted data volume, so recovery from loss of that volume remains outside this local backup design.

**Verification** — Both CloudFormation templates passed cfn-lint. The rendered Compose layout checks and Bash syntax check passed. The [launch tests](Backend/tests/launch.test.js) covered trusted and rejected TLS clients, wrong backup keys, restoring a prior snapshot into a fresh database, expiry cleanup and rotation. These checks used local certificates and temporary databases.

**Follow-up** — No AWS account was connected. No paid infrastructure, public deployment, ECR push or live provider request was made. The Phase 5 work is local. The live release workflow, staging isolation and load checks, deployed TLS and browser permissions, alarms and previous-image rollback still need verification. Keep public access closed until the remaining [launch gates](PLAN.md#phase-5--public-launch) pass.

## 016 — 2027-01-02 — Phase 5 — AWS Free Plan staging and local AI

**Goal** — Keep the out-of-pocket budget at $0 during a short, operator-only AWS demo. Preserve the separate execution host and the local Docker setup.

**Work completed** — Changed both [staging launch templates](deploy/staging.yml) to x86-64 t3.small with standard CPU credits. Reduced the backup scratch limit to 512 MiB. Added a [read-only account and image check](deploy/free-plan.mjs), its [tests](deploy/free-plan.test.mjs) and a [rehearsal and cleanup guide](deploy/README.md#free-plan-rehearsal). The manual release checks the target account before ECR login. It stops if the account, active Free Plan status, positive credits or a 24-hour cleanup margin cannot be confirmed. The separate operator check also tests regional eligibility and both prepared AMIs.

**Challenges and decisions**

- A hosted quota of zero still allowed someone to use a personal key. Staging now blocks both paths on the server. The existing Settings dialog offers only direct Ollama in local mode, skips saved cloud keys and keeps feedback buttons disabled until a model is selected. Grading and the checklist remain available without any model. The development server retains the cloud adapters for testing.
- The first Docker build failed during a BuildKit image download. Rebuilt with Docker Desktop's built-in builder and loaded the image into the local engine. The rehearsal used disposable certificates, trusted submissions and a simulated local model. The test removed its containers, networks and volume.

**Verification** — All 43 backend, gateway and client tests, three offline preflight tests, frontend lint and build, both CloudFormation templates, Compose checks and all four Chrome suites passed. The Docker release rehearsal passed JavaScript Debug and Python Classic, outage recovery, resume, folder and CLI sync, local-only settings and feedback. Vite still reports a large editor bundle.

**Follow-up** — No AWS infrastructure, image publication, plan upgrade or paid model request occurred. The preflight tests used fixtures. The actual deployment images, service access, CPU credits under load, backup capacity, network isolation and browser permissions on AWS still require verification. Account checks do not cap resource usage or stop a running stack. Keep public access closed.

## 017 — 2027-01-02 — Phase 5 — CloudWatch limit and HTTPS without a domain

**Goal** — Prepare the Free Plan changes for public main without provisioning cloud resources or buying a domain. A read-only AWS check confirmed the instance type in both candidate regions. The two prepared machine images still need a separate eligibility check.

**Work completed** — Limited [CloudWatch publication](Backend/services/operations.js) to eight custom metrics at idle and ten with both runtimes active. Kept all five alarm inputs and aligned the dashboard with the published names. Extra aggregate counters remain in the log event. Added an [IP certificate setup script](deploy/ip-https.sh), a [renewal hook](deploy/reload-ip-cert.sh) and the [operator procedure](deploy/README.md#https-without-a-domain). The operator can use the existing staging IP for HTTPS and WebSockets. The app stays restricted to one source address. The optional public port 80 rule is disabled by default and intended only for standalone certificate validation.

**Challenges and decisions** — The IP is assigned after creation, so the operator verifies it against the instance metadata service before certificate issuance. The resulting Nginx configuration and app origin use the same address. No CA request runs during tests or a push. The first Docker outage rehearsal aborted after five seconds while the gateway client allowed up to eighteen seconds for a failed connection. Increased only the sample outage probe timeout to twenty-two seconds and retained the required HTTP 503 response and the production execution limits.

**Verification** — Five offline preflight and infrastructure tests, proxy rendering and invalid IP rejection, Compose checks, both CloudFormation templates and all 43 backend tests passed. The rebuilt local Docker and Chrome rehearsal passed outage recovery, both languages and round types, resume, browser and CLI sync, and simulated local feedback. Disposable containers and volumes were removed. The GitHub push runs CI. Image publication remains a separate manual workflow.

**Follow-up** — No deployment, certificate request, paid AI call or plan change was made. Live IP validation, renewal, staging permissions and final AMI eligibility remain unverified. Use a single stable environment and check shared CloudWatch usage. Compute, storage, logs, images and IPv4 can still draw down Free Plan credits.

## 018 — 2027-01-02 — Phase 5 — Nginx rehearsal and release identity

**Work completed** — The [Docker rehearsal](runner/releaseSmoke.mjs) now tests the rendered IP configuration with a pinned Nginx container. Express listens only on loopback. The proxy alone mounts the web key. Added trusted main push coverage for the HTTPS rehearsal and checks on the rendered network layout. Updated the [registry template](deploy/registry.yml) to support an optional GitHub Actions identity provider and one exact release environment subject, including GitHub's immutable ID format. Existing accounts can reuse their issuer. Image permissions are limited to the stack repository.

**Challenges and decisions** — An invalid host name failed during TLS validation before reaching the proxy. Split that test into a TLS name mismatch and a certificate-valid but unexpected Host header. Verified a successful HTTPS request with a replacement certificate and rejection of the previous trust anchor. Reloaded Nginx without installing any system trust or contacting a certificate authority.

**Verification** — Six offline infrastructure tests, the Compose configuration checks and regional CloudFormation lint passed. The local Nginx and Chrome rehearsal passed both languages, WebSocket resume, gateway outage, queued grading recovery, browser and CLI sync and simulated local feedback. CloudFormation Guard 3.4.0 reported one finding on the registry template under the AWS IAM and ECR rules. IAM_POLICYDOCUMENT_NO_WILDCARD_RESOURCE flags the two account-level permissions in PublishPolicy. AWS requires a wildcard resource for Free Tier plan lookup and ECR authorization tokens. Restricted both by endpoint region, retained the finding and documented the [policy review](deploy/README.md#publisher-policy-review).

**Follow-up** — Read-only checks found no GitHub issuer or prepared staging resources in the checked account and regions. No provider, role, registry, machine image or stack was created. Account-aware change set checks, actual publishing, public certificate issuance, scheduled renewal and live staging remain pending. The new CI step has only been exercised locally.

## 019 — 2027-01-02 — Phase 5 — Isolated AWS staging foundation

**Goal** — Prepare staging in Mumbai while preserving the Free Plan credit balance. Keep the application offline until a credit-consuming rehearsal is separately approved.

**Work completed** — Split [the foundation](deploy/foundation.json) from [publishing permissions](deploy/registry.yml) and [the runtime](deploy/staging.yml). Created the foundation through an AWS CloudFormation change set. Its only resources are a dedicated VPC, two subnets with automatic public addresses disabled and an empty private ECR repository with immutable tags. The other stacks import the network, zone and repository ARN. Manual release verification now skips image archiving, AWS login and publication by default. Added [setup and teardown instructions](deploy/README.md#staging-without-consuming-credits).

**Challenges and decisions** — The former staging stack coupled networking to servers, storage and a public address. Separating those resources allows an isolated staging network to exist without a running application. The publisher remains off, including the two narrowly scoped IAM actions with the known Guard wildcard finding from entry 018. A test that read the first CloudFormation parameter pattern started reading the new stack name instead of the repository subject. Scoped that check to the repository parameter.

**Verification** — All three templates passed regional lint. The foundation passed the applicable Guard subnet and ECR checks. The AWS change set matched the reviewed template and contained exactly four additions with no IAM capabilities. After creation, verified local routing only, no internet gateway or network interfaces, no instances, disks or public addresses and zero registry images. The Free Plan balance was unchanged at verification. Seven infrastructure tests, the Compose checks, workflow parsing, offline IP configuration and 43 backend tests passed.

**Follow-up** — Keep the repository empty to preserve credits. No publishing role, running staging host, public certificate or hosted model was activated. Before a future launch repeat the Free Plan and image eligibility checks, review the intended credit use and cleanup window and verify the live isolation and recovery gates. The repository is retained on foundation deletion.
