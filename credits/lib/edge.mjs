// Headless Edge over CDP: launch, load a credits page, seek(t), screenshot. Shared by render.mjs and pipeline.mjs.
//
//   const edge = await launchEdge({ port: 9400, label: 'w1' });
//   const info = await edge.open('roll.html', { scale: 2, query: { draft: 1 } });  // waits for window.READY
//   const png  = await edge.frame(1.5);                                            // seek + screenshot
//   await edge.close();
//
// Every Edge (and any child registered with track()) is killed with `taskkill /T /F` when the process exits,
// on Ctrl-C, and on an uncaught error, so no headless Edge is left holding a port or profile.
import { spawn, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { resolve, dirname, isAbsolute } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const CREDITS_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const ROOT = resolve(CREDITS_DIR, '..');
export const EDGE_PATH = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
export const FFMPEG = resolve(ROOT, '.venv/Lib/site-packages/imageio_ffmpeg/binaries/ffmpeg-win-x86_64-v7.1.exe');
const NET_CACHE = resolve(CREDITS_DIR, '.cache', 'net');
const NET_CACHE_HOSTS = ['fonts.googleapis.com', 'fonts.gstatic.com'];

// ---------- teardown ----------
const live = new Map();       // pid -> child, for everything that must die with us
const closing = new Set();    // pending Edge.close() promises
const taskkillArgs = (pids) => ['/T', '/F', ...pids.flatMap((p) => ['/pid', String(p)])];
export function killPids(pids) {
  const list = [...pids].filter(Boolean);
  if (!list.length) return;
  try { execFileSync('taskkill', taskkillArgs(list), { stdio: 'ignore' }); } catch {}
}
const killPidsAsync = (pids) => new Promise((r) => {
  const k = spawn('taskkill', taskkillArgs(pids), { stdio: 'ignore' });
  k.on('exit', r); k.on('error', r);
});
/** Synchronous last-resort kill of every tracked process tree that is still running (exit / Ctrl-C / crash). */
export function killAll() {
  killPids([...live.values()].filter((c) => c.exitCode === null && c.signalCode === null).map((c) => c.pid));
  live.clear();
}
/** Wait for Edge instances that are still shutting down (call before process.exit to skip the slow sync kill). */
export async function settle() { await Promise.allSettled([...closing]); }
/** Kill this child process tree when we exit. Returns the child. */
export function track(child) {
  hookExit();
  live.set(child.pid, child);
  child.once('exit', () => live.delete(child.pid));
  return child;
}
let hooked = false;
function hookExit() {
  if (hooked) return;
  hooked = true;
  process.on('exit', killAll);
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGBREAK', 'SIGHUP']) {
    process.on(sig, () => { console.error(`\n${sig}: stopping`); killAll(); process.exit(130); });
  }
  process.on('uncaughtException', (e) => { console.error(e); killAll(); process.exit(1); });
  process.on('unhandledRejection', (e) => { console.error(e); killAll(); process.exit(1); });
}

// ---------- helpers ----------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export async function waitFor(fn, ms, what, { every = 100, fatal } = {}) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    const f = fatal?.();
    if (f) throw new Error(f);
    try { const v = await fn(); if (v) return v; } catch {}
    await sleep(every);
  }
  throw new Error(`timed out waiting for ${what}`);
}

const claimed = new Set();
async function portBusy(port) {
  try {
    await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(400) });
    return true;  // something (a stale Edge?) answers there
  } catch { return false; }
}
/** First port >= start that nobody in this process claimed and nothing answers on. */
async function claimPort(start) {
  for (let p = start; p < start + 200; p++) {
    if (claimed.has(p)) continue;
    claimed.add(p);
    if (!(await portBusy(p))) return p;
  }
  throw new Error(`no free DevTools port from ${start}`);
}

// ---------- Edge ----------
export async function launchEdge({ port = 9400, edgePath = EDGE_PATH, label = '', profile, onConsole, extraArgs = [], unpaced = false } = {}) {
  hookExit();
  port = await claimPort(port);
  // The profile is kept between runs (per port), so Google Fonts stay in its HTTP cache.
  profile ??= resolve(tmpdir(), `credits-edge-profile-${port}`);
  const proc = spawn(
    edgePath,
    [
      '--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`,
      '--hide-scrollbars', '--mute-audio', '--force-color-profile=srgb',
      '--disable-background-timer-throttling', '--disable-renderer-backgrounding',
      '--disable-backgrounding-occluded-windows', '--run-all-compositor-stages-before-draw',
      '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-component-update',
      '--disable-sync', '--disable-features=Translate,msEdgeSidebarV2,EdgeCollections',
      // pages draw local images into canvases and read them back (getImageData); without this every
      // file:// URL is its own origin and the canvas is tainted
      '--allow-file-access-from-files',
      // No 60 Hz pacing: seek()'s double-rAF and the screenshot no longer wait for vsync. 2.5x faster per
      // frame at 1080p (120 -> 48 ms), and the captured frames are byte-identical to vsync'd ones.
      ...(unpaced ? ['--disable-gpu-vsync', '--disable-frame-rate-limit'] : []),
      ...extraArgs,
      'about:blank',
    ],
    { stdio: 'ignore' },
  );
  track(proc);
  let exitedCode = null;
  proc.once('exit', (c) => { exitedCode = c ?? 'signal'; });
  const fatal = () => (exitedCode !== null ? `Edge exited (${exitedCode}) before DevTools came up on port ${port}` : null);

  const target = await waitFor(async () => {
    const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    return list.find((t) => t.type === 'page');
  }, 30000, `Edge DevTools on port ${port}`, { every: 100, fatal });

  const edge = new Edge({ proc, port, profile, label, onConsole });
  await edge.connect(target.webSocketDebuggerUrl);
  return edge;
}

const seenMessages = new Set();

export class Edge {
  constructor({ proc, port, profile, label, onConsole }) {
    Object.assign(this, { proc, port, profile, label });
    this.nextId = 0;
    this.pending = new Map();
    this.onConsole = onConsole ?? ((kind, msg) => {
      // A page can log the same warning every frame and in every worker; print each distinct message once.
      if (seenMessages.has(msg)) return;
      seenMessages.add(msg);
      console.error(`${this.label ? `[${this.label}] ` : ''}page ${kind}: ${msg}`);
    });
  }

  async connect(url) {
    const ws = (this.ws = new WebSocket(url));
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error(`CDP connect failed on port ${this.port}`)); });
    ws.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.method === 'Fetch.requestPaused') {
        this.serveCached(m.params);
      } else if (m.method === 'Runtime.exceptionThrown') {
        const d = m.params.exceptionDetails;
        this.lastError = { at: Date.now(), msg: (d.exception?.description ?? d.text).split('\n')[0] };
        this.onConsole('error', d.exception?.description ?? d.text);
      } else if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') {
        this.onConsole('console', m.params.args.map((a) => a.value ?? a.description).join(' '));
      }
      if (m.id && this.pending.has(m.id)) {
        const { res, rej, method } = this.pending.get(m.id);
        this.pending.delete(m.id);
        m.error ? rej(new Error(`${method}: ${m.error.message}`)) : res(m.result);
      }
    };
    ws.onclose = () => {
      for (const { rej, method } of this.pending.values()) rej(new Error(`${method}: Edge connection closed`));
      this.pending.clear();
      this.closed = true;
    };
    await this.send('Page.enable', {}, { timeout: 15000 });
    await this.send('Runtime.enable', {}, { timeout: 15000 });
    // Google Fonts come from a local copy (credits/.cache/net), fetched once: page loads don't wait on the
    // network, renders work offline, and a font update upstream can't silently change cached chunks.
    await this.send('Fetch.enable', { patterns: NET_CACHE_HOSTS.map((h) => ({ urlPattern: `https://${h}/*` })) }, { timeout: 15000 });
  }

  async serveCached({ requestId, request }) {
    try {
      const file = resolve(NET_CACHE, createHash('sha1').update(request.url).digest('hex'));
      let entry;
      if (existsSync(file)) entry = JSON.parse(readFileSync(file, 'utf8'));
      else {
        const r = await fetch(request.url, { headers: { 'user-agent': request.headers['User-Agent'] ?? 'Mozilla/5.0' } });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        entry = { type: r.headers.get('content-type') ?? 'application/octet-stream', body: Buffer.from(await r.arrayBuffer()).toString('base64') };
        mkdirSync(NET_CACHE, { recursive: true });
        const tmp = `${file}.${process.pid}.${this.port}.tmp`;
        writeFileSync(tmp, JSON.stringify(entry));
        try { renameSync(tmp, file); } catch {}  // another worker may have just stored it
      }
      await this.send('Fetch.fulfillRequest', {
        requestId, responseCode: 200, body: entry.body,
        responseHeaders: [{ name: 'Content-Type', value: entry.type }, { name: 'Access-Control-Allow-Origin', value: '*' }],
      });
    } catch {
      this.send('Fetch.continueRequest', { requestId }).catch(() => {});
    }
  }

  /** One CDP call. Every call has a deadline: a wedged tab must fail (and be replaced), never hang the run. */
  send(method, params = {}, { timeout = 60000 } = {}) {
    if (this.closed) return Promise.reject(new Error(`${method}: Edge connection closed`));
    return new Promise((res, rej) => {
      const id = ++this.nextId;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        rej(new Error(`${method}: no reply from Edge (port ${this.port}) in ${timeout / 1000}s`));
      }, timeout);
      const done = (fn) => (v) => { clearTimeout(timer); fn(v); };
      this.pending.set(id, { res: done(res), rej: done(rej), method });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate(expression, opts) {
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, opts);
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  }

  /** Load a page (path relative to credits/ or absolute) at 1920x1080 CSS px * scale; waits for window.READY. */
  async open(page, { scale = 1, query = {}, timeout = 60000 } = {}) {
    const file = isAbsolute(page) ? page : resolve(CREDITS_DIR, page);
    const qs = new URLSearchParams({ render: '1', ...Object.fromEntries(Object.entries(query).filter(([, v]) => v != null && v !== false)) });
    const url = `${pathToFileURL(file).href}?${qs}`;
    this.scale = scale;
    this.page = null;
    this.lastError = null;
    await this.send('Emulation.setDeviceMetricsOverride', { width: 1920, height: 1080, deviceScaleFactor: scale, mobile: false }, { timeout: 15000 });
    await this.send('Page.navigate', { url }, { timeout: 20000 });
    // A reply-less poll counts as "not ready yet"; three in a row means the tab is wedged.
    let silent = 0;
    await waitFor(
      // (Edge upper-cases the drive letter in file URLs, so compare case-insensitively)
      () => this.evaluate(`location.href.toLowerCase() === ${JSON.stringify(url.toLowerCase())} && window.READY === true`, { timeout: 5000 })
        .then((v) => { silent = 0; return v; }, (e) => { if (/no reply/.test(e.message)) silent++; throw e; }),
      timeout, `${page} READY (fonts + textures)`,
      {
        every: 50,
        fatal: () => (this.closed ? 'Edge closed'
          : silent >= 3 ? `tab on port ${this.port} stopped answering`
          // an uncaught error during boot that isn't followed by READY within 5 s is what broke the page
          : this.lastError && Date.now() - this.lastError.at > 5000 ? `${page} threw during load: ${this.lastError.msg}`
          : null),
      },
    );
    this.page = page;
    return this.evaluate(`({
      end: window.T?.end,
      segments: window.SEGMENTS ?? null,
      styleDeps: window.STYLE_DEPS ?? null,
      audio: window.AUDIO ?? null,
    })`);
  }

  seek(t) { return this.evaluate(`seek(${t})`); }

  /**
   * Screenshot of the current frame. format 'png' (lossless) | 'jpeg' | 'webp'.
   * width: output width in px (default 1920*scale); the browser scales, so a 1280-px still costs no extra pass.
   */
  async shot({ format = 'png', quality, width } = {}) {
    const params = { format, fromSurface: true, optimizeForSpeed: true };
    if (quality != null && format !== 'png') params.quality = quality;
    // clip.scale multiplies deviceScaleFactor, so divide it out to land on `width` device px
    if (width) params.clip = { x: 0, y: 0, width: 1920, height: 1080, scale: width / (1920 * (this.scale ?? 1)) };
    const { data } = await this.send('Page.captureScreenshot', params);
    return Buffer.from(data, 'base64');
  }

  async frame(t, opts) { await this.seek(t); return this.shot(opts); }

  /**
   * Shut this Edge down without blocking: ask it to quit over CDP, taskkill the tree only if it lingers.
   * Safe to call twice; callers needn't await it (settle() does, before exit).
   */
  close() {
    if (this.closing) return this.closing;
    const p = this.proc;
    const gone = () => p.exitCode !== null || p.signalCode !== null;
    this.closing = (async () => {
      const exited = gone() ? Promise.resolve() : new Promise((r) => p.once('exit', r));
      if (!this.closed) await this.send('Browser.close', {}, { timeout: 2000 }).catch(() => {});
      try { this.ws?.close(); } catch {}
      this.closed = true;
      const quit = await Promise.race([exited.then(() => true), sleep(4000).then(() => false)]);
      if (!quit && !gone()) await killPidsAsync([p.pid]);
      live.delete(p.pid);
      claimed.delete(this.port);
    })();
    closing.add(this.closing);
    this.closing.finally(() => closing.delete(this.closing));
    return this.closing;
  }
}
