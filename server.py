#!/usr/bin/env python3
"""Local web UI server for Microsoft MarkItDown.

Binds strictly to 127.0.0.1 and uses only Python stdlib + markitdown.
Uses the narrowest conversion APIs (convert_stream with explicit StreamInfo)
and strict URL allowlisting for YouTube transcript conversions.
"""

from __future__ import annotations

import argparse
import io
import json
import os
import re
import socket
import sys
import threading
import time
import urllib.parse
import webbrowser
import zipfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

import requests
from markitdown import (
    FileConversionException,
    MarkItDown,
    StreamInfo,
    UnsupportedFormatException,
    __version__ as MARKITDOWN_VERSION,
)

STATIC_DIR = Path(__file__).resolve().parent / "static"
HOST = "127.0.0.1"
DEFAULT_PORT = 8765
MAX_PORT_SCAN = 20
MAX_UPLOAD_BYTES = 50 * 1024 * 1024  # 50 MiB
MAX_TEXT_BYTES = 20 * 1024 * 1024    # 20 MiB
MAX_ZIP_ITEMS = 200
MAX_ZIP_TOTAL_BYTES = 50 * 1024 * 1024
MAX_YOUTUBE_HTML_BYTES = 10 * 1024 * 1024
ALLOWED_YOUTUBE_HOSTS = frozenset(
    {"youtube.com", "www.youtube.com", "m.youtube.com", "youtu.be"}
)

STATIC_FILES: dict[str, tuple[str, str]] = {
    "/": ("index.html", "text/html; charset=utf-8"),
    "/index.html": ("index.html", "text/html; charset=utf-8"),
    "/styles.css": ("styles.css", "text/css; charset=utf-8"),
    "/app.js": ("app.js", "application/javascript; charset=utf-8"),
    "/favicon.svg": ("favicon.svg", "image/svg+xml"),
}

EXTENSION_RE = re.compile(r"^\.[a-z0-9]{1,12}$")
MIMETYPE_RE = re.compile(r"^[a-z0-9][a-z0-9.+-]*/[a-z0-9][a-z0-9.+-]*$", re.I)
WINDOWS_RESERVED_NAMES = frozenset(
    {
        "CON", "PRN", "AUX", "NUL",
        *(f"COM{i}" for i in range(1, 10)),
        *(f"LPT{i}" for i in range(1, 10)),
    }
)

CSP_HEADER = (
    "default-src 'self'; "
    "script-src 'self'; "
    "style-src 'self'; "
    "img-src 'self' data:; "
    "connect-src 'self'; "
    "frame-ancestors 'none'; "
    "base-uri 'none'; "
    "form-action 'self'"
)

_MD_LOCK = threading.Lock()
_MD_CACHE: dict[bool, MarkItDown] = {}
_CONVERTER_NAMES: list[str] = []


def get_markitdown(enable_plugins: bool = False) -> MarkItDown:
    """Return a cached MarkItDown instance for the given plugin setting."""
    with _MD_LOCK:
        instance = _MD_CACHE.get(enable_plugins)
        if instance is None:
            instance = MarkItDown(enable_plugins=enable_plugins)
            _MD_CACHE[enable_plugins] = instance
            if not _CONVERTER_NAMES and hasattr(instance, "_converters"):
                _CONVERTER_NAMES.extend(
                    sorted({type(c.converter).__name__ for c in instance._converters})
                )
        return instance


def sanitize_filename(raw_name: str | None, fallback: str = "document") -> str:
    """Return a safe single-segment filename without control characters."""
    if not raw_name:
        return fallback
    # Strip any path separators from either Windows or POSIX paths.
    name = raw_name.replace("\\", "/").split("/")[-1]
    # Remove control chars and Windows-forbidden characters.
    name = re.sub(r'[\x00-\x1f\x7f<>:"|?*]', "_", name).strip().strip(".")
    if not name:
        return fallback
    stem = Path(name).stem.upper()
    if stem in WINDOWS_RESERVED_NAMES:
        name = f"_{name}"
    if len(name) > 180:
        ext = Path(name).suffix[:16]
        name = name[: 180 - len(ext)] + ext
    return name


def to_markdown_filename(raw_name: str | None, fallback: str = "document.md") -> str:
    """Convert an input filename into a safe `.md` output filename."""
    clean = sanitize_filename(raw_name, fallback="document")
    if clean.lower().endswith(".md"):
        return clean
    stem = Path(clean).stem or "document"
    stem = re.sub(r'[\x00-\x1f\x7f<>:"|?*/\\]', "_", stem).strip().strip(".")
    if not stem:
        return fallback
    if stem.upper() in WINDOWS_RESERVED_NAMES:
        stem = f"_{stem}"
    return f"{stem}.md"


def compute_stats(markdown: str, input_bytes: int, elapsed_ms: float) -> dict[str, Any]:
    chars = len(markdown)
    words = len(markdown.split()) if markdown.strip() else 0
    lines = markdown.count("\n") + (1 if markdown else 0)
    # Lightweight heuristic token estimate (~4 chars/token for English/Markdown).
    tokens = (chars + 3) // 4 if chars else 0
    return {
        "chars": chars,
        "words": words,
        "lines": lines,
        "tokens": tokens,
        "inputBytes": input_bytes,
        "elapsedMs": round(elapsed_ms, 1),
    }


def normalize_extension(raw_ext: str | None) -> str | None:
    if not raw_ext:
        return None
    ext = raw_ext.strip().lower()
    if not ext or ext == "auto":
        return None
    if not ext.startswith("."):
        ext = "." + ext
    return ext if EXTENSION_RE.match(ext) else None


def normalize_mimetype(raw_mime: str | None) -> str | None:
    if not raw_mime:
        return None
    mime = raw_mime.split(";")[0].strip().lower()
    return mime if MIMETYPE_RE.match(mime) else None


def validate_youtube_url(raw_url: str) -> str:
    """Strictly allow only YouTube HTTP(S) URLs with no credentials."""
    url = raw_url.strip()
    if not url or len(url) > 2048:
        raise ValueError("Please enter a valid YouTube URL.")
    parsed = urllib.parse.urlparse(url)
    if parsed.scheme.lower() not in ("https", "http"):
        raise ValueError("Only http:// or https:// YouTube URLs are allowed.")
    if parsed.username or parsed.password:
        raise ValueError("URLs containing credentials are not allowed.")
    host = (parsed.hostname or "").lower()
    if host not in ALLOWED_YOUTUBE_HOSTS:
        raise ValueError(
            "Only YouTube links (youtube.com or youtu.be) are allowed in this field."
        )
    if host == "youtu.be":
        vid = parsed.path.strip("/").split("/")[0]
        if not vid:
            raise ValueError("YouTube short link is missing a video ID.")
    else:
        qs = urllib.parse.parse_qs(parsed.query)
        has_v = bool(qs.get("v"))
        is_shorts_or_embed = bool(
            re.match(r"^/(shorts|embed|live)/[^/]+", parsed.path)
        )
        if not (has_v or is_shorts_or_embed):
            raise ValueError("URL must point to a YouTube video (watch, shorts, embed, or live).")
    # Upgrade plain http to https.
    return urllib.parse.urlunparse(parsed._replace(scheme="https"))


def fetch_youtube_html(url: str) -> tuple[bytes, str, str, str]:
    """Fetch YouTube page HTML safely with strict redirect allowlisting."""
    current = validate_youtube_url(url)
    for _ in range(3):
        with requests.get(
            current,
            headers={"User-Agent": "MarkItDown-UI/1.0"},
            timeout=15,
            allow_redirects=False,
            stream=True,
        ) as resp:
            if 300 <= resp.status_code < 400:
                location = resp.headers.get("Location")
                if not location:
                    raise ValueError("YouTube returned a redirect without a target URL.")
                next_url = urllib.parse.urljoin(current, location)
                current = validate_youtube_url(next_url)
                continue
            resp.raise_for_status()
            chunks: list[bytes] = []
            total = 0
            for chunk in resp.iter_content(chunk_size=65536):
                if not chunk:
                    continue
                total += len(chunk)
                if total > MAX_YOUTUBE_HTML_BYTES:
                    raise ValueError("YouTube response exceeded the size limit.")
                chunks.append(chunk)
            content_type = resp.headers.get("Content-Type", "text/html; charset=utf-8")
            mime = normalize_mimetype(content_type) or "text/html"
            charset = resp.encoding or "utf-8"
            return b"".join(chunks), current, mime, charset
    raise ValueError("Too many redirects while fetching YouTube page.")


def convert_bytes_with_markitdown(
    data: bytes,
    filename: str,
    *,
    extension: str | None = None,
    mimetype: str | None = None,
    charset: str | None = None,
    url: str | None = None,
    keep_data_uris: bool = False,
    enable_plugins: bool = False,
) -> dict[str, Any]:
    """Run MarkItDown conversion safely via convert_stream."""
    safe_name = sanitize_filename(filename)
    inferred_ext = extension or normalize_extension(Path(safe_name).suffix)
    stream_info = StreamInfo(
        filename=safe_name,
        extension=inferred_ext,
        mimetype=mimetype,
        charset=charset,
        url=url,
    )
    kwargs: dict[str, Any] = {}
    if keep_data_uris:
        kwargs["keep_data_uris"] = True

    started = time.perf_counter()
    # Serialize calls on the cached MarkItDown instance for thread safety.
    with _MD_LOCK:
        md = _MD_CACHE.get(enable_plugins)
        if md is None:
            md = MarkItDown(enable_plugins=enable_plugins)
            _MD_CACHE[enable_plugins] = md
        result = md.convert_stream(
            io.BytesIO(data),
            stream_info=stream_info,
            **kwargs,
        )
    elapsed_ms = (time.perf_counter() - started) * 1000.0
    markdown = result.text_content or ""
    title = getattr(result, "title", None)
    return {
        "ok": True,
        "filename": safe_name,
        "suggestedName": to_markdown_filename(safe_name),
        "title": title,
        "markdown": markdown,
        "stats": compute_stats(markdown, len(data), elapsed_ms),
    }


def format_conversion_error(exc: Exception) -> tuple[int, str, str]:
    if isinstance(exc, UnsupportedFormatException):
        return (
            415,
            "unsupported_format",
            "This file format is not supported by MarkItDown (or its optional converter is unavailable).",
        )
    if isinstance(exc, FileConversionException):
        detail = str(exc).strip()
        if len(detail) > 400:
            detail = detail[:400] + "..."
        return (
            422,
            "conversion_failed",
            detail or "MarkItDown could not convert this file.",
        )
    if isinstance(exc, ValueError):
        return (400, "invalid_request", str(exc))
    if isinstance(exc, requests.RequestException):
        return (502, "network_error", f"Network request failed: {exc.__class__.__name__}")
    return (500, "internal_error", f"Conversion error: {exc.__class__.__name__}: {str(exc)[:240]}")


class MarkItDownHandler(BaseHTTPRequestHandler):
    server_version = "MarkItDownUI/1.0"

    def log_message(self, format: str, *args: Any) -> None:
        # Keep console output tidy and concise.
        sys.stdout.write(f"[MarkItDown UI] {self.address_string()} - {format % args}\n")
        sys.stdout.flush()

    def _allowed_hosts(self) -> set[str]:
        port = self.server.server_port  # type: ignore[attr-defined]
        return {f"127.0.0.1:{port}", f"localhost:{port}", "127.0.0.1", "localhost"}

    def _is_valid_host(self) -> bool:
        host = (self.headers.get("Host") or "").strip().lower()
        return host in self._allowed_hosts()

    def _is_valid_origin(self) -> bool:
        origin = (self.headers.get("Origin") or "").strip().lower()
        if not origin:
            return True
        parsed = urllib.parse.urlparse(origin)
        port = self.server.server_port  # type: ignore[attr-defined]
        return parsed.scheme == "http" and parsed.netloc in {
            f"127.0.0.1:{port}",
            f"localhost:{port}",
        }

    def _send_bytes(
        self,
        status: int,
        payload: bytes,
        content_type: str,
        extra_headers: dict[str, str] | None = None,
    ) -> None:
        try:
            self.send_response(status)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(payload)))
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Referrer-Policy", "no-referrer")
            self.send_header("Content-Security-Policy", CSP_HEADER)
            if extra_headers:
                for k, v in extra_headers.items():
                    self.send_header(k, v)
            self.end_headers()
            self.wfile.write(payload)
        except (BrokenPipeError, ConnectionResetError, OSError):
            pass

    def _send_json(self, status: int, data: dict[str, Any]) -> None:
        raw = json.dumps(data, ensure_ascii=False).encode("utf-8")
        self._send_bytes(
            status,
            raw,
            "application/json; charset=utf-8",
            extra_headers={"Cache-Control": "no-store"},
        )

    def _read_body(self, max_bytes: int) -> bytes:
        raw_len = self.headers.get("Content-Length")
        if raw_len is None:
            raise ValueError("Missing Content-Length header.")
        try:
            length = int(raw_len)
        except ValueError as exc:
            raise ValueError("Invalid Content-Length header.") from exc
        if length < 0:
            raise ValueError("Invalid Content-Length value.")
        if length > max_bytes:
            raise PayloadTooLargeError(
                f"Payload exceeds the {max_bytes // (1024 * 1024)} MB limit."
            )
        remaining = length
        chunks: list[bytes] = []
        while remaining > 0:
            chunk = self.rfile.read(min(remaining, 1024 * 1024))
            if not chunk:
                break
            chunks.append(chunk)
            remaining -= len(chunk)
        return b"".join(chunks)

    def _guard_post(self) -> bool:
        if not self._is_valid_host():
            self._send_json(403, {"ok": False, "code": "bad_host", "error": "Invalid Host header."})
            return False
        if not self._is_valid_origin():
            self._send_json(
                403,
                {"ok": False, "code": "bad_origin", "error": "Cross-origin requests are blocked."},
            )
            return False
        if self.headers.get("X-MarkItDown-UI") != "1":
            self._send_json(
                403,
                {"ok": False, "code": "missing_header", "error": "Missing required UI header."},
            )
            return False
        return True

    def do_GET(self) -> None:
        if not self._is_valid_host():
            self._send_json(403, {"ok": False, "code": "bad_host", "error": "Invalid Host header."})
            return
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path

        if path == "/api/info":
            get_markitdown(False)
            self._send_json(
                200,
                {
                    "ok": True,
                    "version": MARKITDOWN_VERSION,
                    "pythonVersion": f"{sys.version_info.major}.{sys.version_info.minor}.{sys.version_info.micro}",
                    "converters": list(_CONVERTER_NAMES),
                    "maxUploadBytes": MAX_UPLOAD_BYTES,
                    "maxTextBytes": MAX_TEXT_BYTES,
                    "host": HOST,
                    "port": self.server.server_port,  # type: ignore[attr-defined]
                },
            )
            return

        if path in STATIC_FILES:
            rel_name, content_type = STATIC_FILES[path]
            file_path = STATIC_DIR / rel_name
            if not file_path.is_file():
                self._send_json(404, {"ok": False, "error": "Static asset not found."})
                return
            data = file_path.read_bytes()
            self._send_bytes(
                200,
                data,
                content_type,
                extra_headers={"Cache-Control": "no-cache"},
            )
            return

        self._send_json(404, {"ok": False, "code": "not_found", "error": "Not found."})

    def do_POST(self) -> None:
        if not self._guard_post():
            return
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path

        if path == "/api/convert":
            self._handle_convert_file()
        elif path == "/api/convert-text":
            self._handle_convert_text()
        elif path == "/api/convert-youtube":
            self._handle_convert_youtube()
        elif path == "/api/download-zip":
            self._handle_download_zip()
        else:
            self._send_json(404, {"ok": False, "code": "not_found", "error": "Not found."})

    def _handle_convert_file(self) -> None:
        try:
            body = self._read_body(MAX_UPLOAD_BYTES)
        except PayloadTooLargeError as exc:
            self._send_json(413, {"ok": False, "code": "too_large", "error": str(exc)})
            return
        except ValueError as exc:
            self._send_json(400, {"ok": False, "code": "invalid_request", "error": str(exc)})
            return

        raw_filename = urllib.parse.unquote(self.headers.get("X-Filename") or "document")
        ext_hint = normalize_extension(self.headers.get("X-Extension"))
        mime_hint = normalize_mimetype(self.headers.get("X-Mimetype"))
        keep_data_uris = (self.headers.get("X-Keep-Data-Uris") or "").lower() == "true"
        enable_plugins = (self.headers.get("X-Enable-Plugins") or "").lower() == "true"

        try:
            result = convert_bytes_with_markitdown(
                body,
                raw_filename,
                extension=ext_hint,
                mimetype=mime_hint,
                keep_data_uris=keep_data_uris,
                enable_plugins=enable_plugins,
            )
            self._send_json(200, result)
        except Exception as exc:
            status, code, message = format_conversion_error(exc)
            self._send_json(status, {"ok": False, "code": code, "error": message})

    def _handle_convert_text(self) -> None:
        try:
            raw = self._read_body(MAX_TEXT_BYTES)
            payload = json.loads(raw.decode("utf-8"))
        except PayloadTooLargeError as exc:
            self._send_json(413, {"ok": False, "code": "too_large", "error": str(exc)})
            return
        except (ValueError, UnicodeDecodeError):
            self._send_json(400, {"ok": False, "code": "invalid_json", "error": "Invalid JSON body."})
            return

        if not isinstance(payload, dict):
            self._send_json(400, {"ok": False, "code": "invalid_request", "error": "Expected a JSON object."})
            return

        content = payload.get("content")
        if not isinstance(content, str) or not content.strip():
            self._send_json(400, {"ok": False, "code": "empty_content", "error": "Please enter some content to convert."})
            return

        ext_hint = normalize_extension(str(payload.get("extension") or ".html")) or ".html"
        default_name = f"pasted{ext_hint}"
        filename = sanitize_filename(str(payload.get("filename") or default_name), fallback=default_name)
        if not Path(filename).suffix:
            filename += ext_hint
        keep_data_uris = bool(payload.get("keepDataUris", False))
        enable_plugins = bool(payload.get("enablePlugins", False))

        mime_map = {
            ".html": "text/html",
            ".htm": "text/html",
            ".csv": "text/csv",
            ".json": "application/json",
            ".xml": "application/xml",
            ".txt": "text/plain",
            ".md": "text/markdown",
        }
        try:
            result = convert_bytes_with_markitdown(
                content.encode("utf-8"),
                filename,
                extension=ext_hint,
                mimetype=mime_map.get(ext_hint),
                charset="utf-8",
                keep_data_uris=keep_data_uris,
                enable_plugins=enable_plugins,
            )
            self._send_json(200, result)
        except Exception as exc:
            status, code, message = format_conversion_error(exc)
            self._send_json(status, {"ok": False, "code": code, "error": message})

    def _handle_convert_youtube(self) -> None:
        try:
            raw = self._read_body(16 * 1024)
            payload = json.loads(raw.decode("utf-8"))
        except PayloadTooLargeError as exc:
            self._send_json(413, {"ok": False, "code": "too_large", "error": str(exc)})
            return
        except (ValueError, UnicodeDecodeError):
            self._send_json(400, {"ok": False, "code": "invalid_json", "error": "Invalid JSON body."})
            return

        if not isinstance(payload, dict) or not isinstance(payload.get("url"), str):
            self._send_json(400, {"ok": False, "code": "invalid_request", "error": "Missing YouTube URL."})
            return

        enable_plugins = bool(payload.get("enablePlugins", False))
        try:
            safe_url = validate_youtube_url(payload["url"])
            html_bytes, final_url, mime, charset = fetch_youtube_html(safe_url)
            parsed = urllib.parse.urlparse(final_url)
            vid = urllib.parse.parse_qs(parsed.query).get("v", [None])[0]
            if not vid:
                vid = parsed.path.strip("/").split("/")[-1] or "video"
            filename = sanitize_filename(f"youtube-{vid}.html")
            result = convert_bytes_with_markitdown(
                html_bytes,
                filename,
                extension=".html",
                mimetype=mime,
                charset=charset,
                url=final_url,
                enable_plugins=enable_plugins,
            )
            self._send_json(200, result)
        except Exception as exc:
            status, code, message = format_conversion_error(exc)
            self._send_json(status, {"ok": False, "code": code, "error": message})

    def _handle_download_zip(self) -> None:
        try:
            raw = self._read_body(MAX_ZIP_TOTAL_BYTES)
            payload = json.loads(raw.decode("utf-8"))
        except PayloadTooLargeError as exc:
            self._send_json(413, {"ok": False, "code": "too_large", "error": str(exc)})
            return
        except (ValueError, UnicodeDecodeError):
            self._send_json(400, {"ok": False, "code": "invalid_json", "error": "Invalid JSON body."})
            return

        items = payload.get("items") if isinstance(payload, dict) else None
        if not isinstance(items, list) or not items:
            self._send_json(400, {"ok": False, "code": "empty_items", "error": "No converted files to zip."})
            return
        if len(items) > MAX_ZIP_ITEMS:
            self._send_json(400, {"ok": False, "code": "too_many_items", "error": f"Maximum {MAX_ZIP_ITEMS} files per archive."})
            return

        buf = io.BytesIO()
        used_names: dict[str, int] = {}
        with zipfile.ZipFile(buf, mode="w", compression=zipfile.ZIP_DEFLATED) as zf:
            for item in items:
                if not isinstance(item, dict):
                    continue
                md_text = item.get("markdown")
                if not isinstance(md_text, str):
                    continue
                base_name = to_markdown_filename(str(item.get("filename") or "document"))
                lower = base_name.lower()
                count = used_names.get(lower, 0)
                used_names[lower] = count + 1
                if count > 0:
                    stem = base_name[:-3]
                    out_name = f"{stem} ({count + 1}).md"
                else:
                    out_name = base_name
                zf.writestr(out_name, md_text.encode("utf-8"))

        zip_bytes = buf.getvalue()
        self._send_bytes(
            200,
            zip_bytes,
            "application/zip",
            extra_headers={
                "Content-Disposition": 'attachment; filename="markitdown-export.zip"',
                "Cache-Control": "no-store",
            },
        )


class PayloadTooLargeError(Exception):
    pass


def find_open_port(preferred: int) -> int:
    for port in range(preferred, preferred + MAX_PORT_SCAN):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
            sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            try:
                sock.bind((HOST, port))
                return port
            except OSError:
                continue
    raise RuntimeError(f"Could not find an open port in range {preferred}-{preferred + MAX_PORT_SCAN - 1}.")


def main() -> int:
    parser = argparse.ArgumentParser(description="Run the local MarkItDown web UI.")
    parser.add_argument("--port", type=int, default=DEFAULT_PORT, help="Preferred localhost port.")
    parser.add_argument("--no-browser", action="store_true", help="Do not auto-open the browser.")
    args = parser.parse_args()

    if not STATIC_DIR.is_dir():
        print(f"Error: static directory not found at {STATIC_DIR}", file=sys.stderr)
        return 1

    # Warm up MarkItDown once on startup so the first conversion is snappy.
    get_markitdown(False)

    port = find_open_port(args.port)
    url = f"http://{HOST}:{port}/"
    server = ThreadingHTTPServer((HOST, port), MarkItDownHandler)

    print("=" * 56)
    print(f"  MarkItDown UI (v{MARKITDOWN_VERSION})")
    print(f"  Running locally at: {url}")
    print("  Press Ctrl+C to stop.")
    print("=" * 56)
    sys.stdout.flush()

    if not args.no_browser:
        threading.Timer(0.6, lambda: webbrowser.open(url)).start()

    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down MarkItDown UI...")
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
