#!/bin/sh
# One script to bring the SDLC framework into a project folder.
#
# Usage: ./install.sh <app-folder> [--install-prereqs] [--playwright | --no-playwright] [--spec "what to build"] [npm-package ...]
#   ./install.sh ~/work/todo vite typescript
#   ./install.sh ~/work/todo vite typescript --spec "A todo app: add, finish and delete todos"
#   ./install.sh ~/work/todo --install-prereqs     (also installs git, Node and Claude Code if missing)
#   ./install.sh ~/work/hello-api                  (a Java or other non-Node project: no npm, no Playwright)
#
#   1. checks git, Node 20+, Python 3; installs uv, Spec Kit and PyYAML if missing (user-level, no sudo).
#      With --install-prereqs it also installs missing git, Node and Claude Code (macOS and Linux only; each
#      command is printed before it runs; sudo may ask for your password; you still sign in to Claude Code yourself)
#   2. creates the folder, runs `git init` and `specify init` if not done yet
#   3. adds Spec Kit's bugfix workflow and bug extension
#   4. installs OUR extension, preset and overlays (a rerun removes and re-adds them, so it updates)
#   5. writes .claude/settings.json (an explicit allowlist for headless workflow runs) if the app has none
#   6. for Node or web-UI projects: adds Playwright, any npm packages you list, and the Chromium browser. A project in
#      another language (Java, Python, ...) is left alone: the script sets up Node tooling only if the folder already has
#      a package.json, you list npm packages, or you pass --playwright. Pass --no-playwright to skip Playwright.
#      (Node itself is still needed on the machine: the framework's checks are Node scripts.)
#   7. with --spec: runs /speckit-constitution, then `specify workflow run speckit` (needs the claude CLI and a
#      folder you have trusted in Claude Code; the script checks and tells you if not)
# It first pulls the latest framework (skip with --no-update), so rerunning it is also how you update a project.
# Safe to rerun. Without --install-prereqs, missing git, Node or Claude Code are reported, not installed.
set -e
HERE="$(cd "$(dirname "$0")" && pwd)"

# Pull the latest framework first, so one command both updates and installs. Skip with --no-update.
# If the pull fails (offline, no access, local edits) it carries on with the version on disk.
if [ -z "$INSTALL_SH_UPDATED" ] && [ -d "$HERE/.git" ] && command -v git >/dev/null; then
  case " $* " in *" --no-update "*) ;; *)
    printf '\n== Updating the framework\n'
    BEFORE=$(git -C "$HERE" rev-parse HEAD 2>/dev/null)
    if GIT_TERMINAL_PROMPT=0 git -C "$HERE" pull --ff-only -q 2>/dev/null; then
      if [ "$BEFORE" != "$(git -C "$HERE" rev-parse HEAD 2>/dev/null)" ]; then
        echo "Framework updated; restarting with the new script"
        INSTALL_SH_UPDATED=1 exec "$0" "$@"
      fi
      echo "Framework is up to date"
    else
      echo "Could not update the framework (offline, no access, or local edits); using the version on disk"
    fi ;;
  esac
fi

APP="${1:?usage: ./install.sh <app-folder> [--install-prereqs] [--spec \"what to build\"] [npm-package ...]}"; shift
SPEC=""; PKGS=""; PREREQS=0; PW=auto
while [ $# -gt 0 ]; do
  case "$1" in --spec) SPEC="${2:?--spec needs a description}"; shift 2 ;; --install-prereqs) PREREQS=1; shift ;; --no-update) shift ;; --playwright) PW=yes; shift ;; --no-playwright) PW=no; shift ;; *) PKGS="$PKGS $1"; shift ;; esac
done
SPECIFY_VERSION="${SPECIFY_VERSION:-1.5.1}"   # the version this framework was tested with
say() { printf '\n== %s\n' "$*"; }
need() { echo "Missing: $1"; echo "  $2"; exit 1; }
ORIG_PATH="$PATH"
PATH="$HOME/.local/bin:$(python3 -m site --user-base 2>/dev/null)/bin:$PATH"; export PATH

run() { echo "  + $*"; "$@"; }
OS="$(uname -s)"
# $1 = what is missing, $2 = how to install it by hand. With --install-prereqs the caller installs it instead.
missing() { [ "$PREREQS" = 1 ] && return 0; need "$1" "$2   (or rerun with --install-prereqs to install it for you)"; }
pm_install() {  # $1 = brew formula, $2 = apt/dnf package
  case "$OS" in
    Darwin) command -v brew >/dev/null || need "Homebrew (to install $2)" "Install it from https://brew.sh, then rerun."; run brew install "$1" ;;
    Linux) if command -v apt-get >/dev/null; then run sudo apt-get install -y "$2"
           elif command -v dnf >/dev/null; then run sudo dnf install -y "$2"
           else need "$2" "No apt-get or dnf found; install $2 yourself."; fi ;;
    *) need "$2" "--install-prereqs supports macOS and Linux only; install $2 yourself." ;;
  esac
}

say "1. Tools"
command -v git >/dev/null || { missing "git" "Install git: https://git-scm.com/downloads"; pm_install git git; }
NODE_OK=0; command -v node >/dev/null && command -v npm >/dev/null && [ "$(node -p 'process.versions.node.split(".")[0]')" -ge 20 ] && NODE_OK=1
[ "$NODE_OK" = 1 ] || {
  missing "Node 20 or newer and npm" "Install it: https://nodejs.org"
  [ "$OS" = Darwin ] || need "Node 20 or newer" "Distro packages are often too old, so the script does not install Node on Linux. Install it from https://nodejs.org or with nvm, then rerun."
  pm_install node nodejs
  [ "$(node -p 'process.versions.node.split(".")[0]')" -ge 20 ] || need "Node 20 or newer" "Found $(node -v); upgrade it (brew upgrade node) and rerun."
}
command -v python3 >/dev/null || need "Python 3" "Install Python 3: https://www.python.org/downloads/"
python3 -c "import yaml" 2>/dev/null || { echo "Installing PyYAML (Spec Kit needs it to apply our preset)"; python3 -m pip install --user --quiet pyyaml; }
command -v specify >/dev/null || {
  command -v uv >/dev/null || { echo "Installing uv"; python3 -m pip install --user --quiet uv; }
  echo "Installing Spec Kit $SPECIFY_VERSION"; uv tool install "specify-cli==$SPECIFY_VERSION"
}
command -v specify >/dev/null || need "Spec Kit" "Add $HOME/.local/bin to your PATH, then rerun."
if ! command -v claude >/dev/null && [ "$PREREQS" = 1 ]; then
  case "$OS" in
    Darwin) if command -v brew >/dev/null; then run brew install --cask claude-code; else CURL=1; fi ;;
    Linux) CURL=1 ;;
    *) echo "Claude Code: install it yourself (https://docs.anthropic.com/en/docs/claude-code/setup)." ;;
  esac
  if [ "${CURL:-0}" = 1 ]; then
    echo "  + curl -fsSL https://claude.ai/install.sh | bash   (Anthropic's native installer)"
    curl -fsSL https://claude.ai/install.sh | bash
  fi
  hash -r 2>/dev/null || true
  command -v claude >/dev/null && echo "Claude Code installed. You still need to sign in: run 'claude' once and follow the browser prompts."
fi
AGENT_FLAG=""
command -v claude >/dev/null || { echo "Note: the claude CLI is not on PATH. Spec Kit commands still work in Claude Code; 'specify workflow run' needs the CLI; rerun with --install-prereqs to install it (https://docs.anthropic.com/en/docs/claude-code/setup)."; AGENT_FLAG="--ignore-agent-tools"; }

say "2. Spec Kit in $APP"
mkdir -p "$APP" && cd "$APP"
APP="$(pwd -P)"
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
if [ "$PW" = auto ]; then
  if [ -f package.json ] || [ -n "$PKGS" ]; then PW=yes; else PW=no; fi
fi
if [ "$PW" = yes ] || [ -n "$PKGS" ]; then
  [ -f package.json ] || npm init -y >/dev/null
  if [ "$PW" = yes ]; then
    npm install -D --save-exact @playwright/test $PKGS
    npx playwright install chromium
  else
    npm install -D --save-exact $PKGS
  fi
else
  echo "Skipped: no package.json, no npm packages and no --playwright, so this looks like a non-Node project."
  echo "Tests can be in any language; put them under tests/, test/, e2e/, __tests__/ or src/test/ and start each test name with its AC ID."
  echo "For browser tests of a web UI, rerun with --playwright."
fi

# The script adds ~/.local/bin to its own PATH, so check what a new terminal or Claude Code will see.
( PATH="$ORIG_PATH"; command -v specify >/dev/null 2>&1 ) || cat <<'M'

NOTE: 'specify' is not on your normal PATH, so new terminals and Claude Code will say "specify: command not found".
Fix it once, then open a new terminal (and restart Claude Code):
    uv tool update-shell
or add this line to ~/.zshrc (or ~/.bashrc):
    export PATH="$HOME/.local/bin:$PATH"
M

( PATH="$ORIG_PATH"; command -v claude >/dev/null 2>&1 ) || cat <<'M'

NOTE: the 'claude' command is not available in a normal terminal, so 'specify workflow run' will fail at its
first step with "integration 'claude' CLI not found". The Claude Code VS Code extension does not provide it.
Fix: rerun this script with --install-prereqs, or install Claude Code from
https://docs.anthropic.com/en/docs/claude-code/setup, run 'claude' once to sign in, then open a new terminal.
M

if [ -n "$SPEC" ]; then
  say "7. Constitution and workflow"
  command -v claude >/dev/null || need "the claude CLI" "Install Claude Code, then rerun with the same --spec."
  TRUSTED=$(APP="$APP" python3 -c "
import json,os
try: d=json.load(open(os.path.expanduser('~/.claude.json')))
except Exception: d={}
print('yes' if (d.get('projects') or {}).get(os.environ['APP'],{}).get('hasTrustDialogAccepted') else 'no')")
  if [ "$TRUSTED" != "yes" ]; then
    echo "This folder is not trusted in Claude Code yet, so its permission settings would be ignored and the run would stall."
    echo "Do this once: cd \"$APP\" && claude   (accept the trust prompt, then /exit), then rerun this script with the same --spec."
    exit 0
  fi
  [ -f .specify/.constitution-done ] || {
    claude -p "/speckit-constitution Project: $SPEC. Keep principles short." </dev/null && touch .specify/.constitution-done
  }
  specify workflow run speckit -i integration=claude -i spec="$SPEC"
  echo "If the run paused at a gate: specify workflow resume <run-id>"
  exit 0
fi

say "Done"
cat <<M
Next, in $APP:
  1. Open the folder in Claude Code and accept the trust prompt (project settings apply only once it is trusted).
  2. Run /speckit-constitution once.
  3. Build:   specify workflow run speckit -i spec="Describe the app or feature"
     Fix bug: specify workflow run bugfix -i report="..." -i slug=short-name
  Resume at a human gate: specify workflow resume <run-id>
Or do steps 2 and 3 for you: rerun with --spec "Describe the app or feature" (after step 1).
Rerun this script after pulling framework updates.
M
