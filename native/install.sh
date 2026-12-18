#!/bin/sh
# Connects the Briefcase recorder extension to the Astra command line on this Mac.
#
#   sh native/install.sh                 work out the extension's ID from the extension folder
#   sh native/install.sh <extension-id>  use the ID shown on the edit brief page
#   sh native/install.sh --remove        disconnect it again
#
# It writes one small file that tells Google Chrome which program the extension may start
# (native/host.py, through native/run-host.sh), and nothing else.
set -eu

NAME="so.briefcase.recorder"
HERE="$(cd "$(dirname "$0")" && pwd)"
TARGET="$HOME/Library/Application Support/Google/Chrome/NativeMessagingHosts"
MANIFEST="$TARGET/$NAME.json"
LAUNCHER="$HERE/run-host.sh"

if [ "${1:-}" = "--remove" ]; then
  rm -f "$MANIFEST" "$LAUNCHER"
  echo "Removed. The recorder can no longer start the Astra command line."
  exit 0
fi

PYTHON=""
for candidate in /usr/bin/python3 /opt/homebrew/bin/python3 /usr/local/bin/python3 "$(command -v python3 || true)"; do
  if [ -n "$candidate" ] && [ -x "$candidate" ]; then
    PYTHON="$candidate"
    break
  fi
done
if [ -z "$PYTHON" ]; then
  echo "Python 3 was not found. Install it (for example with: xcode-select --install) and run this again." >&2
  exit 1
fi

EXTENSION_ID="${1:-}"
if [ -z "$EXTENSION_ID" ]; then
  EXTENSION_ID="$("$PYTHON" -c '
import hashlib, os, sys
digest = hashlib.sha256(os.path.realpath(sys.argv[1]).encode()).hexdigest()[:32]
print("".join(chr(ord("a") + int(character, 16)) for character in digest))
' "$HERE/../extension")"
fi
case "$EXTENSION_ID" in
  *[!a-p]* | "")
    echo "That does not look like an extension ID. Copy the command from the edit brief page." >&2
    exit 1
    ;;
esac
if [ "${#EXTENSION_ID}" -ne 32 ]; then
  echo "That does not look like an extension ID. Copy the command from the edit brief page." >&2
  exit 1
fi

printf '#!/bin/sh\nexec "%s" "%s" "$@"\n' "$PYTHON" "$HERE/host.py" > "$LAUNCHER"
chmod +x "$LAUNCHER" "$HERE/host.py"

mkdir -p "$TARGET"
"$PYTHON" -c '
import json, sys
name, launcher, extension_id, manifest = sys.argv[1:5]
with open(manifest, "w", encoding="utf-8") as handle:
    json.dump(
        {
            "name": name,
            "description": "Briefcase recorder bridge to the Astra command line",
            "path": launcher,
            "type": "stdio",
            "allowed_origins": ["chrome-extension://%s/" % extension_id],
        },
        handle,
        indent=2,
    )
    handle.write("\n")
' "$NAME" "$LAUNCHER" "$EXTENSION_ID" "$MANIFEST"

echo "Connected extension $EXTENSION_ID to $HERE/host.py"
echo "Wrote $MANIFEST"
echo "Reload the extension at chrome://extensions, then press Check again on the edit brief page."
