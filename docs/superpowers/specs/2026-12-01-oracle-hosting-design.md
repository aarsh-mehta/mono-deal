# Hosting the game on Oracle Cloud's Always Free tier

Status: approved by the owner on 2026-12-01. Amended the same day: a nicer DuckDNS name (default `coopoly.duckdns.org`), and no account upgrade (see "No upgrade").

## Intent

The owner wants the game hosted for free with none of the limits of the free
hosts tried so far: Fly's trial stops the machine every 5 minutes, Render's free
tier sleeps, loses rooms when it restarts and gives bots a tenth of a CPU. The
players are the owner and friends; the owner has an international credit card
they will put on file for verification only.

## Goals

- Always on: no sleep, no scheduled stops, no cold start.
- Costs nothing, ever, even by mistake (the owner's hard requirement, 2026-12-01).
- Real CPU, so bots think at full strength.
- Rooms survive a restart of the server.
- One address serves the website, `/api`, `/ws` and `/health` (the repository's
  `Dockerfile` already builds it that way), over HTTPS.

## Non-goals and anti-goals

- No paid service. If a step would be billed, stop and say so.
- Not a general hosting platform: one VM, one game.
- Not a failure if setup needs the owner's hands for the account and the VM:
  the account needs their phone and card.

## Constraints

- Oracle sign-up needs a phone number and a credit card (not RuPay or a debit
  card); the card is not charged unless the account is upgraded past the free
  limits. The home region is permanent.
- This session cannot reach the VM over SSH or call Oracle's API (it signs
  requests; the credential proxy only injects a header). So the VM sets itself up
  from one script pasted into the instance's "cloud-init" field, and this
  session checks the result over HTTPS.
- Free A1 (ARM) machines are often out of capacity; the free AMD micro machine
  (1 GB) is the fallback and is enough for the server.
- Idle Always Free machines can be reclaimed by Oracle (see "No upgrade").

## Approaches considered

1. **Oracle Always Free VM, one setup script, HTTPS through Caddy on a free
   `sslip.io` name.** Up to 4 CPUs and 24 GB on the ARM machine, always on. Needs
   the owner for the account and the instance. Chosen.
2. **Google Cloud e2-micro (Always Free).** Always on, but 1 shared CPU and 1 GB,
   free only in US regions (about 250 ms from India), and outbound traffic past
   1 GB a month is billed, which is not "completely free". Fallback only.
3. **Stay on Render with a keep-alive ping.** Free and already running, but
   keeps a tenth of a CPU and loses rooms whenever Render restarts the service.
   Stays as the fallback while Oracle is set up.

## Design (approach 1)

The owner does three things: create the Oracle account and claim a DuckDNS name;
create one instance (Ubuntu, the free shape, a public IP, ports 80 and 443 open)
pasting the script this session writes into "cloud-init"; and **never upgrade the
account**.

**No upgrade.** The first design upgraded to Pay As You Go so Oracle could not
reclaim an idle free server. The owner will not risk any charge, and only an
upgraded account can be billed, so the account stays free. The price is Oracle's
idle rule (CPU under 20% at the 95th percentile for 7 days may be reclaimed), met
by a systemd timer that runs the CPU at the lowest priority (`Nice=19`, scheduling
policy idle) for 10 minutes of every hour. The one unavoidable item is Oracle's
temporary card hold at sign-up; if that is unacceptable, stay on Render.

The script, run once at first boot:

- adds a 2 GB swap file (the website build is the heaviest step on 1 GB),
- opens ports 80 and 443 in the machine's firewall,
- installs Docker, builds the repository's `Dockerfile` for the pinned commit,
  and runs it with `--restart unless-stopped`, a volume for the room snapshot
  (`ROOM_SNAPSHOT_PATH`) and `PORT=3000`,
- installs Caddy, which gets a free HTTPS certificate for
  `<ip-with-dashes>.sslip.io` and proxies it (including WebSockets) to port 3000.

Updating later: rerun a small update script (pull the commit, rebuild, restart).

This session then checks `https://<ip-with-dashes>.sslip.io/health`, plays a
game against a bot over `wss`, and (if the owner agrees) points the Vercel link
at it. Docs: `docs/DEPLOY.md` gets an Oracle section and the script is kept in
`deploy/oracle/`.

## Left to the builder

- Exact script contents and the Caddy/Docker details; a test of the script in a
  local container as far as this sandbox allows.
- Whether Docker or Bun directly is simpler on the ARM image.
- A better name than `sslip.io` (a free DuckDNS name) if the owner wants one.
