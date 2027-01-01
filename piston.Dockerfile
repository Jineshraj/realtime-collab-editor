FROM ghcr.io/engineer-man/piston@sha256:2f66b7456189c4d713aa986d98eccd0b6ee16d26c7ec5f21b30e942756fd127a
WORKDIR /piston_api
# Accept the gateway's bounded stdin and source even with JSON escaping.
RUN grep -q 'body_parser.json()' src/index.js && \
    sed -i 's/body_parser.json()/body_parser.json({limit: "8mb"})/' src/index.js
ENV PISTON_DISABLE_NETWORKING=true \
    PISTON_RUN_TIMEOUT=2000 PISTON_RUN_CPU_TIME=2000 \
    PISTON_COMPILE_TIMEOUT=2000 PISTON_COMPILE_CPU_TIME=2000 \
    PISTON_RUN_MEMORY_LIMIT=134217728 PISTON_COMPILE_MEMORY_LIMIT=134217728 \
    PISTON_MAX_PROCESS_COUNT=64 PISTON_MAX_CONCURRENT_JOBS=3 \
    PISTON_OUTPUT_MAX_SIZE=1048576 PISTON_MAX_FILE_SIZE=1048576
COPY runner/runtimes.json runner/install.mjs ./
RUN --network=none --mount=type=bind,source=runner/packages,target=/archives \
    mkdir -p /piston/packages && node install.mjs

# The upstream startup script recursively chowns installed packages. On
# overlayfs this copies the entire runtime layer per boot. Ownership of the
# packages was set by install.mjs. Only writable top-level directories remain.
RUN grep -q 'chown -R piston:piston /piston' src/docker-entrypoint.sh && \
    sed -i 's|chown -R piston:piston /piston|chown piston:piston /piston /piston/packages|' src/docker-entrypoint.sh

# The pinned API destroys stdin immediately after end(), dropping buffered
# bytes on large inputs. Let the pipe drain and tolerate early program exit.
RUN grep -q 'proc.stdin.destroy();' src/job.js && \
    sed -i '/proc.stdin.destroy();/d; /proc.stdin.write(this.stdin);/i\            proc.stdin.on("error", err => { if (err.code !== "EPIPE") proc.kill(); });' src/job.js
