#!/bin/sh
set -eu
[ "${RENEWED_LINEAGE:-}" = /etc/letsencrypt/live/bench-ip ] || exit 0
nginx -t
systemctl reload nginx
