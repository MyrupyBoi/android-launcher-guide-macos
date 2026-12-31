# Android Launcher Design & Development Guide (macOS Edition)

A self-paced, interactive study guide for **designing** (UX, ergonomics, grids, wallpapers, adaptive icons, Material You) and **building** (Kotlin + Jetpack Compose) a real custom Android launcher (**PulseLauncher**) on **macOS** (Apple Silicon or Intel) using Android Studio and Terminal (`zsh`).

Every section takes **90 minutes or less**, has **no assigned dates or deadlines**, and includes:
1. **Learn** — Plain-English concepts, analogies, tables, code examples, and two interactive sandboxes.
2. **Practise** — Step-by-step hands-on tasks in `~/dev/PulseLauncher` with expandable worked answers and macOS tips.
3. **Review** — Section recap, expandable self-check Q&A, review confirmation tick, and persistent personal notes.

*(Companion macOS edition of [MyrupyBoi/android-launcher-guide](https://github.com/MyrupyBoi/android-launcher-guide).)*

---

## Quick Start on macOS (Persistent Progress)

To save all progress between sessions — **even after restarting or shutting down your Mac, clearing browser data, or switching browsers** — run the included local server:

- **Finder (easiest):** Double-click **`start_guide.command`**
  - *Downloaded as a ZIP?* If macOS Gatekeeper warns the first time, right-click `start_guide.command` → **Open** → **Open**.
  - *Permission denied?* Run `chmod +x start_guide.command start_guide.sh` once in Terminal.
- **Terminal (`zsh`):** Run `./start_guide.sh`
- **Direct Python 3:** `python3 server.py`
- **Direct Node.js fallback:** `node server.mjs`

The launcher prefers Homebrew Python (`/opt/homebrew/bin/python3` or `/usr/local/bin/python3`), avoids triggering the empty `/usr/bin/python3` Xcode Command Line Tools popup when Homebrew Python or Node is installed, and falls back seamlessly to `node server.mjs`. It opens `http://127.0.0.1:8765/` in your default browser (if port 8765 is busy, it picks the next free port up to 8780).

### How Persistence Works
- Both `server.py` and `server.mjs` bind strictly to `127.0.0.1` and serve only the guide frontend files (`index.html`, `styles.css`, `app.js`).
- Every checkbox tick, review completion, typed section note, flashcard mark/order, theme preference, and summary-mode toggle is sent to `POST /api/progress` and written atomically to **`progress.json`** on disk (temp file + `fsync` + atomic rename), with a rolling **`progress.backup.json`**.
- Pressing `Control+C` (`Ctrl+C`) or shutting down your Mac leaves `progress.json` safely on disk. The next time you run `start_guide.command` or `./start_guide.sh`, everything resumes right where you left off.
- You can also use **Export JSON** / **Import JSON** in the guide header to back up or move your progress to another Mac.
- If you open `index.html` directly without starting the server, changes fall back to browser `localStorage` and automatically sync up into `progress.json` the next time you run the server.

---

## macOS Notes (Apple Silicon & Intel)

- **Project location:** Use `~/dev/PulseLauncher` — outside iCloud-synced `Desktop` and `Documents` folders so Gradle caches stay fast and unlocked.
- **Emulator ABI & acceleration:** macOS accelerates emulators automatically via Apple's built-in `Hypervisor.framework`. Choose **`arm64-v8a`** system images on Apple Silicon (M1–M4) Macs and **`x86_64`** on Intel Macs.
- **SDK path & `adb`:** Add `$HOME/Library/Android/sdk/platform-tools` to `~/.zshrc` (or install with `brew install --cask android-platform-tools`).
- **Real phones:** No OEM USB drivers are required on macOS — connect with a data-capable USB-C cable or Wireless Debugging.
- **Keystore `keytool`:** Included in Android Studio's bundled JBR at `"/Applications/Android Studio.app/Contents/jbr/Contents/Home/bin/keytool"`.

---

## Curriculum Overview (12 Sections, All ≤ 90 Minutes)

| # | Phase | Topic | Time Budget |
|---|-------|-------|-------------|
| 1 | Foundations & Setup | macOS Dev Environment & How Android Launchers Work | 85 min (30 / 45 / 10) |
| 2 | Foundations & Setup | Kotlin & Jetpack Compose Essentials for Launchers | 85 min (35 / 40 / 10) |
| 3 | Foundations & Setup | Becoming a Real Home Screen: Manifest, Intents & Lifecycle (+ Interactive Simulator) | 90 min (35 / 40 / 15) |
| 4 | UX & Visual Design | Launcher UX Design: Ergonomics, Grids & Mental Models (+ Live Design Playground) | 80 min (35 / 35 / 10) |
| 5 | UX & Visual Design | Visual Design: Wallpapers, Scrims, Adaptive Icons & Material You | 85 min (35 / 40 / 10) |
| 6 | Core Engineering | Discovering, Caching & Launching Installed Apps | 90 min (35 / 45 / 10) |
| 7 | Core Engineering | App Drawer, Instant Search & Gesture Navigation | 90 min (35 / 45 / 10) |
| 8 | Core Engineering | Home Screen Grid, Dock, Folders & Drag-and-Drop | 90 min (35 / 45 / 10) |
| 9 | Core Engineering | Persisting Layout, Preferences & Backup/Restore | 85 min (30 / 45 / 10) |
| 10 | System & Polish | App Widgets, Notification Badges & Icon Packs | 90 min (35 / 45 / 10) |
| 11 | System & Polish | Performance, 120fps Fluidity & Battery Efficiency | 85 min (35 / 40 / 10) |
| 12 | System & Polish | Testing, Accessibility, Edge Cases & Shipping Your Launcher | 85 min (30 / 45 / 10) |

Plus **3 stretch challenges**, **42 filterable flashcards**, and a **38-term glossary**.

---

## Server CLI Options

Both `server.py` and `server.mjs` support:
- `--host` (default `127.0.0.1`)
- `--port` (default `8765`)
- `--strict-port` (fail instead of trying the next port if busy)
- `--data-file <path>` (default `./progress.json`)
- `--no-browser` (don't auto-open the browser)

## Running the Automated Tests

```zsh
python3 -m unittest discover -s tests -v
```
