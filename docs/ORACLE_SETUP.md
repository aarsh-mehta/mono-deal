# Hosting the game on Oracle Cloud's Always Free tier

A real always-on server, free, with the game on a nicer address
(`https://coopoly.duckdns.org`). It takes about 30 minutes, most of it waiting.
You need an international **credit card** (not RuPay, a debit card, a prepaid or a
virtual card) and a phone for the sign-up code. The card is only for
verification; nothing is charged while you stay inside the free limits.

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
   - If creating it fails with **"Out of capacity"**, try again in a few minutes,
     pick another availability domain, or use **Specialty and previous
     generation** > `VM.Standard.E2.1.Micro` (also Always Free; 1 GB is enough for
     this game).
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

## 6. Stay free: upgrade and set an alert

Oracle can take back idle free servers; accounts upgraded to Pay As You Go are not
affected, and you pay nothing while you use only the free resources.

1. Console > **Billing and cost management** > **Upgrade and manage payment** >
   **Upgrade to Pay As You Go**. A temporary hold on the card is normal and is
   released.
2. **Billing and cost management** > **Budgets** > **Create budget**: amount `1`,
   alert at 100% of actual spend, your email.

## 7. Tell the assistant

Send the public IP address and the name. It checks
`https://<ip-with-dashes>.sslip.io` (it works at once, for example
`https://203-0-113-7.sslip.io`) and `https://coopoly.duckdns.org`, plays a game
against a bot on it, and updates the notes. If the DuckDNS address shows a
certificate warning, step 5 has not reached the server yet; it can take up to an
hour to clear by itself.

## Updating the game later

The server rebuilds from the repository on request: log in with the key you
downloaded in step 3 (`ssh -i <key> ubuntu@<public-ip>`) and run
`sudo monodeal-update` (the branch set in the script) or
`sudo monodeal-update <branch-or-commit>`. The assistant cannot log in to the
server for you.

If the instance is ever deleted and recreated, its public IP changes: update
DuckDNS again.
