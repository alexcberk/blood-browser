#!/usr/bin/env bash
# Launch a separate copy of a committed BerkOS website and the Blood guest.
set -euo pipefail
exec </dev/null
export CI=1 GIT_TERMINAL_PROMPT=0 GCM_INTERACTIVE=never GH_PROMPT_DISABLED=1
export GIT_SSH_COMMAND="ssh -o BatchMode=yes -o ConnectTimeout=20"
here="$(cd "$(dirname "$0")" && pwd)"
if (( $# < 4 || $# > 6 )); then
  echo "Usage: bash $0 BERKOS_REPO VENDOR_DIR UNKERNEL_DIR ARM64_BINARY [BERKOS_REVISION] [SECONDS]" >&2
  exit 2
fi
revision="${5:-HEAD}"
seconds="${6:-300}"
if [[ ! "$seconds" =~ ^[1-9][0-9]{1,3}$ ]] || (( seconds > 1800 )); then
  echo "Set the session lifetime between 10 and 1800 seconds." >&2
  exit 2
fi
case "$revision" in -*) echo "Expected a Git revision." >&2; exit 2 ;; esac
limit="$(command -v timeout || command -v gtimeout)" || { echo "Install GNU timeout." >&2; exit 2; }
tmp="$(mktemp -d "${TMPDIR:-/tmp}/blood-site.XXXXXXXX")"
trap 'rm -rf -- "$tmp"' EXIT
git_read() {
  "$limit" -k 2 12 git -c credential.helper= -c 'credential.helper=!gh auth git-credential' "$@"
}
git_read -C "$1" archive "$revision" public | "$limit" -k 2 12 tar -x -C "$tmp"
git_read -C "$tmp" apply "$here/berkos.patch"
"$limit" -k 2 "$((seconds+6))" node "$here/serve.mjs" "$tmp/public" "$2" "$3" "$4" "$seconds"
