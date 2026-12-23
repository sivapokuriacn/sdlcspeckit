#!/bin/sh
# One script to bring the SDLC framework into a project folder.
#
# Usage: ./install.sh <app-folder> [--install-prereqs] [--stack java,node,react,python] [--mcp atlassian,sharepoint] [--deploy aws,azure|none] [--packaging jar|war|ear] [--artifactory yes|no] [--monitor yes|no] [--agent yes|no] [--spec "what to build"] [npm-package ...]
#   ./install.sh ~/work/todo --install-prereqs
#   ./install.sh ~/work/hello-api --install-prereqs --stack java
#   ./install.sh ~/work/todo --install-prereqs --spec "A todo app: add, finish and delete todos"
#
# In a terminal it always asks which technology stack the project uses (a menu, with a suggestion from the project's files
# preselected) unless you gave --stack or answered before (saved in .specify/sdlc-stack; --ask-stack asks again).
# Without a terminal it uses --stack, or sets up only the framework. Only the chosen stack's tools are checked or installed.
#
#   1. checks git, Node 20+, Python 3; installs uv, Spec Kit and PyYAML if missing (user-level, no sudo).
#      With --install-prereqs it also installs missing git, Node and Claude Code (macOS and Linux only; each
#      command is printed before it runs; sudo may ask for your password; you still sign in to Claude Code yourself)
#   2. creates the folder, runs `git init` and `specify init` (no prompts), then settles the stack (see above)
#      and checks that stack's tools, installing what is missing with --install-prereqs:
#        Java    JDK 17+ and Gradle or Maven (Homebrew, apt or dnf; else a user-level Temurin 21 and Gradle download)
#        Node    npm, Playwright and the Chromium browser, plus any npm packages you list
#        Python  python3 with venv and pip
#      A failure here only warns; the rest of the setup carries on, and leftovers are listed at the end.
#   3. adds Spec Kit's bugfix workflow and bug extension
#   4. installs OUR extension, preset and overlays (a rerun removes and re-adds them, so it updates)
#   5d. seeds .specify/memory/ (app-card, decisions, lessons, runbook, integrations): the app's long-term memory, loaded at the start of a
#      run and extended at the end after a person approves the proposals (gate sdlc-approve-memory); node .specify/extensions/sdlc/memory.mjs
#   5c. Java projects: asks where to deploy (AWS, Azure, or local only), writes deploy/Dockerfile for the war/ear/jar, and for a cloud
#      a GitHub Actions workflow (.github/workflows/deploy.yml: build, test, container image, deploy to dev, health check, then production)
#      and .specify/deploy-setup.md; --deploy aws,azure|none, --packaging jar|war|ear (default: detected), --artifactory yes|no
#      Test the deployment on your machine first: node .specify/extensions/sdlc/deploy-local.mjs
#   5b. asks which organization sources (Jira, Confluence, SharePoint) features should read, writes .mcp.json (no secrets: tokens
#      come from environment variables) and seeds .specify/guides.md; --mcp atlassian,sharepoint|none skips the question
#   5. merges a permission setup into .claude/settings.json for headless workflow runs: edits inside the project, plus
#      an explicit command list (node, npm, git, java, gradle, mvn, python3, ...); your existing settings are kept
#      Also seeds .specify/memory/constitution.md from speckit/org/ (only while it is still Spec Kit's empty template)
#      and copies the chosen stack's rules from speckit/org/rules/ to .specify/rules/ (refreshed on every run)
#   6. installs the Node tooling if the stack includes Node (--no-playwright skips Playwright). Leftover package.json /
#      package-lock.json / node_modules that an older version of this script created in a non-Node project are removed,
#      only when they match exactly what it generated.
#   7. makes `specify` and `claude` available in new terminals (adds ~/.local/bin to your shell profile if needed), then,
#      in an interactive terminal, opens Claude Code once so you can sign in and trust the folder
#   8. with --spec: runs /speckit-constitution, then `specify workflow run speckit` (needs a trusted folder)
# It first pulls the latest framework (skip with --no-update), so rerunning it is also how you update a project.
# Safe to rerun. Without --install-prereqs, missing tools are reported, not installed.
# Node is needed on every machine, even for Java projects: the framework's own checks are Node scripts.
set -e
HERE="$(cd "$(dirname "$0")" && pwd)"
# This script ships in two places: the framework clone (full install) and, as sdlc-setup.sh, inside each project it set up.
# The project copy has no framework next to it, so it only prepares THIS machine (tools, PATH, sign-in) and installs
# the project's own dependencies; the committed .specify/ and .claude/ already hold the framework.
PROJECT_MODE=0; [ -d "$HERE/speckit/extension" ] || PROJECT_MODE=1

# Pull the latest framework first, so one command both updates and installs. Skip with --no-update.
# If the pull fails (offline, no access, local edits) it carries on with the version on disk.
if [ -z "$INSTALL_SH_UPDATED" ] && [ "$PROJECT_MODE" = 0 ] && [ -d "$HERE/.git" ] && command -v git >/dev/null; then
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

if [ "$PROJECT_MODE" = 1 ]; then APP="$HERE"
else APP="${1:?usage: ./install.sh <app-folder> [--install-prereqs] [--stack java,node,react,python] [--spec \"what to build\"] [npm-package ...]}"; shift; fi
MONITOR=""; MONITOR_EXPLICIT=0; AGENT=""; AGENT_EXPLICIT=0; DEPLOY=""; DEPLOY_EXPLICIT=0; PACKAGING=""; ARTIFACTORY=""; ARTIFACTORY_EXPLICIT=0
SPEC=""; PKGS=""; PREREQS=0; MCP=""; MCP_EXPLICIT=0; PW=auto; STACKS=""; EXPLICIT=0; ASK=0
while [ $# -gt 0 ]; do
  case "$1" in --spec) SPEC="${2:?--spec needs a description}"; shift 2 ;; --install-prereqs) PREREQS=1; shift ;; --no-update) shift ;; --mcp) MCP_EXPLICIT=1; MCP="$(printf %s "${2:?--mcp needs a list: atlassian,sharepoint or none}" | tr ',' ' ')"; shift 2 ;; --ask-stack) ASK=1; shift ;; --deploy) DEPLOY_EXPLICIT=1; DEPLOY="$(printf %s "${2:?--deploy needs a list: aws,azure or none}" | tr ',' ' ')"; shift 2 ;; --packaging) PACKAGING="${2:?--packaging needs jar, war or ear}"; shift 2 ;; --artifactory) ARTIFACTORY="${2:?--artifactory needs yes or no}"; ARTIFACTORY_EXPLICIT=1; shift 2 ;; --monitor) MONITOR="${2:?--monitor needs yes or no}"; MONITOR_EXPLICIT=1; shift 2 ;; --agent) AGENT="${2:?--agent needs yes or no}"; AGENT_EXPLICIT=1; shift 2 ;; --playwright) PW=yes; EXPLICIT=1; STACKS="$STACKS node"; shift ;; --java) EXPLICIT=1; STACKS="$STACKS java"; shift ;; --stack) EXPLICIT=1; STACKS="$STACKS $(printf %s "${2:?--stack needs a list, for example java,node}" | tr ',' ' ')"; shift 2 ;; --no-playwright) PW=no; shift ;; *) PKGS="$PKGS $1"; shift ;; esac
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
[ "$PROJECT_MODE" = 0 ] || [ -d .specify ] || need "a project set up with the SDLC framework" "No .specify/ folder here. Run the framework's install.sh on this project first (by whoever owns the framework)."
[ -d .specify ] || specify init --here --integration claude --force --non-interactive --script sh $AGENT_FLAG


# ---- which technology stack? ----
has() { case " $STACKS " in *" $1 "*) return 0 ;; esac; return 1; }
add_stack() { has "$1" || STACKS="$STACKS $1"; }
[ -z "$PKGS" ] || add_stack node          # listing npm packages means a Node project

# Older versions of this script ran `npm init -y` and installed Playwright in every project, Java ones too. Remove those
# files only when the folder has another stack's build file, you did not ask for Node, and package.json is exactly what
# that script generated.
is_stray_node_files() { python3 - <<'PY'
import json, sys
try: d = json.load(open("package.json"))
except Exception: sys.exit(1)
ok = (set(d.get("devDependencies", {})) == {"@playwright/test"} and not d.get("dependencies")
      and d.get("main") == "index.js" and d.get("scripts", {}).get("test", "").startswith('echo "Error: no test specified"'))
sys.exit(0 if ok else 1)
PY
}
if [ -f package.json ] && ! has node && [ "$PW" != yes ]; then
  NONNODE=0
  for f in build.gradle build.gradle.kts pom.xml pyproject.toml requirements.txt go.mod Cargo.toml Gemfile; do [ -e "$f" ] && NONNODE=1; done
    if [ "$NONNODE" = 1 ] && is_stray_node_files; then
    echo "Removing leftover Node files an older install.sh created in this non-Node project: package.json, package-lock.json, node_modules"
    rm -rf node_modules package-lock.json package.json
  fi
fi

STACK_SRC=""; SAVE=0
if [ "$EXPLICIT" = 1 ]; then STACK_SRC="your options"; SAVE=1
elif [ -f .specify/sdlc-stack ] && [ "$ASK" != 1 ]; then STACKS="$(cat .specify/sdlc-stack)"; STACK_SRC="your earlier answer (.specify/sdlc-stack; --ask-stack to change it)"
else
  # Not chosen yet (or you asked to choose again): look at the project's files for a suggestion, then ask.
  [ -z "$PKGS" ] || add_stack node
  for f in build.gradle build.gradle.kts settings.gradle settings.gradle.kts pom.xml gradlew mvnw; do [ -e "$f" ] && add_stack java; done
  [ -f package.json ] && add_stack node
  [ -f package.json ] && grep -q '"react"' package.json && add_stack react
  for f in pyproject.toml requirements.txt setup.py Pipfile; do [ -e "$f" ] && add_stack python; done
  [ -z "$(echo $STACKS)" ] || STACK_SRC="the project's files"
  if [ -t 0 ]; then
    n() { has "$1" && printf '*' || printf ' '; }
    echo "Which technology stack will this project use? Its tools are checked, and installed if missing and --install-prereqs is set."
    echo "  1) [$(n java)] Java (Spring Boot, Gradle or Maven)"
    echo "  2) [$(n node)] Node / TypeScript web app (npm, Playwright browser tests)"
    echo "  3) [$(n python)] Python"
    echo "  4) [$(n react)] React web app (also needs Node)"
    echo "  5) Other or not sure (framework only; tools for your stack are up to you)"
    if [ -n "$(echo $STACKS)" ]; then
      echo "  [*] = suggested from the project's files. Press Enter to accept it, or type numbers to choose (5 for none)."
    else
      echo "  Type numbers separated by spaces (for example \"1 2\"), or 5 for none."
    fi
    printf 'Your choice: '; read -r ans
    if [ -n "$ans" ]; then
      STACKS=""
      for k in $ans; do case "$k" in 1) add_stack java ;; 2) add_stack node ;; 3) add_stack python ;; 4) add_stack react ;; esac; done
    fi
    STACK_SRC="your answer"; SAVE=1
  fi
fi
has react && add_stack node           # a React app is a Node app
for x in $STACKS; do case "$x" in java|node|react|python) ;; *) echo "Ignoring unsupported stack \"$x\" (supported: java, node, react, python)."; STACKS="$(echo " $STACKS " | sed "s/ $x / /g")" ;; esac; done
STACKS="$(echo $STACKS)"
if [ -n "$STACKS" ]; then
  echo "Stack: $STACKS (from $STACK_SRC)"
  [ "$SAVE" = 1 ] && echo "$STACKS" > .specify/sdlc-stack
else
  echo "No stack chosen: only the framework is set up. To add a stack's tools later, rerun with --stack java,node,react,python (or --ask-stack in a terminal)."
  [ "$SAVE" = 1 ] && : > .specify/sdlc-stack
fi

# A package.json shaped like `npm init -y` output, with dev dependencies an older install.sh added (for example vite and
# typescript), in a project whose stack is not Node: ask before removing it, since it could be yours.
is_generated_package() { python3 - <<'PY'
import json, sys
try: d = json.load(open("package.json"))
except Exception: sys.exit(1)
ok = (not d.get("dependencies") and d.get("main") == "index.js" and d.get("scripts", {}).get("test", "").startswith('echo "Error: no test specified"'))
sys.exit(0 if ok else 1)
PY
}
if [ -f package.json ] && ! has node && [ -n "$STACKS" ] && is_generated_package; then
  echo "This project's stack is not Node, but it has a package.json that looks generated by an older install.sh (npm init -y plus: $(python3 -c 'import json;print(", ".join(json.load(open("package.json")).get("devDependencies",{})))')."
  if [ -t 0 ]; then
    printf 'Remove package.json, package-lock.json and node_modules? [y/N] '; read -r ans
    case "$ans" in y|Y|yes|YES) rm -rf node_modules package-lock.json package.json; echo "Removed." ;; *) echo "Kept." ;; esac
  else echo "Kept (run in a terminal to be asked, or delete them yourself)."; fi
fi
JAVA_PROJECT=0; has java && JAVA_PROJECT=1
# The JDK and Gradle are the project's build tools, not the framework's, so a failure here warns and carries on:
# the rest of the setup does not need them. They are listed again at the end.
PENDING=""
fetch() { echo "  + curl -fL $1"; curl -fL --progress-bar "$1" -o "$2"; }
sha256_of() { if command -v shasum >/dev/null 2>&1; then shasum -a 256 "$1" | cut -d' ' -f1; else sha256sum "$1" | cut -d' ' -f1; fi; }
# $1 = file, $2 = the publisher's SHA-256. A missing or different value means the download is not used.
verify_sha256() {
  [ -n "$2" ] || { echo "  No published checksum for $(basename "$1"); not using the download."; return 1; }
  [ "$(sha256_of "$1")" = "$2" ] || { echo "  Checksum mismatch for $(basename "$1"); not using the download."; return 1; }
  echo "  Checksum verified (SHA-256)"
}
user_jdk() {   # a Temurin 21 JDK under ~/.local, no sudo, no Homebrew; from adoptium.net over HTTPS, checksum verified
  case "$(uname -m)" in arm64|aarch64) A=aarch64 ;; x86_64|amd64) A=x64 ;; *) return 1 ;; esac
  case "$OS" in Darwin) O=mac ;; Linux) O=linux ;; *) return 1 ;; esac
  command -v curl >/dev/null && command -v tar >/dev/null || return 1
  T="$(mktemp -d)"; D="$HOME/.local/share/jdk-21"
  # the release's own download link and SHA-256, from Adoptium's API (the .tar.gz for this OS and CPU)
  META="$(curl -fsSL "https://api.adoptium.net/v3/assets/latest/21/hotspot?architecture=$A&image_type=jdk&os=$O&vendor=eclipse" | python3 -c 'import sys,json; p=json.load(sys.stdin)[0]["binary"]["package"]; print(p["link"]); print(p["checksum"])' 2>/dev/null)" || META=""
  JLINK="$(printf %s "$META" | sed -n 1p)"; JSUM="$(printf %s "$META" | sed -n 2p)"
  [ -n "$JLINK" ] || { echo "  Could not get the JDK download details from adoptium.net."; rm -rf "$T"; return 1; }
  fetch "$JLINK" "$T/jdk.tgz" || { rm -rf "$T"; return 1; }
  verify_sha256 "$T/jdk.tgz" "$JSUM" || { rm -rf "$T"; return 1; }
  rm -rf "$D"; mkdir -p "$D" "$HOME/.local/bin"; tar -xzf "$T/jdk.tgz" -C "$D" --strip-components=1 || { rm -rf "$T"; return 1; }
  J="$D"; [ -d "$D/Contents/Home" ] && J="$D/Contents/Home"
  for b in java javac jar jshell; do [ -x "$J/bin/$b" ] && ln -sf "$J/bin/$b" "$HOME/.local/bin/$b"; done
  rm -rf "$T"; echo "  JDK installed under $D, linked into ~/.local/bin"
}
user_gradle() {  # the current Gradle under ~/.local, from services.gradle.org over HTTPS
  command -v curl >/dev/null && command -v unzip >/dev/null || return 1
  V="$(curl -fsSL https://services.gradle.org/versions/current | python3 -c 'import sys,json;print(json.load(sys.stdin)["version"])')" || return 1
  T="$(mktemp -d)"; fetch "https://services.gradle.org/distributions/gradle-$V-bin.zip" "$T/g.zip" || { rm -rf "$T"; return 1; }
  GSUM="$(curl -fsSL "https://services.gradle.org/distributions/gradle-$V-bin.zip.sha256" | tr -d ' \n\r')" || GSUM=""
  verify_sha256 "$T/g.zip" "$GSUM" || { rm -rf "$T"; return 1; }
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

if has python; then
  say "2c. Python toolchain"
  if python3 -m venv --help >/dev/null 2>&1 && python3 -m pip --version >/dev/null 2>&1; then
    echo "Python ready: $(python3 --version 2>&1), with venv and pip"
    python3 -c 'import sys; sys.exit(0 if sys.version_info >= (3, 10) else 1)' 2>/dev/null || echo "Note: this Python is older than 3.10; some libraries need newer. 'uv python install 3.12' gives you one without sudo."
  elif [ "$PREREQS" = 1 ] && [ "$OS" = Linux ] && command -v apt-get >/dev/null; then
    run sudo apt-get install -y python3-venv python3-pip || true
  elif [ "$PREREQS" = 1 ] && [ "$OS" = Linux ] && command -v dnf >/dev/null; then
    run sudo dnf install -y python3-pip || true
  elif [ "$PREREQS" = 1 ] && [ "$OS" = Darwin ] && command -v brew >/dev/null; then
    run brew install python || true
  fi
  python3 -m venv --help >/dev/null 2>&1 && python3 -m pip --version >/dev/null 2>&1 || { echo "python3 still lacks venv or pip."; PENDING="$PENDING\n  - Python with venv and pip: https://www.python.org/downloads/"; }
fi

say "Claude Code's environment on this machine"
# A Claude Code process started from VS Code or a desktop launcher keeps the PATH it was launched with, which usually has no
# ~/.local/bin: `java` then resolves to macOS's stub ("Unable to locate a Java Runtime"), and `specify`/`claude` are not found,
# even though everything is installed. So pin this machine's JAVA_HOME and PATH for Claude Code in .claude/settings.local.json
# (per machine, not committed). Claude Code does not expand $PATH in that file, so the full PATH is written out.
JH=""
if has java && java -version >/dev/null 2>&1; then JH="$(java -XshowSettings:properties -version 2>&1 | sed -n 's/^ *java.home = //p' | head -1)"; fi
mkdir -p .claude
JH="$JH" python3 - <<'PY'
import json, os
p = ".claude/settings.local.json"
try: d = json.load(open(p))
except Exception: d = {}
env = d.setdefault("env", {})
if os.environ.get("JH"): env["JAVA_HOME"] = os.environ["JH"]
seen = []
for x in os.environ["PATH"].split(":"):
    if x and x not in seen: seen.append(x)
env["PATH"] = ":".join(seen)
json.dump(d, open(p, "w"), indent=2); open(p, "a").write("\n")
print("Wrote .claude/settings.local.json: JAVA_HOME=%s and this machine's PATH for Claude Code (not committed; rerun this script after you change your tools)" % (os.environ.get("JH") or "(no Java)"))
PY
grep -qs 'settings.local.json' .gitignore 2>/dev/null || printf '\n.claude/settings.local.json\n' >> .gitignore

# ./sdlc.sh runs `specify` with the installed tools on PATH, whatever PATH this terminal has (a script cannot change the PATH of
# the terminal that started it, and an old terminal or a VS Code window keeps its old one). The same file for everyone: commit it.
cat > sdlc.sh <<'W'
#!/bin/sh
# Runs Spec Kit's `specify` with the tools the framework installed (specify, claude, java) on PATH, in any terminal.
#   ./sdlc.sh workflow run speckit -i spec="Describe the feature"      ./sdlc.sh workflow resume <run-id>
HERE="$(cd "$(dirname "$0")" && pwd)"
PATH="$HOME/.local/bin:$(python3 -m site --user-base 2>/dev/null)/bin:$PATH"; export PATH
if [ -z "$JAVA_HOME" ] && [ -f "$HERE/.claude/settings.local.json" ]; then
  JAVA_HOME="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1])).get("env", {}).get("JAVA_HOME", ""))' "$HERE/.claude/settings.local.json" 2>/dev/null)"
  if [ -n "$JAVA_HOME" ]; then export JAVA_HOME; else unset JAVA_HOME; fi
fi
[ -z "$JAVA_HOME" ] || PATH="$JAVA_HOME/bin:$PATH"
command -v specify >/dev/null 2>&1 || { echo "specify not found. Run ./sdlc-setup.sh first (add --install-prereqs to install what is missing)." >&2; exit 127; }
command -v claude >/dev/null 2>&1 || echo "Note: the claude CLI is not on PATH, so workflow steps will fail. Run ./sdlc-setup.sh --install-prereqs." >&2
cd "$HERE" && exec specify "$@"
W
chmod +x sdlc.sh

if [ "$PROJECT_MODE" = 1 ]; then
  say "3-5. Framework files"; echo "Already in this repo (.specify/, .claude/); not touched. The framework owner updates them."
else
say "3. Spec Kit's own bugfix workflow and bug extension"
[ -d .specify/workflows/bugfix ] || specify workflow add bugfix
[ -d .specify/extensions/bug ] || specify extension add bug

say "4. SDLC extension, preset and overlays (refreshed on every run)"
[ -d .specify/extensions/sdlc ] && specify extension remove sdlc --force
specify extension add --dev "$HERE/speckit/extension"
[ -d .specify/presets/sdlc ] && specify preset remove sdlc
specify preset add --dev "$HERE/speckit/preset"
[ -f .specify/workflows/overlays/speckit/sdlc-speckit.yml ] && specify workflow overlay remove speckit sdlc-speckit
# The deploy gate takes its verdict from a workflow input, which Spec Kit needs declared in the base workflow (an overlay cannot).
OVL="$HERE/speckit/overlays/speckit.yml"
if ! node "$HERE/speckit/org/declare-verdict-input.mjs" .; then
  echo "The deploy and memory gates will need a terminal (their verdict inputs could not be declared); installing the overlay without them."
  OVL="$(mktemp -d)/speckit.yml"; grep -v 'verdict_input: sdlc_approve_' "$HERE/speckit/overlays/speckit.yml" > "$OVL"
fi
specify workflow overlay add "$OVL"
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
  "Bash(git:*)", "Bash(bash:*)", "Bash(.specify/scripts/bash/*)", "Bash(lsof:*)", "Bash(kill:*)", "Bash(nc:*)", "Bash(nohup:*)",
  "Bash(java:*)", "Bash(javac:*)", "Bash(gradle:*)", "Bash(./gradlew:*)", "Bash(mvn:*)", "Bash(./mvnw:*)",
  "Bash(python3:*)", "Bash(pytest:*)"]
allow = perm.setdefault("allow", [])
added = [x for x in want if x not in allow]
allow.extend(added)
json.dump(d, open(p, "w"), indent=2); open(p, "a").write("\n")
print("Updated .claude/settings.json: defaultMode %s, %d command rules added (existing rules kept)" % (perm["defaultMode"], len(added)))
PY

# ---- organization sources (Jira, Confluence, SharePoint) pulled into each feature as context ----
MCP_SRC=""
if [ "$MCP_EXPLICIT" = 1 ]; then MCP_SRC="your options"
elif [ -f .specify/sdlc-mcp ] && [ "$ASK" != 1 ]; then MCP="$(cat .specify/sdlc-mcp)"; MCP_SRC="your earlier answer (.specify/sdlc-mcp; --ask-stack to change it)"
elif [ -t 0 ]; then
  [ -f .mcp.json ] && grep -q '"atlassian"' .mcp.json && MCP="$MCP atlassian"
  [ -f .mcp.json ] && grep -q '"sharepoint"' .mcp.json && MCP="$MCP sharepoint"
  m() { case " $MCP " in *" $1 "*) printf '*' ;; *) printf ' ' ;; esac; }
  echo "Which organization sources should features read (through MCP servers)?"
  echo "  1) [$(m atlassian)] Jira and Confluence (Atlassian)"
  echo "  2) [$(m sharepoint)] SharePoint"
  echo "  3) None (local guides still work)"
  printf 'Your choice (numbers, Enter keeps the marked ones): '; read -r ans
  if [ -n "$ans" ]; then MCP=""; for k in $ans; do case "$k" in 1) MCP="$MCP atlassian" ;; 2) MCP="$MCP sharepoint" ;; esac; done; fi
  MCP_SRC="your answer"; echo "$(echo $MCP)" > .specify/sdlc-mcp
fi
MCP="$(echo $MCP | sed 's/none//')"; MCP="$(echo $MCP)"
[ "$MCP_EXPLICIT" = 1 ] && echo "$MCP" > .specify/sdlc-mcp
echo "Organization sources: ${MCP:-none}${MCP_SRC:+ (from $MCP_SRC)}"
MCP="$MCP" HERE="$HERE" python3 - <<'PY'
import json, os
chosen = os.environ["MCP"].split()
managed = ["atlassian", "sharepoint"]
here = os.environ["HERE"]
def load(p):
    try: return json.load(open(p))
    except Exception: return {}
# .mcp.json: our servers are managed (rewritten each run); any other server in the file is left alone. No tokens here:
# each server reads its credential from an environment variable.
m = load(".mcp.json"); servers = m.setdefault("mcpServers", {})
for n in managed:
    if n in chosen: servers[n] = json.load(open(os.path.join(here, "speckit", "org", "mcp", n + ".json")))
    else: servers.pop(n, None)
if servers:
    json.dump(m, open(".mcp.json", "w"), indent=2); open(".mcp.json", "a").write("\n")
elif os.path.exists(".mcp.json") and not [k for k in m if k != "mcpServers"]:
    os.remove(".mcp.json")
# .claude/settings.json: approve exactly our servers (a project server is otherwise pending approval) and allow their tools
sp = ".claude/settings.json"; d = load(sp)
perm = d.setdefault("permissions", {}); allow = perm.setdefault("allow", [])
enabled = d.setdefault("enabledMcpjsonServers", [])
for n in managed:
    rule = "mcp__" + n
    if n in chosen:
        if rule not in allow: allow.append(rule)
        if n not in enabled: enabled.append(n)
    else:
        if rule in allow: allow.remove(rule)
        if n in enabled: enabled.remove(n)
if not enabled: d.pop("enabledMcpjsonServers")
json.dump(d, open(sp, "w"), indent=2); open(sp, "a").write("\n")
PY
# Guides: org guides are committed (seeded once, then yours); a developer's own guide paths stay on their machine.
[ -f .specify/guides.md ] || { cp "$HERE/speckit/org/guides.md" .specify/guides.md; echo "Seeded .specify/guides.md: list your organization's Confluence, SharePoint and Jira sources there."; }
[ -f .specify/local-guides.txt ] || cat > .specify/local-guides.txt <<'G'
# Your own guides, one file or folder path per line (not committed; paths differ per machine). Lines starting with # are comments.
# Example: /Users/you/Documents/team-conventions.md
# A path outside this project may also need to be allowed in .claude/settings.local.json (permissions.additionalDirectories).
G
grep -qs '.specify/smoke/' .gitignore 2>/dev/null || printf '\n# sdlc: smoke-test app log\n.specify/smoke/\n' >> .gitignore
grep -qs 'local-guides.txt' .gitignore 2>/dev/null || printf '\n# sdlc: developer-specific guide paths\n.specify/local-guides.txt\n' >> .gitignore

# Organization rules: the constitution (only while it is still Spec Kit's empty template, so yours is never overwritten)
# and one rules file per chosen stack. Both come from this framework's speckit/org (constitution.md, rules/); edit them there.
if [ -f "$HERE/speckit/org/constitution.md" ] && { [ ! -f .specify/memory/constitution.md ] || grep -q '\[PROJECT_NAME\]' .specify/memory/constitution.md; }; then
  mkdir -p .specify/memory && cp "$HERE/speckit/org/constitution.md" .specify/memory/constitution.md && touch .specify/.constitution-done
  echo "Seeded .specify/memory/constitution.md from the organization constitution."
fi
mkdir -p .specify/rules
for f in "$HERE"/speckit/org/rules/*.md; do
  r="$(basename "$f" .md)"
  if has "$r"; then cp "$f" ".specify/rules/$r.md"; echo "Rules for $r: .specify/rules/$r.md"
  else rm -f ".specify/rules/$r.md"; fi
done
rmdir .specify/rules 2>/dev/null || true
# Long-term memory (committed): app-card, decisions, lessons, runbook, integrations. Created once; files you edited are never touched.
node .specify/extensions/sdlc/memory.mjs init --app "$(basename "$APP")" || echo "Warning: .specify/memory/ could not be seeded."

# ---- monitor: scheduled checks that open labelled GitHub issues (any language) ----
if [ "$MONITOR_EXPLICIT" != 1 ]; then
  if [ -f .specify/sdlc-monitor ] && [ "$ASK" != 1 ]; then MONITOR=yes
  elif [ -t 0 ]; then
    printf 'Add the monitor (scheduled health and CI checks that open GitHub issues when something trips)? [Y/n] '; read -r ans
    case "$ans" in n|N|no|NO) MONITOR=no ;; *) MONITOR=yes ;; esac
  fi
fi
case "$MONITOR" in
  yes) node "$HERE/speckit/org/monitor/generate.mjs" . || echo "Warning: the monitor files could not be written." ;;
  no) echo "Monitor: not added (rerun with --monitor yes to add it)." ;;
  *) echo "Monitor: not set up (no terminal to ask). Rerun with --monitor yes." ;;
esac

# ---- application agent: triages incidents, reproduces with a failing test, opens a pull request (never merges or deploys) ----
if [ "$AGENT_EXPLICIT" != 1 ]; then
  if [ -f .specify/sdlc-agent ] && [ "$ASK" != 1 ]; then AGENT=yes
  elif [ -t 0 ]; then
    printf 'Add the application agent (wakes on monitor issues and failed CI, proposes fixes as pull requests, never merges)? [y/N] '; read -r ans
    case "$ans" in y|Y|yes|YES) AGENT=yes ;; *) AGENT=no ;; esac
  fi
fi
case "$AGENT" in
  yes) node "$HERE/speckit/org/agent/generate.mjs" . || echo "Warning: the agent files could not be written." ;;
  no) echo "Agent: not added (rerun with --agent yes to add it)." ;;
  *) echo "Agent: not set up (no terminal to ask). Rerun with --agent yes." ;;
esac

# ---- deploy: local container run, and (if chosen) a GitHub Actions pipeline to AWS and Azure ----
if has java; then
  DSTATE=.specify/sdlc-deploy
  dget() { if [ -f "$DSTATE" ]; then sed -n "s/^$1=//p" "$DSTATE" | head -n 1; fi; }
  DEPLOY_SRC=""
  if [ "$DEPLOY_EXPLICIT" = 1 ]; then DEPLOY_SRC="your options"
  elif [ -f "$DSTATE" ] && [ "$ASK" != 1 ]; then DEPLOY="$(dget clouds)"; DEPLOY_SRC="your earlier answer (.specify/sdlc-deploy; --ask-stack to change it)"
  elif [ -t 0 ]; then
    d() { case " $DEPLOY " in *" $1 "*) printf '*' ;; *) printf ' ' ;; esac; }
    [ -f "$DSTATE" ] && DEPLOY="$(dget clouds)"
    echo "Where should this app be deployed from GitHub Actions? (Local deployment on your machine is always available.)"
    echo "  1) [$(d aws)] AWS (container image to ECR, run on ECS Fargate)"
    echo "  2) [$(d azure)] Azure (container image to ACR, run on Azure Container Apps)"
    echo "  3) Local only, no cloud pipeline"
    printf 'Your choice (numbers, Enter keeps the marked ones): '; read -r ans
    if [ -n "$ans" ]; then DEPLOY=""; for k in $ans; do case "$k" in 1) DEPLOY="$DEPLOY aws" ;; 2) DEPLOY="$DEPLOY azure" ;; esac; done; fi
    DEPLOY_SRC="your answer"
    if [ "$ARTIFACTORY_EXPLICIT" != 1 ] && [ -n "$(echo $DEPLOY)" ]; then
      printf 'Publish the built war/ear/jar to Artifactory in the pipeline? [y/N] '; read -r ans
      case "$ans" in y|Y|yes|YES) ARTIFACTORY=yes ;; *) ARTIFACTORY=no ;; esac
    fi
  fi
  DEPLOY="$(echo $DEPLOY | sed 's/none//')"; DEPLOY="$(echo $DEPLOY)"
  [ "$ARTIFACTORY_EXPLICIT" = 1 ] || [ -n "$ARTIFACTORY" ] || ARTIFACTORY="$(dget artifactory)"
  [ -n "$PACKAGING" ] || PACKAGING="$(dget packaging)"
  if [ -n "$DEPLOY_SRC" ] || [ -f "$DSTATE" ] || [ -n "$DEPLOY" ]; then
    node "$HERE/speckit/org/deploy/generate.mjs" . --clouds "$(echo $DEPLOY | tr ' ' ',')" --packaging "${PACKAGING:-auto}" --artifactory "${ARTIFACTORY:-no}" \
      || echo "Warning: the deploy files could not be written."
    rm -rf .specify/deploy-gen && mkdir -p .specify/deploy-gen && cp -R "$HERE/speckit/org/deploy/." .specify/deploy-gen/   # lets the workflow step (and you) regenerate the pipeline from inside the project
    [ -s .specify/deploy-setup.md ] && echo "Deploy: one-time cloud and GitHub setup is in .specify/deploy-setup.md. Local test: node .specify/extensions/sdlc/deploy-local.mjs"
  else
    echo "Deploy: not set up (no terminal to ask). Rerun with --deploy aws,azure (or none for local only)."
  fi
else
  [ "$DEPLOY_EXPLICIT" = 1 ] && echo "Deploy pipeline: only Java projects are supported so far; skipped."
fi
# Commit .specify/ and .claude/ so a clone has the framework; keep per-machine run state and personal settings out.
touch .gitignore
grep -qs 'sdlc: machine-local' .gitignore && ! grep -qs 'sdlc-dev-copies' .gitignore && printf '\n# sdlc-dev-copies: generated copies of the skills already in .claude/skills\n.specify/presets/sdlc/.composed/\n.specify/extensions/sdlc/.specify-dev/\n' >> .gitignore
grep -qs 'sdlc: machine-local' .gitignore || cat >> .gitignore <<'G'

# sdlc: machine-local state (commit the rest of .specify/ and .claude/)
.specify/workflows/runs/
.specify/workflows/.cache/
.specify/.workflow-install.lock
.specify/presets/sdlc/.composed/
.specify/extensions/sdlc/.specify-dev/
.claude/settings.local.json
# sdlc-dev-copies (generated copies of the skills already in .claude/skills)
G
# Collapse the framework files in GitHub pull request diffs; they change only when the framework is updated.
touch .gitattributes
grep -qs 'sdlc: framework files' .gitattributes || cat >> .gitattributes <<'G'

# sdlc: framework files (generated; collapsed in pull request diffs)
.specify/** linguist-generated=true
.claude/skills/** linguist-generated=true
G
cp "$HERE/install.sh" "$APP/sdlc-setup.sh" && chmod +x "$APP/sdlc-setup.sh"
echo "Copied this script to sdlc-setup.sh: commit it, so teammates who clone the project can run it (no framework clone needed)."
fi

say "6. Node tooling"
if [ "$PROJECT_MODE" = 1 ]; then
  if has node && [ -f package.json ]; then
    if [ -f package-lock.json ]; then npm ci; else npm install; fi
    grep -q '@playwright/test' package.json && [ "$PW" != no ] && npx playwright install chromium
  else echo "Skipped: no Node project here."; fi
else
if [ "$PW" = auto ]; then
  if has node; then PW=yes; else PW=no; fi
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
  if has node; then echo "Skipped: Playwright was turned off with --no-playwright."; else echo "Skipped: Node is not part of this project's stack."; fi
  echo "Tests can be in any language; put them under tests/, test/, e2e/, __tests__/ or src/test/ and start each test name with its AC ID."
  echo "For browser tests of a web UI, rerun and choose Node (or pass --stack node)."
fi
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
  echo "If the run paused at a gate: ./sdlc.sh workflow resume <run-id> -i speckit_review_spec_verdict=approve   (or speckit_review_plan_verdict, or sdlc_approve_deploy_verdict for the deploy-notes gate, sdlc_approve_memory_verdict for the memory gate)"
  exit 0
fi

say "Done"
if [ -f .mcp.json ]; then
  echo "Organization sources need credentials in your environment (never in files):"
  grep -q '"atlassian"' .mcp.json && cat <<'N'
  Jira/Confluence:  export ATLASSIAN_AUTH_BASIC="$(printf '%s' 'you@company.com:API_TOKEN' | base64)"
                    (an Atlassian admin must allow API-token access to the Rovo MCP server; ATLASSIAN_MCP_URL overrides the endpoint)
N
  grep -q '"sharepoint"' .mcp.json && echo '  SharePoint:       export SHAREPOINT_MCP_URL=<your approved SharePoint MCP server URL> SHAREPOINT_MCP_TOKEN=<token>'
  echo "  Run 'claude' once in this folder to approve the servers if it asks. A source that cannot be reached is listed as Unavailable; the workflow carries on."
fi
[ -z "$PENDING" ] || printf 'Still to do (not needed for the framework itself, but the build will not run without it):%b\n' "$PENDING"
if [ "$NEWTERM" = 1 ]; then
  echo "This terminal started without specify and claude on its PATH, so typing 'specify' here fails. Any of these works:"
  echo "  - use ./sdlc.sh instead of specify (any terminal): ./sdlc.sh workflow resume <run-id>"
  echo "  - in this terminal run: export PATH=\"\$HOME/.local/bin:\$PATH\""
  echo "  - or open a NEW terminal (a profile edit only reaches terminals opened after it), and restart Claude Code once."
fi
cat <<M
Next, in $APP:
  1. Run /speckit-constitution once (or rerun this script with --spec "Describe the app or feature" to do steps 1 and 2).
  2. Build:   ./sdlc.sh workflow run speckit -i spec="Describe the app or feature"
     Fix bug: ./sdlc.sh workflow run bugfix -i report="..." -i slug=short-name
  Resume at a human gate: ./sdlc.sh workflow resume <run-id>
  (./sdlc.sh is 'specify' with the installed tools on PATH, so it works in any terminal. Commit it with the project.)
$( [ "$PROJECT_MODE" = 1 ] && echo "Rerun this script on a new machine or after pulling; framework updates come from the framework owner." || echo "Rerun this script any time to update the project. Commit sdlc-setup.sh and sdlc.sh with the project." )
M
