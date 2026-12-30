#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PLUGIN_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"

# Augment PATH so GUI-spawned Antigravity processes always find nvm / homebrew node & codex
EXTRA_PATHS=()
if [ -d "${HOME}/.nvm/versions/node" ]; then
  while IFS= read -r dir; do
    EXTRA_PATHS+=("${dir}")
  done < <(ls -d "${HOME}"/.nvm/versions/node/*/bin 2>/dev/null | sort -r)
fi
EXTRA_PATHS+=(
  "${HOME}/.bun/bin"
  "${HOME}/.local/bin"
  "/opt/homebrew/bin"
  "/usr/local/bin"
)

for p in "${EXTRA_PATHS[@]}"; do
  if [ -d "${p}" ]; then
    case ":${PATH}:" in
      *":${p}:"*) ;;
      *) PATH="${p}:${PATH}" ;;
    esac
  fi
done
export PATH

NODE_BIN="$(command -v node || true)"
if [ -z "${NODE_BIN}" ]; then
  echo "[roundtable] Error: node executable not found in PATH=${PATH}" >&2
  exit 1
fi

CODEX_BIN="$(command -v codex || true)"
if [ -n "${CODEX_BIN}" ]; then
  export ROUNDTABLE_CODEX_BIN="${CODEX_BIN}"
fi

exec "${NODE_BIN}" "${PLUGIN_ROOT}/dist/server.mjs" "$@"
