// Fast, cached, parallel renders of the credits pages. See credits/README.md.
//
//   node credits/pipeline.mjs <sheet|draft|final|master> [--page=roll.html | --film[=credits/film.json]]
//        [--only=id,id] [--workers=N] [--no-audio] [--audio=path] [--split=seconds] [--venue1080] [--watch]
//
// Each page exposes window.SEGMENTS = [{ id, start, end, key, still? }] (contiguous), window.STYLE_DEPS and
// optionally window.AUDIO = { src, start }. Segments are cut into chunks of at most --split seconds, each
// cached in credits/.cache/<preset>/<hash>.mp4 (hash = page + style deps + assets/, the segment key and the
// files it names, frame range, fps, scale, draft, encoder settings). Uncached chunks are rendered by a pool of
// headless Edge instances (one ffmpeg each); then all chunks - of one page, or of every page in film.json -
// are stream-copied together, the music is muxed on, and the result's frames and timestamps are checked.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync, mkdirSync, readFileSync, writeFileSync, renameSync, rmSync, readdirSync, statSync, copyFileSync, watch,
} from 'node:fs';
import { availableParallelism } from 'node:os';
import { resolve, basename, extname, relative, dirname } from 'node:path';
import { launchEdge, track, killAll, settle, CREDITS_DIR, ROOT, FFMPEG } from './lib/edge.mjs';

const VERSION = 1; // bump to invalidate every cache entry
const argv = process.argv.slice(2);
const args = Object.fromEntries(argv.filter((a) => a.startsWith('--')).map((a) => {
  const [k, ...v] = a.slice(2).split('=');
  return [k, v.length ? v.join('=') : 'true'];
}));
const PRESET = argv.find((a) => !a.startsWith('--'));
const FILM = args.film ? resolve(ROOT, args.film === 'true' ? 'credits/film.json' : args.film) : null;
const WORKERS = Math.max(1, Number(args.workers ?? Math.min(5, Math.floor(availableParallelism() / 2))));
const ONLY = args.only ? args.only.split(',').map((s) => s.trim()).filter(Boolean) : null;
const NO_AUDIO = Boolean(args['no-audio'] || ONLY);
// default track: the full Jahaan (Acoustic). The site's 76 s clip (src/assets/music/jahaan-acoustic.mp3) is this song from 0:23,
// so starting at 23 s keeps every earlier render's music identical while leaving room for a longer film.
const DEFAULT_AUDIO = resolve(ROOT, args.audio ?? 'credits/assets/jahaan-full.mp3');
const DEFAULT_START = args.audio ? 0 : 23.0;
const PORT0 = Number(args.port ?? 9400);
const VIDEO_DIR = resolve(ROOT, 'video');
const AUDIO_EXT = /\.(m4a|mp3|wav|aac|ogg|flac|opus)$/i;

// sRGB screenshots -> BT.709 video, tagged so TVs/projectors show the colours as designed (same as render.mjs)
const VF = 'scale=out_color_matrix=bt709:out_range=tv:flags=lanczos+accurate_rnd+full_chroma_int,format=yuv420p,'
  + 'setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709:range=tv';
const COLOR = ['-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv'];
// JPEG screenshots are BT.601 full-range YCbCr. Convert to RGB explicitly and accurately first: swscale won't
// convert matrices YUV -> YUV, and its default auto-conversion is ~0.5-1/255 dark. With this, JPEG q100 lands
// within ~1/255 of the PNG on paper/gold/salmon after the BT.709 chain.
const JPEG_IN = 'scale=in_color_matrix=bt601:in_range=pc:flags=accurate_rnd+full_chroma_int+full_chroma_inp,format=gbrp';
const vfFor = (capture) => (capture.format === 'png' ? VF : `${JPEG_IN},${VF}`);
const PRESETS = {
  sheet: { scale: 1, draft: false },
  draft: {
    scale: 1, fps: 15, draft: true, split: 2,
    capture: { format: 'jpeg', quality: 92 },
    enc: ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '22', '-profile:v', 'high', '-level:v', '4.2'],
  },
  // 4K, fast: JPEG q100 frames (2.3x faster to capture than PNG; 44-51 dB vs PNG) into NVENC on the RTX GPU.
  final: {
    scale: 2, fps: 30, draft: false, split: 1,
    capture: { format: 'jpeg', quality: 100 },
    enc: ['-c:v', 'h264_nvenc', '-preset', 'p7', '-tune', 'hq', '-rc', 'vbr', '-cq', '16', '-b:v', '0',
      '-spatial-aq', '1', '-temporal-aq', '1', '-profile:v', 'high', '-level:v', '5.2', '-g', '60'],
  },
  // 4K, best: lossless PNG frames into x264 slow (about 1-5 frames/s on this laptop): the overnight export.
  master: {
    scale: 2, fps: 30, draft: false, split: 1,
    capture: { format: 'png' },
    enc: ['-c:v', 'libx264', '-preset', 'slow', '-crf', '14', '-tune', 'film', '-profile:v', 'high', '-level:v', '5.2'],
  },
};
const P = PRESETS[PRESET];
if (!P) {
  console.error('usage: node credits/pipeline.mjs <sheet|draft|final|master> [--page=roll.html | --film] [--only=id,id] [--workers=N] [--no-audio] [--audio=path] [--split=s] [--watch]');
  process.exit(2);
}
if (FILM && ONLY) { console.error('--only works with --page, not --film'); process.exit(2); }
const SPLIT = Number(args.split ?? P.split ?? 0); // max seconds per chunk inside a segment; 0 = one chunk per segment
const QUERY = { draft: P.draft ? 1 : null };

const CACHE = resolve(CREDITS_DIR, '.cache', PRESET);
mkdirSync(CACHE, { recursive: true });
mkdirSync(VIDEO_DIR, { recursive: true });
// only the finished film (final/master of film.json) lands in video/; drafts, sheets and single-page renders go to video/work/
const WORK_DIR = resolve(VIDEO_DIR, 'work');
mkdirSync(WORK_DIR, { recursive: true });

const sha1 = (...parts) => {
  const h = createHash('sha1');
  for (const p of parts) h.update(typeof p === 'string' ? p : Buffer.isBuffer(p) ? p : JSON.stringify(p)).update('\0');
  return h.digest('hex');
};
const secs = (ms) => `${(ms / 1000).toFixed(1)}s`;
const rel = (p) => relative(ROOT, p).replace(/\\/g, '/');
const pad = (s, n) => String(s).padEnd(n);
const base = (page) => basename(page, extname(page));
const isFile = (p) => { try { return statSync(p).isFile(); } catch { return false; } };

function ffmpeg(ffArgs, { input } = {}) {
  return new Promise((res, rej) => {
    const ff = track(spawn(FFMPEG, ffArgs, { stdio: [input ? 'pipe' : 'ignore', 'pipe', 'pipe'] }));
    let out = '', err = '';
    ff.stdout.on('data', (d) => (out += d));
    ff.stderr.on('data', (d) => (err += d));
    ff.on('error', rej);
    ff.on('close', (code) => (code === 0 ? res({ out, err }) : rej(new Error(`ffmpeg exited ${code}\n${err.trim().slice(-2000)}`))));
    if (input) input(ff);
  });
}

function cleanStaleTmp() {
  for (const f of readdirSync(CACHE)) {
    if (!f.endsWith('.tmp')) continue;
    const p = resolve(CACHE, f);
    try { if (Date.now() - statSync(p).mtimeMs > 3600e3) rmSync(p); } catch {}
  }
}

/** What to render: one page, or the parts listed in film.json (re-read every run, so --watch sees edits). */
function plan() {
  if (!FILM) {
    const page = args.page ?? 'roll.html';
    return { parts: [page], out: resolve(WORK_DIR, base(page)), name: page };
  }
  const film = JSON.parse(readFileSync(FILM, 'utf8'));
  if (!Array.isArray(film.parts) || !film.parts.length) throw new Error(`${rel(FILM)}: "parts" must list pages`);
  const out = resolve(ROOT, film.out ?? 'video/film');
  const finished = PRESET === 'final' || PRESET === 'master';
  return { parts: film.parts, out: finished ? out : resolve(WORK_DIR, basename(out)), name: rel(FILM) };
}

// ---------- page metadata ----------
/** Files under credits/assets/ (except audio) that pages load by fixed paths: part of every page's style. */
function assetFiles() {
  const dir = resolve(CREDITS_DIR, 'assets');
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true }).map((f) => `assets/${String(f).replace(/\\/g, '/')}`)
    .filter((f) => !AUDIO_EXT.test(f) && isFile(resolve(CREDITS_DIR, f))).sort();
}

// Note: every page hashes all of assets/, so a new file there re-renders the whole film. Files that only one page
// uses (e.g. the signature in credits/sig/) live outside assets/ and are listed in that page's STYLE_DEPS instead.
function pageMeta(page, info, assets) {
  const deps = info.styleDeps ?? [];
  const styleHash = sha1(VERSION, readFileSync(resolve(CREDITS_DIR, page)), ...[...deps, ...assets].flatMap((d) => {
    const f = resolve(CREDITS_DIR, d);
    return [d, isFile(f) ? readFileSync(f) : 'missing'];
  }));
  let segments = info.segments;
  if (!Array.isArray(segments) || !segments.length) {
    console.warn(`  ! ${page} has no window.SEGMENTS; rendering it whole, keyed on the page + credits.js`);
    const cj = resolve(CREDITS_DIR, 'credits.js');
    segments = [{ id: 'all', start: 0, end: info.end, key: sha1(existsSync(cj) ? readFileSync(cj) : '') }];
  }
  for (let i = 0; i < segments.length; i++) {
    const s = segments[i];
    if (!(s.end > s.start)) throw new Error(`${page} segment ${s.id}: end ${s.end} <= start ${s.start}`);
    if (i && Math.abs(s.start - segments[i - 1].end) > 1e-6) console.warn(`  ! ${page}: gap/overlap between ${segments[i - 1].id} and ${s.id}`);
  }
  if (Math.abs(segments.at(-1).end - info.end) > 1e-6) console.warn(`  ! ${page}: last segment ends at ${segments.at(-1).end}, T.end is ${info.end}`);
  // A key holds image paths (e.g. 'logos/x.png'), not bytes: fold in the bytes of every local file it names,
  // so swapping a logo re-renders just its segment.
  const named = new Set();
  segments = segments.map((s) => {
    const key = String(s.key);
    const files = [...new Set(key.match(/[A-Za-z0-9_\-./]+\.[A-Za-z0-9]{2,5}/g) ?? [])].filter((p) => isFile(resolve(CREDITS_DIR, p)));
    files.forEach((f) => named.add(f));
    return files.length ? { ...s, key: sha1(key, ...files.flatMap((f) => [f, readFileSync(resolve(CREDITS_DIR, f))])) } : s;
  });
  // Music: the page's own window.AUDIO = { src, start } (src relative to credits/), else the default track.
  const audio = info.audio?.src
    ? { src: resolve(CREDITS_DIR, info.audio.src), start: Number(info.audio.start ?? 0), explicitStart: info.audio.start != null,
      fadeOut: Array.isArray(info.audio.fadeOut) ? info.audio.fadeOut.map(Number) : null }
    : { src: DEFAULT_AUDIO, start: DEFAULT_START };
  if (!isFile(audio.src)) { console.warn(`  ! ${page}: no audio file at ${rel(audio.src)}; silence`); audio.src = null; }
  return { page, styleHash, segments, deps: [...deps], named: [...named], end: info.end, audio };
}

// ---------- worker pool ----------
// `first` is the already-open probe Edge; more are launched only while there is work left for them.
// Each job names its page; a worker reloads only when its next job is on another page.
async function runPool(first, jobs, nWorkers, doJob) {
  const queue = [...jobs];
  const edges = new Set([first]);
  let failed = null, done = 0, finish, stopped = false;
  const allDone = new Promise((res, rej) => (finish = { res, rej }));
  const openWorker = async (i) => {
    // Under load a fresh Edge occasionally comes up with a tab that never answers; give it a second go.
    for (let attempt = 1; ; attempt++) {
      const e = await launchEdge({ port: PORT0 + i, label: `w${i + 1}` });
      edges.add(e);
      try {
        if (!stopped && queue.length) await e.open(queue[0].page, { scale: P.scale, query: QUERY });
        if (stopped) throw new Error('pool finished');  // came up too late: don't leak it
        return e;
      } catch (err) {
        edges.delete(e);
        e.close();
        if (attempt >= 2 || !queue.length) throw err;
      }
    }
  };
  const work = async (edge, i) => {
    while (queue.length && !failed) {
      const job = queue.shift();
      try {
        if (edge.page !== job.page) await edge.open(job.page, { scale: P.scale, query: QUERY });
        await doJob(edge, job);
        if (++done === jobs.length) finish.res();
      } catch (e) {
        if (job.tries++ >= 1 || failed) { failed = e; finish.rej(e); return; }
        console.warn(`  ! [w${i + 1}] ${job.id}: ${e.message.split('\n')[0]} -> retrying on a fresh Edge`);
        edges.delete(edge);
        edge.close();
        queue.unshift(job);
        try { edge = await openWorker(i); } catch (err) { console.warn(`  ! [w${i + 1}] gave up: ${err.message.split('\n')[0]}`); return; }
      }
    }
  };
  for (const j of jobs) j.tries = 0;
  const runners = [work(first, 0)];
  const tLaunch = Date.now();
  const extra = Math.min(nWorkers, jobs.length) - 1;
  const ready = [];
  for (let i = 1; i <= extra; i++) {
    runners.push((async () => {
      let e;
      try { e = await openWorker(i); } catch (err) {
        // a worker that can't start just means fewer workers; the others carry on
        if (queue.length) console.warn(`  ! [w${i + 1}] could not start: ${err.message.split('\n')[0]}`);
        return;
      }
      ready.push(Date.now() - tLaunch);
      if (ready.length === extra) console.log(`  (extra workers ready after ${ready.map((ms) => secs(ms)).join(' ')})`);
      await work(e, i);
    })());
  }
  // Done when every job is done, or when every runner has stopped (all workers lost) - whichever is first.
  // Workers still starting up are not waited for; closing them below unblocks them.
  Promise.all(runners).then(() => (done < jobs.length && !failed
    ? finish.rej(new Error(`${jobs.length - done} job(s) left but no worker could run them`)) : null));
  try { await allDone; } finally {
    stopped = true;
    for (const e of edges) e.close();  // shuts down in the background; settle() waits before exit
  }
}

// ---------- chunks ----------
async function renderChunk(edge, c) {
  const t0 = Date.now();
  const tmp = `${c.file}.tmp`;
  const { capture } = P;
  await ffmpeg([
    '-y', '-hide_banner', '-loglevel', 'error',
    '-f', 'image2pipe', '-framerate', String(P.fps), '-c:v', capture.format === 'png' ? 'png' : 'mjpeg', '-i', '-',
    '-an', '-vf', vfFor(capture), ...P.enc, ...COLOR, '-f', 'mp4', tmp,
  ], {
    input: async (ff) => {
      let broken = null;
      ff.stdin.on('error', (e) => (broken = e));
      const closed = new Promise((r) => ff.once('close', r));
      try {
        for (let f = c.f0; f < c.f1 && !broken; f++) {
          const img = await edge.frame(f / P.fps, capture);
          if (!ff.stdin.write(img)) {
            let onDrain;
            await Promise.race([new Promise((r) => ff.stdin.once('drain', (onDrain = r))), closed]);
            ff.stdin.off('drain', onDrain);
          }
        }
      } finally { ff.stdin.end(); }
    },
  });
  renameSync(tmp, c.file);
  const s = (Date.now() - t0) / 1000;
  console.log(`  [${edge.label}] ${pad(c.id, 18)} ${c.range}  ${pad(c.f1 - c.f0, 4)} fr  rendered in ${s.toFixed(1)}s (${((c.f1 - c.f0) / s).toFixed(1)} fps)`);
}

async function verify(file, expected) {
  // One pass: decode every frame (-f null) and list every packet's timestamps (framemd5, stream copy).
  const { out, err } = await ffmpeg([
    '-hide_banner', '-nostdin', '-i', file,
    '-map', '0:v:0', '-f', 'null', '-',
    '-map', '0:v:0', '-c', 'copy', '-f', 'framemd5', 'pipe:1',
  ]);
  const decoded = Number([...err.matchAll(/frame=\s*(\d+)/g)].at(-1)?.[1] ?? NaN);
  const pts = [];
  let dur = null;
  for (const line of out.split('\n')) {
    if (!line || line.startsWith('#')) continue;
    const [, , p, d] = line.split(',').map((x) => Number(x.trim()));
    pts.push(p);
    dur ??= d;
  }
  pts.sort((a, b) => a - b);
  const problems = [];
  if (decoded !== expected) problems.push(`decoded ${decoded} frames, expected ${expected}`);
  if (pts.length !== expected) problems.push(`${pts.length} packets, expected ${expected}`);
  for (let i = 1; i < pts.length; i++) {
    const step = pts[i] - pts[i - 1];
    if (step !== dur) { problems.push(`timestamp step ${step} (expected ${dur}) at packet ${i}`); if (problems.length > 5) break; }
  }
  return { decoded, packets: pts.length, problems };
}

// ---------- music ----------
// Every part's music is loudness-normalised to one target (EBU R128 two-pass loudnorm, linear gain), so a quiet
// tune followed by a loud one doesn't jump at the join.
const LOUD = { I: -14, TP: -1.5, LRA: 11 };
const AUDIO_DIR = resolve(CREDITS_DIR, '.cache', 'audio');
const cutChain = (s) => `aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,`
  + `apad=whole_dur=${s.dur},atrim=duration=${s.dur},asetpts=PTS-STARTPTS`;
const srcHash = new Map();
const hashOf = (f) => { if (!srcHash.has(f)) srcHash.set(f, sha1(readFileSync(f))); return srcHash.get(f); };

/**
 * Group parts into music tracks: consecutive parts with the same audio src play it as ONE continuous track,
 * each part continuing where the previous left off (its offset = the sum of the earlier parts' lengths), unless
 * the page sets window.AUDIO.start explicitly. Part lengths are frame-exact, so the music stays in sync.
 */
function audioTracks(parts) {
  const tracks = [];
  let t = 0;
  for (const p of parts) {
    const prev = tracks.at(-1);
    if (prev && p.audio.src && prev.src === p.audio.src && !p.audio.explicitStart) {
      p.trackAt = prev.start + prev.dur;
      prev.dur += p.dur;
      prev.parts.push(p);
    } else {
      p.trackAt = p.audio.start;
      tracks.push({ src: p.audio.src, start: p.audio.start, dur: p.dur, parts: [p] });
    }
    p.filmAt = t;
    t += p.dur;
  }
  return tracks;
}

/** Pass 1 of loudnorm on one track's cut of its file. Cached per (audio file bytes, start, length). */
async function measureLoudness(s) {
  if (!s.src) return null;
  const file = resolve(AUDIO_DIR, `loud-${sha1(hashOf(s.src), s.start, s.dur, LOUD)}.json`);
  if (existsSync(file)) return JSON.parse(readFileSync(file, 'utf8'));
  const { err } = await ffmpeg(['-hide_banner', '-nostdin', '-ss', String(s.start), '-i', s.src, '-vn',
    '-af', `${cutChain(s)},loudnorm=I=${LOUD.I}:TP=${LOUD.TP}:LRA=${LOUD.LRA}:print_format=json`, '-f', 'null', '-']);
  const m = JSON.parse(err.slice(err.lastIndexOf('{'), err.lastIndexOf('}') + 1));
  mkdirSync(AUDIO_DIR, { recursive: true });
  writeFileSync(file, JSON.stringify(m));
  return m;
}

/**
 * Where the picture fades to black at the end of a part, measured on its last ~4 s of rendered frames: from the
 * last frame still at the shot's level to the first black frame (or the part's end). Returns [start, dur] in
 * part seconds, or null if the part doesn't end (nearly) black.
 */
async function pictureFadeOut(p) {
  const fps = P.fps, win = Math.round(4 * fps);
  const tail = p.chunks.filter((c) => c.f1 > p.chunks.at(-1).f1 - win);
  const list = resolve(CACHE, `fade-${process.pid}.txt`);
  writeFileSync(list, tail.map((c) => `file '${c.file.replace(/\\/g, '/')}'`).join('\n') + '\n');
  let out;
  try {
    ({ out } = await ffmpeg(['-hide_banner', '-v', 'error', '-f', 'concat', '-safe', '0', '-i', list, '-vf',
      'scale=480:-2,signalstats,metadata=print:key=lavfi.signalstats.YAVG:file=-', '-an', '-f', 'null', '-']));
  } finally { rmSync(list, { force: true }); }
  const y = [...out.matchAll(/YAVG=([0-9.]+)/g)].map((m) => Number(m[1]));
  const n = y.length, BLACK = 16.6;
  if (!n || y[n - 1] > 22) return null;               // doesn't end (nearly) black: no picture fade
  let b = n;                                          // first frame of the trailing black (n: the fade runs to the end)
  while (b > 0 && y[b - 1] <= BLACK) b--;
  // the shot's level before the fade: median of the window's first half (robust to grain flicker)
  const first = y.slice(0, Math.max(1, Math.floor(n / 2))).sort((p, q) => p - q);
  const level = first[Math.floor(first.length / 2)];
  const margin = Math.max(0.5, 0.05 * (level - 16));
  let a = Math.min(b, n - 1);
  while (a > 0 && y[a - 1] < level - margin) a--;    // back up to the last frame still at the shot's level
  const t0 = p.frames - n;                            // frame index of y[0] within the part
  const start = (t0 + a) / fps, end = (t0 + b) / fps;
  return end - start >= 0.1 ? [start, end - start] : null;
}

/**
 * One AAC track for the whole output, built from the music tracks (see audioTracks): each cut or padded with
 * silence to its length, loudness-normalised as a whole, faded, and concatenated. Fades only where the track
 * changes and at the very ends. Fade-in: 0.8 s at the start of the film, 0.25 s after a track change.
 * Fade-out of a track: its last page's window.AUDIO.fadeOut = [start, dur] (page seconds) if given; else 1.8 s
 * at the film's end; else that page's own picture fade to black; else 0.25 s. Cached per combination.
 */
async function buildAudio(tracks, loud, bitrate = '256k') {
  const JOIN = 0.25;
  const spec = [];
  for (const [k, tr] of tracks.entries()) {
    const lp = tr.parts.at(-1), off = tr.dur - lp.dur;   // the track's last page starts `off` s into the track
    let fadeOut = lp.audio.fadeOut, how = `${lp.page} AUDIO.fadeOut`;
    if (!fadeOut && k === tracks.length - 1) { fadeOut = [lp.dur - 1.8, 1.8]; how = 'end of film'; }
    if (!fadeOut) { fadeOut = await pictureFadeOut(lp); how = `${lp.page} picture fade`; }
    if (!fadeOut) { fadeOut = [lp.dur - JOIN, JOIN]; how = 'join'; }
    const [fs, fd] = fadeOut;
    spec.push({
      pages: tr.parts.map((p) => p.page), src: tr.src, start: tr.start, dur: tr.dur, loud: loud[k],
      fin: Math.min(k === 0 ? 0.8 : JOIN, tr.dur / 2), fs: Math.max(0, Math.min(off + fs, tr.dur)), fd: Math.max(0.01, fd), how,
    });
  }
  const file = resolve(AUDIO_DIR, `${sha1(`aac${bitrate}48k`, LOUD, ...spec.map((s) => [s.src ? hashOf(s.src) : 'silence', s.start, s.dur, s.loud, s.fin, s.fs, s.fd]))}.m4a`);
  const notes = spec.map((s) => `${s.src ? rel(s.src) : 'silence'} for ${s.pages.join(' + ')}${s.loud ? `: ${Number(s.loud.input_i).toFixed(1)} LUFS -> ${LOUD.I}` : ''}, fade out at ${s.fs.toFixed(2)}+${s.fd.toFixed(2)}s (${s.how})`);
  if (existsSync(file)) return { file, notes };
  mkdirSync(AUDIO_DIR, { recursive: true });
  const inputs = spec.flatMap((s) => (s.src ? ['-ss', String(s.start), '-i', s.src] : ['-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo']));
  const norm = (m) => (m ? `,loudnorm=I=${LOUD.I}:TP=${LOUD.TP}:LRA=${LOUD.LRA}:measured_I=${m.input_i}:measured_TP=${m.input_tp}`
    + `:measured_LRA=${m.input_lra}:measured_thresh=${m.input_thresh}:offset=${m.target_offset}:linear=true,aresample=48000` : '');
  const chains = spec.map((s, k) => `[${k}:a]${cutChain(s)}${norm(s.loud)},atrim=duration=${s.dur},`
    + `afade=t=in:st=0:d=${s.fin},afade=t=out:st=${s.fs}:d=${s.fd}[a${k}]`);
  const graph = `${chains.join(';')};${spec.map((_, k) => `[a${k}]`).join('')}concat=n=${spec.length}:v=0:a=1[aout]`;
  await ffmpeg(['-y', '-hide_banner', '-loglevel', 'error', ...inputs, '-filter_complex', graph, '-map', '[aout]',
    '-c:a', 'aac', '-b:a', bitrate, '-f', 'mp4', `${file}.tmp`]);
  renameSync(`${file}.tmp`, file);
  return { file, notes };
}

/**
 * Venue copy for playback from a laptop over HDMI: the joined final/master re-encoded by NVENC at a steady
 * ~40 Mb/s (High@5.1, any hardware decoder copes), BT.709 tags, AAC 320k, +faststart. --venue1080 adds a
 * 1080p ~16 Mb/s safety copy. Decoding is done on the GPU too (CUDA), with a CPU fallback.
 */
async function writeVenue(src, music, frames, dur, target) {
  const copies = [{ out: `${target.out}-venue.mp4`, vf: null, rate: ['-b:v', '50M', '-maxrate', '70M', '-bufsize', '100M'], level: '5.1' }];
  if (args.venue1080) copies.push({ out: `${target.out}-venue-1080p.mp4`, vf: '1920:1080', rate: ['-b:v', '16M', '-maxrate', '24M', '-bufsize', '32M'], level: '4.2' });
  for (const c of copies) {
    const t = Date.now();
    const tmp = c.out.replace(/\.mp4$/, '.tmp.mp4');
    const enc = (gpu) => [
      '-y', '-hide_banner', '-loglevel', 'error',
      ...(gpu ? ['-hwaccel', 'cuda', '-hwaccel_output_format', 'cuda'] : []), '-i', src,
      ...(music ? ['-i', music] : []), '-map', '0:v', ...(music ? ['-map', '1:a'] : []),
      ...(c.vf ? ['-vf', gpu ? `scale_cuda=${c.vf}:interp_algo=lanczos` : `scale=${c.vf}:flags=lanczos`] : []),
      '-c:v', 'h264_nvenc', '-preset', 'p7', '-tune', 'hq', '-rc', 'vbr', ...c.rate, '-spatial-aq', '1', '-temporal-aq', '1',
      '-profile:v', 'high', '-level:v', c.level, '-g', '60', '-r', String(P.fps), ...COLOR,
      ...(music ? ['-c:a', 'copy'] : []), '-t', String(dur), '-movflags', '+faststart', tmp,
    ];
    try { await ffmpeg(enc(true)); } catch (e) {
      console.warn(`  ! venue: GPU decode failed (${e.message.split('\n')[1] ?? e.message}); decoding on the CPU`);
      await ffmpeg(enc(false));
    }
    const v = await verify(tmp, frames);
    if (v.problems.length) throw new Error(`venue copy ${rel(c.out)}: ${v.problems.join('; ')}`);
    try { renameSync(tmp, c.out); } catch (e) { throw new Error(`could not replace ${rel(c.out)} (open in a player?): ${e.message}`); }
    console.log(`  venue: ${rel(c.out)} ${(statSync(c.out).size / 1e6).toFixed(0)} MB (${(statSync(c.out).size * 8 / dur / 1e6).toFixed(1)} Mb/s), ${v.decoded} frames verified, ${secs(Date.now() - t)}`);
  }
}

async function runVideo(probe, metas, target, t0) {
  const fps = P.fps;
  const film = metas.length > 1;
  // everything that shapes a chunk's bits: the full filter chain, encoder (x264 vs NVENC + options), capture format
  const encKey = { vf: vfFor(P.capture), enc: P.enc, COLOR, capture: P.capture, container: 'mp4' };
  // A long segment is cut into equal parts of at most SPLIT seconds so one long shot doesn't run on one
  // worker. The cut points depend only on the segment (never on --workers), so the cache stays valid.
  const maxLen = SPLIT > 0 ? Math.max(1, Math.round(SPLIT * fps)) : Infinity;
  const parts = metas.map((m) => {
    let segs = m.segments;
    if (ONLY) {
      const unknown = ONLY.filter((id) => !segs.some((s) => s.id === id));
      if (unknown.length) throw new Error(`--only: unknown segment(s) ${unknown.join(', ')}; have ${segs.map((s) => s.id).join(', ')}`);
      segs = segs.filter((s) => ONLY.includes(s.id));
    }
    const chunks = segs.flatMap((s) => {
      const s0 = Math.round(s.start * fps), s1 = Math.round(s.end * fps);
      const n = Math.max(1, Math.ceil((s1 - s0) / maxLen));
      return Array.from({ length: n }, (_, p) => {
        const f0 = s0 + Math.round(((s1 - s0) * p) / n), f1 = s0 + Math.round(((s1 - s0) * (p + 1)) / n);
        const hash = sha1(m.styleHash, s.key, f0, f1, fps, P.scale, P.draft, encKey);
        return {
          page: m.page, id: `${film ? `${base(m.page)}:` : ''}${s.id}${n > 1 ? `.${p + 1}` : ''}`, f0, f1, hash,
          file: resolve(CACHE, `${hash}.mp4`), range: `${pad((f0 / fps).toFixed(2), 6)}-${pad((f1 / fps).toFixed(2), 6)}s`,
        };
      });
    }).filter((c) => c.f1 > c.f0);
    const frames = chunks.reduce((a, c) => a + c.f1 - c.f0, 0);
    return { ...m, chunks, frames, dur: frames / fps };
  });
  const chunks = parts.flatMap((p) => p.chunks);
  // Work queue: grouped by page (so workers rarely reload), longest chunk first within a page.
  const todo = parts.flatMap((p) => p.chunks.filter((c) => !existsSync(c.file)).sort((a, b) => (b.f1 - b.f0) - (a.f1 - a.f0)));
  for (const c of chunks) if (!todo.includes(c)) console.log(`  [--] ${pad(c.id, 18)} ${c.range}  ${pad(c.f1 - c.f0, 4)} fr  cached`);
  // loudness pass 1 runs (or comes from cache) while the frames render
  const tracks = audioTracks(parts);
  const loudness = NO_AUDIO ? null : Promise.all(tracks.map(measureLoudness));
  loudness?.catch(() => {});
  const tRender = Date.now();
  if (todo.length) {
    const n = Math.min(WORKERS, todo.length);
    console.log(`  rendering ${todo.length}/${chunks.length} chunks (${todo.reduce((a, c) => a + c.f1 - c.f0, 0)} frames) on ${n} worker${n > 1 ? 's' : ''}`);
    await runPool(probe, todo, n, renderChunk);
  } else {
    probe.close();
  }
  const renderMs = Date.now() - tRender;

  // join (stream copy) + music
  const tJoin = Date.now();
  const frames = chunks.length ? parts.reduce((a, p) => a + p.frames, 0) : 0;
  const dur = frames / fps;
  const out = `${target.out}-${PRESET}${ONLY ? `-${ONLY.join('+')}` : ''}.mp4`;
  const tmpOut = out.replace(/\.mp4$/, '.tmp.mp4');
  const list = resolve(CACHE, `concat-${process.pid}.txt`);
  writeFileSync(list, chunks.map((c) => `file '${c.file.replace(/\\/g, '/')}'`).join('\n') + '\n');
  const loud = NO_AUDIO ? null : await loudness;
  const music = NO_AUDIO ? null : await buildAudio(tracks, loud);
  try {
    await ffmpeg([
      '-y', '-hide_banner', '-loglevel', 'error',
      '-f', 'concat', '-safe', '0', '-i', list,
      ...(music ? ['-i', music.file] : []),
      '-map', '0:v', ...(music ? ['-map', '1:a'] : []),
      '-c', 'copy', '-t', String(dur), '-movflags', '+faststart', tmpOut,
    ]);
  } finally { rmSync(list, { force: true }); }
  const joinMs = Date.now() - tJoin;

  const tVerify = Date.now();
  const v = await verify(tmpOut, frames);
  const verifyMs = Date.now() - tVerify;
  try { renameSync(tmpOut, out); } catch (e) {
    throw new Error(`could not replace ${rel(out)} (open in a player?): ${e.message}; new file left at ${rel(tmpOut)}`);
  }
  console.log(`  render ${secs(renderMs)}, join ${secs(joinMs)}, verify ${secs(verifyMs)}`);
  if (film) for (const p of parts) console.log(`  part ${pad(p.page, 11)} ${pad(p.filmAt.toFixed(2), 6)}-${pad((p.filmAt + p.dur).toFixed(2), 6)}s  music ${p.audio.src ? `${rel(p.audio.src)} ${p.trackAt.toFixed(2)}-${(p.trackAt + p.dur).toFixed(2)}s` : 'silence'}`);
  if (music) for (const n of music.notes) console.log(`  track ${n}`);
  if (v.problems.length) console.error(`  ! VERIFY FAILED: ${v.problems.join('; ')}`);
  else console.log(`  verified: ${v.decoded} frames decoded = ${dur.toFixed(3)}s x ${fps}, timestamps evenly spaced, no gaps or duplicates`);
  if (!v.problems.length && !ONLY && (PRESET === 'final' || PRESET === 'master')) {
    await writeVenue(out, NO_AUDIO ? null : (await buildAudio(tracks, loud, '320k')).file, frames, dur, target);
  }
  console.log(`${PRESET} ${target.name}: ${chunks.length - todo.length} cached, ${todo.length} rendered | wall ${secs(Date.now() - t0)} -> ${rel(out)}`);
  return !v.problems.length;
}

// ---------- contact sheet ----------
async function runSheet(probe, metas, target, t0) {
  const film = metas.length > 1;
  const items = metas.flatMap((m) => m.segments
    .filter((s) => !ONLY || ONLY.includes(s.id))
    .map((s) => {
      const t = Math.min(s.end - 1e-3, Math.max(s.start, s.still ?? s.start + 0.65 * (s.end - s.start)));
      const hash = sha1(m.styleHash, s.key, t, P.scale, 'still-jpeg-1280-q90');
      return { page: m.page, id: `${film ? `${base(m.page)} ` : ''}${s.id}`, s, t, hash, file: resolve(CACHE, `${hash}.jpg`) };
    }))
    .map((it, i) => ({ ...it, i }));
  const todo = items.filter((it) => !existsSync(it.file));
  const tRender = Date.now();
  if (todo.length) {
    // A still costs ~0.1 s and another Edge ~2 s to start, so extra workers only pay off for many stills.
    const n = Math.min(WORKERS, Math.ceil(todo.length / 12));
    await runPool(probe, todo, n, async (edge, it) => {
      const jpg = await edge.frame(it.t, { format: 'jpeg', quality: 90, width: 1280 });
      writeFileSync(`${it.file}.tmp`, jpg);
      renameSync(`${it.file}.tmp`, it.file);
    });
  } else {
    probe.close();
  }
  console.log(`  stills: ${items.length - todo.length} cached, ${todo.length} rendered in ${secs(Date.now() - tRender)}`);

  // individual 1280-px stills
  const dir = `${target.out}-sheet`;
  mkdirSync(dir, { recursive: true });
  for (const f of readdirSync(dir)) if (f.endsWith('.jpg')) rmSync(resolve(dir, f));
  const safe = (s) => String(s).replace(/[^A-Za-z0-9._-]+/g, '_');
  const stillName = (it) => (/^\d/.test(it.id) ? safe(it.id) : `${String(it.i + 1).padStart(2, '0')}-${safe(it.id)}`);
  for (const it of items) copyFileSync(it.file, resolve(dir, `${stillName(it)}.jpg`));

  // contact sheet ~1600 px wide, labels drawn with drawtext
  const n = items.length;
  const cols = n <= 4 ? n : n <= 9 ? 3 : n <= 16 ? 4 : 5;
  const tileW = Math.floor(1600 / cols / 2) * 2, thumbW = tileW - 8, thumbH = Math.round(thumbW * 9 / 16 / 2) * 2, tileH = thumbH + 34;
  const fs = cols >= 5 ? 13 : 15;
  const font = "fontfile='C\\:/Windows/Fonts/arial.ttf'";
  const label = (it) => `${it.i + 1}  ${it.id}`.replace(/[^A-Za-z0-9 ._()+&-]/g, '_');
  const times = (it) => `${it.s.start.toFixed(2)}-${it.s.end.toFixed(2)}s  @${it.t.toFixed(2)}`;
  const lines = items.map((it, k) => `[${k}:v]scale=${thumbW}:${thumbH},pad=${tileW}:${tileH}:4:4:color=0x181818,`
    + `drawtext=${font}:text='${label(it)}':x=8:y=${thumbH + 10}:fontsize=${fs}:fontcolor=white,`
    + `drawtext=${font}:text='${times(it)}':x=w-tw-8:y=${thumbH + 10}:fontsize=${fs - 1}:fontcolor=0xbbbbbb[t${k}]`);
  if (n === 1) lines.push('[t0]null[out]');
  else {
    const layout = items.map((_, k) => `${(k % cols) * tileW}_${Math.floor(k / cols) * tileH}`).join('|');
    lines.push(`${items.map((_, k) => `[t${k}]`).join('')}xstack=inputs=${n}:layout=${layout}:fill=0x181818[out]`);
  }
  const script = resolve(CACHE, `sheet-${process.pid}.filter`);
  writeFileSync(script, lines.join(';\n'));
  const out = `${target.out}-sheet.jpg`;
  const tTile = Date.now();
  try {
    await ffmpeg([
      '-y', '-hide_banner', '-loglevel', 'error', ...items.flatMap((it) => ['-i', it.file]),
      '-/filter_complex', script, '-map', '[out]', '-frames:v', '1', '-q:v', '3', out,
    ]);
  } finally { rmSync(script, { force: true }); }
  console.log(`  contact sheet built in ${secs(Date.now() - tTile)}`);
  console.log(`sheet ${target.name}: ${n} segments | wall ${secs(Date.now() - t0)} -> ${rel(out)} (+ ${rel(dir)}/)`);
  return true;
}

// ---------- one run ----------
let watched = new Set();
async function runOnce() {
  const t0 = Date.now();
  cleanStaleTmp();
  const target = plan();
  console.log(`\n${PRESET} ${target.name}${ONLY ? ` --only=${ONLY.join(',')}` : ''} (workers ${WORKERS})`);
  for (const p of target.parts) if (!isFile(resolve(CREDITS_DIR, p))) throw new Error(`no such page: credits/${p}`);
  const assets = assetFiles();
  const probe = await launchEdge({ port: PORT0, label: 'w1' });
  try {
    // The probe reads every part's metadata, and stays on as worker 1.
    const metas = [];
    for (const page of target.parts) {
      const m = pageMeta(page, await probe.open(page, { scale: P.scale, query: QUERY }), assets);
      metas.push(m);
      console.log(`  ${page} ready (${secs(Date.now() - t0)}): ${m.segments.length} segments, ${m.end}s, style deps [${m.deps.join(', ')}]`);
    }
    watched = new Set([
      'credits.js', ...assets, ...(FILM ? [rel(FILM).replace(/^credits\//, '')] : []),
      ...metas.flatMap((m) => [m.page, ...m.deps, ...m.named]),
    ].map((f) => f.replace(/\\/g, '/').replace(/^\.\//, '')));
    return PRESET === 'sheet' ? await runSheet(probe, metas, target, t0) : await runVideo(probe, metas, target, t0);
  } finally {
    probe.close();
  }
}

if (!args.watch) {
  let ok = false;
  try { ok = await runOnce(); } catch (e) { console.error(`\nFAILED: ${e.stack ?? e.message}`); }
  await settle();
  killAll();
  process.exit(ok ? 0 : 1);
} else {
  let timer = null, running = false, again = false;
  const go = async () => {
    if (running) { again = true; return; }
    running = true;
    try { await runOnce(); } catch (e) { console.error(`\nFAILED: ${e.message}`); }
    running = false;
    if (again) { again = false; go(); } else console.log(`watching ${[...watched].join(', ')} (Ctrl-C to stop)`);
  };
  watch(CREDITS_DIR, { recursive: true }, (_ev, name) => {
    if (!name) return;
    const f = name.replace(/\\/g, '/');
    if (!watched.has(f) && !f.startsWith('assets/')) return;
    clearTimeout(timer);
    timer = setTimeout(go, 400);
  });
  go();
}
