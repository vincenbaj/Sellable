#!/usr/bin/env bash
# One-time setup of a public Sellable demo on an Ubuntu server (written for Ubuntu 24.04).
#
# From the repo folder, after filling in .env (keys, PUBLIC_DEMO=1, TRUST_PROXY=1):
#   bash deploy/setup.sh                        # serve at http://<server IP>
#   bash deploy/setup.sh sellable.duckdns.org   # serve at https://sellable.duckdns.org
#
# It checks .env, runs the doctor and the tests, keeps Sellable running with systemd,
# installs Caddy in front of it, and opens ports 80/443 in ufw if ufw is on.
# Safe to run again (for example after `git pull`): every step checks what is already done.
set -euo pipefail

DOMAIN="${1:-}"
APP_DIR="$(cd "$(dirname "$0")/.." && pwd)"
cd "$APP_DIR"

step() { printf '\n\033[1m== %s\033[0m\n' "$1"; }
fail() { printf '\n\033[31m%s\033[0m\n' "$1" >&2; exit 1; }
env_value() { grep -E "^$1=" .env | tail -1 | cut -d= -f2- | tr -d '[:space:]' || true; }
is_on() { case "$(env_value "$1" | tr '[:upper:]' '[:lower:]')" in 1|true|yes|on) return 0 ;; *) return 1 ;; esac; }

step "1/6 Checking .env"
[ -f .env ] || fail "No .env yet. Run: cp .env.example .env && nano .env"
[ -n "$(env_value COINGECKO_API_KEY)" ] || fail "COINGECKO_API_KEY is empty in .env"
is_on PUBLIC_DEMO || fail "Set PUBLIC_DEMO=1 in .env before opening Sellable to the internet"
is_on TRUST_PROXY || fail "Set TRUST_PROXY=1 in .env (Caddy sits in front of Sellable)"
case "$(env_value HOST)" in "" | 127.0.0.1) ;; *) fail "HOST in .env must be 127.0.0.1 (or empty) so only Caddy can reach Sellable" ;; esac
WATCH_LIST="$(env_value PUBLIC_WATCH_WALLETS)"
if [ -n "$WATCH_LIST" ]; then
  echo "Watching is allowed for: $WATCH_LIST (everyone else sees 'watching is off')"
  if [ -n "$(env_value TELEGRAM_BOT_TOKEN)" ] && [ -n "$(env_value TELEGRAM_CHAT_ID)" ]; then
    echo "Alerts for those wallets go to your Telegram bot."
  else
    echo "Note: TELEGRAM_BOT_TOKEN or TELEGRAM_CHAT_ID is empty, so alerts only show on the page."
  fi
elif [ -n "$(env_value TELEGRAM_BOT_TOKEN)" ]; then
  echo "Note: a Telegram bot is set, but watching is off in public mode. List your wallet in PUBLIC_WATCH_WALLETS to watch it here."
fi
PORT="$(env_value PORT)"
PORT="${PORT:-8787}"
echo "OK"

step "2/6 Checking keys and running the tests"
# Clean environment, like the systemd service: settings exported in ~/.bashrc for other programs (another
# bot's TELEGRAM_BOT_TOKEN, say) would otherwise override .env here and test the wrong bot.
env -i HOME="$HOME" PATH="$PATH" npm run --silent doctor || fail "The doctor found a problem (marked ✗ above). Fix .env and run this again."
npm test --silent > /tmp/sellable-test.log 2>&1 || { tail -30 /tmp/sellable-test.log; fail "Tests failed (output above)."; }
grep -E '^# (pass|fail)' /tmp/sellable-test.log || true

step "3/6 Keeping Sellable running (systemd)"
NODE_BIN="$(readlink -f "$(command -v node)")" || fail "Node.js not found"
NODE_ROOT="$(dirname "$(dirname "$NODE_BIN")")"
NODE_BIND=""
case "$NODE_ROOT" in /home/*) NODE_BIND="BindReadOnlyPaths=$NODE_ROOT" ;; esac # e.g. Node installed with nvm
sed -e "s#^User=.*#User=$(id -un)#" \
    -e "s#^WorkingDirectory=.*#WorkingDirectory=$APP_DIR#" \
    -e "s#^BindPaths=.*#BindPaths=$APP_DIR${NODE_BIND:+\\n$NODE_BIND}#" \
    -e "s#^ExecStart=/usr/bin/node#ExecStart=$NODE_BIN#" \
    deploy/sellable.service | sudo tee /etc/systemd/system/sellable.service > /dev/null
sudo systemctl daemon-reload
sudo systemctl enable sellable > /dev/null 2>&1
sudo systemctl restart sellable
for _ in $(seq 1 20); do curl -fs "http://127.0.0.1:$PORT/api/health" > /dev/null && break; sleep 1; done
curl -fs "http://127.0.0.1:$PORT/api/health" > /dev/null || {
  sudo journalctl -u sellable -n 30 --no-pager
  fail "Sellable did not start (log above)."
}
echo "Sellable is running on 127.0.0.1:$PORT"
MAIN_PID="$(systemctl show -p MainPID --value sellable)"
echo "What Sellable can see in /home: $(sudo find "/proc/$MAIN_PID/root/home" -mindepth 1 -maxdepth 2 -printf '%P  ' 2> /dev/null)"

step "4/6 Installing Caddy"
if command -v caddy > /dev/null; then
  echo "Already installed: $(caddy version | cut -d' ' -f1)"
else
  # Ubuntu often runs its own updates in the background on a fresh server: wait for them (up to 10 min) instead of failing
  APT=(sudo apt-get -o DPkg::Lock::Timeout=600 -qq)
  echo "(If Ubuntu is installing its own updates right now, this waits for them to finish first.)"
  command -v gpg > /dev/null || { "${APT[@]}" update && "${APT[@]}" install -y gnupg > /dev/null; }
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | sudo gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' | sudo tee /etc/apt/sources.list.d/caddy-stable.list > /dev/null
  sudo chmod o+r /usr/share/keyrings/caddy-stable-archive-keyring.gpg /etc/apt/sources.list.d/caddy-stable.list
  "${APT[@]}" update
  "${APT[@]}" install -y caddy > /dev/null
  echo "Installed: $(caddy version | cut -d' ' -f1)"
fi

step "5/6 Pointing Caddy at Sellable"
[ -f /etc/caddy/Caddyfile ] && [ ! -f /etc/caddy/Caddyfile.before-sellable ] && sudo cp /etc/caddy/Caddyfile /etc/caddy/Caddyfile.before-sellable
{
  # With a domain: HTTPS on that name (Caddy gets the certificate and redirects http:// for it).
  # Always: plain http:// on the bare IP keeps working, so the IP link stays valid either way.
  [ -n "$DOMAIN" ] && printf '%s {\n\treverse_proxy 127.0.0.1:%s\n}\n\n' "$DOMAIN" "$PORT"
  printf ':80 {\n\treverse_proxy 127.0.0.1:%s\n}\n' "$PORT"
} | sudo tee /etc/caddy/Caddyfile > /dev/null
SITE="${DOMAIN:+https://$DOMAIN and }http on port 80"
sudo caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile > /dev/null 2>&1 || fail "Caddy rejected /etc/caddy/Caddyfile"
sudo systemctl enable caddy > /dev/null 2>&1
sudo systemctl reload-or-restart caddy
echo "Caddy serves $SITE"

step "6/6 Firewall"
if command -v ufw > /dev/null && sudo ufw status | grep -q 'Status: active'; then
  sudo ufw allow 80/tcp > /dev/null && sudo ufw allow 443/tcp > /dev/null
  echo "Opened ports 80 and 443 in ufw"
else
  echo "ufw is off; nothing to change on the server itself"
fi

PUBLIC_IP="$(curl -fs --max-time 5 https://api.ipify.org || echo '<this server IP>')"
step "Done"
if [ -n "$DOMAIN" ]; then
  echo "Open https://$DOMAIN from your own computer. The first visit can take up to a minute while Caddy gets the certificate."
  echo "$DOMAIN must point at $PUBLIC_IP. http://$PUBLIC_IP keeps working too."
  echo "If https doesn't come up within a few minutes, see why with: sudo journalctl -u caddy -n 30 --no-pager"
else
  echo "Open http://$PUBLIC_IP from your own computer."
fi
echo "If it doesn't load, open ports 80 and 443 (TCP) in your cloud provider's firewall or security group, in its web console."
echo "To update later: git pull && bash deploy/setup.sh ${DOMAIN}"
