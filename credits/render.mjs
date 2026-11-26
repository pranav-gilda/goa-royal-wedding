// Single-process frame-by-frame renderer for credits/index.html (for fast cached parallel renders use pipeline.mjs).
//
//   node credits/render.mjs                         -> video/credits-sample-4k.mp4 (3840x2160, 30 fps, with music)
//   node credits/render.mjs --fps=60 --out=video/x.mp4
//   node credits/render.mjs --scale=1               -> 1920x1080 quick draft
//   node credits/render.mjs --stills=1.5,5.9,8.8    -> PNG stills of those moments (for checking)
//   node credits/render.mjs --no-audio
//   also: --page=roll.html --from=2 --to=5 --crf=14 --audio=path --dir=video/stills --port=9341 --edge=path
//
// Headless Edge lays the page out at 1920x1080 CSS px with deviceScaleFactor=scale (2 -> true 4K, so
// text and vectors are drawn at 4K, not upscaled). Each frame: seek(t) -> screenshot -> ffmpeg stdin.
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { launchEdge, track, killAll, ROOT, FFMPEG, EDGE_PATH } from './lib/edge.mjs';

const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const [k, v] = a.replace(/^--/, '').split('=');
    return [k, v ?? 'true'];
  }),
);
const FPS = Number(args.fps ?? 30);
const SCALE = Number(args.scale ?? 2);
const OUT = resolve(ROOT, args.out ?? `video/credits-sample-${SCALE >= 2 ? '4k' : '1080p'}.mp4`);
const AUDIO = args['no-audio'] ? null : resolve(ROOT, args.audio ?? 'src/assets/music/jahaan-acoustic.mp3');

const edge = await launchEdge({ port: Number(args.port ?? 9341), edgePath: args.edge ?? EDGE_PATH });
const { end: END } = await edge.open(args.page ?? 'index.html', { scale: SCALE });
const shot = (t) => edge.frame(t, { format: 'png' });

if (args.stills) {
  const dir = resolve(ROOT, args.dir ?? 'video/stills');
  mkdirSync(dir, { recursive: true });
  for (const t of args.stills.split(',').map(Number)) {
    const file = resolve(dir, `t${t.toFixed(2)}.png`);
    writeFileSync(file, await shot(t));
    console.log(file);
  }
  await edge.close();
  process.exit(0);
}

const FROM = Number(args.from ?? 0);
const TO = Number(args.to ?? END);
const DUR = TO - FROM;
const frames = Math.round(DUR * FPS);
mkdirSync(dirname(OUT), { recursive: true });
if (existsSync(OUT)) rmSync(OUT);

const useAudio = AUDIO && existsSync(AUDIO);
const ffArgs = [
  '-y', '-hide_banner', '-loglevel', 'error',
  '-f', 'image2pipe', '-framerate', String(FPS), '-c:v', 'png', '-i', '-',
  ...(useAudio ? ['-ss', String(FROM), '-i', AUDIO] : []),
  '-map', '0:v', ...(useAudio ? ['-map', '1:a'] : []),
  '-t', String(DUR),
  // sRGB screenshots -> BT.709 video, tagged so TVs/projectors show the colours as designed
  '-vf', 'scale=out_color_matrix=bt709:out_range=tv:flags=lanczos+accurate_rnd+full_chroma_int,format=yuv420p,setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709:range=tv',
  '-c:v', 'libx264', '-preset', 'slow', '-crf', String(args.crf ?? 14), '-tune', 'film',
  '-profile:v', 'high', '-level:v', SCALE >= 2 ? '5.2' : '4.2',
  '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv',
  ...(useAudio
    ? ['-af', `afade=t=in:st=0:d=0.8,afade=t=out:st=${Math.max(0, DUR - 1.8)}:d=1.8`, '-c:a', 'aac', '-b:a', '256k']
    : []),
  '-movflags', '+faststart', OUT,
];
const ff = track(spawn(FFMPEG, ffArgs, { stdio: ['pipe', 'inherit', 'inherit'] }));
const ffDone = new Promise((res, rej) => ff.on('close', (c) => (c === 0 ? res() : rej(new Error(`ffmpeg exited ${c}`)))));

const t0 = Date.now();
for (let i = 0; i < frames; i++) {
  const png = await shot(FROM + i / FPS);
  if (!ff.stdin.write(png)) await new Promise((r) => ff.stdin.once('drain', r));
  if (i % FPS === 0 || i === frames - 1) {
    const el = (Date.now() - t0) / 1000;
    process.stdout.write(`frame ${i + 1}/${frames}  ${el.toFixed(0)}s elapsed, ~${((el / (i + 1)) * (frames - i - 1)).toFixed(0)}s left\n`);
  }
}
ff.stdin.end();
await ffDone;
await edge.close();
killAll();
console.log(`done: ${OUT} (${frames} frames @ ${FPS} fps, ${1920 * SCALE}x${1080 * SCALE})`);
process.exit(0);
