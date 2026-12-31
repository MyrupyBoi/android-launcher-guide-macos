#!/usr/bin/env python3
"""Zero-dependency local HTTP server for the Android Launcher Guide.

Serves the static frontend files on localhost and persists progress to
progress.json atomically with a rolling backup file.
"""

from __future__ import annotations

import argparse
import datetime
import http.server
import json
import mimetypes
import os
import pathlib
import shutil
import signal
import sys
import tempfile
import threading
import urllib.parse
import webbrowser

ROOT_DIR = pathlib.Path(__file__).resolve().parent
MAX_BODY_BYTES = 512 * 1024  # 512 KB
ALLOWLISTED_FILES = {"index.html", "styles.css", "app.js"}
DATA_LOCK = threading.Lock()

MIME_TYPES = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".mjs": "application/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".ico": "image/x-icon",
    ".woff2": "font/woff2",
}


def backup_path_for(data_path: pathlib.Path) -> pathlib.Path:
    return data_path.with_name(f"{data_path.stem}.backup{data_path.suffix or '.json'}")


def read_json_object(path: pathlib.Path) -> dict | None:
    try:
        raw = path.read_text(encoding="utf-8")
        data = json.loads(raw)
        if isinstance(data, dict):
            return data
    except (OSError, UnicodeDecodeError, json.JSONDecodeError):
        return None
    return None


def load_progress(data_path: pathlib.Path) -> dict:
    with DATA_LOCK:
        if data_path.exists():
            parsed = read_json_object(data_path)
            if parsed is not None:
                return parsed
        bkp = backup_path_for(data_path)
        if bkp.exists():
            parsed = read_json_object(bkp)
            if parsed is not None:
                return parsed
        return {}


def save_progress(data_path: pathlib.Path, payload: dict) -> str:
    updated_at = datetime.datetime.now(datetime.timezone.utc).isoformat()
    payload["schemaVersion"] = 1
    payload["updatedAt"] = updated_at
    encoded = (json.dumps(payload, indent=2, ensure_ascii=False) + "\n").encode("utf-8")

    with DATA_LOCK:
        data_path.parent.mkdir(parents=True, exist_ok=True)
        if data_path.exists() and read_json_object(data_path) is not None:
            bkp = backup_path_for(data_path)
            try:
                shutil.copy2(data_path, bkp)
            except OSError:
                pass

        fd, tmp_name = tempfile.mkstemp(
            prefix=f".{data_path.name}.",
            suffix=".tmp",
            dir=str(data_path.parent),
        )
        tmp_path = pathlib.Path(tmp_name)
        try:
            with os.fdopen(fd, "wb") as f:
                f.write(encoded)
                f.flush()
                os.fsync(f.fileno())
            os.replace(tmp_path, data_path)
        except Exception:
            try:
                tmp_path.unlink(missing_ok=True)
            except OSError:
                pass
            raise
    return updated_at


def resolve_static_file(request_path: str) -> pathlib.Path | None:
    unquoted = urllib.parse.unquote(request_path)
    if "\x00" in unquoted or "\\" in unquoted:
        return None
    if unquoted == "/":
        rel = "index.html"
    else:
        rel = unquoted.lstrip("/")

    parts = pathlib.PurePosixPath(rel).parts
    if not parts or any(p in ("", ".", "..") for p in parts):
        return None

    if len(parts) == 1 and parts[0] in ALLOWLISTED_FILES:
        candidate = (ROOT_DIR / parts[0]).resolve()
    elif parts[0] == "assets" and len(parts) >= 2:
        assets_root = (ROOT_DIR / "assets").resolve()
        if not assets_root.is_dir():
            return None
        candidate = (ROOT_DIR.joinpath(*parts)).resolve()
        try:
            candidate.relative_to(assets_root)
        except ValueError:
            return None
    else:
        return None

    try:
        candidate.relative_to(ROOT_DIR.resolve())
    except ValueError:
        return None

    if not candidate.is_file():
        return None
    return candidate


def make_handler(data_path: pathlib.Path):
    class GuideHandler(http.server.BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, format: str, *args) -> None:  # noqa: A002
            # Keep terminal output concise and macOS-friendly.
            if args and str(args[0]).startswith(("POST /api/", "GET /api/")):
                return
            sys.stdout.write(f"[http] {self.address_string()} - {format % args}\n")

        def send_json(self, status: int, body: dict, close: bool = False) -> None:
            raw = json.dumps(body, ensure_ascii=False).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Content-Length", str(len(raw)))
            if close:
                self.send_header("Connection", "close")
                self.close_connection = True
            self.end_headers()
            self.wfile.write(raw)

        def send_empty(self, status: int) -> None:
            self.send_response(status)
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", "0")
            self.end_headers()

        def do_OPTIONS(self) -> None:  # noqa: N802
            parsed = urllib.parse.urlsplit(self.path)
            if parsed.path == "/api/progress":
                self.send_response(204)
                self.send_header("Allow", "GET, POST, OPTIONS")
                self.send_header("Cache-Control", "no-store")
                self.send_header("Content-Length", "0")
                self.end_headers()
            else:
                self.send_json(404, {"error": "Not found"})

        def do_GET(self) -> None:  # noqa: N802
            parsed = urllib.parse.urlsplit(self.path)
            path = parsed.path

            if path == "/api/health":
                self.send_json(
                    200,
                    {
                        "ok": True,
                        "runtime": "python",
                        "storageFile": data_path.name,
                        "hasSavedProgress": data_path.exists(),
                    },
                )
                return

            if path == "/api/progress":
                self.send_json(200, load_progress(data_path))
                return

            if path.startswith("/api/"):
                self.send_json(404, {"error": "Unknown API endpoint"})
                return

            unquoted = urllib.parse.unquote(path)
            if ".." in unquoted or "\\" in unquoted:
                self.send_json(403, {"error": "Forbidden"})
                return

            file_path = resolve_static_file(path)
            if file_path is None:
                # Explicitly return 403 for known sensitive repo files
                name = unquoted.lstrip("/")
                if name in (
                    "server.py",
                    "server.mjs",
                    "start_guide.command",
                    "start_guide.sh",
                    "progress.json",
                    "progress.backup.json",
                    ".gitignore",
                ) or name.startswith((".git", "tests/")):
                    self.send_json(403, {"error": "Forbidden"})
                else:
                    self.send_json(404, {"error": "Not found"})
                return

            ext = file_path.suffix.lower()
            content_type = MIME_TYPES.get(ext) or mimetypes.guess_type(str(file_path))[0] or "application/octet-stream"
            data = file_path.read_bytes()
            self.send_response(200)
            self.send_header("Content-Type", content_type)
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def do_HEAD(self) -> None:  # noqa: N802
            parsed = urllib.parse.urlsplit(self.path)
            if parsed.path == "/api/health":
                self.send_empty(200)
                return
            file_path = resolve_static_file(parsed.path)
            if file_path is None:
                self.send_empty(404)
                return
            ext = file_path.suffix.lower()
            content_type = MIME_TYPES.get(ext) or "application/octet-stream"
            self.send_response(200)
            self.send_header("Content-Type", content_type)
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(file_path.stat().st_size))
            self.end_headers()

        def do_POST(self) -> None:  # noqa: N802
            parsed = urllib.parse.urlsplit(self.path)
            if parsed.path != "/api/progress":
                self.send_json(404, {"error": "Unknown API endpoint"})
                return

            length_hdr = self.headers.get("Content-Length")
            if length_hdr is None:
                self.send_json(400, {"error": "Missing Content-Length header"}, close=True)
                return
            try:
                length = int(length_hdr)
            except ValueError:
                self.send_json(400, {"error": "Invalid Content-Length header"}, close=True)
                return

            if length < 0:
                self.send_json(400, {"error": "Invalid Content-Length header"}, close=True)
                return
            if length > MAX_BODY_BYTES:
                # Drain bounded oversized payload so clients receive 413 instead of EPIPE
                remaining = min(length, 2 * 1024 * 1024)
                while remaining > 0:
                    chunk = self.rfile.read(min(remaining, 65536))
                    if not chunk:
                        break
                    remaining -= len(chunk)
                self.send_json(413, {"error": "Payload exceeds 512 KB limit"}, close=True)
                return

            raw = self.rfile.read(length)
            try:
                decoded = json.loads(raw.decode("utf-8"))
            except (UnicodeDecodeError, json.JSONDecodeError):
                self.send_json(400, {"error": "Invalid UTF-8 JSON body"})
                return

            if not isinstance(decoded, dict):
                self.send_json(400, {"error": "Progress payload must be a JSON object"})
                return

            try:
                updated_at = save_progress(data_path, decoded)
            except OSError as exc:
                self.send_json(500, {"error": f"Failed to write progress file: {exc}"})
                return

            self.send_json(200, {"ok": True, "updatedAt": updated_at})

    return GuideHandler


class ReusableThreadingHTTPServer(http.server.ThreadingHTTPServer):
    allow_reuse_address = True
    daemon_threads = True


def bind_server(host: str, start_port: int, strict_port: bool, handler_cls):
    max_attempts = 1 if strict_port else 16
    last_err: OSError | None = None
    for offset in range(max_attempts):
        port = start_port + offset
        try:
            server = ReusableThreadingHTTPServer((host, port), handler_cls)
            return server, port
        except OSError as err:
            last_err = err
            if strict_port:
                raise
    raise last_err or OSError(f"Unable to bind to {host}:{start_port}")


def parse_args(argv: list[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Local server for the Android Launcher Design & Development Guide."
    )
    parser.add_argument("--host", default="127.0.0.1", help="Host interface to bind (default: 127.0.0.1)")
    parser.add_argument("--port", type=int, default=8765, help="Port to listen on (default: 8765)")
    parser.add_argument("--strict-port", action="store_true", help="Fail instead of trying the next port if busy")
    parser.add_argument(
        "--data-file",
        default=str(ROOT_DIR / "progress.json"),
        help="Path to JSON file used for persistent progress (default: ./progress.json)",
    )
    parser.add_argument("--no-browser", action="store_true", help="Do not open a browser window automatically")
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv if argv is not None else sys.argv[1:])
    data_path = pathlib.Path(args.data_file).expanduser().resolve()
    handler_cls = make_handler(data_path)

    try:
        server, actual_port = bind_server(args.host, args.port, args.strict_port, handler_cls)
    except OSError as exc:
        print(f"Error: could not start server on {args.host}:{args.port}: {exc}", file=sys.stderr)
        return 1

    url = f"http://{args.host}:{actual_port}/"
    print("=" * 68)
    print("  Android Launcher Design & Development Guide — macOS Edition")
    print("=" * 68)
    print(f"  Open in browser : {url}")
    print(f"  Progress file   : {data_path}")
    print("  Press Control+C (Ctrl+C) to stop — all progress is already saved to disk.")
    print("=" * 68, flush=True)

    if not args.no_browser:
        threading.Timer(0.4, lambda: webbrowser.open(url)).start()

    def _handle_sigterm(_signum, _frame):
        threading.Thread(target=server.shutdown, daemon=True).start()

    try:
        signal.signal(signal.SIGTERM, _handle_sigterm)
    except (ValueError, OSError):
        pass

    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nStopping server. Your progress is safely stored in progress.json.")
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
