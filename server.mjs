#!/usr/bin/env node
/**
 * Zero-dependency Node.js ESM fallback server for the Android Launcher Guide.
 * Mirrors server.py flags, allowlisted static serving, and atomic progress.json saves.
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

const ROOT_DIR = path.dirname(fileURLToPath(import.meta.url));
const MAX_BODY_BYTES = 512 * 1024;
const ALLOWLISTED_FILES = new Set(['index.html', 'styles.css', 'app.js']);
const SENSITIVE_FILES = new Set([
  'server.py',
  'server.mjs',
  'start_guide.command',
  'start_guide.sh',
  'progress.json',
  'progress.backup.json',
  '.gitignore',
]);

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

function parseArgs(argv) {
  const opts = {
    host: '127.0.0.1',
    port: 8765,
    strictPort: false,
    dataFile: path.join(ROOT_DIR, 'progress.json'),
    noBrowser: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--host' && i + 1 < argv.length) {
      opts.host = argv[++i];
    } else if (arg === '--port' && i + 1 < argv.length) {
      opts.port = Number.parseInt(argv[++i], 10);
    } else if (arg === '--strict-port') {
      opts.strictPort = true;
    } else if (arg === '--data-file' && i + 1 < argv.length) {
      opts.dataFile = path.resolve(argv[++i]);
    } else if (arg === '--no-browser') {
      opts.noBrowser = true;
    }
  }
  return opts;
}

function backupPathFor(dataFile) {
  const parsed = path.parse(dataFile);
  return path.join(parsed.dir, `${parsed.name}.backup${parsed.ext || '.json'}`);
}

function readJsonObject(filePath) {
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    const data = JSON.parse(raw);
    if (data && typeof data === 'object' && !Array.isArray(data)) {
      return data;
    }
  } catch {
    return null;
  }
  return null;
}

function loadProgress(dataFile) {
  if (fs.existsSync(dataFile)) {
    const parsed = readJsonObject(dataFile);
    if (parsed !== null) return parsed;
  }
  const bkp = backupPathFor(dataFile);
  if (fs.existsSync(bkp)) {
    const parsed = readJsonObject(bkp);
    if (parsed !== null) return parsed;
  }
  return {};
}

function saveProgress(dataFile, payload) {
  const updatedAt = new Date().toISOString();
  payload.schemaVersion = 1;
  payload.updatedAt = updatedAt;
  const content = `${JSON.stringify(payload, null, 2)}\n`;
  const dir = path.dirname(dataFile);
  fs.mkdirSync(dir, { recursive: true });

  if (fs.existsSync(dataFile) && readJsonObject(dataFile) !== null) {
    try {
      fs.copyFileSync(dataFile, backupPathFor(dataFile));
    } catch {
      // Ignore backup copy failure
    }
  }

  const tmpFile = path.join(
    dir,
    `.${path.basename(dataFile)}.${process.pid}.${Date.now()}.tmp`
  );
  let fd;
  try {
    fd = fs.openSync(tmpFile, 'w');
    fs.writeSync(fd, content, 0, 'utf8');
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    fs.renameSync(tmpFile, dataFile);
  } catch (err) {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch {}
    }
    try { fs.unlinkSync(tmpFile); } catch {}
    throw err;
  }
  return updatedAt;
}

function sendJson(res, status, obj) {
  const body = Buffer.from(JSON.stringify(obj), 'utf8');
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Length': String(body.length),
  });
  res.end(body);
}

function resolveStaticFile(pathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return { status: 400, file: null };
  }
  if (decoded.includes('\0') || decoded.includes('\\') || decoded.includes('..')) {
    return { status: 403, file: null };
  }
  const rel = decoded === '/' ? 'index.html' : decoded.replace(/^\/+/, '');
  const parts = rel.split('/').filter(Boolean);
  if (!parts.length || parts.some((p) => p === '.' || p === '..')) {
    return { status: 403, file: null };
  }

  let candidate = null;
  if (parts.length === 1 && ALLOWLISTED_FILES.has(parts[0])) {
    candidate = path.resolve(ROOT_DIR, parts[0]);
  } else if (parts[0] === 'assets' && parts.length >= 2) {
    const assetsRoot = path.resolve(ROOT_DIR, 'assets');
    if (fs.existsSync(assetsRoot) && fs.statSync(assetsRoot).isDirectory()) {
      const target = path.resolve(ROOT_DIR, ...parts);
      if (target.startsWith(assetsRoot + path.sep)) {
        candidate = target;
      }
    }
  } else {
    if (SENSITIVE_FILES.has(rel) || rel.startsWith('.git') || rel.startsWith('tests/')) {
      return { status: 403, file: null };
    }
    return { status: 404, file: null };
  }

  if (!candidate || !candidate.startsWith(path.resolve(ROOT_DIR) + path.sep)) {
    return { status: 403, file: null };
  }
  if (!fs.existsSync(candidate) || !fs.statSync(candidate).isFile()) {
    return { status: 404, file: null };
  }
  return { status: 200, file: candidate };
}

function openBrowser(url) {
  try {
    if (process.platform === 'win32') {
      spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore' }).unref();
    } else if (process.platform === 'darwin') {
      spawn('open', [url], { detached: true, stdio: 'ignore' }).unref();
    } else {
      spawn('xdg-open', [url], { detached: true, stdio: 'ignore' }).unref();
    }
  } catch {
    // Browser launch is optional
  }
}

function createServer(dataFile) {
  return http.createServer((req, res) => {
    const urlObj = new URL(req.url || '/', 'http://127.0.0.1');
    const pathname = urlObj.pathname;

    if (req.method === 'OPTIONS' && pathname === '/api/progress') {
      res.writeHead(204, {
        Allow: 'GET, POST, OPTIONS',
        'Cache-Control': 'no-store',
        'Content-Length': '0',
      });
      res.end();
      return;
    }

    if (req.method === 'GET' && pathname === '/api/health') {
      sendJson(res, 200, {
        ok: true,
        runtime: 'node',
        storageFile: path.basename(dataFile),
        hasSavedProgress: fs.existsSync(dataFile),
      });
      return;
    }

    if (req.method === 'GET' && pathname === '/api/progress') {
      sendJson(res, 200, loadProgress(dataFile));
      return;
    }

    if (req.method === 'POST' && pathname === '/api/progress') {
      const lengthHeader = req.headers['content-length'];
      if (lengthHeader !== undefined) {
        const declared = Number.parseInt(String(lengthHeader), 10);
        if (Number.isNaN(declared) || declared < 0) {
          sendJson(res, 400, { error: 'Invalid Content-Length header' });
          return;
        }
        if (declared > MAX_BODY_BYTES) {
          sendJson(res, 413, { error: 'Payload exceeds 512 KB limit' });
          return;
        }
      }

      const chunks = [];
      let total = 0;
      let aborted = false;

      req.on('data', (chunk) => {
        if (aborted) return;
        total += chunk.length;
        if (total > MAX_BODY_BYTES) {
          aborted = true;
          sendJson(res, 413, { error: 'Payload exceeds 512 KB limit' });
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });

      req.on('end', () => {
        if (aborted) return;
        let parsed;
        try {
          parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        } catch {
          sendJson(res, 400, { error: 'Invalid UTF-8 JSON body' });
          return;
        }
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          sendJson(res, 400, { error: 'Progress payload must be a JSON object' });
          return;
        }
        try {
          const updatedAt = saveProgress(dataFile, parsed);
          sendJson(res, 200, { ok: true, updatedAt });
        } catch (err) {
          sendJson(res, 500, { error: `Failed to write progress file: ${err.message}` });
        }
      });
      return;
    }

    if (pathname.startsWith('/api/')) {
      sendJson(res, 404, { error: 'Unknown API endpoint' });
      return;
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      sendJson(res, 405, { error: 'Method not allowed' });
      return;
    }

    const result = resolveStaticFile(pathname);
    if (!result.file) {
      sendJson(res, result.status, {
        error: result.status === 403 ? 'Forbidden' : 'Not found',
      });
      return;
    }

    const ext = path.extname(result.file).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    const data = fs.readFileSync(result.file);
    res.writeHead(200, {
      'Content-Type': contentType,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Length': String(data.length),
    });
    if (req.method === 'HEAD') {
      res.end();
    } else {
      res.end(data);
    }
  });
}

function listenWithFallback(server, host, startPort, strictPort) {
  const maxAttempts = strictPort ? 1 : 16;
  return new Promise((resolve, reject) => {
    let attempt = 0;
    const tryListen = () => {
      const port = startPort + attempt;
      const onError = (err) => {
        server.off('listening', onListening);
        if (!strictPort && attempt + 1 < maxAttempts && err.code === 'EADDRINUSE') {
          attempt += 1;
          tryListen();
        } else {
          reject(err);
        }
      };
      const onListening = () => {
        server.off('error', onError);
        resolve(port);
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(port, host);
    };
    tryListen();
  });
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const server = createServer(opts.dataFile);
  let actualPort;
  try {
    actualPort = await listenWithFallback(server, opts.host, opts.port, opts.strictPort);
  } catch (err) {
    console.error(`Error: could not start server on ${opts.host}:${opts.port}: ${err.message}`);
    process.exit(1);
  }

  const url = `http://${opts.host}:${actualPort}/`;
  console.log('====================================================================');
  console.log('  Android Launcher Design & Development Guide — macOS Edition (Node)');
  console.log('====================================================================');
  console.log(`  Open in browser : ${url}`);
  console.log(`  Progress file   : ${opts.dataFile}`);
  console.log('  Press Control+C (Ctrl+C) to stop — all progress is already saved to disk.');
  console.log('====================================================================');

  if (!opts.noBrowser) {
    setTimeout(() => openBrowser(url), 400);
  }

  const shutdown = () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 2000).unref();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main();
