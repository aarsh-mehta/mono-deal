#!/bin/bash
# Sets up the game on an Oracle Cloud Always Free VM (Ubuntu). Paste this whole
# file into "Show advanced options > Management > cloud-init script" when
# creating the instance; it runs once at first boot. See docs/ORACLE_SETUP.md.
#
# Lines to change are the three below.

DOMAIN="${DOMAIN:-coopoly.duckdns.org}"            # the DuckDNS name the owner claimed
REPO="${REPO:-aarsh-mehta/mono-deal}"              # public GitHub repository
SOURCE_REF="${SOURCE_REF:-claude/ecstatic-bell-swhzba}" # branch, tag or commit to run

# Where the VM's public address is looked up (overridden by the tests).
METADATA_URL="${METADATA_URL:-http://169.254.169.254/opc/v2/vnics/}"
FALLBACK_IP_URL="${FALLBACK_IP_URL:-https://api.ipify.org}"

# --- helpers (pure, tested by test-setup.sh) ---------------------------------

valid_ipv4() {
  local ip="${1:-}" octet
  [[ "$ip" =~ ^([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})$ ]] || return 1
  for octet in "${BASH_REMATCH[@]:1}"; do
    ((10#$octet <= 255)) || return 1
  done
}

# 203.0.113.7 -> 203-0-113-7.sslip.io (sslip.io answers with the address in its name)
sslip_host() {
  valid_ipv4 "${1:-}" || return 1
  echo "${1//./-}.sslip.io"
}

# The first publicIp in Oracle's vnics metadata, or nothing.
metadata_public_ip() {
  curl -fsS --max-time 5 -H "Authorization: Bearer Oracle" "$METADATA_URL" 2>/dev/null \
    | grep -o '"publicIp"[[:space:]]*:[[:space:]]*"[^"]*"' | head -n 1 \
    | sed 's/.*"\([^"]*\)"$/\1/'
}

fallback_public_ip() {
  curl -fsS --max-time 5 "$FALLBACK_IP_URL" 2>/dev/null | tr -d '[:space:]'
}

# The VM's public IPv4: the metadata first, then a public lookup, three tries each.
public_ip() {
  local source attempt ip
  for source in metadata_public_ip fallback_public_ip; do
    for attempt in 1 2 3; do
      ip="$($source)"
      if valid_ipv4 "$ip"; then
        echo "$ip"
        return 0
      fi
      sleep "${IP_RETRY_SLEEP:-5}"
    done
  done
  return 1
}

# Two separate sites: Caddy gets each certificate on its own, so a DuckDNS name
# that does not point here yet never holds up the sslip.io one.
caddyfile() {
  local domain="$1" ip="$2" sslip
  sslip="$(sslip_host "$ip")" || return 1
  cat <<EOF
${domain} {
	reverse_proxy localhost:3000
}

${sslip} {
	reverse_proxy localhost:3000
}
EOF
}

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then
  main "$@"
fi
