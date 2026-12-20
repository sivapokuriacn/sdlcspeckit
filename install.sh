#!/bin/sh
# One script to bring the SDLC framework into a project folder.
#
# Usage: ./install.sh <app-folder> [--install-prereqs] [--java] [--playwright | --no-playwright] [--spec "what to build"] [npm-package ...]
#   ./install.sh ~/work/todo vite typescript
#   ./install.sh ~/work/todo vite typescript --spec "A todo app: add, finish and delete todos"
#   ./install.sh ~/work/todo --install-prereqs     (also installs git, Node and Claude Code if missing)
#   ./install.sh ~/work/hello-api --install-prereqs --java   (a Java project: also installs a JDK and Gradle; no npm, no Playwright)
#
#   1. checks git, Node 20+, Python 3; installs uv, Spec Kit and PyYAML if missing (user-level, no sudo).
#      With --install-prereqs it also installs missing git, Node and Claude Code (macOS and Linux only; each
#      command is printed before it runs; sudo may ask for your password; you still sign in to Claude Code yourself)
#   2. creates the folder, runs `git init` and `specify init` if not done yet; for a Java project (--java, or a build.gradle /
#      pom.xml in the folder) checks for a JDK and Gradle or Maven, and with --install-prereqs installs what is missing (Homebrew, apt or dnf, else a user-level
#      download from adoptium.net and gradle.org); a failure here only warns, the rest of the setup carries on
#   3. adds Spec Kit's bugfix workflow and bug extension
#   4. installs OUR extension, preset and overlays (a rerun removes and re-adds them, so it updates)
#   5. merges a permission setup into .claude/settings.json for headless workflow runs: edits inside the project, plus
#      an explicit command list (node, npm, git, java, gradle, mvn, python3, ...); your existing settings are kept
#   6. for Node or web-UI projects: adds Playwright, any npm packages you list, and the Chromium browser. A project in
#      another language (Java, Python, ...) is left alone: the script sets up Node tooling only if the folder already has
#      a package.json, you list npm packages, or you pass --playwright. Pass --no-playwright to skip Playwright.
#      Leftover package.json / package-lock.json / node_modules that an older version of this script created in a
#      non-Node project are removed (only when they match exactly what it generated).
#      (Node itself is still needed on the machine: the framework's checks are Node scripts.)
#   7. with --spec: runs /speckit-constitution, then `specify workflow run speckit` (needs the claude CLI and a
#      folder you have trusted in Claude Code; the script checks and tells you if not)
#   7. makes `specify` and `claude` available in new terminals (adds ~/.local/bin to your shell profile if needed), then,
#      in an interactive terminal, opens Claude Code once so you can sign in and trust the folder
#   8. with --spec: runs /speckit-constitution, then `specify workflow run speckit`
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
SPEC=""; PKGS=""; PREREQS=0; PW=auto; JAVA=0
while [ $# -gt 0 ]; do
  case "$1" in --spec) SPEC="${2:?--spec needs a description}"; shift 2 ;; --install-prereqs) PREREQS=1; shift ;; --no-update) shift ;; --playwright) PW=yes; shift ;; --java) JAVA=1; shift ;; --no-playwright) PW=no; shift ;; *) PKGS="$PKGS $1"; shift ;; esac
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
[ -d .specify ] || specify init --here --integration claude --force --non-interactive --script sh $AGENT_FLAG

JAVA_PROJECT=$JAVA
for f in build.gradle build.gradle.kts settings.gradle settings.gradle.kts pom.xml gradlew mvnw; do [ -e "$f" ] && JAVA_PROJECT=1; done
# The JDK and Gradle are the project's build tools, not the framework's, so a failure here warns and carries on:
# the rest of the setup does not need them. They are listed again at the end.
PENDING=""
fetch() { echo "  + curl -fL $1"; curl -fL --progress-bar "$1" -o "$2"; }
user_jdk() {   # a Temurin 21 JDK under ~/.local, no sudo, no Homebrew; from adoptium.net over HTTPS
  case "$(uname -m)" in arm64|aarch64) A=aarch64 ;; x86_64|amd64) A=x64 ;; *) return 1 ;; esac
  case "$OS" in Darwin) O=mac ;; Linux) O=linux ;; *) return 1 ;; esac
  command -v curl >/dev/null && command -v tar >/dev/null || return 1
  T="$(mktemp -d)"; D="$HOME/.local/share/jdk-21"
  fetch "https://api.adoptium.net/v3/binary/latest/21/ga/$O/$A/jdk/hotspot/normal/eclipse" "$T/jdk.tgz" || { rm -rf "$T"; return 1; }
  rm -rf "$D"; mkdir -p "$D" "$HOME/.local/bin"; tar -xzf "$T/jdk.tgz" -C "$D" --strip-components=1 || { rm -rf "$T"; return 1; }
  J="$D"; [ -d "$D/Contents/Home" ] && J="$D/Contents/Home"
  for b in java javac jar jshell; do [ -x "$J/bin/$b" ] && ln -sf "$J/bin/$b" "$HOME/.local/bin/$b"; done
  rm -rf "$T"; echo "  JDK installed under $D, linked into ~/.local/bin"
}
user_gradle() {  # the current Gradle under ~/.local, from services.gradle.org over HTTPS
  command -v curl >/dev/null && command -v unzip >/dev/null || return 1
  V="$(curl -fsSL https://services.gradle.org/versions/current | python3 -c 'import sys,json;print(json.load(sys.stdin)["version"])')" || return 1
  T="$(mktemp -d)"; fetch "https://services.gradle.org/distributions/gradle-$V-bin.zip" "$T/g.zip" || { rm -rf "$T"; return 1; }
  mkdir -p "$HOME/.local/share" "$HOME/.local/bin"; rm -rf "$HOME/.local/share/gradle-$V"
  unzip -q "$T/g.zip" -d "$HOME/.local/share" && ln -sf "$HOME/.local/share/gradle-$V/bin/gradle" "$HOME/.local/bin/gradle"
  rc=$?; rm -rf "$T"; [ $rc = 0 ] && echo "  Gradle $V installed under ~/.local/share, linked into ~/.local/bin"; return $rc
}
if [ "$JAVA_PROJECT" = 1 ]; then
  say "2b. Java toolchain"
  if java -version >/dev/null 2>&1; then
    echo "JDK found: $(java -version 2>&1 | head -1)"
  elif [ "$PREREQS" != 1 ]; then
    echo "No JDK found. The build needs Java 17 or newer: install one from https://adoptium.net, or rerun with --install-prereqs."
    PENDING="$PENDING\n  - a JDK (Java 17+): https://adoptium.net, or rerun with --install-prereqs"
  else
    case "$OS" in
      Darwin) if command -v brew >/dev/null; then run brew install --cask temurin || true; else echo "No Homebrew: installing a JDK for your user only."; user_jdk || true; fi ;;
      Linux) if command -v apt-get >/dev/null; then run sudo apt-get install -y openjdk-17-jdk || true
             elif command -v dnf >/dev/null; then run sudo dnf install -y java-17-openjdk-devel || true
             else user_jdk || true; fi ;;
    esac
    hash -r 2>/dev/null || true
    if java -version >/dev/null 2>&1; then echo "JDK ready: $(java -version 2>&1 | head -1)"
    else echo "Could not install a JDK automatically. Install one from https://adoptium.net, then rerun."; PENDING="$PENDING\n  - a JDK (Java 17+): the automatic install did not work; use https://adoptium.net"; fi
  fi
  if [ ! -e gradlew ] && [ ! -e mvnw ] && ! command -v gradle >/dev/null && ! command -v mvn >/dev/null; then
    if [ "$PREREQS" != 1 ]; then
      echo "No Gradle, Maven or wrapper found. The build needs one; rerun with --install-prereqs to install Gradle."
      PENDING="$PENDING\n  - Gradle or Maven (or a ./gradlew wrapper): rerun with --install-prereqs"
    else
      if [ "$OS" = Darwin ] && command -v brew >/dev/null; then run brew install gradle || true; else user_gradle || true; fi
      command -v gradle >/dev/null 2>&1 || { echo "Could not install Gradle automatically: https://gradle.org/install"; PENDING="$PENDING\n  - Gradle: https://gradle.org/install"; }
    fi
  fi
fi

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
# 'specify workflow run' calls claude with no prompts, so the project must pre-approve what the steps need:
# file edits inside the project (acceptEdits) and an explicit list of commands. Merged into any existing file.
# Claude Code never lets an unattended run write under .github/workflows/; the preset tells the agent to stage CI files.
mkdir -p .claude
python3 - <<'PY'
import json, os
p = ".claude/settings.json"
try: d = json.load(open(p))
except Exception: d = {}
perm = d.setdefault("permissions", {})
perm.setdefault("defaultMode", "acceptEdits")
want = ["Read", "Glob", "Grep",
  "Bash(node:*)", "Bash(npm:*)", "Bash(npx:*)", "Bash(mkdir:*)", "Bash(ls:*)", "Bash(cat:*)", "Bash(sed:*)",
  "Bash(git:*)", "Bash(bash:*)", "Bash(.specify/scripts/bash/*)", "Bash(lsof:*)", "Bash(kill:*)",
  "Bash(java:*)", "Bash(javac:*)", "Bash(gradle:*)", "Bash(./gradlew:*)", "Bash(mvn:*)", "Bash(./mvnw:*)",
  "Bash(python3:*)", "Bash(pytest:*)", "Bash(dotnet:*)", "Bash(go:*)"]
allow = perm.setdefault("allow", [])
added = [x for x in want if x not in allow]
allow.extend(added)
json.dump(d, open(p, "w"), indent=2); open(p, "a").write("\n")
print("Updated .claude/settings.json: defaultMode %s, %d command rules added (existing rules kept)" % (perm["defaultMode"], len(added)))
PY

say "6. Playwright and app packages"
# Older versions of this script ran `npm init -y` and installed Playwright in every project, Java ones too.
# Remove those files only when the folder is a non-Node project, you did not ask for Node tooling, and package.json is
# exactly what that script generated.
is_stray_node_files() { python3 - <<'PY'
import json, sys
try: d = json.load(open("package.json"))
except Exception: sys.exit(1)
ok = (set(d.get("devDependencies", {})) == {"@playwright/test"} and not d.get("dependencies")
      and d.get("main") == "index.js" and d.get("scripts", {}).get("test", "").startswith('echo "Error: no test specified"'))
sys.exit(0 if ok else 1)
PY
}
if [ "$PW" != yes ] && [ -z "$PKGS" ] && [ -f package.json ]; then
  NONNODE=0
  for f in build.gradle build.gradle.kts pom.xml pyproject.toml requirements.txt go.mod Cargo.toml Gemfile; do [ -e "$f" ] && NONNODE=1; done
  ls ./*.csproj >/dev/null 2>&1 && NONNODE=1
  if [ "$NONNODE" = 1 ] && is_stray_node_files; then
    echo "Removing leftover Node files an older install.sh created in this non-Node project: package.json, package-lock.json, node_modules"
    rm -rf node_modules package-lock.json package.json
  fi
fi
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

say "7. specify and claude in new terminals; Claude Code sign-in and folder trust"
# The script adds ~/.local/bin to its own PATH, so check what a new terminal or Claude Code will see.
NEWTERM=0
if ! ( PATH="$ORIG_PATH"; command -v specify >/dev/null 2>&1 ); then
  echo "'specify' is not on your normal PATH, so new terminals and Claude Code would say \"specify: command not found\"."
  UVBIN="$(command -v uv 2>/dev/null || true)"
  UVOUT=""; UVRC=1
  [ -z "$UVBIN" ] || { UVOUT="$(PATH="$ORIG_PATH" "$UVBIN" tool update-shell 2>&1)" && UVRC=0 || UVRC=1; echo "$UVOUT"; }
  if [ "$UVRC" = 0 ] || printf %s "$UVOUT" | grep -q "up-to-date"; then
    NEWTERM=1
  else
    case "$(basename "${SHELL:-sh}")" in zsh) RC="$HOME/.zshrc" ;; bash) if [ "$OS" = Darwin ]; then RC="$HOME/.bash_profile"; else RC="$HOME/.bashrc"; fi ;; *) RC="$HOME/.profile" ;; esac
    grep -qs 'HOME/.local/bin' "$RC" || { echo "  + adding ~/.local/bin to PATH in $RC"; printf '\nexport PATH="$HOME/.local/bin:$PATH"\n' >> "$RC"; }
    NEWTERM=1
  fi
fi
( PATH="$ORIG_PATH"; command -v claude >/dev/null 2>&1 ) || command -v claude >/dev/null 2>&1 || cat <<'M'
The 'claude' command is not installed, so 'specify workflow run' would fail at its first step ("integration 'claude' CLI not found").
The Claude Code VS Code extension does not provide it. Rerun this script with --install-prereqs, or install Claude Code from
https://docs.anthropic.com/en/docs/claude-code/setup, then rerun.
M

is_trusted() { APP="$APP" python3 -c "
import json,os
try: d=json.load(open(os.path.expanduser('~/.claude.json')))
except Exception: d={}
print('yes' if (d.get('projects') or {}).get(os.environ['APP'],{}).get('hasTrustDialogAccepted') else 'no')"; }
ensure_trust() {
  [ "$(is_trusted)" = yes ] && return 0
  command -v claude >/dev/null 2>&1 || return 1
  [ -t 0 ] || return 1
  printf 'Claude Code must sign in and trust this folder once. Open it now? [Y/n] '; read -r ans
  case "$ans" in n|N|no|NO) return 1 ;; esac
  echo "Claude Code will open. Sign in if it asks, accept the trust prompt, then type /exit to carry on."
  ( cd "$APP" && claude ) || true
  [ "$(is_trusted)" = yes ]
}
TRUST=no; ensure_trust && TRUST=yes
[ "$TRUST" = yes ] && echo "Folder trusted in Claude Code." || echo "Not done yet: in $APP run 'claude' once, sign in, accept the trust prompt and /exit. Project settings apply only after that."

if [ -n "$SPEC" ]; then
  say "8. Constitution and workflow"
  command -v claude >/dev/null || need "the claude CLI" "Install Claude Code, then rerun with the same --spec."
  if [ "$TRUST" != yes ]; then
    echo "Not running the workflow: the folder is not trusted in Claude Code yet, so its permission settings would be ignored and the run would stall."
    echo "Do the trust step above, then rerun this script with the same --spec."
    exit 0
  fi
  [ -f .specify/.constitution-done ] || {
    claude -p "/speckit-constitution Project: $SPEC. Keep principles short." </dev/null && touch .specify/.constitution-done
  }
  specify workflow run speckit -i integration=claude -i spec="$SPEC"
  echo "If the run paused at a gate: specify workflow resume <run-id> -i speckit_review_spec_verdict=approve   (or speckit_review_plan_verdict)"
  exit 0
fi

say "Done"
[ -z "$PENDING" ] || printf 'Still to do (not needed for the framework itself, but the build will not run without it):%b\n' "$PENDING"
[ "$NEWTERM" = 1 ] && echo "Your shell profile was updated: open a NEW terminal (and restart Claude Code) before running specify or claude."
cat <<M
Next, in $APP:
  1. Run /speckit-constitution once (or rerun this script with --spec "Describe the app or feature" to do steps 1 and 2).
  2. Build:   specify workflow run speckit -i spec="Describe the app or feature"
     Fix bug: specify workflow run bugfix -i report="..." -i slug=short-name
  Resume at a human gate: specify workflow resume <run-id>
Rerun this script any time to update the project.
M
