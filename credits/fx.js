// Shared look-and-feel effects for the credits pages. Everything is a pure function of time.
//   FX.DRAFT ............ true with ?draft=1 (skips grain for fast draft renders)
//   FX.grain(canvas) .... film grain; noise is generated ONCE, each frame draws it at a seeded offset
//   FX.projector(...) ... old film projector: lamp warm-up flicker, frame roll, gate weave, scratches, dust, splice
(function () {
  const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
  const lerp = (a, b, u) => a + (b - a) * u;
  function rng(seed) {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  // smooth 1-D noise in [-1, 1]
  function noise1(seed) {
    const r = rng(seed), v = Array.from({ length: 512 }, () => r() * 2 - 1);
    return (x) => {
      const i = Math.floor(x), f = x - i, u = f * f * (3 - 2 * f);
      return lerp(v[i & 511], v[(i + 1) & 511], u);
    };
  }

  const DRAFT = new URLSearchParams(location.search).has('draft');
  const PAD = 384;

  function grain(cv, W, H, DPR) {
    cv.width = W * DPR; cv.height = H * DPR;
    const ctx = cv.getContext('2d');
    if (DRAFT) { cv.style.display = 'none'; return () => {}; }
    const src = document.createElement('canvas');
    src.width = cv.width + PAD; src.height = cv.height + PAD;
    const sctx = src.getContext('2d'), img = sctx.createImageData(src.width, src.height), d = img.data;
    const r = rng(99);
    for (let i = 0; i < d.length; i += 4) {
      const v = 128 + ((r() + r()) / 2 - 0.5) * 170;
      d[i] = d[i + 1] = d[i + 2] = v; d[i + 3] = 255;
    }
    sctx.putImageData(img, 0, 0);
    return (t) => {
      const fr = rng(Math.round(t * 1000) + 7);
      const ox = Math.floor(fr() * PAD), oy = Math.floor(fr() * PAD), flip = fr() < 0.5;
      ctx.setTransform(flip ? -1 : 1, 0, 0, 1, flip ? cv.width : 0, 0);
      ctx.drawImage(src, ox, oy, cv.width, cv.height, 0, 0, cv.width, cv.height);
      ctx.setTransform(1, 0, 0, 1, 0, 0);
    };
  }

  // Old projector look over one scene. `local` = seconds since the scene started, `len` = scene length.
  // Draws an overlay into ctx (CSS px space; caller sets DPR transform) and returns the gate transform
  // to apply to the scene content: { dx, dy, rot } in CSS px / degrees.
  const weaveX = noise1(501), weaveY = noise1(502), weaveR = noise1(503);
  function projector(ctx, W, H, local, len, o = {}) {
    const FILM_FPS = o.filmFps ?? 18;
    const f = Math.floor(local * FILM_FPS);               // film frame index: effects step like a real projector
    const r = rng(f * 7919 + 13);
    const lt = f / FILM_FPS;
    const splice = o.splice ?? len * 0.52;                // one splice jump partway through
    const warm = clamp(lt / 0.9);                         // lamp warm-up
    const ending = clamp((lt - (len - 0.7)) / 0.7);       // run-out flicker

    // exposure flicker (1 = normal). Wild while the lamp warms up and at run-out, a gentle shimmer otherwise.
    let exposure = 1 + (r() - 0.5) * 0.07;
    if (warm < 1) exposure = r() < 0.18 * (1 - warm) ? 0.05 : lerp(0.35 + r() * 0.9, exposure, warm);
    if (ending > 0) exposure *= 1 - ending * (r() < 0.3 ? 0.6 : 0.15);
    const atSplice = lt >= splice && lt < splice + 2 / FILM_FPS;
    if (atSplice) exposure = 1.35;

    // gate weave, stepped per film frame
    let dx = weaveX(lt * 2.2) * 1.6, dy = weaveY(lt * 1.7) * 2.2;
    const rot = weaveR(lt * 1.3) * 0.06;
    // frame roll while the projector catches its loop, and a jolt at the splice
    let rollY = 0;
    const rollA = 0.32, rollB = 0.78;
    if (lt >= rollA && lt < rollB) {
      const u = (lt - rollA) / (rollB - rollA);
      rollY = -(1 - u * u) * H * 0.55;
    }
    if (atSplice) dy += 16;
    const roll = rollY;

    ctx.clearRect(0, 0, W, H);
    // lamp falloff: hot centre, warm dark corners
    const vg = ctx.createRadialGradient(W / 2, H * 0.48, H * 0.25, W / 2, H / 2, H * 1.05);
    vg.addColorStop(0, 'rgba(40,24,8,0)');
    vg.addColorStop(1, `rgba(34,20,6,${0.5 + (r() - 0.5) * 0.04})`);
    ctx.fillStyle = vg;
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = 'rgba(150,100,40,0.06)';             // aged-print warmth
    ctx.fillRect(0, 0, W, H);
    if (exposure < 1) { ctx.fillStyle = `rgba(6,4,2,${clamp(1 - exposure)})`; ctx.fillRect(0, 0, W, H); }
    if (exposure > 1) { ctx.fillStyle = `rgba(255,246,226,${clamp((exposure - 1) * 0.9)})`; ctx.fillRect(0, 0, W, H); }
    if (rollY < 0) {                                      // the frame line rolling through
      ctx.fillStyle = '#050302';
      ctx.fillRect(0, H + rollY, W, 60);
    }

    // scratches: one long-lived scratch that drifts, plus brief random ones
    const scratch = (x, alpha, light, wob) => {
      ctx.beginPath();
      for (let y = 0; y <= H; y += 40) ctx.lineTo(x + Math.sin(y * 0.01 + wob) * 2.5, y);
      ctx.strokeStyle = light ? `rgba(255,252,240,${alpha})` : `rgba(28,20,12,${alpha})`;
      ctx.lineWidth = 1.6 + r() * 1.2;
      ctx.stroke();
    };
    const longOn = (lt > len * 0.18 && lt < len * 0.45) || (lt > len * 0.66 && lt < len * 0.84);
    if (longOn && r() < 0.85) scratch(W * (0.28 + 0.03 * Math.sin(lt * 0.9)) + (r() - 0.5) * 3, 0.32, true, lt);
    const steady = lt > 1.5 && lt < len - 0.7;
    const n = r() < (steady ? 0.12 : 0.35) ? 1 + Math.floor(r() * 2) : 0;
    for (let i = 0; i < n; i++) scratch(r() * W, steady ? 0.08 + r() * 0.14 : 0.15 + r() * 0.25, r() < 0.6, r() * 6);

    // dust and the odd hair, one film frame each
    const specks = Math.floor(r() * 4);
    for (let i = 0; i < specks; i++) {
      ctx.fillStyle = r() < 0.75 ? `rgba(20,14,8,${0.45 + r() * 0.4})` : `rgba(255,250,236,${0.4 + r() * 0.3})`;
      ctx.beginPath();
      ctx.ellipse(r() * W, r() * H, 1.6 + r() * 4.5, 1.6 + r() * 3, r() * Math.PI, 0, Math.PI * 2);
      ctx.fill();
    }
    if (r() < 0.06) {
      const x = r() * W, y = r() * H;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.bezierCurveTo(x + 30 * r(), y + 40, x - 40 * r(), y + 70, x + 20, y + 110 * (0.5 + r()));
      ctx.strokeStyle = 'rgba(20,14,8,0.55)';
      ctx.lineWidth = 1.6;
      ctx.stroke();
    }
    return { dx, dy, rot, roll };
  }

  window.FX = { DRAFT, grain, projector, rng };
})();
