#!/bin/sh
# Usage: ./install.sh <app-folder> [npm-package ...]
#
# Imports the SDLC framework into a project folder. Run it from anywhere; rerun it any time.
#   1. checks the tools you need
#   2. creates the folder, runs `git init` and `specify init` if they are not done yet
#   3. adds Spec Kit's bugfix workflow and bug extension
#   4. installs OUR extension, preset and overlays (a rerun removes and re-adds them, so it updates)
#   5. writes .claude/settings.json (an explicit allowlist for headless workflow runs) if the app has none
#   6. adds Playwright, any npm packages you list, and the Chromium browser to the app
# Example: ./install.sh ~/work/todo vite typescript
set -e
APP="${1:?usage: ./install.sh <app-folder> [npm-package ...]}"; shift
HERE="$(cd "$(dirname "$0")" && pwd)"
say() { printf '\n== %s\n' "$*"; }
need() { echo "Missing: $1"; echo "  $2"; exit 1; }

say "1. Checking tools"
command -v specify >/dev/null || need "Spec Kit" "Install it: uv tool install specify-cli   (get uv from https://docs.astral.sh/uv/)"
command -v git >/dev/null || need "git" "Install git."
command -v npm >/dev/null || need "Node 20 and npm" "Install Node 20 or newer."
[ "$(node -p 'process.versions.node.split(".")[0]')" -ge 20 ] || need "Node 20 or newer" "You have $(node -v)."
python3 -c "import yaml" 2>/dev/null || need "Python 3 with PyYAML" "Spec Kit needs it to apply our preset. Install it: python3 -m pip install --user pyyaml"
AGENT_FLAG=""
command -v claude >/dev/null || { echo "Note: the claude CLI is not on PATH. Spec Kit commands still work in Claude Code; 'specify workflow run' needs the CLI."; AGENT_FLAG="--ignore-agent-tools"; }

say "2. Spec Kit in $APP"
mkdir -p "$APP" && cd "$APP"
[ -d .git ] || git init -q
[ -d .specify ] || specify init --here --integration claude --force $AGENT_FLAG

say "3. Spec Kit's own bugfix workflow and bug extension"
[ -d .specify/workflows/bugfix ] || specify workflow add bugfix
[ -d .specify/extensions/bug ] || specify extension add bug

say "4. SDLC extension, preset and overlays (refreshed on every run)"
[ -d .specify/extensions/sdlc ] && specify extension remove sdlc --force
specify extension add --dev "$HERE/speckit/extension"
[ -d .specify/presets/sdlc ] && specify preset remove sdlc
specify preset add --dev "$HERE/speckit/preset"
[ -f .specify/workflows/overlays/speckit/sdlc-speckit.yml ] && specify workflow overlay remove speckit sdlc-speckit
specify workflow overlay add "$HERE/speckit/overlays/speckit.yml"
[ -f .specify/workflows/overlays/bugfix/sdlc-bugfix.yml ] && specify workflow overlay remove bugfix sdlc-bugfix
specify workflow overlay add "$HERE/speckit/overlays/bugfix.yml"

say "5. Claude Code permissions for headless workflow runs"
if [ -e .claude/settings.json ]; then
  echo "Keeping your existing .claude/settings.json"
else
  mkdir -p .claude
  cat > .claude/settings.json <<'J'
{
  "permissions": {
    "allow": ["Read", "Write", "Edit", "Glob", "Grep",
      "Bash(node:*)", "Bash(npm:*)", "Bash(npx:*)", "Bash(mkdir:*)", "Bash(ls:*)", "Bash(cat:*)", "Bash(sed:*)",
      "Bash(git:*)", "Bash(bash:*)", "Bash(.specify/scripts/bash/*)", "Bash(lsof:*)", "Bash(kill:*)"]
  }
}
J
  echo "Wrote .claude/settings.json (no wildcard tools; edit it if you want it tighter)"
fi

say "6. Playwright and app packages"
[ -f package.json ] || npm init -y >/dev/null
npm install -D --save-exact @playwright/test "$@"
npx playwright install chromium

say "Done"
cat <<M
Next, in $APP:
  1. Open the folder in Claude Code and accept the trust prompt (project settings apply only once it is trusted).
  2. Run /speckit-constitution once.
  3. Build:   specify workflow run speckit -i spec="Describe the app or feature"
     Fix bug: specify workflow run bugfix -i report="..." -i slug=short-name
  Resume at a human gate: specify workflow resume <run-id>
Rerun this script after pulling framework updates.
M
