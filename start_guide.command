#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"

run_server() {
  # Avoid triggering the macOS Xcode Command Line Tools install dialog for /usr/bin/python3
  # if Homebrew Python or Node.js is already installed.
  local py=""
  for candidate in /opt/homebrew/bin/python3 /usr/local/bin/python3; do
    if [[ -x "$candidate" ]] && "$candidate" -c 'import sys; sys.exit(0 if sys.version_info >= (3, 9) else 1)' >/dev/null 2>&1; then
      py="$candidate"
      break
    fi
  done

  if [[ -z "$py" ]] && command -v python3 >/dev/null 2>&1; then
    local py_path
    py_path="$(command -v python3)"
    if [[ "$(uname -s)" != "Darwin" ]] || [[ "$py_path" != "/usr/bin/python3" ]] || xcode-select -p >/dev/null 2>&1; then
      if "$py_path" -c 'import sys; sys.exit(0 if sys.version_info >= (3, 9) else 1)' >/dev/null 2>&1; then
        py="$py_path"
      fi
    fi
  fi

  if [[ -n "$py" ]]; then
    exec "$py" server.py "$@"
  fi

  local node_bin=""
  for candidate in /opt/homebrew/bin/node /usr/local/bin/node; do
    if [[ -x "$candidate" ]]; then
      node_bin="$candidate"
      break
    fi
  done

  if [[ -z "$node_bin" ]] && command -v node >/dev/null 2>&1; then
    node_bin="$(command -v node)"
  fi

  if [[ -n "$node_bin" ]]; then
    exec "$node_bin" server.mjs "$@"
  fi

  echo ""
  echo "Could not find Python 3 (3.9+) or Node.js on your Mac."
  echo "To save progress to progress.json on disk, install one of the following:"
  echo "  - Homebrew Python : brew install python"
  echo "  - Apple CLT Python: xcode-select --install"
  echo "  - Python.org      : https://www.python.org/downloads/macos/"
  echo "  - Node.js         : brew install node"
  echo ""
  echo "Press Enter to close this window..."
  read -r _
  exit 1
}

run_server "$@"
