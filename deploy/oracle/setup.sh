#!/bin/bash
# Sets up the game on an Oracle Cloud Always Free VM (Ubuntu). Paste this whole
# file into "Show advanced options > Management > cloud-init script" when
# creating the instance; it runs once at first boot. See docs/ORACLE_SETUP.md.
#
# Lines to change are the three below.

DOMAIN="${DOMAIN:-coopoly.duckdns.org}"            # the DuckDNS name the owner claimed
REPO="${REPO:-aarsh-mehta/mono-deal}"              # public GitHub repository
SOURCE_REF="${SOURCE_REF:-claude/ecstatic-bell-swhzba}" # branch, tag or commit to run

# Where the VM's public address is looked up (overridden by the tests). Oracle's
# instance metadata rarely carries the public address, so the public lookups,
# tried in turn, are what normally answer.
METADATA_URL="${METADATA_URL:-http://169.254.169.254/opc/v2/vnics/}"
FALLBACK_IP_URLS="${FALLBACK_IP_URLS:-https://api.ipify.org https://checkip.amazonaws.com https://icanhazip.com}"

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

lookup_public_ip() {
  curl -fsS --max-time 5 "$1" 2>/dev/null | tr -d '[:space:]'
}

# The VM's public IPv4: the metadata once, then each public lookup in turn, three rounds.
public_ip() {
  local ip url attempt
  ip="$(metadata_public_ip)"
  if valid_ipv4 "$ip"; then
    echo "$ip"
    return 0
  fi
  for attempt in 1 2 3; do
    for url in $FALLBACK_IP_URLS; do
      ip="$(lookup_public_ip "$url")"
      if valid_ipv4 "$ip"; then
        echo "$ip"
        return 0
      fi
    done
    sleep "${IP_RETRY_SLEEP:-5}"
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

# --- the sequence ------------------------------------------------------------

# Runs a command, or only prints it when DRY_RUN is set (how the tests see the order).
run() {
  if [[ -n "${DRY_RUN:-}" ]]; then
    echo "+ $*"
  else
    "$@"
  fi
}

# put_file <path>: writes stdin to the file (printed, not written, in a dry run).
put_file() {
  if [[ -n "${DRY_RUN:-}" ]]; then
    echo "+ write $1"
    cat >/dev/null
  else
    cat >"$1"
  fi
}

step() { echo "== $*"; }

# apt-get that waits (up to 10 minutes) for the lock the image's own first-boot
# updates hold, instead of failing at once.
apt() { run apt-get -o DPkg::Lock::Timeout=600 "$@"; }

add_swap() {
  step "swap file (the website build needs more memory than a 1 GB machine has)"
  if [[ -n "${DRY_RUN:-}" ]]; then
    echo "+ fallocate -l 2G /swapfile"
    echo "+ chmod 600 /swapfile"
    echo "+ mkswap /swapfile"
    echo "+ swapon /swapfile"
    echo "+ append /etc/fstab: /swapfile none swap sw 0 0"
    return 0
  fi
  [[ -e /swapfile ]] && return 0
  fallocate -l 2G /swapfile
  chmod 600 /swapfile
  mkswap /swapfile
  swapon /swapfile
  grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' >>/etc/fstab
}

# Oracle's Ubuntu image rejects everything but ssh in iptables, on top of the
# cloud firewall, so ports 80 and 443 are opened here and the rules are kept.
open_firewall() {
  step "firewall: ports 80 and 443"
  DEBIAN_FRONTEND=noninteractive apt install -y iptables-persistent
  local port
  for port in 80 443; do
    if [[ -n "${DRY_RUN:-}" ]] || ! iptables -C INPUT -p tcp --dport "$port" -j ACCEPT 2>/dev/null; then
      run iptables -I INPUT 1 -p tcp --dport "$port" -j ACCEPT
    fi
  done
  run netfilter-persistent save
}

install_docker() {
  step "docker"
  apt install -y docker.io git curl
  run systemctl enable --now docker
}

# build_and_run <ref>: the repository's Dockerfile at <ref>, started as `monodeal`.
build_and_run() {
  local ref="$1"
  step "build ${REPO}@${ref} and start it"
  run docker build -t monodeal "https://github.com/${REPO}.git#${ref}"
  if [[ -n "${DRY_RUN:-}" ]] || docker inspect monodeal >/dev/null 2>&1; then
    run docker rm -f monodeal
  fi
  run docker run -d --name monodeal --restart unless-stopped \
    -e PORT=3000 \
    -e ROOM_SNAPSHOT_PATH=/data/rooms.json \
    -e NOTICE_PATH=/data/notice.json \
    -e BOT_STRATEGY=planner \
    -e ANALYTICS_ENABLED=false \
    -v monodeal-data:/data \
    -p 127.0.0.1:3000:3000 \
    monodeal
}

install_caddy() {
  step "caddy (free HTTPS certificates)"
  if [[ -n "${DRY_RUN:-}" || ! -f /etc/apt/sources.list.d/caddy-stable.list ]]; then
    apt install -y debian-keyring debian-archive-keyring apt-transport-https gpg curl
    run bash -c "curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg"
    run bash -c "curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' > /etc/apt/sources.list.d/caddy-stable.list"
    apt update
  fi
  apt install -y caddy
}

# The updater: `sudo monodeal-update [branch-or-commit]` rebuilds and restarts the game.
install_updater() {
  run mkdir -p /opt/monodeal
  if [[ -z "${DRY_RUN:-}" && -r "$0" && "$0" != "/opt/monodeal/setup.sh" ]]; then
    cp "$0" /opt/monodeal/setup.sh
  fi
  put_file /usr/local/bin/monodeal-update <<'UPDATER'
#!/bin/sh
[ "$(id -u)" = 0 ] || exec sudo "$0" "$@"
exec bash /opt/monodeal/setup.sh update "$@"
UPDATER
  run chmod +x /usr/local/bin/monodeal-update
}

# The account is never upgraded, so nothing here can ever be billed. The price of
# that is Oracle's rule that an Always Free server which looks idle for 7 days
# (CPU under 20% at the 95th percentile) may be reclaimed. So for 10 minutes of
# every hour the server uses all its CPU at the lowest priority: the game always
# goes first, and the CPU is only spent when nobody else wants it.
keepalive_service() {
  cat <<'UNIT'
[Unit]
Description=Keep this Always Free server from looking idle

[Service]
Type=oneshot
Nice=19
CPUSchedulingPolicy=idle
ExecStart=/bin/sh -c 'n=$(nproc); i=0; while [ "$i" -lt "$n" ]; do timeout 600 sh -c "while :; do :; done" & i=$((i+1)); done; wait'
UNIT
}

keepalive_timer() {
  cat <<'UNIT'
[Unit]
Description=Ten busy minutes in every hour so Oracle does not reclaim the server

[Timer]
OnBootSec=15min
OnUnitInactiveSec=50min

[Install]
WantedBy=timers.target
UNIT
}

install_keepalive() {
  step "keep-busy timer (stops Oracle reclaiming an idle free server)"
  keepalive_service | put_file /etc/systemd/system/monodeal-keepalive.service
  keepalive_timer | put_file /etc/systemd/system/monodeal-keepalive.timer
  run systemctl daemon-reload
  run systemctl enable --now monodeal-keepalive.timer
}

first_boot() {
  apt update
  add_swap
  open_firewall
  install_docker
  build_and_run "$SOURCE_REF"
  install_updater
  install_keepalive
  step "public address"
  local ip
  if ! ip="$(public_ip)"; then
    echo "no public IP found; the game is running but has no HTTPS yet." >&2
    echo "Give the instance a public IP, then rerun: sudo bash /opt/monodeal/setup.sh" >&2
    exit 1
  fi
  echo "public IP: $ip  ->  https://$(sslip_host "$ip") and https://${DOMAIN}"
  install_caddy
  caddyfile "$DOMAIN" "$ip" | put_file /etc/caddy/Caddyfile
  run systemctl enable --now caddy
  run systemctl reload caddy
  # Caddy backs off after a failed certificate request. If the cloud firewall or
  # the DuckDNS name was not ready yet, a restart later starts it fresh.
  run systemd-run --on-active=20min systemctl restart caddy
  run systemd-run --on-active=60min systemctl restart caddy
  step "done"
}

main() {
  if [[ -z "${DRY_RUN:-}" ]]; then
    exec > >(tee -a /var/log/monodeal-setup.log) 2>&1
    set -e # a failed build must not go on to start an old image
  fi
  case "${1:-}" in
    update) build_and_run "${2:-$SOURCE_REF}" ;;
    *) first_boot ;;
  esac
}

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then
  main "$@"
fi
