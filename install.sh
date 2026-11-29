#!/bin/sh
# Install Kip on a Mac or Linux computer. Nothing else needs to be installed
# first: this brings its own copy of Node.js and doesn't need git or Homebrew.
#
#   curl -fsSL https://raw.githubusercontent.com/Quiet-Robot/kip/main/install.sh | sh
#
# What it does:
#   1. Downloads Node.js from nodejs.org into ~/.kip/node and checks its checksum.
#   2. Downloads Kip into ~/.kip/app and installs what it needs.
#   3. Adds a `kip` command, and makes a folder ~/Kip for your settings and documents.
# Nothing outside ~/.kip, ~/Kip and your shell's startup file is touched, and no
# administrator password is needed. To remove Kip, delete ~/.kip and ~/Kip.
#
# Settings: KIP_VERSION (default main), KIP_DIR (default ~/.kip), KIP_HOME (default ~/Kip),
# KIP_SOURCE (a .tar.gz of Kip to install instead of downloading one).
set -eu

NODE_MAJOR=24
KIP_VERSION="${KIP_VERSION:-main}"
KIP_DIR="${KIP_DIR:-$HOME/.kip}"
KIP_HOME="${KIP_HOME:-$HOME/Kip}"

say() { printf '%s\n' "$*"; }
fail() { printf '\nKip could not be installed: %s\n' "$*" >&2; exit 1; }
need() { command -v "$1" >/dev/null 2>&1 || fail "this computer is missing the '$1' command."; }

need curl
need tar
need uname

case "$(uname -s)" in
  Darwin) os=darwin ;;
  Linux) os=linux ;;
  *) fail "this script is for Mac and Linux. On Windows, use install.ps1." ;;
esac
case "$(uname -m)" in
  arm64 | aarch64) arch=arm64 ;;
  x86_64 | amd64) arch=x64 ;;
  *) fail "this computer's processor ($(uname -m)) isn't supported." ;;
esac

if command -v shasum >/dev/null 2>&1; then sha() { shasum -a 256 "$1" | cut -d' ' -f1; }
elif command -v sha256sum >/dev/null 2>&1; then sha() { sha256sum "$1" | cut -d' ' -f1; }
else fail "this computer has no way to check downloads (shasum or sha256sum)."; fi

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

say ""
say "Installing Kip. This takes a minute or two."
say ""

# ---- 1. Node.js ----
base="https://nodejs.org/dist/latest-v${NODE_MAJOR}.x"
curl -fsSL "$base/SHASUMS256.txt" -o "$tmp/SHASUMS256.txt" || fail "couldn't reach nodejs.org. Check the internet connection."
file="$(grep -o "node-v[0-9.]*-${os}-${arch}\.tar\.gz" "$tmp/SHASUMS256.txt" | head -n 1)"
[ -n "$file" ] || fail "nodejs.org has no Node.js for ${os}-${arch}."
want="$(grep " ${file}\$" "$tmp/SHASUMS256.txt" | cut -d' ' -f1)"
node_dir="$KIP_DIR/node"
if [ -x "$node_dir/bin/node" ] && [ "$(cat "$node_dir/.from" 2>/dev/null)" = "$file" ]; then
  say "  Node.js is already here (${file%.tar.gz})."
else
  say "  Downloading ${file%.tar.gz}..."
  curl -fsSL "$base/$file" -o "$tmp/$file" || fail "the Node.js download didn't finish."
  [ "$(sha "$tmp/$file")" = "$want" ] || fail "the Node.js download didn't match its checksum, so it wasn't used."
  mkdir -p "$tmp/node" && tar -xzf "$tmp/$file" -C "$tmp/node" --strip-components 1
  mkdir -p "$KIP_DIR"
  [ -d "$node_dir" ] && mv "$node_dir" "$tmp/old-node"
  mv "$tmp/node" "$node_dir"
  printf '%s' "$file" > "$node_dir/.from"
fi
PATH="$node_dir/bin:$PATH"
export PATH

# ---- 2. Kip ----
if [ -n "${KIP_SOURCE:-}" ]; then say "  Using Kip from $KIP_SOURCE..."; else say "  Downloading Kip ($KIP_VERSION)..."; fi
if [ -n "${KIP_SOURCE:-}" ]; then
  case "$KIP_SOURCE" in
    http://* | https://*) curl -fsSL "$KIP_SOURCE" -o "$tmp/kip.tar.gz" || fail "couldn't download $KIP_SOURCE." ;;
    *) cp "$KIP_SOURCE" "$tmp/kip.tar.gz" ;;
  esac
else
  case "$KIP_VERSION" in v[0-9]*) ref="tags/$KIP_VERSION" ;; *) ref="heads/$KIP_VERSION" ;; esac
  curl -fsSL "https://codeload.github.com/Quiet-Robot/kip/tar.gz/refs/$ref" -o "$tmp/kip.tar.gz" \
    || fail "couldn't download Kip from GitHub. Check the internet connection."
fi
mkdir -p "$tmp/app" && tar -xzf "$tmp/kip.tar.gz" -C "$tmp/app" --strip-components 1
[ -f "$tmp/app/apps/kip/src/main.ts" ] || fail "the Kip download looks incomplete."
say "  Installing what Kip needs (this is the slow part)..."
(cd "$tmp/app" && npm ci --omit=dev --no-audit --no-fund --loglevel=error >"$tmp/npm.log" 2>&1) \
  || { cat "$tmp/npm.log" >&2; fail "installing Kip's parts didn't work (details above)."; }
[ -d "$KIP_DIR/app" ] && mv "$KIP_DIR/app" "$tmp/old-app"
mv "$tmp/app" "$KIP_DIR/app"

# ---- 3. The kip command and your folder ----
mkdir -p "$KIP_DIR/bin" "$KIP_HOME"
cat > "$KIP_DIR/bin/kip" <<EOF
#!/bin/sh
# Kip launcher. Your settings and documents live in $KIP_HOME.
export PATH="$node_dir/bin:\$PATH"
export KIP_LAUNCHER=1 KIP_OPEN_BROWSER="\${KIP_OPEN_BROWSER:-1}"
APP="$KIP_DIR/app"
cd "$KIP_HOME" || exit 1
run() { exec node --disable-warning=ExperimentalWarning --import "file://\$APP/node_modules/tsx/dist/esm/index.mjs" "\$APP/apps/kip/src/\$1.ts"; }
case "\${1:-start}" in
  start) [ -f kip.config.json ] || node --disable-warning=ExperimentalWarning --import "file://\$APP/node_modules/tsx/dist/esm/index.mjs" "\$APP/apps/kip/src/setup.ts" || exit 1; run main ;;
  setup) run setup ;;
  demo) run demo ;;
  update) curl -fsSL https://raw.githubusercontent.com/Quiet-Robot/kip/main/install.sh | KIP_NO_START=1 sh ;;
  folder) echo "$KIP_HOME" ;;
  *) echo "Usage: kip [start|setup|demo|update|folder]"; exit 1 ;;
esac
EOF
chmod +x "$KIP_DIR/bin/kip"

line="export PATH=\"$KIP_DIR/bin:\$PATH\""
for rc in "$HOME/.zshrc" "$HOME/.bashrc" "$HOME/.profile"; do
  case "$rc" in
    */.zshrc) [ "$os" = darwin ] || [ -f "$rc" ] || continue ;;
    */.bashrc) [ -f "$rc" ] || continue ;;
  esac
  grep -qs "$KIP_DIR/bin" "$rc" || printf '\n# Kip\n%s\n' "$line" >> "$rc"
done

say ""
say "Kip is installed."
say ""
say "  Your Kip folder:  $KIP_HOME  (put documents in its 'documents' folder)"
say "  Try it now:       kip demo     (no API key needed)"
say "  Set it up:        kip setup    then  kip start"
say ""
say "Open a new terminal window first so the 'kip' command is found."

if [ -z "${KIP_NO_START:-}" ] && [ -t 1 ] && [ -r /dev/tty ]; then
  printf '\nStart the demo now? [Y/n] '
  read -r answer < /dev/tty || answer=n
  case "$answer" in n* | N*) ;; *) exec "$KIP_DIR/bin/kip" demo ;; esac
fi
