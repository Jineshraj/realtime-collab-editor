#!/bin/bash
# Installed on a prepared host. Never format or mount a volume here.
set -euo pipefail
umask 077
action=${1:?app, runner, save, prune, or restore}
cd /opt/bench/deploy
mountpoint -q /srv/bench/identity
exec 9>/run/bench-maintenance.lock
flock -w 120 9
stack=app
if [[ "$action" == runner ]]; then
  stack=runner
else
  mountpoint -q /srv/bench/store
  test -d /srv/bench/store/data
  test -d /srv/bench/store/backups
fi
compose() {
  docker compose --env-file /etc/bench/release.env -p "bench-$stack" -f "$stack.compose.yml" "$@"
}
images=$(compose --profile maintenance config --images)
while read -r image; do
  [[ "$image" =~ ^[0-9]{12}\.dkr\.ecr\.[a-z0-9-]+\.amazonaws\.com/[a-z0-9._/-]+@sha256:[0-9a-f]{64}$ ]]
  docker image inspect "$image" >/dev/null
done <<< "$images"
case "$action" in
  runner)
    compose up -d --no-build
    ;;
  app)
    test -f /srv/bench/identity/app.env
    test -d /etc/bench/controls
    if [[ -f /srv/bench/store/data/arena.sqlite ]]; then
      compose stop app
      compose run --rm --no-deps snapshot save
    fi
    compose up -d --no-build app
    curl -fsS --retry 15 --retry-delay 2 --retry-connrefused http://127.0.0.1:3000/health
    ;;
  save|prune)
    compose run --rm --no-deps snapshot prune
    if [[ "$action" == save ]]; then compose run --rm --no-deps snapshot save; fi
    ;;
  restore)
    archive=${2:?backup filename required}
    [[ "$archive" =~ ^arena-[0-9]{13}-[a-f0-9-]{36}\.enc$ ]]
    compose run --rm --no-deps snapshot restore "/backups/$archive" /data/recovered.sqlite
    ;;
  *) exit 2 ;;
esac
