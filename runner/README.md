# Bench runner verification

Use a disposable Linux x86-64 development VM with Docker Engine, Compose v2 or later, BuildKit, pure cgroup v2 and Node.js 22.15+. Docker Desktop must use Linux containers. [Piston](https://github.com/engineer-man/piston) uses [privileged mode](https://docs.docker.com/engine/containers/run/#runtime-privilege-and-linux-capabilities). The runner can affect its Docker host. Use only the bundled trusted probes. Keep the application, secrets, credentials and user data off that host.

From the project root, run the following steps.

```sh
node runner/fetch.mjs
node runner/check.mjs --config-only
docker compose build piston verify problems
node runner/check.mjs --problems
```

The first command caches about 278 MB in `runner/packages/` and checks the [upstream package checksums](https://github.com/engineer-man/piston/releases/download/pkgs/index) pinned in `runtimes.json`. The build requires access to the two image registries on first use. Piston installs the cached archives during a network-disabled build step. The checker uses a unique Compose project and removes its containers and network on exit. It publishes no ports. The app is deliberately outside this probe network.

## Recorded results

The Phase 0 baseline passed on Docker Desktop with Docker Engine 29.6.1, Linux x86-64 and cgroup v2. The original locally built Piston image ID was `sha256:9548fa5a12d88253f588e675186e010917211bdd9060dd7225ee90fcd38f9100`. Timings are single observations from the verifier after the API reported ready. Cold means the first job for that language, excluding image download and service startup.

| Runtime | Cold | Warm | Maximum legal output | 160 MiB allocation |
| --- | ---: | ---: | --- | --- |
| Node 20.11.1 | 895 ms | 370 ms | 600,000 bytes exact | 134,216,000 bytes peak, exit 137 |
| Python 3.12.0 | 291 ms | 180 ms | 600,000 bytes exact | 134,216,000 bytes peak, exit 137 |

Both jobs echoed multiline stdin exactly. Each runtime reported a process limit of at most 64. Both exceeded-output probes returned `output_limit` and both sleeps returned `timeout`. Piston rejected all six raised budget fields individually for each runtime. The gateway tests separately rejected client-selected overrides.

Docker inspection confirmed the CPU, memory and PID caps, a single internal network, no host port bindings and no mounts other than tmpfs. Neither job saw a non-loopback network interface, application data directory, Docker socket or Piston API directory. The checker removed the containers and network on completion.

## Phase 1 problem verification

The pinned API previously destroyed its stdin pipe before a large write could finish. The local image allows buffered writes to drain and raises the JSON body limit to 8 MiB to accommodate escaped text. The private gateway still caps source at 65,536 bytes and stdin at 1,200,000 bytes. The resource probes passed again after these changes.

The [problem suite](../Backend/scripts/verifyProblems.mjs) verified all five reference solutions in both languages, all six Debug starters and all six partial fixes. The two Classic problems ship parsers with a blank solution. The generated maximum-size inputs returned these exact UTF-8 byte counts including the final newline in both languages.

| Problem | Output bytes |
| --- | ---: |
| Sliding window rate limiter | 599,999 |
| LRU cache | 219,989 |
| Cron next run | 30,000 |
| Merge intervals | 200,000 |
| Minimum window substring | 50,001 |

The valid rate-limiter case begins with one admitted request. The separate 600,000-byte transport probe exercises an all-false output.

## Repeatable checks

- Verify the live container's mounts, port bindings and internal network before running jobs.
- Check the advertised languages and versions. Time the first process of each runtime after service readiness and an immediate warm repeat. Require exact multiline stdout and warm latency under two seconds.
- Verify that all six timeout, CPU and memory overrides above the configured maxima are rejected. The gateway accepts only source, language and stdin.
- Verify a 600,000-byte legal result, stdout overflow, a three-second sleep and an allocation over the configured memory limit. Check both runtimes for external interfaces, application mounts and the process limit.
- A nonzero exit fails the gate. Investigate before raising a limit. The integration checks do not establish safety for hostile submissions.

## Pins and budgets

| Item | Value |
| --- | --- |
| Piston base manifest | `sha256:2f66b7456189c4d713aa986d98eccd0b6ee16d26c7ec5f21b30e942756fd127a` |
| Node and Python | 20.11.1 and 3.12.0 |
| Per-job wall time / CPU time | 2,000 ms each |
| Requested memory | 134,217,728 bytes |
| Output | 1 MiB per stream |
| Processes / concurrent jobs | 64 / 3 |
| Container | 2 CPUs, 1 GiB RAM, 256 PIDs, 256 MiB temporary filesystem |

The JavaScript gateway is a private client for the internal arena. Production still needs a dedicated host and a mutually authenticated gateway. Keep the verification images separate from the app. Only the problem verifier needs the reference solutions.
