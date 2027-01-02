# Bench staging and release runbook

The [staging stack](staging.yml) permits HTTPS from a single operator address. Keep that restriction through the launch checks in [PLAN.md](../PLAN.md). The local rehearsal uses disposable containers and certificates. It cannot prove AWS isolation, DNS, TLS trust or incident response.

## Free Plan rehearsal

Keep the spending limit at **$0 out of pocket**. Use the local test below unless the operator has approved a specific AWS rehearsal. Do not upgrade the account, join an organization, purchase a domain or accept an offer that switches the plan. The [AWS Free Plan](https://docs.aws.amazon.com/awsaccountbilling/latest/aboutv2/free-tier-plans.html) ends when credits run out or the plan expires, whichever comes first. Access to data ends with it.

1. Before creating any AWS resources, use Node 22 and a current AWS CLI v2 with the intended operator profile. Run the first command below with the expected 12-digit account ID. It reads [GetAccountPlanState](https://docs.aws.amazon.com/cli/latest/reference/freetier/get-account-plan-state.html) and requires an active Free Plan, positive USD credits and more than 24 hours remaining. The day is a project cleanup margin. Check the actual balance and expiration in Billing and allow enough credits and time for the entire rehearsal and removal.
2. Verify Free Plan availability for all services, including ECR, CloudWatch, SNS, EBS, snapshots and public IPv4. Count builders, image storage, logs, custom metrics, alarms and retained disks in the estimate. Use the [IP certificate option](#https-without-a-domain) for staging. Stop if anything needs a paid upgrade or eligibility is uncertain.
3. For a later compute rehearsal only, run the second command with the target region and both prepared private AMI IDs. It additionally requires EC2 DescribeInstanceTypes and DescribeImages permissions. Both [EC2 instance types and AMIs](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/ec2-free-tier-usage.html) must pass AWS eligibility filters. If a custom AMI fails this check, stay local.

```sh
node deploy/free-plan.mjs "$ACCOUNT_ID"
node deploy/free-plan.mjs "$ACCOUNT_ID" "$AWS_REGION" "$APP_AMI" "$RUNNER_AMI"
```

The release workflow repeats the account check before ECR login. Manual CloudFormation operations are separate. Repeat the checks immediately before launch. These checks cannot cap usage, guarantee that all resources qualify or stop running resources. The dashboard's hosted AI alarm measures application calls only.

Staging uses two x86-64 `t3.small` instances with [standard CPU credits](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/burstable-credits-baseline-concepts.html). Keep Piston isolated on its own VM. Check CPU credit balance, memory and grading latency under load, especially after bursts. Backup scratch space is limited to 512 MiB on the smaller host. Monitor the database size and verify backup success before migrations.

**Before expiry or credit exhaustion** — End the demo while access is available. Stop new room creation, drain grading, make an encrypted backup and verify an offline restore with the key held separately. Keep only approved data within the retention window. Pause the app and backup timer, stop the containers, unmount the disks and remove the approved demo stacks after verifying backups. Confirm removal of the demo stacks and release of the IP. Inventory retained volumes, pre-created identity disks, AMIs and backing snapshots, builder instances, ECR images and repositories. Confirm ownership before removing any retained resource. Check Billing again and record the result privately.

## Staging without consuming credits

The [foundation](foundation.json) is a separate CloudFormation stack. The other templates expect the foundation stack name `bench-staging-foundation`. Use one standard availability zone in the target region. Both subnets start on the VPC's local route table with automatic public addresses disabled. The private repository uses AES256 and immutable tags. No IAM identity, image upload, gateway, public address, server, disk, log group or notification is part of this stack.

1. Check the account and region and look for an existing stack first. If one exists, inspect its resources and outputs. Never create a duplicate or replace the VPC underneath attached hosts.
2. For first setup review a CREATE change set with the `Zone` parameter. Expect only `Network`, `AppSubnet`, `RunnerSubnet` and `Images`. Stop on validation failures, additional resources or IAM capabilities. After execution verify both subnets have only local routes, no internet gateway and no interfaces, and the repository contains zero images.
3. **Stop here to preserve credits.** AWS lists [VPC creation](https://aws.amazon.com/vpc/faqs/) and [native CloudFormation resources](https://aws.amazon.com/cloudformation/pricing/) without added service charges. [ECR storage and transfer](https://aws.amazon.com/ecr/pricing/) depend on usage. Leave the repository empty. Pushing source to GitHub triggers tests only. Manual release verification also defaults to skipping image upload.
4. For later approved work, `registry.yml` imports the repository ARN and `staging.yml` imports the network, subnets and zone. Set `FoundationStack` on both to the producer stack name in the same region and account. Imports prevent deleting the foundation while either consumer uses its exports. Remove the consumer stacks first during teardown. Note the repository name before deleting the foundation. The repository is retained and requires separate cleanup after checking ownership and image retention requirements.

## 1. Rehearse the candidate

Use a disposable Linux x86-64 Docker host with cgroup v2. Allow only trusted source and fixtures on the privileged runner. Run [the sandbox and problem gates](../runner/README.md) and [the app checks](../README.md#verification). Keep port 3319 free.

```sh
node deploy/check.mjs
node --test deploy/free-plan.test.mjs
bash deploy/test-ip-https.sh
cfn-lint deploy/foundation.json deploy/registry.yml deploy/staging.yml
docker build -f runner/gateway.Dockerfile -t bench-gateway:verify .
docker build -f dockerfile -t bench-app:verify .
node runner/releaseSmoke.mjs
```

The [rehearsal](verify.compose.yml) uses a pinned Nginx image and the rendered IP configuration. It publishes only the proxy on localhost port 3319. Nginx shares the app's network namespace so Express listens on loopback as in staging. Only the proxy mounts the web key. Node verifies the disposable certificate, rejects a mismatched name, checks HTTP 421 for an unexpected host and verifies a replacement certificate after an Nginx reload. This exercises rotation without contacting a certificate authority or changing the OS trust store.

The [test](../runner/releaseSmoke.mjs) then takes the gateway offline, queues a submission, restarts the app with execution paused and confirms that the original submission completes. It exercises JavaScript Debug, Python Classic, resume, WebSockets, browser sync, CLI fallback and local feedback through Nginx. The test replaces the native picker and Ollama. No provider key is needed. Test spending controls independently with the backend suite.

## 2. Publish immutable images

Obtain approval for the target account, region, HTTPS method, budget and retention. EC2, IPv4, EBS, ECR and monitoring can incur charges. Review CloudFormation change sets, including IAM changes, before execution.

1. Protect the GitHub environment `bench-release` with required reviewers and restrict it to the protected main branch. Do this before trusting the environment subject. Check the account's [GitHub Actions OIDC provider](https://docs.github.com/en/actions/how-tos/secure-your-work/security-harden-deployments/oidc-in-aws). If it exists, verify the audience includes `sts.amazonaws.com` and leave `CreateGitHubProvider=false`. For an approved first installation in an account without that issuer, set it to `true`. Keep that setting on subsequent updates to the same stack. The provider is account-wide and retained on deletion. Check all role dependencies before any cleanup.
2. Review a change set for `registry.yml` with `CAPABILITY_IAM`. Set `Repository` to the exact repository segment of the GitHub OIDC subject, either `owner/repo` or `owner@ownerID/repo@repoID` for immutable subjects. Never put an OIDC token in a log. The trust condition requires an exact match with the `bench-release` environment. Review the policy exception below before deployment. Set `PUBLISHER_ROLE` from the publisher's `PublisherRole`, `ECR_URI` from the foundation's `RepositoryUri` and `AWS_REGION` from the target region.
3. Manually run [Bench release candidate](../.github/workflows/release.yml) on main. The verification job has no AWS permissions. Select `publish` only with explicit credit approval. The separate publishing job loads the tested image archive and uses the temporary role to push to one immutable repository. Review scan results. Keep the current and previous `release.env` artifacts with their commit IDs. Publication alone changes no host.
4. On isolated image builders, pull **by digest** using a temporary read-only ECR role. Prepare encrypted x86-64 Linux AMIs with Docker, Compose v2, curl, flock and the host files below. Keep the app image only on the app AMI and gateway and Piston images only on the runner AMI. Confirm `docker image inspect` works for every digest after boot. Remove build credentials, Docker registry credentials, machine-specific identity and build logs before capture. Never bake TLS keys, database files or environment secrets into an AMI.

### Publisher policy review

CloudFormation Guard's `IAM_POLICYDOCUMENT_NO_WILDCARD_RESOURCE` rule flags the publisher policy. Two actions require `Resource: '*'` because [Free Tier plan lookup](https://docs.aws.amazon.com/service-authorization/latest/reference/list_freetier.html) and [ECR login](https://docs.aws.amazon.com/AmazonECR/latest/userguide/image-push-iam.html) do not support resource ARNs. Conditions restrict the former to the Free Tier API endpoint in us-east-1 and the latter to the stack region. All image actions use only the repository ARN. The generic finding remains visible for review. Do not extend the wildcard statements to other actions.

## 3. Prepare the hosts and storage

Use a root-owned `/opt/bench/deploy` containing `host.sh` and the host's Compose file. On the app AMI use Docker Compose 2.24 or later for optional environment files. Install Nginx, the two backup units and the [proxy template](nginx.conf). For IP certificates put the template and both certificate scripts in `/opt/bench/deploy`. Disable default sites and leave Nginx stopped until certificate issuance. For an existing DNS name instead, replace both occurrences of `bench.example.invalid` with that name, install the template under `/etc/nginx/conf.d` and check `nginx -t` after mounting the certificate. The proxy overwrites forwarding headers and terminates HTTPS and WSS on port 443. Express listens only on loopback. Keep the app VM dedicated to Bench.

Place the host's digest entries in `/etc/bench/release.env`. The app file also needs `BENCH_ENVIRONMENT` matching the CloudFormation environment and `AWS_REGION`. Keep `/etc/bench/controls` on the app host. Provision these disks ahead of time.

| Disk | Required contents |
| --- | --- |
| App identity | Encrypted volume with `app.env`, `client/ca.pem`, `client/app.pem`, `client/app.key` and `backup.key`. Only the existing DNS option also needs `web/fullchain.pem` and `web/server.key` |
| Runner identity | Separate encrypted volume with `server/ca.pem`, the public client certificate `server/app.pem`, `server/runner.pem` and `server/runner.key` only |
| Empty data snapshot | Encrypted snapshot of an empty Linux filesystem at most 20 GiB, with `data/` and `backups/` owned by UID 1000 and mode 0700 |

Use unique filesystem labels for role-specific identity and data volumes. Both identity volumes must be in the chosen availability zone, unattached and read-only at `/srv/bench/identity` on their respective hosts. Configure mounts by label or volume ID. Mount the app data filesystem at `/srv/bench/store`. Verify encryption, ownership and disk identity before use. Never format an existing data disk. Keep the private CA signing key offline. Issue the server certificate for `runner.bench.internal` with server authentication and the app certificate for client authentication. The gateway checks both the issuer and the exact client certificate. Rotate the pinned certificate and matching client together during maintenance.

Keep `app.env` readable only by the host administrator. Set a stable random `USAGE_HMAC_SECRET`. Set `APP_ORIGIN=https://your-approved-host` only for an existing DNS name. In IP mode the certificate script supplies the origin once the address is assigned. Keep provider credentials out of the identity disk. Staging sets `BENCH_AI_MODE=local`, clears the hosted key and sets the daily cap to zero. The server rejects cloud requests even with a personal key. Browser-local Ollama and deterministic reviews work independently. Use a separate random **32-byte binary** backup key. Escrow a protected copy outside the host. Allow container UID 1000 read access only to its own TLS files and the maintenance container's single backup key. Keep secrets, backups, release files and certificates outside Git.

Install the appropriate `app-mounts.conf` or `runner-mounts.conf` as `/etc/systemd/system/docker.service.d/bench.conf`. Install `bench@.service` under `/etc/systemd/system`. Configure the mounts in fstab using filesystem labels and allow enough device timeout for EC2 volume attachment. Reload systemd and enable only `bench@app.service` or `bench@runner.service` for the host's role. In IP mode defer app startup until the certificate and origin are installed. Docker must wait for the required mounts. Provide a restricted operators' console or an offline disk maintenance process before creating the stack. There is no SSH ingress or runner instance profile.

## 4. Restrict and verify staging

Create a change set from `staging.yml` with the two prepared AMIs, identity volume IDs, empty snapshot, foundation stack name, staging client IPv4 address and alert email. Use a stable environment name and `CAPABILITY_IAM`. The stack attaches a gateway to the dedicated foundation VPC. Only the app subnet receives an internet route. Confirm that both identity volumes are in the exported zone. Confirm the designated app operator is the only allowed HTTPS source. For IP certificates select `EnableIpCertificate=true` during change set creation. After approval and stack creation, confirm the SNS subscription and follow the IP procedure below. For an existing domain leave the flag false, point its record to `StagingAddress` and start the proxy. Enable `bench-backup.timer` and verify its first successful run.

- Verify the runner has no public IP, internet or NAT route, instance role, app volume or Docker socket. Confirm metadata is disabled and only the app security group can reach port 8443. Validate the gateway rejects an untrusted certificate and cannot expose Piston management. Validate OS firewall rules and the pinned runtime versions. [Security groups](https://docs.aws.amazon.com/vpc/latest/userguide/security-group-rules.html) alone do not block the VPC DNS resolver. Repeat the trusted job network-isolation checks on staging, including DNS, internet, metadata, gateway and application denial.
- Verify `/health` for liveness and `/ready` for runner connectivity. Check a WSS join, sample and full submission, resume and debrief in both languages. Exercise three concurrent samples, a fourth busy response with a two-second delay, grading priority, gateway outage and recovery. Confirm one retry at most per sample action.
- Test browser folder access and CLI takeover with a disposable room. Verify [Ollama from the exact deployed origin](../README.md#direct-ollama). Check that Settings offers only Ollama and that cloud API requests return `ai_paused`. Use the simulated providers in the backend suite for cloud quota tests. The public repository includes example grading fixtures. Replace them with a non-public test bank before relying on secrecy for a competitive assessment.
- Verify the CloudWatch dashboard and alarm notifications, then run a backup restore and rollback rehearsal on isolated volumes. Capture results and the three deployed digests. Do not open general ingress with any launch gate outstanding.

### HTTPS without a domain

Use the app's existing Elastic IP and a free [Let's Encrypt IP certificate](https://letsencrypt.org/2026/03/11/shorter-certs-certbot). No domain registration, hosted zone, second IP or load balancer is required. The public IPv4 address still consumes AWS credits. Certificate issuance publishes the IP in public certificate transparency logs.

1. Prepare the dedicated host with Certbot 5.4 or newer, OpenSSL, curl, sed and the package's automatic renewal timer. Keep the encrypted root volume private. Confirm there is no default web server on port 80. The optional security group rule allows public TCP 80 for the standalone HTTP-01 responder. Only Certbot should bind that port, briefly during validation or renewal. HTTPS stays limited to the operator's /32. Never serve the app over HTTP.
2. On the app host through the restricted console set `IP` to the stack's bare `StagingAddress`. The [setup script](ip-https.sh) verifies it using IMDSv2. Run the staging validation first, review the CA terms interactively and proceed to issuance only after a successful check. A dry run contacts the test CA. The offline test in section 1 never contacts a CA.

```sh
cd /opt/bench/deploy
sudo bash ip-https.sh check "$IP"
sudo bash ip-https.sh issue "$IP"
sudo systemctl enable --now bench@app.service
sudo systemctl enable --now nginx
sudo certbot renew --cert-name bench-ip --dry-run
```

3. Issuance checks the trusted chain and IP, renders the Nginx configuration and writes the matching HTTPS origin to `/etc/bench/origin.env`. Keep this file and the private key under `/etc/letsencrypt` outside the image. Verify that the renewal timer runs at least twice a day. These certificates last about six days. The [renewal hook](reload-ip-cert.sh) validates Nginx before reloading. Check renewal logs, expiry and a trusted browser connection to the exact `StagingOrigin`, including WSS and CLI sync. Do not bypass TLS verification.
4. After an address change, stop the proxy, repeat validation and issuance for the replacement address and restart Bench to pick up the new origin. Before releasing an address, stop renewal, revoke the certificate while the key is available and retire its files. Remove the optional ingress rule if no longer needed.

## 5. Incident controls

Use the app host's restricted operator console. Changes apply before new dispatches. In-flight requests may finish.

```sh
touch /etc/bench/controls/execution.paused
touch /etc/bench/controls/ai.paused
```

The first file pauses execution and preserves the grading queue. The second pauses cloud calls including personal keys in deployments that allow them. Removing it cannot enable cloud calls in local-only staging. Browser-local Ollama remains independent. Remove the corresponding flag only after recovery. Check the queue drains and the hosted cap remains correct.

Use a single stable environment in one region. The [CloudWatch allowance](https://aws.amazon.com/cloudwatch/pricing/) is shared with other custom metrics and detailed monitoring. Check available headroom before deployment. Bench publishes eight metrics at idle and up to ten with both languages active. The five alarm inputs stay available at idle. Other aggregate counters, including pause switches, AI usage and sync conflicts, remain ordinary fields in the seven-day log group. Changing the environment dimension creates additional metric identities. Log ingestion and storage have separate limits.

The application writes aggregate [CloudWatch embedded metrics](https://docs.aws.amazon.com/AmazonCloudWatch/latest/monitoring/CloudWatch_Embedded_Metric_Format_Specification.html) once per minute. Investigate missing telemetry or runner unavailability, pending age over 60 seconds, failed grading, disk below 15% or hosted cap usage at 80%. Review retries, busy samples, latency, timeouts, sync conflicts, token counts and quota denials. Cost is estimated from provider-reported usage and configured rates. Reconcile unpriced calls with provider billing. Never attach code, tokens, request bodies or database contents to alerts.

## 6. Recovery and rollback

The maintenance container uses [SQLite VACUUM INTO](https://www.sqlite.org/lang_vacuum.html) for a consistent snapshot, then authenticates and encrypts it with AES-256-GCM. Temporary plaintext lives on tmpfs. Size it for the database and monitor failed timers. The hourly timer prunes archives aged 24 hours or more and creates a new archive. A failed timer can delay deletion. Backups share the retained encrypted data volume. They cover migration recovery and accidental data changes, not loss of that volume.

1. Drain traffic and pause execution and cloud calls. Record the active and previous release manifests and confirm `host.sh save` succeeds. Keep the backup key available. Never copy just the SQLite main file while WAL is active.
2. During an upgrade, stop old containers and unmount disks before moving identity or data volumes. This stack uses a fixed private gateway address and single-attach disks. Avoid a blind in-place CloudFormation replacement. Stage replacement hosts in an isolated stack, using a restored copy for testing, or arrange a maintenance window with explicit detach and reattachment. Start the compatible runner first. The app host script stops the previous app and takes a backup before starting migrations.
3. For a compatible rollback, restore all three previous image digests and restart in the same order. For an older schema, restore a **pre-migration** archive using `/bin/bash /opt/bench/deploy/host.sh restore arena-<timestamp>-<uuid>.enc`. The restore verifies authentication, database integrity and foreign keys, purges expired rooms and old counters and invalidates leases. It refuses to overwrite existing files.
4. With the app and backup timer stopped, quarantine the old database and its WAL, SHM and journal sidecars together. Promote `data/recovered.sqlite` to `data/arena.sqlite` on the same volume. Keep traffic closed until the compatible app starts, expiry cleanup runs, both languages pass and grading and quota counts are reconciled. A restore loses writes after the snapshot and may revive revoked credentials. Rotate affected credentials and invalidate restored sessions before reconnecting users. Keep paid calls paused until billing is reconciled.
5. Confirm backups resume. Clean up temporary resources and retained EBS volumes and ECR images according to the agreed retention policy. Stack deletion alone leaves retained resources billable.
