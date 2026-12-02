# Hosting the game on Oracle Cloud's Always Free tier

A real always-on server, free, with the game on a nicer address
(`https://coopoly.duckdns.org`). It takes about 30 minutes, most of it waiting.
You need an international **credit card** (not RuPay, a debit card, a prepaid or a
virtual card) and a phone for the sign-up code.

**About money:** you will never upgrade the account (step 6), and an account that
is not upgraded cannot be billed: Oracle has no way to charge it. The one thing
this guide cannot remove is Oracle's own check of the card at sign-up, a small
temporary hold that Oracle says it releases. If even that is not acceptable, do not
sign up; the free Render server keeps working.

Order matters: the name is chosen **before** the server is created, because the
setup script carries it.

## 1. Sign up for Oracle Cloud

1. Open https://www.oracle.com/cloud/free/ and press **Start for free**.
2. Fill in your details. For **Home region** choose **India South (Mumbai)** or
   **India South (Hyderabad)**. This cannot be changed later.
3. Verify the phone number and add the credit card.
4. Wait for the "your account is ready" email, then sign in to the console.

## 2. Claim the name

1. Open https://www.duckdns.org and sign in with GitHub or Google.
2. In the domains box type `coopoly` and press **add domain**. If it is taken,
   pick another name and use it in step 3 (the `DOMAIN` line).
3. Leave the IP empty for now; you enter it in step 5.

## 3. Create the server

1. Console menu (top left) > **Compute** > **Instances** > **Create instance**.
2. Name: `monodeal`.
3. **Image and shape** > **Edit**:
   - Image: **Change image** > **Canonical Ubuntu 22.04**.
   - Shape: **Change shape** > **Ampere** > `VM.Standard.A1.Flex`, **2 OCPU** and
     **12 GB** memory (it is marked "Always Free-eligible").
   - If creating it fails with **"Out of capacity"** (common; Mumbai and Hyderabad
     have a single availability domain, so there is nothing to switch to): first
     try **1 OCPU and 6 GB**, which often succeeds when 2 OCPU does not. If that
     also fails, do not wait: create `VM.Standard.E2.1.Micro` instead (open the **AMD** tab,
     or **Specialty and previous generation** if it is not there; also Always Free, always on, 1 GB, a small slice of
     a CPU, so bots think a little slower). The setup script works on it unchanged;
     the first build takes longer (up to about an hour). Try the ARM shape again
     now and then (early morning is often better). When it works, create that
     server with the same script, point DuckDNS at its IP, and delete the micro.
4. **Networking**: keep the defaults (a new virtual cloud network with a public
   subnet) and make sure **Automatically assign public IPv4 address** is on.
5. **Add SSH keys**: choose **Generate a key pair for me** and download both
   files. You will not need them, but Oracle asks for a key.
6. Press **Show advanced options** > **Management** > **Cloud-init script** >
   **Paste cloud-init script**. Open
   https://raw.githubusercontent.com/aarsh-mehta/mono-deal/claude/ecstatic-bell-swhzba/deploy/oracle/setup.sh
   select everything, copy it and paste it into the box. If you chose another
   name in step 2, change the `DOMAIN=` line near the top first.
7. Press **Create**. When the state turns **Running**, copy the **Public IP
   address** from the instance page. The setup now runs by itself and takes
   about 15 minutes (it builds the game).

## 4. Open the web ports

Oracle blocks everything except SSH until you allow it. Do this **right away**,
while the game is still building (about 15 minutes): the server asks for its HTTPS
certificates when the build ends, and they only work once these ports are open. If
you are slow, the server tries again 20 and 60 minutes after setup; after that the
certificates can take longer to appear.

1. On the instance page, under **Primary VNIC**, press the **Subnet** link.
2. Open the **Default Security List** > **Security rules** > **Add Ingress Rules**.
3. Add two rules (one each for port 80 and 443): Source CIDR `0.0.0.0/0`, IP
   protocol `TCP`, Destination port range `80` (then `443`).

## 5. Point the name at the server

On https://www.duckdns.org put the public IP address in the **current ip** box of
your domain and press **update ip**.

## 6. Never upgrade

This is what keeps it at exactly $0. A free account cannot be billed, but an
upgraded ("Pay As You Go") one can.

- Oracle will show banners and send emails offering to **Upgrade**. Ignore them.
- Create only what step 3 says, with the shapes and settings marked **Always
  Free-eligible**. Do not add a load balancer, extra storage, a reserved IP, a
  database or anything else; you do not need them.
- The $300 trial credit at sign-up lasts 30 days. When it ends nothing is charged;
  the account simply keeps the Always Free resources.
- Oracle can take back a free server that sits idle for 7 days. The setup script
  handles that: for 10 minutes of every hour it runs the CPU at the lowest
  priority (the game always goes first), so the server never looks idle.

## 7. Tell the assistant

Send the public IP address and the name. It checks
`https://<ip-with-dashes>.sslip.io` (it works at once, for example
`https://203-0-113-7.sslip.io`) and `https://coopoly.duckdns.org`, plays a game
against a bot on it, and updates the notes. If the DuckDNS address shows a
certificate warning, step 5 has not reached the server yet; it can take up to an
hour to clear by itself.

## Updating the game later

New servers update themselves: every 15 minutes a timer asks GitHub for the latest
commit of the branch and, when it is new, rebuilds the game and swaps it in. The
old game keeps running during the build (on the micro machine that takes 20 to 40
minutes). Anyone who can push to that branch therefore deploys to this server.

A server created before this existed needs one command, once. Log in
(`ssh -i <key> ubuntu@<public-ip>`) and run:

```bash
sudo curl -fsSL https://raw.githubusercontent.com/aarsh-mehta/mono-deal/claude/ecstatic-bell-swhzba/deploy/oracle/setup.sh -o /opt/monodeal/setup.sh && sudo bash /opt/monodeal/setup.sh autoupdate-install
```

It installs the timer and starts a first check straight away, which also deploys
whatever is newest. (GitHub can serve a copy up to 5 minutes old right after a
push.) To update by hand instead, run `sudo monodeal-update`, or
`sudo monodeal-update <branch-or-commit>`. The assistant cannot log in to the
server for you.

If the instance is ever deleted and recreated, its public IP changes: update
DuckDNS again.
