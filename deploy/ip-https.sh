#!/bin/bash
# Run on the dedicated app host. Only "issue" installs configuration.
set -euo pipefail
umask 077
mode=${1:-}
ip=${2:-}
here=$(cd "$(dirname "$0")" && pwd)
[[ $# == 2 && $mode =~ ^(render|check|issue)$ ]] || {
  echo "Usage: ip-https.sh render|check|issue STAGING_IPV4" >&2
  exit 2
}
[[ $ip =~ ^(0|[1-9][0-9]{0,2})(\.(0|[1-9][0-9]{0,2})){3}$ ]] || exit 2
IFS=. read -ra octets <<< "$ip"
for octet in "${octets[@]}"; do (( octet <= 255 )) || exit 2; done

lineage=/etc/letsencrypt/live/bench-ip
render() {
  sed -e "s/bench\.example\.invalid/$ip/g" \
      -e "s|/srv/bench/identity/web/fullchain.pem|$lineage/fullchain.pem|" \
      -e "s|/srv/bench/identity/web/server.key|$lineage/privkey.pem|" "$here/nginx.conf"
}
if [[ $mode == render ]]; then render; exit 0; fi

[[ $EUID == 0 ]] || { echo "Run on the app host as root" >&2; exit 1; }
meta=http://169.254.169.254/latest
token=$(curl --noproxy '*' -fsS --max-time 5 -X PUT "$meta/api/token" \
  -H 'X-aws-ec2-metadata-token-ttl-seconds: 60')
actual=$(curl --noproxy '*' -fsS --max-time 5 "$meta/meta-data/public-ipv4" \
  -H "X-aws-ec2-metadata-token: $token")
unset token
[[ $ip == "$actual" ]] || { echo "Host address differs from StagingAddress" >&2; exit 1; }

# Only the standalone ACME responder binds port 80, during validation.
args=(certonly --standalone --preferred-challenges http --preferred-profile shortlived
      --cert-name bench-ip --ip-address "$ip")
if [[ $mode == check ]]; then exec certbot "${args[@]}" --dry-run; fi
certbot "${args[@]}"
openssl verify -verify_ip "$ip" -untrusted "$lineage/chain.pem" "$lineage/cert.pem"
test -d /etc/bench
test -d /etc/nginx/conf.d
render > /etc/nginx/conf.d/bench.conf.new
mv /etc/nginx/conf.d/bench.conf.new /etc/nginx/conf.d/bench.conf
nginx -t
printf 'APP_ORIGIN=https://%s\n' "$ip" > /etc/bench/origin.env.new
mv /etc/bench/origin.env.new /etc/bench/origin.env
install -D -m 0755 "$here/reload-ip-cert.sh" /etc/letsencrypt/renewal-hooks/deploy/bench
echo "Installed HTTPS configuration. Start Bench and Nginx and verify automatic renewal."
