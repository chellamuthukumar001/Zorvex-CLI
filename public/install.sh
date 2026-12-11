#!/usr/bin/env sh
set -eu

BOLD=""
CYAN=""
GREEN=""
YELLOW=""
RED=""
RESET=""

if [ -t 1 ]; then
  BOLD="\033[1m"
  CYAN="\033[36m"
  GREEN="\033[32m"
  YELLOW="\033[33m"
  RED="\033[31m"
  RESET="\033[0m"
fi

OS="$(uname -s)"
ARCH="$(uname -m)"

printf "%bZorvex Installer%b (%s / %s)\n\n" "$BOLD$CYAN" "$RESET" "$OS" "$ARCH"

case "$OS" in
  Linux|Darwin) ;;
  *)
    printf "%bUnsupported POSIX OS: %s. Use install.ps1 on Windows.%b\n" "$RED" "$OS" "$RESET"
    exit 1
    ;;
esac

if ! command -v node >/dev/null 2>&1; then
  printf "%bError: Node.js 18+ is required but was not found.%b\n" "$RED" "$RESET"
  if [ "$OS" = "Darwin" ]; then
    printf "Install via Homebrew: brew install node\n"
  else
    printf "Install Node.js 18+ via https://nodejs.org/ or nvm: https://github.com/nvm-sh/nvm\n"
  fi
  exit 1
fi

NODE_MAJOR="$(node -p "parseInt(process.versions.node.split('.')[0], 10)")"
if [ "$NODE_MAJOR" -lt 18 ]; then
  printf "%bError: Node.js 18+ is required (found %s).%b\n" "$RED" "$(node -v)" "$RESET"
  exit 1
fi

if ! command -v npm >/dev/null 2>&1; then
  printf "%bError: npm was not found in PATH.%b\n" "$RED" "$RESET"
  exit 1
fi

printf "Installing %bzorvex%b globally via npm...\n" "$BOLD" "$RESET"

NPM_PREFIX="$(npm config get prefix 2>/dev/null || true)"
if [ -n "$NPM_PREFIX" ] && [ -w "$NPM_PREFIX" ] || [ -w "${NPM_PREFIX}/lib" ]; then
  npm install -g @cmk001/zorvex
elif [ "$(id -u)" -eq 0 ]; then
  npm install -g @cmk001/zorvex
else
  printf "%bGlobal npm prefix (%s) is not writable by current user.%b\n" "$YELLOW" "$NPM_PREFIX" "$RESET"
  if command -v sudo >/dev/null 2>&1; then
    printf "Retrying with sudo (or configure a user-writable npm prefix)...\n"
    sudo npm install -g @cmk001/zorvex
  else
    printf "Run with a user-writable npm prefix: npm config set prefix ~/.npm-global\n"
    exit 1
  fi
fi

printf "\n%b✔ Zorvex installed successfully!%b\n\n" "$GREEN" "$RESET"
printf "Next steps:\n"
printf "  1. cd /path/to/your/project\n"
printf "  2. Run %bzorvex%b to launch the TUI & configure your API key (OpenRouter, Anthropic, OpenAI, Gemini, or Custom)\n" "$CYAN" "$RESET"
printf "  3. Or run without installing anytime: %bnpx @cmk001/zorvex%b\n\n" "$CYAN" "$RESET"
