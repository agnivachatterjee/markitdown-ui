# MarkItDown UI

A lightweight, local-only web interface for [Microsoft MarkItDown](https://github.com/microsoft/markitdown). Built with **zero extra dependencies** (Python standard library + vanilla HTML/CSS/JS) — no Node build step and no external CDNs.

## Features

- **Upload Files** — Drag-and-drop or browse single or multiple files (PDF, DOCX, PPTX, XLSX/XLS, HTML, CSV, JSON, XML, EPUB, MSG, IPYNB, ZIP, images, audio, and more) with an optional format-hint override.
- **Paste Content** — Convert pasted HTML, CSV, JSON, XML, or plain text directly.
- **YouTube URL** — Fetch video transcripts via a strict `youtube.com` / `youtu.be` allowlist (requires internet access).
- **Output Inspector** — Switch between **Raw**, **Split**, and **Preview** modes, toggle word wrap, search within Markdown (`Find` with prev/next), and view `chars`, `words`, `lines`, `~tokens`, and conversion time (`ms`).
- **Export** — One-click copy, individual `.md` download, or batch **ZIP all** export when converting 2+ files.
- **Theme & Options** — Light/dark theme toggle (persisted locally) plus toggles for `Keep data URIs` and `Enable plugins`.

## Prerequisites

- **Python `>=3.10,<3.15`** (required by `markitdown` v0.1.10; Python 3.12 is recommended).
- `markitdown[all]` installed in a virtual environment or via [`uv`](https://docs.astral.sh/uv/).

## Quick Start

### Option A: `uv` tool install (recommended)

```bash
uv tool install --python 3.12 "markitdown[all]"
```

### Option B: Project-local virtual environment

```bash
# Using uv
uv venv --python 3.12 .venv
uv pip install --python .venv -r requirements.txt

# Or using standard Python
python -m venv .venv
# Windows: .venv\Scripts\pip install -r requirements.txt
# macOS/Linux: .venv/bin/pip install -r requirements.txt
```

## Running the UI

The launchers automatically check `.venv`, the `uv` tool environment, and `python` on `PATH` for an environment with `markitdown` installed, then open your browser to `http://127.0.0.1:8765/` (automatically scanning forward if port 8765 is busy).

- **Windows (double-click):** `start_ui.bat`
- **Windows (PowerShell):**
  ```powershell
  .\launch.ps1
  # Options: .\launch.ps1 -Port 9000 -NoBrowser
  ```
- **macOS / Linux:**
  ```bash
  chmod +x launch.sh
  ./launch.sh
  ```
- **Directly with Python:**
  ```bash
  python server.py --port 8765
  ```

> **Windows note:** Running `python server.py` (or the included launchers) calls the Python interpreter directly, avoiding unsigned generated launcher `.exe` stubs that Windows Application Control policies may block.

## Security Design

- Binds strictly to **`127.0.0.1`** (localhost only).
- Uses MarkItDown's narrowest API (`convert_stream` with explicit `StreamInfo`), never passing user-supplied local filesystem paths.
- Enforces `Host`, `Origin`, and `X-MarkItDown-UI` checks on `POST` requests, plus a strict `Content-Security-Policy` header (`default-src 'self'; script-src 'self'; style-src 'self'`).
- Limits uploads to 50 MB per file and strictly allowlists YouTube hosts/redirects for transcript fetching.
- Renders Markdown previews exclusively via safe DOM APIs (`createElement` / `textContent`) with URL protocol allowlisting (`http:`, `https:`, `mailto:`, `#`) — no `innerHTML` injection.
- Sanitizes filenames for `.md` downloads and `.zip` archive entries.

> Note: Image captioning, speech transcription, and Azure integrations in MarkItDown rely on external/web-hosted services; standard document conversions run locally offline.

## Project Structure

```text
server.py           Local HTTP server and MarkItDown API wrapper
static/index.html   App shell and layout
static/styles.css   Light/dark theme and responsive styles
static/app.js       Queue, upload, search, export, and safe Markdown renderer
static/favicon.svg  App icon
launch.ps1          Windows PowerShell launcher
start_ui.bat        Windows double-click launcher
launch.sh           macOS / Linux launcher
requirements.txt    Python dependency specification
```

## License

[MIT](LICENSE) — powered by [microsoft/markitdown](https://github.com/microsoft/markitdown) (MIT).
