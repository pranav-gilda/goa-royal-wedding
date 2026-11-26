# Credits: preview and render

**Folders.** `video/` holds only the finished film from `final --film` / `master --film`: `film-venue.mp4`
(play this; 4K, ~47 Mb/s), `film-venue-1080p.mp4` (backup) and `film-final.mp4` (master). Drafts, sheets and
single-page renders go to `video/work/`; older iterations and the reference inputs live in `video/archive/`.
`video/` and `credits/assets/` stay out of git (family photos, signature, licensed tune and painting).

## Preview (in a browser)

Open a page (`dd.html`, `index.html`, `roll.html`) directly. Click = play/pause, double-click or ⟲ = restart.

| URL param  | Effect                                                   |
|------------|----------------------------------------------------------|
| `?t=12`    | freeze at 12 s                                           |
| `?cue=4`   | freeze in the middle of the 4th cue (roll.html)          |
| `?safe`    | show the 90% title-safe frame                            |
| `?draft=1` | skip expensive effects (film grain), as the draft render does |

## Render

```
node credits/pipeline.mjs sheet                       # contact sheet, one still per segment
node credits/pipeline.mjs draft                       # 1080p 15 fps preview video
node credits/pipeline.mjs final                       # 4K 30 fps, fast (GPU)
node credits/pipeline.mjs master                      # 4K 30 fps, best quality (CPU, overnight)
   --page=index.html     one page (default roll.html)
   --film                every page in credits/film.json, in order, as one video (or --film=path.json)
   --only=04-names,05-list   just these segments of --page (no music) -> video/work/roll-draft-04-names+05-list.mp4
   --workers=N           parallel Edge instances (default min(5, cores/2); 8 at 4K froze Edge)
   --no-audio | --audio=path   default track for pages without window.AUDIO (src/assets/music/jahaan-acoustic.mp3)
   --split=S             max seconds per chunk (draft 2, final 1; 0 = one chunk per segment)
   --watch               re-run on every save of a page, its STYLE_DEPS, credits.js, assets/, film.json
```

| preset | output | what |
|--------|--------|------|
| `sheet` | `video/work/<page>-sheet.jpg` + `video/work/<page>-sheet/*.jpg` (1280 px) | one still per segment at `SEGMENTS[i].still` (else 65% in), labelled |
| `draft` | `video/work/<page>-draft.mp4` | 1920x1080, 15 fps, `?draft=1`, x264 veryfast crf 22 |
| `final` | `video/work/<page>-final.mp4` | 3840x2160, 30 fps, JPEG q100 frames, NVENC h264 p7 hq cq 16 + spatial/temporal AQ, High@5.2, BT.709 |
| `master` | `video/work/<page>-master.mp4` | 3840x2160, 30 fps, PNG frames, x264 slow crf 14 tune film, High@5.2, BT.709 |

`final` against `master`, scored against the PNG source: 44.4 vs 45.1 dB on the grainy certificate, 51.0 vs 50.2 dB
on a dark DD frame. No difference is visible in 100% crops; only with dark areas boosted 6x does NVENC smooth the
scanline texture a little more. Most of the gap comes from the JPEG capture (44–51 dB vs PNG; colours within
~1/255 except near-black), not from NVENC.

With `--film` the outputs are `<out>-sheet.jpg`, `<out>-draft.mp4` and `<out>-final.mp4`, where `out` comes from film.json:
`{ "parts": ["dd.html", "index.html", "roll.html"], "out": "video/film" }`.

**Music.** A page can name its own track with `window.AUDIO = { src: 'assets/dd-tune.m4a', start: 0, fadeOut: [61.4, 0.8] }`
(`src` is relative to credits/; `fadeOut` is [start, duration] in page seconds). Otherwise it gets the default track.
In a film, consecutive parts with the same `src` play it as one continuous track: each later part picks up
where the previous one stopped, unless it sets `start` itself. Each track is loudness-normalised as a whole
(two-pass EBU R128 loudnorm to -14 LUFS, true peak -1.5 dB; the measurement is cached). Fades happen only where
the track changes (0.25 s in; out over the page's `fadeOut`, else over that page's own picture fade to black,
else 0.25 s), plus 0.8 s in at the start and 1.8 s out at the end. AAC 256k (320k in the venue copy), 48 kHz.

**Venue copy.** `final` and `master` also write `<out>-venue.mp4`: the joined film re-encoded on the GPU at about
40 Mb/s (H.264 High@5.1, 4K30, AAC 320k, +faststart), for playback from a laptop over HDMI. `--venue1080` adds
`<out>-venue-1080p.mp4` at about 16 Mb/s.

`render.mjs` is the old single-process renderer (same flags as before: `--page --scale --fps --from --to --stills --port ...`).

## How caching works

Each page publishes `window.SEGMENTS` (`{ id, start, end, key, still }`) and `window.STYLE_DEPS`. Each segment
is cut into chunks of at most `--split` seconds, and each chunk is stored as
`credits/.cache/<preset>/<sha1>.mp4`. The hash covers:

- the page file, its STYLE_DEPS files and every file in `credits/assets/` except audio (so changing `fx.js` or `assets/engaged.jpeg` re-renders everything)
- the segment's `key` plus the bytes of any local file it names (swap `logos/x.png` and only that card re-renders)
- the frame range, fps, scale, draft flag and the exact capture and encoder settings

credits.js is not hashed as a whole, so editing one cue re-renders only that segment's chunks. Pages are
hashed separately, so in a film, editing dd.html never re-renders index.html. Chunks are written as `.tmp` and
renamed, so a killed run never leaves a broken chunk behind. Every chunk uses the same encoder settings, so
they are joined with `-c copy`, mid-motion as well as on black. The music track is cached too (`.cache/audio`).
Every output is checked: the decoded frame count must equal the sum of the chunks' frames, and the timestamps
must be evenly spaced (no gaps or duplicates). Google Fonts are served from `.cache/net` after the first fetch.
Delete `credits/.cache/` at any time to start clean.

## Typical timings

Measured on this laptop (Core Ultra 7 155H, 22 threads), on AC power with other apps using about half the CPU,
so expect ±2x.

| run | wall |
|-----|------|
| sheet, one page, cold / cached | 2–3 s / 1.5 s |
| sheet, film (dd + index, 9 segments), cold | 3.8 s |
| draft roll.html (40.6 s), cold, 8 workers | 15–17 s |
| draft dd.html (62.2 s), cold | 27 s |
| draft, everything cached (roll / film) | 1.7 s / 3.5 s |
| draft roll.html, one cue edited in credits.js | 5.8 s (2 of 25 chunks re-rendered) |
| draft film, only index.html changed | 16 s |
| final roll.html (40.6 s, 1218 frames), cold, 8 workers, x264 (before NVENC) | ~65 s (17.8 frames/s; 1 worker: 3.9 frames/s) |
| final index.html (17.9 s, 536 frames), cold | 90 s (7.3 frames/s; was 600 s at 0.93 frames/s with PNG + x264) |
| master index.html, cold | ~10 min (x264 slow at 4K is ~1 frame/s on grain) |

Per frame, one Edge takes ~0.13 s at 1080p. A 4K capture takes ~0.5 s as JPEG q100, against 1.1–1.6 s as PNG on
grainy frames. `master` is limited by x264 `-preset slow` (~1 frame/s on grain using every core); `final` moves
the encode to the GPU, so Edge and the CPU colour conversion set its pace. Every chunk's cache key includes the
capture format, the filter chain and the encoder settings, so NVENC and x264 chunks never mix.
