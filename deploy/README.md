# Bench staging and release runbook

The [staging stack](staging.yml) permits HTTPS from a single operator address. Keep that restriction through the launch checks in [PLAN.md](../PLAN.md). The local rehearsal uses disposable containers and certificates. It cannot prove AWS isolation, DNS, TLS trust or incident response.

## 1. Rehearse the candidate

Use a disposable Linux x86-64 Docker host with cgroup v2. Allow only trusted source and fixtures on the privileged runner. Run [the sandbox and problem gates](../runner/README.md) and [the app checks](../README.md#verification). Keep port 3319 free.

```sh
node deploy/check.mjs
cfn-lint deploy/registry.yml deploy/staging.yml
docker build -f runner/gateway.Dockerfile -t bench-gateway:verify .
docker build -f dockerfile -t bench-app:verify .
node runner/releaseSmoke.mjs
```

The [rehearsal](verify.compose.yml) creates separate app and sandbox networks. It takes the gateway offline, queues a submission, restarts the app with execution paused, then confirms that the original submission completes. It exercises JavaScript Debug, Python Classic, resume, WebSockets, browser sync, CLI fallback and local feedback. The test replaces the native picker and Ollama. No provider key is needed. Test spending controls independently with the backend suite.

## 2. Publish immutable images

Obtain approval for the target account, region, domain, budget and retention. EC2, IPv4, EBS, ECR and monitoring can incur charges. Review CloudFormation change sets, including IAM changes, before execution.

1. Set up the account's [GitHub Actions OIDC provider](https://docs.github.com/en/actions/how-tos/secure-your-work/security-harden-deployments/oidc-in-aws) for the STS audience. Protect the GitHub environment `bench-release` with required reviewers and restrict it to the protected main branch. Do this before trusting the environment subject.
2. Deploy `registry.yml` with `CAPABILITY_IAM`. Confirm the repository parameter matches the owner and repository exactly. Set the environment variables `PUBLISHER_ROLE` and `ECR_URI` from the two outputs, and `AWS_REGION` from the target region.
3. Manually run [Bench release candidate](../.github/workflows/release.yml) on main. The verification job has no AWS permissions. The separate publishing job loads its exact image archive and uses the temporary role to push to one immutable repository. Review scan results. Keep the current and previous `release.env` artifacts with their commit IDs. Publication alone changes no host.
4. On isolated image builders, pull **by digest** using a temporary read-only ECR role. Prepare encrypted x86-64 Linux AMIs with Docker, Compose v2, curl, flock and the host files below. Keep the app image only on the app AMI and gateway and Piston images only on the runner AMI. Confirm `docker image inspect` works for every digest after boot. Remove build credentials, Docker registry credentials, machine-specific identity and build logs before capture. Never bake TLS keys, database files or environment secrets into an AMI.

## 3. Prepare the hosts and storage

Use a root-owned `/opt/bench/deploy` containing `host.sh` and the host's Compose file. On the app AMI also install Nginx, the [proxy configuration](nginx.conf) and both backup systemd units. Replace `bench.example.invalid` with the approved DNS name. Check `nginx -t` after mounting the web certificate. The proxy overwrites forwarding headers and terminates HTTPS and WSS on port 443. Express listens only on loopback. Keep the app VM dedicated to Bench.

Place the host's digest entries in `/etc/bench/release.env`. The app file also needs `BENCH_ENVIRONMENT` matching the CloudFormation environment and `AWS_REGION`. Keep `/etc/bench/controls` on the app host. Provision these disks ahead of time.

| Disk | Required contents |
| --- | --- |
| App identity | Encrypted volume with `app.env`, `client/ca.pem`, `client/app.pem`, `client/app.key`, `web/fullchain.pem`, `web/server.key` and `backup.key` |
| Runner identity | Separate encrypted volume with `server/ca.pem`, the public client certificate `server/app.pem`, `server/runner.pem` and `server/runner.key` only |
| Empty data snapshot | Encrypted snapshot of an empty Linux filesystem at most 20 GiB, with `data/` and `backups/` owned by UID 1000 and mode 0700 |

Use unique filesystem labels for role-specific identity and data volumes. Both identity volumes must be in the chosen availability zone, unattached and read-only at `/srv/bench/identity` on their respective hosts. Configure mounts by label or volume ID. Mount the app data filesystem at `/srv/bench/store`. Verify encryption, ownership and disk identity before use. Never format an existing data disk. Keep the private CA signing key offline. Issue the server certificate for `runner.bench.internal` with server authentication and the app certificate for client authentication. The gateway checks both the issuer and the exact client certificate. Rotate the pinned certificate and matching client together during maintenance.

Keep `app.env` readable only by the host administrator. Set `APP_ORIGIN=https://your-approved-host` and a stable, random `USAGE_HMAC_SECRET`. Leave `OPENAI_API_KEY` unset and `FREE_AI_DAILY_GLOBAL_CAP=0` until spend approval. Set `HOSTED_INPUT_USD_PER_MILLION` and `HOSTED_OUTPUT_USD_PER_MILLION` from your billing agreement for estimates. Use a separate random **32-byte binary** backup key. Escrow a protected copy outside the host. Allow container UID 1000 read access only to its own TLS files and the maintenance container's single backup key. Keep secrets, backups, release files and certificates outside Git.

Install the appropriate `app-mounts.conf` or `runner-mounts.conf` as `/etc/systemd/system/docker.service.d/bench.conf`. Install `bench@.service` under `/etc/systemd/system`. Configure the mounts in fstab using filesystem labels and allow enough device timeout for EC2 volume attachment. Reload systemd and enable only `bench@app.service` or `bench@runner.service` for the host's role. Docker must wait for the required mounts. Provide a restricted operators' console or an offline disk maintenance process before creating the stack. There is no SSH ingress or runner instance profile.

## 4. Restrict and verify staging

Create a change set from `staging.yml` with the two prepared AMIs, identity volume IDs, empty snapshot, availability zone, staging client IPv4 address and alert email. Use a unique environment name and `CAPABILITY_IAM`. The stack creates a new VPC, not a route into an existing application network. Confirm the designated app operator is the only allowed HTTPS source. After approval and stack creation, confirm the SNS subscription, point the staging DNS record at `StagingAddress` and start the proxy. Enable `bench-backup.timer` and verify its first successful run.

- Verify the runner has no public IP, internet or NAT route, instance role, app volume or Docker socket. Confirm metadata is disabled and only the app security group can reach port 8443. Validate the gateway rejects an untrusted certificate and cannot expose Piston management. Validate OS firewall rules and the pinned runtime versions. [Security groups](https://docs.aws.amazon.com/vpc/latest/userguide/security-group-rules.html) alone do not block the VPC DNS resolver. Repeat the trusted job network-isolation checks on staging, including DNS, internet, metadata, gateway and application denial.
- Verify `/health` for liveness and `/ready` for runner connectivity. Check a WSS join, sample and full submission, resume and debrief in both languages. Exercise three concurrent samples, a fourth busy response with a two-second delay, grading priority, gateway outage and recovery. Confirm one retry at most per sample action.
- Test browser folder access and CLI takeover with a disposable room. Verify [Ollama from the exact deployed origin](../README.md#direct-ollama). Check cloud quotas with approved test limits. The public repository includes example grading fixtures. Replace them with a non-public test bank before relying on secrecy for a competitive assessment.
- Verify the CloudWatch dashboard and alarm notifications, then run a backup restore and rollback rehearsal on isolated volumes. Capture results and the three deployed digests. Do not open general ingress with any launch gate outstanding.

## 5. Incident controls

Use the app host's restricted operator console. Changes apply before new dispatches. In-flight requests may finish.

```sh
touch /etc/bench/controls/execution.paused
touch /etc/bench/controls/ai.paused
```

The first file pauses execution and preserves the grading queue. The second pauses cloud calls including personal keys. Browser-local Ollama remains independent. Remove the corresponding flag only after recovery. Check the queue drains and the hosted cap remains correct.

The application writes aggregate [CloudWatch embedded metrics](https://docs.aws.amazon.com/AmazonCloudWatch/latest/monitoring/CloudWatch_Embedded_Metric_Format_Specification.html) once per minute. Investigate missing telemetry or runner unavailability, pending age over 60 seconds, failed grading, disk below 15% or hosted cap usage at 80%. Review retries, busy samples, latency, timeouts, sync conflicts, token counts and quota denials. Cost is estimated from provider-reported usage and configured rates. Reconcile unpriced calls with provider billing. Never attach code, tokens, request bodies or database contents to alerts.

## 6. Recovery and rollback

The maintenance container uses [SQLite VACUUM INTO](https://www.sqlite.org/lang_vacuum.html) for a consistent snapshot, then authenticates and encrypts it with AES-256-GCM. Temporary plaintext lives on tmpfs. Size it for the database and monitor failed timers. The hourly timer prunes archives aged 24 hours or more and creates a new archive. A failed timer can delay deletion. Backups share the retained encrypted data volume. They cover migration recovery and accidental data changes, not loss of that volume.

1. Drain traffic and pause execution and cloud calls. Record the active and previous release manifests and confirm `host.sh save` succeeds. Keep the backup key available. Never copy just the SQLite main file while WAL is active.
2. During an upgrade, stop old containers and unmount disks before moving identity or data volumes. This stack uses a fixed private gateway address and single-attach disks. Avoid a blind in-place CloudFormation replacement. Stage replacement hosts in an isolated stack, using a restored copy for testing, or arrange a maintenance window with explicit detach and reattachment. Start the compatible runner first. The app host script stops the previous app and takes a backup before starting migrations.
3. For a compatible rollback, restore all three previous image digests and restart in the same order. For an older schema, restore a **pre-migration** archive using `/bin/bash /opt/bench/deploy/host.sh restore arena-<timestamp>-<uuid>.enc`. The restore verifies authentication, database integrity and foreign keys, purges expired rooms and old counters and invalidates leases. It refuses to overwrite existing files.
4. With the app and backup timer stopped, quarantine the old database and its WAL, SHM and journal sidecars together. Promote `data/recovered.sqlite` to `data/arena.sqlite` on the same volume. Keep traffic closed until the compatible app starts, expiry cleanup runs, both languages pass and grading and quota counts are reconciled. A restore loses writes after the snapshot and may revive revoked credentials. Rotate affected credentials and invalidate restored sessions before reconnecting users. Keep paid calls paused until billing is reconciled.
5. Confirm backups resume. Clean up temporary resources and retained EBS volumes and ECR images according to the agreed retention policy. Stack deletion alone leaves retained resources billable.
