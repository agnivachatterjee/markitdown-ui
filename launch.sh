#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PYTHON_BIN=""

candidates=(
  "$SCRIPT_DIR/.venv/bin/python"
  "$HOME/.local/share/uv/tools/markitdown/bin/python"
  "python3"
  "python"
)

for candidate in "${candidates[@]}"; do
  if [[ "$candidate" == */* ]]; then
    [[ -x "$candidate" ]] || continue
  else
    command -v "$candidate" >/dev/null 2>&1 || continue
  fi
  if "$candidate" -c "import markitdown" >/dev/null 2>&1; then
    PYTHON_BIN="$candidate"
    break
  fi
done

if [[ -z "$PYTHON_BIN" ]]; then
  echo "Error: could not find a Python environment with 'markitdown' installed." >&2
  echo "See README.md for setup instructions." >&2
  exit 1
fi

exec "$PYTHON_BIN" "$SCRIPT_DIR/server.py" "$@"
