# Oracle Always Free Hosting Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One script, pasted into an Oracle Always Free VM's cloud-init, builds and runs the game behind HTTPS on a nicer free name, plus a check script and an owner's guide.

**Architecture:** `deploy/oracle/setup.sh` is a single bash file (cloud-init takes one paste): pure helper functions, then a `main` that adds swap, opens the firewall, installs Docker and Caddy, builds the repository's root `Dockerfile` from the GitHub URL at a ref, and runs the container. Caddy serves the DuckDNS name and the `<ip-with-dashes>.sslip.io` name as two separate sites, so one failing certificate never blocks the other. `DRY_RUN=1` echoes commands instead of running them, which is how the order of steps is tested without a VM.

**Tech Stack:** bash, Docker, Caddy, Node (the check script, existing `scripts/e2e/harness.cjs`).

**Spec:** `docs/superpowers/specs/2026-12-01-oracle-hosting-design.md`. Owner's amendment at approval: also a nicer name now, a free DuckDNS subdomain, default `coopoly.duckdns.org`, one line to change; the owner claims it at duckdns.org and types the VM's public IP there by hand, so no DuckDNS token goes in the script; Caddy serves both names; the public IP is read from Oracle's instance metadata at first boot.

## Global Constraints

- No paid service; nothing in the script may require a billed resource.
- The container listens on `PORT=3000`; the room snapshot goes to a docker volume through `ROOM_SNAPSHOT_PATH=/data/rooms.json`.
- Container runs with `--restart unless-stopped`; Caddy is a systemd service, enabled.
- Amended 2026-12-01: the account is never upgraded, so the script also installs a systemd timer (`monodeal-keepalive`) that runs the CPU at the lowest priority for 10 minutes of every hour, to stop Oracle reclaiming an idle free server.
- One address serves site, `/api`, `/ws`, `/health` over HTTPS.
- The script is one file, under 32 KB (cloud-init's limit), starting `#!/bin/bash`.
- Defaults at the top of the file: `DOMAIN=coopoly.duckdns.org`, `REPO=aarsh-mehta/mono-deal`, `SOURCE_REF=claude/ecstatic-bell-swhzba`.

## Review Focus

- Metadata gives no IP at boot: the script retries, falls back to a public IP service, and stops with a clear message rather than writing `.sslip.io` with an empty IP.
- The DuckDNS name does not point at the VM yet: the sslip.io site must still get its certificate and serve.
- Oracle's Ubuntu image blocks 80/443 in iptables even after the cloud firewall is opened: the rules must be inserted and persisted across reboot.
- 1 GB machine runs out of memory while building the website: swap must exist before the build.
- Reboot of the VM: the container and Caddy come back by themselves.

---

### Task 1: Helpers and the Caddyfile

**Files:**
- Create: `deploy/oracle/setup.sh`, `deploy/oracle/test-setup.sh`

**Interfaces:**
- Produces (functions in `setup.sh`, sourceable without running `main`):
  - `sslip_host <ipv4>` prints `1-2-3-4.sslip.io`; exits 1 on anything that is not a dotted IPv4.
  - `public_ip` prints the VM's public IPv4: tries `$METADATA_URL` (default `http://169.254.169.254/opc/v1/vnics/`, parses `publicIp`), then `$FALLBACK_IP_URL` (default `https://api.ipify.org`), 3 attempts each, `$IP_RETRY_SLEEP` seconds apart (default 5); exits 1 if none.
  - `caddyfile <domain> <ipv4>` prints a Caddyfile with two site blocks, `<domain>` and `sslip_host <ipv4>`, each `reverse_proxy localhost:3000`.
- `test-setup.sh` sources `setup.sh`, prints `PASS`/`FAIL` per check, exits 1 on any failure.

- [ ] **Step 1: Write `test-setup.sh` failing checks:** `sslip_host 203.0.113.7` is `203-0-113-7.sslip.io`; `sslip_host ""`, `sslip_host abc`, `sslip_host 1.2.3` each exit 1; `caddyfile coopoly.duckdns.org 203.0.113.7` contains exactly two site lines, `coopoly.duckdns.org {` and `203-0-113-7.sslip.io {`, and two `reverse_proxy localhost:3000`; `public_ip` with `METADATA_URL=file://` a JSON file holding `[{"publicIp":"203.0.113.7"}]` prints `203.0.113.7`; with a missing metadata file and `FALLBACK_IP_URL=file://` a file holding `198.51.100.9` prints that; with both missing exits 1 (use `IP_RETRY_SLEEP=0`).
- [ ] **Step 2: Run `bash deploy/oracle/test-setup.sh`** Expected: fails (no `setup.sh`).
- [ ] **Step 3: Implement the three functions in `setup.sh`** with the defaults block at the top and `main` not yet defined; guard so sourcing does nothing (`if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then main "$@"; fi`). Parse `publicIp` with grep/sed (no jq on a fresh image).
- [ ] **Step 4: Run `bash deploy/oracle/test-setup.sh`** Expected: all PASS.
- [ ] **Step 5: Commit** `feat: oracle setup helpers and Caddyfile`.

### Task 2: The setup sequence and the updater

**Files:**
- Modify: `deploy/oracle/setup.sh`, `deploy/oracle/test-setup.sh`

**Interfaces:**
- Consumes: `public_ip`, `caddyfile` (Task 1).
- Produces: `run <cmd...>` (executes, or echoes the command line when `DRY_RUN=1`); `main` (full first-boot sequence); `main update [ref]` (rebuild and restart only); installs `/opt/monodeal/setup.sh` (a copy of itself) and `/usr/local/bin/monodeal-update` (calls `bash /opt/monodeal/setup.sh update "$@"`).

- [ ] **Step 1: Add failing checks:** with `DRY_RUN=1 METADATA_URL=file://… main`, the output lines appear in this order: swap file created (`fallocate`/`mkswap`/`swapon`) and added to `/etc/fstab`; iptables `-I INPUT` for ports 80 and 443 then `netfilter-persistent save`; Docker installed; `docker build` of `https://github.com/aarsh-mehta/mono-deal.git#claude/ecstatic-bell-swhzba` before `docker run`; `docker run` contains `--restart unless-stopped`, `-e PORT=3000`, `-e ROOM_SNAPSHOT_PATH=/data/rooms.json`, `-v monodeal-data:/data`, `-p 127.0.0.1:3000:3000`; Caddy installed, the Caddyfile written to `/etc/caddy/Caddyfile`, `systemctl enable --now caddy` and `systemctl reload caddy`. A second check: `main update claude/other` builds `…#claude/other`, replaces the container (`docker rm -f monodeal` before the new `docker run`) and does not touch swap, iptables or Caddy.
- [ ] **Step 2: Run the test** Expected: new checks FAIL.
- [ ] **Step 3: Implement `run` and `main`** in `setup.sh`. Idempotent where cheap (skip swap if `/swapfile` exists, skip an iptables rule already present). Log to `/var/log/monodeal-setup.log`. If `public_ip` fails, print `no public IP found; reboot or rerun monodeal-update` and exit 1 before touching Caddy.
- [ ] **Step 4: Run the test, then `bash -n deploy/oracle/setup.sh`, then `shellcheck deploy/oracle/setup.sh` if available.** Expected: all PASS, no syntax errors, no shellcheck errors.
- [ ] **Step 5: Commit** `feat: oracle first-boot sequence and updater`.

### Task 3: A check that a live address really works

**Files:**
- Create: `scripts/check-live.cjs`

**Interfaces:**
- Produces: `node scripts/check-live.cjs <base-url>` runs: `GET /health` is `{"status":"ok"}`; if `GET /version.json` exists, it has a non-empty `build`; create a room (`POST /api/rooms`), join over `wss`, add a bot, start, end the turn, and see the bot take a turn within 15 s; exits 1 with the failing step named. Uses `NODE_USE_ENV_PROXY=1` friendly `fetch`/`WebSocket` (Node globals).

- [ ] **Step 1: Run it against the local server before it exists** (`node scripts/check-live.cjs http://localhost:3000` with `cd server && bun src/index.ts` running): Expected: fails, no file.
- [ ] **Step 2: Implement `scripts/check-live.cjs`** following the game check already used on the Render address (same messages: `JOIN_ROOM`, `ADD_BOT`, `START_GAME`, `END_TURN`); take the base URL from `argv[2]`, derive `ws(s)://…/ws`.
- [ ] **Step 3: Run it against the local server and against `https://monodeal-game.onrender.com`.** Expected: `check-live: all steps passed` for both; against a closed port it exits 1 naming the `/health` step.
- [ ] **Step 4: Commit** `feat: script to check a live address end to end`.

### Task 4: The owner's guide and the deploy doc

**Files:**
- Create: `docs/ORACLE_SETUP.md`
- Modify: `docs/DEPLOY.md` (an "Oracle" section that links to the guide and says the script is `deploy/oracle/setup.sh`)

- [ ] **Step 1: Write `docs/ORACLE_SETUP.md`**: numbered clicks for the owner, in this order: sign up (international credit card, Mumbai or Hyderabad home region); create the instance (Ubuntu, shape VM.Standard.A1.Flex 2 OCPU 12 GB, or if "out of capacity" VM.Standard.E2.1.Micro; assign a public IPv4; paste `setup.sh` into "Show advanced options > Management > cloud-init script"); reserve the public IP; open ports 80 and 443 in the subnet's security list; never upgrade the account (an account that is not upgraded cannot be billed; amended 2026-12-01 at the owner's request, no Pay As You Go and no budget); claim the name at duckdns.org and enter the IP; then tell the assistant the IP and the name.
- [ ] **Step 2: Check consistency:** `grep -c "coopoly.duckdns.org" deploy/oracle/setup.sh docs/ORACLE_SETUP.md` is at least 1 in each; the script's size is under 32768 bytes (`wc -c`).
- [ ] **Step 3: Commit** `docs: Oracle setup guide`.

### Task 5: Go live (needs the owner's VM)

- [ ] **Step 1:** Owner follows the guide and gives the public IP and the DuckDNS name.
- [ ] **Step 2: Run `node scripts/check-live.cjs https://<ip-with-dashes>.sslip.io`, then `https://<name>.duckdns.org`.** Expected: all steps pass for both. A certificate error on the DuckDNS name only means the IP is not entered at duckdns.org yet.
- [ ] **Step 3: Update `docs/DEPLOY.md` with the live address and the project memory note.** If the owner agrees, repoint the Vercel link at the new address (rewrite destination in `vercel.json` and `VITE_WS_URL`); stop and ask before deploying to Vercel.
- [ ] **Step 4: Commit** `docs: Oracle address is live`.
