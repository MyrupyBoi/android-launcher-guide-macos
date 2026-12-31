"""Automated tests for server.py, server.mjs, macOS launchers, and index.html integrity."""

from __future__ import annotations

import html.parser
import json
import os
import pathlib
import re
import socket
import subprocess
import sys
import tempfile
import time
import unittest
import urllib.error
import urllib.request

ROOT = pathlib.Path(__file__).resolve().parent.parent


def find_free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


def wait_for_health(base_url: str, timeout: float = 5.0) -> dict:
    deadline = time.time() + timeout
    last_err: Exception | None = None
    while time.time() < deadline:
        try:
            with urllib.request.urlopen(f"{base_url}/api/health", timeout=1.0) as resp:
                return json.loads(resp.read().decode("utf-8"))
        except Exception as err:
            last_err = err
            time.sleep(0.08)
    raise AssertionError(f"Server at {base_url} did not become healthy: {last_err}")


def http_get(url: str) -> tuple[int, dict, bytes]:
    req = urllib.request.Request(url, method="GET")
    try:
        with urllib.request.urlopen(req, timeout=2.0) as resp:
            return resp.status, dict(resp.headers.items()), resp.read()
    except urllib.error.HTTPError as err:
        return err.code, dict(err.headers.items()), err.read()


def http_post(url: str, body: bytes, content_type: str = "application/json") -> tuple[int, bytes]:
    req = urllib.request.Request(
        url,
        data=body,
        method="POST",
        headers={"Content-Type": content_type, "Content-Length": str(len(body))},
    )
    try:
        with urllib.request.urlopen(req, timeout=2.0) as resp:
            return resp.status, resp.read()
    except urllib.error.HTTPError as err:
        return err.code, err.read()


class ServerContractMixin:
    runtime_name: str
    cmd_prefix: list[str]

    def _start_server(self, port: int, data_file: pathlib.Path) -> subprocess.Popen:
        cmd = [
            *self.cmd_prefix,
            "--host",
            "127.0.0.1",
            "--port",
            str(port),
            "--strict-port",
            "--data-file",
            str(data_file),
            "--no-browser",
        ]
        return subprocess.Popen(
            cmd,
            cwd=str(ROOT),
            stdout=subprocess.DEVNULL,
            stderr=subprocess.PIPE,
        )

    def _stop_server(self, proc: subprocess.Popen) -> None:
        if proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(timeout=3.0)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait(timeout=2.0)
        if proc.stderr:
            proc.stderr.close()

    def test_static_health_and_security(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            data_file = pathlib.Path(tmp) / "progress.json"
            port = find_free_port()
            base = f"http://127.0.0.1:{port}"
            proc = self._start_server(port, data_file)
            try:
                health = wait_for_health(base)
                self.assertTrue(health["ok"])
                self.assertEqual(health["runtime"], self.runtime_name)

                for route, expected_ct in [
                    ("/", "text/html"),
                    ("/styles.css", "text/css"),
                    ("/app.js", "application/javascript"),
                ]:
                    status, headers, content = http_get(f"{base}{route}")
                    self.assertEqual(status, 200, route)
                    self.assertIn(expected_ct, headers.get("Content-Type", ""))
                    self.assertGreater(len(content), 100)

                for forbidden in [
                    "/server.py",
                    "/server.mjs",
                    "/start_guide.command",
                    "/start_guide.sh",
                    "/progress.json",
                    "/../LICENSE",
                    "/%2e%2e/LICENSE",
                    "/tests/test_server.py",
                ]:
                    status, _, _ = http_get(f"{base}{forbidden}")
                    self.assertIn(status, (403, 404), f"{forbidden} returned {status}")
            finally:
                self._stop_server(proc)

    def test_progress_persists_across_restart_and_validates(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            data_file = pathlib.Path(tmp) / "progress.json"
            port1 = find_free_port()
            base1 = f"http://127.0.0.1:{port1}"

            proc1 = self._start_server(port1, data_file)
            try:
                wait_for_health(base1)

                status, _, raw = http_get(f"{base1}/api/progress")
                self.assertEqual(status, 200)
                self.assertEqual(json.loads(raw.decode("utf-8")), {})

                # Bad JSON -> 400
                status, _ = http_post(f"{base1}/api/progress", b"{bad json")
                self.assertEqual(status, 400)

                # Non-object JSON -> 400
                status, _ = http_post(f"{base1}/api/progress", b'["not","an","object"]')
                self.assertEqual(status, 400)

                # Oversized body (> 512 KB) -> 413
                big = json.dumps({"pad": "x" * (520 * 1024)}).encode("utf-8")
                status, _ = http_post(f"{base1}/api/progress", big)
                self.assertEqual(status, 413)

                # Valid save #1
                sample1 = {
                    "done": ["s1-c1", "s1-p1"],
                    "known": ["f1"],
                    "theme": "dark",
                    "notes": {"sec-1": "Installed Pixel 8 arm64-v8a emulator on Mac."},
                }
                status, resp_raw = http_post(f"{base1}/api/progress", json.dumps(sample1).encode("utf-8"))
                self.assertEqual(status, 200)
                self.assertTrue(json.loads(resp_raw.decode("utf-8"))["ok"])

                # Valid save #2 (ensures rolling backup is created)
                sample2 = {**sample1, "done": ["s1-c1", "s1-p1", "s1-rev"]}
                status, _ = http_post(f"{base1}/api/progress", json.dumps(sample2).encode("utf-8"))
                self.assertEqual(status, 200)
                self.assertTrue(data_file.exists())
                self.assertTrue((pathlib.Path(tmp) / "progress.backup.json").exists())
            finally:
                self._stop_server(proc1)

            # Brand new process reads persisted progress.json
            port2 = find_free_port()
            base2 = f"http://127.0.0.1:{port2}"
            proc2 = self._start_server(port2, data_file)
            try:
                wait_for_health(base2)
                status, _, raw = http_get(f"{base2}/api/progress")
                self.assertEqual(status, 200)
                loaded = json.loads(raw.decode("utf-8"))
                self.assertEqual(loaded["done"], ["s1-c1", "s1-p1", "s1-rev"])
                self.assertEqual(loaded["known"], ["f1"])
                self.assertEqual(loaded["theme"], "dark")
                self.assertEqual(loaded["notes"]["sec-1"], "Installed Pixel 8 arm64-v8a emulator on Mac.")
                self.assertEqual(loaded["schemaVersion"], 1)
                self.assertIn("updatedAt", loaded)
            finally:
                self._stop_server(proc2)


class TestPythonServer(ServerContractMixin, unittest.TestCase):
    runtime_name = "python"
    cmd_prefix = [sys.executable, str(ROOT / "server.py")]


class TestNodeServer(ServerContractMixin, unittest.TestCase):
    runtime_name = "node"
    cmd_prefix = ["node", str(ROOT / "server.mjs")]


class GuideParser(html.parser.HTMLParser):
    def __init__(self) -> None:
        super().__init__()
        self.ids: list[str] = []
        self.roadmap_secs: list[str] = []
        self.sections: dict[str, dict] = {}
        self.flashcards = 0
        self.glossary_terms = 0
        self._stack: list[tuple[str, dict[str, str]]] = []
        self._active_sec: str | None = None
        self._in_bars = False
        self._in_bar_span = False
        self._bar_buf = ""

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        attr = {k: (v or "") for k, v in attrs}
        if "id" in attr and attr["id"]:
            self.ids.append(attr["id"])

        classes = set(attr.get("class", "").split())

        if tag == "a" and "cell" in classes and "data-sec" in attr:
            self.roadmap_secs.append(attr["data-sec"])

        if tag == "section" and "sec" in classes:
            sec_id = attr.get("id", "")
            self._active_sec = sec_id
            self.sections[sec_id] = {
                "minutes_attr": int(attr.get("data-minutes", "0")),
                "bar_sum": 0,
                "has_concepts": False,
                "has_practice": False,
                "has_review": False,
                "has_check": False,
                "has_rev_tick": False,
                "has_note": False,
            }

        if self._active_sec:
            sec = self.sections[self._active_sec]
            if "concepts" in classes:
                sec["has_concepts"] = True
            if "practice" in classes:
                sec["has_practice"] = True
            if "review-box" in classes:
                sec["has_review"] = True
            if "check" in classes:
                sec["has_check"] = True
            if "bars" in classes:
                self._in_bars = True
            if self._in_bars and tag == "span":
                self._in_bar_span = True
                self._bar_buf = ""
            if tag == "input" and attr.get("type") == "checkbox" and attr.get("id", "").endswith("-rev"):
                sec["has_rev_tick"] = True
            if tag == "textarea" and attr.get("data-note") == self._active_sec:
                sec["has_note"] = True

        if tag == "li" and "data-id" in attr and attr["data-id"].startswith("f"):
            self.flashcards += 1
        if tag == "dt":
            self.glossary_terms += 1

        self._stack.append((tag, attr))

    def handle_data(self, data: str) -> None:
        if self._in_bar_span:
            self._bar_buf += data

    def handle_endtag(self, tag: str) -> None:
        if tag == "span" and self._in_bar_span and self._active_sec:
            m = re.search(r"(\d+)\s*min", self._bar_buf)
            if m:
                self.sections[self._active_sec]["bar_sum"] += int(m.group(1))
            self._in_bar_span = False
            self._bar_buf = ""

        if tag == "div" and self._in_bars:
            self._in_bars = False

        if tag == "section" and self._active_sec:
            self._active_sec = None

        if self._stack:
            self._stack.pop()


class TestGuideStructure(unittest.TestCase):
    def test_index_html_structure_and_time_budgets(self) -> None:
        html_text = (ROOT / "index.html").read_text(encoding="utf-8")
        parser = GuideParser()
        parser.feed(html_text)

        duplicates = sorted({i for i in parser.ids if parser.ids.count(i) > 1})
        self.assertEqual(duplicates, [], f"Duplicate HTML IDs found: {duplicates}")

        expected = [f"sec-{i}" for i in range(1, 13)]
        self.assertEqual(parser.roadmap_secs, expected)
        self.assertEqual(list(parser.sections.keys()), expected)

        for sec_id, info in parser.sections.items():
            self.assertGreater(info["minutes_attr"], 0, sec_id)
            self.assertLessEqual(info["minutes_attr"], 90, f"{sec_id} exceeds 90 min attr")
            self.assertEqual(info["bar_sum"], info["minutes_attr"], sec_id)
            self.assertLessEqual(info["bar_sum"], 90, f"{sec_id} bars sum exceeds 90 min")
            self.assertTrue(info["has_concepts"], f"{sec_id} missing Learn concepts")
            self.assertTrue(info["has_practice"], f"{sec_id} missing Practise block")
            self.assertTrue(info["has_review"], f"{sec_id} missing Review box")
            self.assertTrue(info["has_check"], f"{sec_id} missing Check yourself Q&A")
            self.assertTrue(info["has_rev_tick"], f"{sec_id} missing review completion checkbox")
            self.assertTrue(info["has_note"], f"{sec_id} missing persistent notes textarea")

        date_pattern = re.compile(
            r"\b(January|February|March|April|May|June|July|August|September|October|November|December)\s+20\d\d\b"
        )
        self.assertIsNone(date_pattern.search(html_text), "Found hardcoded calendar date")
        weekday_pattern = re.compile(
            r"\b(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)\s+\d{1,2}\s+(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\b"
        )
        self.assertIsNone(weekday_pattern.search(html_text), "Found hardcoded weekday date")

        self.assertGreaterEqual(parser.flashcards, 40)
        self.assertGreaterEqual(parser.glossary_terms, 30)


class TestMacOSAdaptation(unittest.TestCase):
    def test_launchers_are_macos_only_and_executable(self) -> None:
        for script in ("start_guide.command", "start_guide.sh"):
            path = ROOT / script
            self.assertTrue(path.is_file(), f"Missing {script}")
            self.assertTrue(os.access(path, os.X_OK), f"{script} must be executable")
        for win_script in ("start_guide.bat", "start_guide.ps1"):
            self.assertFalse((ROOT / win_script).exists(), f"{win_script} should not exist in macOS edition")

    def test_no_windows_leftovers_and_macos_content_present(self) -> None:
        forbidden_tokens = [
            "start_guide.bat",
            "start_guide.ps1",
            "gradlew.bat",
            "c:\\dev",
            "powershell",
            "whpx",
            "onedrive",
            "localappdata",
            "select-object",
            "shift+f10",
        ]
        for filename in ("index.html", "app.js", "README.md"):
            content = (ROOT / filename).read_text(encoding="utf-8").lower()
            for token in forbidden_tokens:
                self.assertNotIn(token, content, f"Found Windows leftover '{token}' in {filename}")

        html_text = (ROOT / "index.html").read_text(encoding="utf-8")
        for required in [
            "~/dev/PulseLauncher",
            "./gradlew",
            "Library/Android/sdk",
            "~/.zshrc",
            "Hypervisor.framework",
            "arm64-v8a",
            "Control+R",
            "head -n 40",
            "start_guide.command",
            "start_guide.sh",
        ]:
            self.assertIn(required, html_text, f"Missing macOS token '{required}' in index.html")


if __name__ == "__main__":
    unittest.main()
