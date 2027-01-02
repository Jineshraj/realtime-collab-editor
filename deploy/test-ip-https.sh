#!/bin/bash
# Offline test with a documentation-only address. No metadata or ACME calls.
set -euo pipefail
cd "$(dirname "$0")"
conf=$(bash ip-https.sh render 192.0.2.17)
grep -Fq 'server_name 192.0.2.17;' <<< "$conf"
grep -Fq 'if ($host != 192.0.2.17)' <<< "$conf"
grep -Fq 'ssl_certificate /etc/letsencrypt/live/bench-ip/fullchain.pem;' <<< "$conf"
grep -Fq 'ssl_certificate_key /etc/letsencrypt/live/bench-ip/privkey.pem;' <<< "$conf"
grep -Fq 'proxy_set_header Upgrade $http_upgrade;' <<< "$conf"
grep -Fq 'proxy_pass http://127.0.0.1:3000;' <<< "$conf"
if grep -Eq 'bench\.example|listen +80\b' <<< "$conf"; then exit 1; fi
for value in 192.0.2.256 192.0.2.017 1.2.3 '192.0.2.17/24' '192.0.2.17;bad'; do
  if bash ip-https.sh render "$value"; then exit 1; fi
done
echo 'Verified IP certificate paths, restricted HTTPS proxy and invalid address rejection.'
