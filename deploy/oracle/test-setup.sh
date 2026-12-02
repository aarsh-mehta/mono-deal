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

expect_eq "public_ip reads publicIp from the metadata" "$(METADATA_URL="file://$TMP/vnics.json" FALLBACK_IP_URLS="file://$TMP/none" public_ip)" "203.0.113.7"
expect_eq "public_ip falls back when metadata is missing" "$(METADATA_URL="file://$TMP/none" FALLBACK_IP_URLS="file://$TMP/fallback.txt" public_ip)" "198.51.100.9"
echo '[{"privateIp":"10.0.0.4"}]' >"$TMP/no-public.json"
expect_eq "public_ip falls back when metadata has no publicIp" "$(METADATA_URL="file://$TMP/no-public.json" FALLBACK_IP_URLS="file://$TMP/fallback.txt" public_ip)" "198.51.100.9"
echo 'not an address' >"$TMP/junk.txt"
expect_fail "public_ip refuses a fallback that is not an address" env METADATA_URL="file://$TMP/none" FALLBACK_IP_URLS="file://$TMP/junk.txt" IP_RETRY_SLEEP=0 bash -c 'source "$0"; public_ip' "$HERE/setup.sh"
echo '192.0.2.44' >"$TMP/second.txt"
expect_eq "public_ip tries the next lookup when the first is down" "$(METADATA_URL="file://$TMP/none" FALLBACK_IP_URLS="file://$TMP/none file://$TMP/second.txt" public_ip)" "192.0.2.44"
expect_fail "public_ip fails when nothing answers" env METADATA_URL="file://$TMP/none" FALLBACK_IP_URLS="file://$TMP/none" IP_RETRY_SLEEP=0 bash -c 'source "$0"; public_ip' "$HERE/setup.sh"

# --- a local stand-in for GitHub: a repo with the two branches the checks use ---
FIX="$TMP/fixture.git"
git init -q --bare "$FIX"
WORK="$TMP/work"
git init -q "$WORK"
git -C "$WORK" -c user.email=t@t -c user.name=t commit -q --allow-empty -m one
SHA_ONE="$(git -C "$WORK" rev-parse HEAD)"
git -C "$WORK" branch -q -M claude/ecstatic-bell-swhzba
git -C "$WORK" -c user.email=t@t -c user.name=t commit -q --allow-empty -m two
SHA_TWO="$(git -C "$WORK" rev-parse HEAD)"
git -C "$WORK" branch -q claude/other "$SHA_ONE"
git -C "$WORK" push -q "$FIX" claude/ecstatic-bell-swhzba claude/other 2>/dev/null
export LS_REMOTE_URL="file://$FIX"

# --- remote_sha -------------------------------------------------------------
expect_eq "remote_sha finds a branch tip" "$(remote_sha claude/ecstatic-bell-swhzba)" "$SHA_TWO"
expect_eq "remote_sha finds another branch" "$(remote_sha claude/other)" "$SHA_ONE"
expect_eq "remote_sha passes a full commit through" "$(remote_sha "$SHA_ONE")" "$SHA_ONE"
expect_fail "remote_sha fails for a branch that does not exist" remote_sha no-such-branch

# --- update_decision: build, or skip -----------------------------------------
NOW=1000000
expect_eq "a new commit is built"                      "$(update_decision aaa bbb "" 0 $NOW)" "build"
expect_eq "the deployed commit is left alone"          "$(update_decision aaa aaa "" 0 $NOW)" "skip"
expect_eq "a commit that just failed waits"            "$(update_decision aaa bbb aaa $((NOW - 3600)) $NOW)" "skip"
expect_eq "a commit that failed long ago is tried again" "$(update_decision aaa bbb aaa $((NOW - 7 * 3600)) $NOW)" "build"
expect_eq "a newer commit is built despite an older failure" "$(update_decision ccc bbb aaa $((NOW - 3600)) $NOW)" "build"

# --- the auto-update units -----------------------------------------------------
ASVC="$(autoupdate_service)"
grep -q '^ExecStart=/bin/bash /opt/monodeal/setup.sh autoupdate-check$' <<<"$ASVC" && pass "auto-update service runs the check" || fail "auto-update service runs the check"
grep -q '^Nice=15$' <<<"$ASVC" && pass "auto-update builds at low priority" || fail "auto-update builds at low priority"
grep -q '^IOSchedulingClass=idle$' <<<"$ASVC" && pass "auto-update builds with idle disk priority" || fail "auto-update builds with idle disk priority"
ATMR="$(autoupdate_timer)"
grep -q '^OnUnitInactiveSec=15min$' <<<"$ATMR" && pass "auto-update checks every 15 minutes" || fail "auto-update checks every 15 minutes"
grep -q '^WantedBy=timers.target$' <<<"$ATMR" && pass "auto-update timer starts at boot" || fail "auto-update timer starts at boot"

# --- main (dry run: commands are printed, not run) ---------------------------
export DRY_RUN=1
export STATE_DIR="$TMP/state"
mkdir -p "$STATE_DIR"
export METADATA_URL="file://$TMP/vnics.json"
OUT="$(main 2>&1)"

line_of() { grep -n -m1 -- "$1" <<<"$OUT" | cut -d: -f1; }
has() { [[ -n "$(line_of "$2")" ]] && pass "$1" || fail "$1" "no line matching '$2'"; }
before() { # name, first pattern, second pattern
  local a b
  a="$(line_of "$2")"; b="$(line_of "$3")"
  if [[ -n "$a" && -n "$b" && "$a" -lt "$b" ]]; then pass "$1"; else fail "$1" "'$2' at ${a:-none}, '$3' at ${b:-none}"; fi
}

has "main creates the swap file"                 'fallocate -l 2G /swapfile'
has "main keeps the swap file across reboots"    'append /etc/fstab'
has "main opens port 80"                         'iptables -I INPUT 1 -p tcp --dport 80 -j ACCEPT'
has "main opens port 443"                        'iptables -I INPUT 1 -p tcp --dport 443 -j ACCEPT'
has "main saves the firewall rules"              'netfilter-persistent save'
has "main installs Docker"                       'install -y docker.io'
has "main builds the pinned source"              'docker build -t monodeal https://github.com/aarsh-mehta/mono-deal.git#claude/ecstatic-bell-swhzba'
has "main restarts the game by itself"           '--restart unless-stopped'
has "main gives the game its port"               '-e PORT=3000'
has "main keeps rooms in a volume"               '-e ROOM_SNAPSHOT_PATH=/data/rooms.json'
has "main mounts the volume"                     '-v monodeal-data:/data'
has "main exposes the game only to Caddy"        '-p 127.0.0.1:3000:3000'
has "main writes the Caddyfile"                  'write /etc/caddy/Caddyfile'
has "main starts Caddy at boot"                  'systemctl enable --now caddy'
has "main reloads Caddy"                         'systemctl reload caddy'
has "main installs the updater"                  'write /usr/local/bin/monodeal-update'
before "swap exists before the build"            'mkswap /swapfile'            'docker build'
before "swap is on before the build"             'swapon /swapfile'            'docker build'
before "firewall rules are saved after they are added" 'dport 443'             'netfilter-persistent save'
before "the build comes before the container"    'docker build'                'docker run'
before "the container is up before Caddy"        'docker run'                  'systemctl enable --now caddy'
before "the old container is removed first"      'docker rm -f monodeal'       'docker run'

has "the game container is the last one the kernel kills"  '--oom-score-adj -500'
before "old images are removed after the new container starts" 'docker run' 'docker image prune -f'
has "main records which commit it built"         "record deployed sha $SHA_TWO"
has "first boot installs the auto-update service" 'write /etc/systemd/system/monodeal-autoupdate.service'
has "first boot installs the auto-update timer"   'write /etc/systemd/system/monodeal-autoupdate.timer'
has "first boot starts the auto-update timer"     'systemctl enable --now monodeal-autoupdate.timer'

# Installing the auto-updater on a server that already runs (the owner pastes one command).
INST="$(main autoupdate-install 2>&1)"
grep -q 'write /etc/systemd/system/monodeal-autoupdate.timer' <<<"$INST" && pass "autoupdate-install writes the timer" || fail "autoupdate-install writes the timer"
grep -q 'systemctl enable --now monodeal-autoupdate.timer' <<<"$INST" && pass "autoupdate-install starts the timer" || fail "autoupdate-install starts the timer"
grep -q 'systemctl start --no-block monodeal-autoupdate.service' <<<"$INST" && pass "autoupdate-install checks for a new commit at once" || fail "autoupdate-install checks for a new commit at once"
grep -qE 'docker build|swapon|iptables|caddy' <<<"$INST" && fail "autoupdate-install touches nothing else" || pass "autoupdate-install touches nothing else"

# The check itself: nothing deployed yet means build; the deployed commit means leave it.
rm -f "$STATE_DIR"/*
CHK="$(main autoupdate-check 2>&1)"
grep -q "docker build -t monodeal https://github.com/aarsh-mehta/mono-deal.git#claude/ecstatic-bell-swhzba" <<<"$CHK" && pass "autoupdate-check builds when nothing is recorded" || fail "autoupdate-check builds when nothing is recorded"
echo "$SHA_TWO" >"$STATE_DIR/deployed-sha"
CHK2="$(main autoupdate-check 2>&1)"
grep -q 'docker build' <<<"$CHK2" && fail "autoupdate-check leaves an up-to-date server alone" || pass "autoupdate-check leaves an up-to-date server alone"
grep -q 'up to date' <<<"$CHK2" && pass "autoupdate-check says it is up to date" || fail "autoupdate-check says it is up to date"
NONET="$(LS_REMOTE_URL="file://$TMP/nowhere" main autoupdate-check 2>&1)"; NONET_CODE=$?
[[ $NONET_CODE -eq 0 ]] && pass "autoupdate-check survives GitHub being unreachable" || fail "autoupdate-check survives GitHub being unreachable"
grep -q 'docker build' <<<"$NONET" && fail "autoupdate-check does not build when GitHub is unreachable" || pass "autoupdate-check does not build when GitHub is unreachable"

# No upgrade, so no bill is possible; the server keeps itself from looking idle instead.
has "main installs the keep-busy service"        'write /etc/systemd/system/monodeal-keepalive.service'
has "main installs the keep-busy timer"          'write /etc/systemd/system/monodeal-keepalive.timer'
has "main starts the keep-busy timer"            'systemctl enable --now monodeal-keepalive.timer'
SVC="$(keepalive_service)"
grep -q '^Nice=19$' <<<"$SVC" && pass "keep-busy runs at the lowest priority" || fail "keep-busy runs at the lowest priority"
grep -q '^CPUSchedulingPolicy=idle$' <<<"$SVC" && pass "keep-busy only uses CPU nobody else wants" || fail "keep-busy only uses CPU nobody else wants"
grep -q 'timeout 600' <<<"$SVC" && pass "keep-busy stops after 10 minutes" || fail "keep-busy stops after 10 minutes"
TMR="$(keepalive_timer)"
grep -q '^OnUnitInactiveSec=50min$' <<<"$TMR" && pass "keep-busy runs 10 minutes in every hour" || fail "keep-busy runs 10 minutes in every hour"
grep -q '^WantedBy=timers.target$' <<<"$TMR" && pass "keep-busy timer starts at boot" || fail "keep-busy timer starts at boot"

# Fix pass (review): apt must wait for the first-boot apt lock, and refresh its lists first.
NOLOCK="$(grep -E '^\+ .*apt-get' <<<"$OUT" | grep -vc 'DPkg::Lock::Timeout=600')"
expect_eq "every apt-get waits for the apt lock" "$NOLOCK" "0"
before "apt lists are refreshed before the first install" 'apt-get.*update' 'apt-get.*install'
has "Caddy is restarted later in case the ports or the name were not ready" 'systemd-run --on-active=20min systemctl restart caddy'

# No public IP: the game still comes up, Caddy is not touched, the exit is non-zero.
NOIP="$(DRY_RUN=1 METADATA_URL="file://$TMP/none" FALLBACK_IP_URLS="file://$TMP/none" IP_RETRY_SLEEP=0 bash -c 'source "$0"; main' "$HERE/setup.sh" 2>&1)"; NOIP_CODE=$?
[[ $NOIP_CODE -ne 0 ]] && pass "main exits non-zero without a public IP" || fail "main exits non-zero without a public IP"
grep -q 'no public IP found' <<<"$NOIP" && pass "main says why it stopped" || fail "main says why it stopped"
grep -q 'systemctl enable --now caddy' <<<"$NOIP" && fail "main leaves Caddy alone without an IP" || pass "main leaves Caddy alone without an IP"

# Updating rebuilds and replaces the container and touches nothing else.
UP="$(main update claude/other 2>&1)"
grep -q 'docker build -t monodeal https://github.com/aarsh-mehta/mono-deal.git#claude/other' <<<"$UP" && pass "update builds the given ref" || fail "update builds the given ref"
grep -q 'docker rm -f monodeal' <<<"$UP" && pass "update replaces the container" || fail "update replaces the container"
grep -qE 'swapon|iptables|caddy' <<<"$UP" && fail "update leaves swap, firewall and Caddy alone" || pass "update leaves swap, firewall and Caddy alone"

if [[ $FAILS -gt 0 ]]; then
  echo "test-setup: $FAILS check(s) failed"
  exit 1
fi
echo "test-setup: all checks passed"
