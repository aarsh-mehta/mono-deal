#!/bin/bash
# Checks for setup.sh. Run: bash deploy/oracle/test-setup.sh
# Sources setup.sh (which does nothing when sourced) and calls its functions.

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=setup.sh
source "$HERE/setup.sh"

FAILS=0
pass() { echo "PASS  $1"; }
fail() { echo "FAIL  $1${2:+  -- $2}"; FAILS=$((FAILS + 1)); }
expect_eq() { # name, got, want
  if [[ "$2" == "$3" ]]; then pass "$1"; else fail "$1" "got '$2', want '$3'"; fi
}
expect_fail() { # name, command...
  local name="$1"; shift
  if "$@" >/dev/null 2>&1; then fail "$name" "expected a non-zero exit"; else pass "$name"; fi
}

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

# --- sslip_host -------------------------------------------------------------
expect_eq "sslip_host turns dots into dashes" "$(sslip_host 203.0.113.7)" "203-0-113-7.sslip.io"
expect_fail "sslip_host rejects an empty string" sslip_host ""
expect_fail "sslip_host rejects a word" sslip_host abc
expect_fail "sslip_host rejects three numbers" sslip_host 1.2.3
expect_fail "sslip_host rejects a number over 255" sslip_host 1.2.3.999

# --- caddyfile --------------------------------------------------------------
CF="$(caddyfile coopoly.duckdns.org 203.0.113.7)"
expect_eq "caddyfile has two site blocks" "$(grep -c ' {$' <<<"$CF")" "2"
grep -q '^coopoly.duckdns.org {$' <<<"$CF" && pass "caddyfile serves the DuckDNS name" || fail "caddyfile serves the DuckDNS name"
grep -q '^203-0-113-7.sslip.io {$' <<<"$CF" && pass "caddyfile serves the sslip.io name" || fail "caddyfile serves the sslip.io name"
expect_eq "caddyfile proxies both sites to the game" "$(grep -c 'reverse_proxy localhost:3000' <<<"$CF")" "2"

# --- public_ip --------------------------------------------------------------
export IP_RETRY_SLEEP=0
echo '[{"publicIp":"203.0.113.7","privateIp":"10.0.0.4"}]' >"$TMP/vnics.json"
echo '198.51.100.9' >"$TMP/fallback.txt"

expect_eq "public_ip reads publicIp from the metadata" "$(METADATA_URL="file://$TMP/vnics.json" FALLBACK_IP_URL="file://$TMP/none" public_ip)" "203.0.113.7"
expect_eq "public_ip falls back when metadata is missing" "$(METADATA_URL="file://$TMP/none" FALLBACK_IP_URL="file://$TMP/fallback.txt" public_ip)" "198.51.100.9"
echo '[{"privateIp":"10.0.0.4"}]' >"$TMP/no-public.json"
expect_eq "public_ip falls back when metadata has no publicIp" "$(METADATA_URL="file://$TMP/no-public.json" FALLBACK_IP_URL="file://$TMP/fallback.txt" public_ip)" "198.51.100.9"
echo 'not an address' >"$TMP/junk.txt"
expect_fail "public_ip refuses a fallback that is not an address" env METADATA_URL="file://$TMP/none" FALLBACK_IP_URL="file://$TMP/junk.txt" IP_RETRY_SLEEP=0 bash -c 'source "$0"; public_ip' "$HERE/setup.sh"
expect_fail "public_ip fails when nothing answers" env METADATA_URL="file://$TMP/none" FALLBACK_IP_URL="file://$TMP/none" IP_RETRY_SLEEP=0 bash -c 'source "$0"; public_ip' "$HERE/setup.sh"

if [[ $FAILS -gt 0 ]]; then
  echo "test-setup: $FAILS check(s) failed"
  exit 1
fi
echo "test-setup: all checks passed"
