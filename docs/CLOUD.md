# Run Kip on your own cloud server

Kip is made to run on a computer at your office. If you'd rather have it on a
server, so it's always on and everyone can reach it from anywhere, this guide
sets that up on a small Linux server that you rent from any cloud provider.
It takes about 20 minutes.

You'll end up with Kip at an address like `https://kip.yourbusiness.com`, with
HTTPS, that starts by itself when the server restarts.

> Putting Kip on the internet means anyone can reach its sign-in page. Kip
> slows down password guessing, but pick a long office password, and keep the
> server's software up to date.

## What you need

* **A Linux server.** Ubuntu 24.04 with 2 GB of memory is plenty. Any
  provider works. Choose a region near you.
* **A domain name** you can add a DNS record to, for example `kip.yourbusiness.com`.
* **An API key for your AI model:** Claude from [console.anthropic.com](https://console.anthropic.com), or another provider (see [MODELS.md](MODELS.md)).

## 1. Point your domain at the server

In your domain's DNS settings, add an **A record** for `kip` (or whatever name
you like) pointing to the server's public IP address. It can take a few minutes
to start working.

## 2. Make a user for Kip and install it

Sign in to the server (`ssh root@your-server-ip`), then:

```bash
apt update && apt upgrade -y
adduser --disabled-password --gecos "" kip
su - kip
curl -fsSL https://raw.githubusercontent.com/Quiet-Robot/kip/main/install.sh | KIP_NO_START=1 sh
~/.kip/bin/kip setup
```

`kip setup` asks for your business name, an office password and which AI
model to use, with its API key. Your settings and documents live in `/home/kip/Kip`.

Put your documents in `/home/kip/Kip/documents`. You can copy them up with
`scp`, or with an SFTP app like FileZilla or Cyberduck.

Then go back to the root user:

```bash
exit
```

## 3. Keep Kip running

Create `/etc/systemd/system/kip.service`:

```ini
[Unit]
Description=Kip
After=network-online.target
Wants=network-online.target

[Service]
User=kip
WorkingDirectory=/home/kip/Kip
Environment=KIP_OPEN_BROWSER=0
Environment=HOST=127.0.0.1
Environment=KIP_HTTPS=1
ExecStart=/home/kip/.kip/bin/kip start
Restart=on-failure
NoNewPrivileges=true
ProtectSystem=strict
ReadWritePaths=/home/kip/Kip /home/kip/.kip
PrivateTmp=true

[Install]
WantedBy=multi-user.target
```

```bash
systemctl daemon-reload
systemctl enable --now kip
systemctl status kip        # should say "active (running)"
```

`HOST=127.0.0.1` keeps Kip off the open internet; only the web server in the
next step talks to it. `KIP_HTTPS=1` tells Kip that people reach it over HTTPS,
so its sign-in cookie is only ever sent encrypted.

## 4. Add HTTPS with Caddy

[Caddy](https://caddyserver.com) is a web server that gets and renews HTTPS
certificates by itself.

```bash
apt install -y caddy
```

Replace the contents of `/etc/caddy/Caddyfile` with (use your own domain):

```
kip.yourbusiness.com {
	reverse_proxy 127.0.0.1:8484
}
```

```bash
systemctl reload caddy
```

Add `KIP_TRUST_PROXY=1` to Kip's `.env` and restart Kip. Kip slows down
password guessing per visitor, and behind Caddy it needs this to see each
visitor's address instead of Caddy's.

Open `https://kip.yourbusiness.com` and sign in with your name and the office
password.

## 5. Close everything else

Allow only SSH and the web:

```bash
ufw allow OpenSSH
ufw allow 80,443/tcp
ufw enable
```

Many providers also have a firewall in their dashboard. Allow the same three
ports there.

## Everyday care

| To... | Run |
|---|---|
| See if Kip is running | `systemctl status kip` |
| Read Kip's messages | `journalctl -u kip -n 100` |
| Restart after changing `.env` or `kip.config.json` (new documents are picked up on their own) | `systemctl restart kip` |
| Update Kip | `su - kip -c "~/.kip/bin/kip update"` then `systemctl restart kip` |
| Update the server | `apt update && apt upgrade -y` |

**Back up `/home/kip/Kip`.** It holds your settings, documents, and Kip's
database (in `data/`), including the activity log. Most providers offer
automatic server backups; turn them on. To copy it yourself:

```bash
tar -czf kip-backup-$(date +%F).tar.gz -C /home/kip Kip
```

Keep backups somewhere private: they contain your `.env` with the office
password and API key.

## If something goes wrong

| You see | Do this |
|---|---|
| The browser can't connect | Check the DNS record points at the server, and that ports 80 and 443 are open in both `ufw` and your provider's firewall. |
| `502 Bad Gateway` | Kip isn't running. Look at `journalctl -u kip -n 50`. |
| `Kip isn't set up yet` in the log | Run `su - kip -c "~/.kip/bin/kip setup"`, then `systemctl restart kip`. |
| Signing in keeps returning to the sign-in page | Make sure you're using the `https://` address. With `KIP_HTTPS=1`, sign-in only works over HTTPS. |
