// Preview player shared by index.html and roll.html (never active in ?render mode).
//   click anywhere ........ play / pause          double-click ...... restart from 0
//   bottom bar ............ play/pause, restart, scrubber, time, music on/off, loop
//   keys .................. Space play/pause · R restart · ←/→ ±1 s (Shift = 1 frame) · M music · L loop
//   URL ................... ?t=4.5 open paused at 4.5 s · ?autoplay (start playing silently)
(function () {
  const css = `
  #pl-bar { position: fixed; left: 50%; bottom: 14px; transform: translateX(-50%); z-index: 10;
    display: flex; align-items: center; gap: 10px; padding: 8px 12px; border-radius: 12px;
    background: rgba(20,16,12,.82); color: #eadfcb; font: 13px/1 system-ui, sans-serif;
    box-shadow: 0 4px 18px rgba(0,0,0,.5); backdrop-filter: blur(6px); transition: opacity .35s;
    width: min(760px, calc(100vw - 32px)); user-select: none; }
  #pl-bar.hide { opacity: 0; pointer-events: none; }
  #pl-bar button { all: unset; cursor: pointer; min-width: 30px; height: 30px; border-radius: 8px;
    display: grid; place-items: center; font-size: 15px; color: #f3e6c8; }
  #pl-bar button:hover { background: rgba(255,255,255,.1); }
  #pl-bar button.off { opacity: .4; }
  #pl-bar input[type=range] { flex: 1; accent-color: #d9a250; min-width: 60px; }
  #pl-time { font-variant-numeric: tabular-nums; min-width: 92px; text-align: right; opacity: .85; }
  #pl-big { position: fixed; inset: 0; display: grid; place-items: center; pointer-events: none; z-index: 9; }
  #pl-big span { font: 600 15px system-ui, sans-serif; letter-spacing: .08em; color: #f3e6c8;
    background: rgba(0,0,0,.55); padding: 14px 22px; border-radius: 999px; transition: opacity .3s; }
  #hint { display: none !important; }`;

  window.startPlayer = function ({ end, drawFrame, audioSrc, fps = 30, start, note = '' }) {
    const params = new URLSearchParams(location.search);
    document.head.insertAdjacentHTML('beforeend', `<style>${css}</style>`);
    document.body.insertAdjacentHTML('beforeend', `
      <div id="pl-big"><span>▶ CLICK TO PLAY · DOUBLE-CLICK TO RESTART</span></div>
      <div id="pl-bar">
        <button id="pl-play" title="Play / pause (Space)">▶</button>
        <button id="pl-restart" title="Restart (R or double-click)">⟲</button>
        <input id="pl-scrub" type="range" min="0" max="${end}" step="0.001" value="0">
        <span id="pl-time">0.00 / ${end.toFixed(2)}</span>
        <button id="pl-music" title="Music on/off (M)">♪</button>
        <button id="pl-loop" title="Loop (L)" class="off">∞</button>
        ${note ? `<span style="color:#ffb27a">${note}</span>` : ''}
      </div>`);
    const $ = (id) => document.getElementById(id);
    const audio = audioSrc ? new Audio(audioSrc) : null;
    let t = start ?? (params.has('t') ? parseFloat(params.get('t')) || 0 : 0);
    t = Math.min(end, Math.max(0, t));
    let playing = false, music = !!audio, loop = false, wall0 = 0, t0 = 0, scrubbing = false;

    const syncAudio = () => {
      if (!audio) return;
      if (playing && music) {
        audio.currentTime = t;
        audio.play().catch(() => {});
      } else audio.pause();
    };
    const render = () => {
      drawFrame(t);
      if (!scrubbing) $('pl-scrub').value = t;
      $('pl-time').textContent = `${t.toFixed(2)} / ${end.toFixed(2)}`;
      $('pl-play').textContent = playing ? '❚❚' : '▶';
      $('pl-music').classList.toggle('off', !music);
      $('pl-loop').classList.toggle('off', !loop);
      $('pl-big').firstElementChild.style.opacity = playing || t > 0 ? 0 : 1;
    };
    const play = () => {
      if (t >= end - 1e-3) t = 0;
      playing = true; wall0 = performance.now(); t0 = t; syncAudio(); render();
    };
    const pause = () => { playing = false; syncAudio(); render(); };
    const toggle = () => (playing ? pause() : play());
    const restart = () => { t = 0; play(); };
    const seekTo = (nt) => {
      t = Math.min(end, Math.max(0, nt)); wall0 = performance.now(); t0 = t;
      if (playing) syncAudio();
      render();
    };

    // stage clicks: single = toggle, double = restart (the dblclick's two clicks cancel out first)
    const onStage = (e) => !e.target.closest('#pl-bar');
    addEventListener('click', (e) => { if (onStage(e)) toggle(); });
    addEventListener('dblclick', (e) => { if (onStage(e)) restart(); });
    $('pl-play').onclick = toggle;
    $('pl-restart').onclick = restart;
    $('pl-music').onclick = () => { music = !music; syncAudio(); render(); };
    $('pl-loop').onclick = () => { loop = !loop; render(); };
    const scrub = $('pl-scrub');
    scrub.oninput = () => { scrubbing = true; seekTo(parseFloat(scrub.value)); };
    scrub.onchange = () => { scrubbing = false; };
    addEventListener('keydown', (e) => {
      const step = e.shiftKey ? 1 / fps : 1;
      if (e.code === 'Space') { e.preventDefault(); toggle(); }
      else if (e.key === 'r' || e.key === 'R') restart();
      else if (e.key === 'ArrowRight') seekTo(t + step);
      else if (e.key === 'ArrowLeft') seekTo(t - step);
      else if (e.key === 'm' || e.key === 'M') $('pl-music').onclick();
      else if (e.key === 'l' || e.key === 'L') $('pl-loop').onclick();
    });

    // auto-hide the bar while playing and the mouse is still
    let idle;
    const wake = () => {
      $('pl-bar').classList.remove('hide');
      clearTimeout(idle);
      idle = setTimeout(() => playing && $('pl-bar').classList.add('hide'), 2200);
    };
    addEventListener('mousemove', wake);
    wake();

    const tick = () => {
      if (playing) {
        t = t0 + (performance.now() - wall0) / 1000;
        if (t >= end) {
          if (loop) { t = 0; t0 = 0; wall0 = performance.now(); syncAudio(); }
          else { t = end; playing = false; syncAudio(); wake(); }
        }
        render();
      }
      requestAnimationFrame(tick);
    };
    render();
    if (params.has('autoplay')) play();
    tick();
  };
})();
