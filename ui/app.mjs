// Tape: YouTube in your sidebar, drawn as ASCII, with a glance at agents working elsewhere.
import { html, render, useState, useEffect, useRef, useCallback } from './vendor/preact-htm.mjs'

// ------------------------------------------------------------------ bridge: Orca when inside it, the dev server otherwise
const orca = window.orca && window.orca.plugin ? window.orca : null
const unwrap = (r) => (r && typeof r === 'object' && 'output' in r ? r.output : r)
const bridge = orca
  ? {
      request: (n, i = {}) => orca.plugin.request(n, i, { timeoutMs: 120000 }).then(unwrap),
      on: (n, cb) => { const d = orca.plugin.on(n, cb); return () => d && d.dispose && d.dispose() },
    }
  : (() => {
      const es = new EventSource('/events'), subs = {}
      const on = (n, cb) => { (subs[n] ||= new Set()).add(cb); if (!subs[n].hooked) { subs[n].hooked = true; es.addEventListener(n, (e) => { const d = JSON.parse(e.data); for (const f of subs[n]) f(d) }) } return () => subs[n].delete(cb) }
      const request = async (n, i = {}) => { const r = await fetch('/api/' + n, { method: 'POST', body: JSON.stringify(i) }); const j = await r.json(); if (!r.ok) throw new Error(j.error || 'failed'); return unwrap(j) }
      return { request, on }
    })()

// ------------------------------------------------------------------ helpers
const mmss = (s) => { if (!s && s !== 0) return '--:--'; s = Math.max(0, Math.floor(s)); const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = String(s % 60).padStart(2, '0'); return h ? `${h}:${String(m).padStart(2, '0')}:${x}` : `${m}:${x}` }
const long = (s) => { if (!s) return ''; const h = Math.floor(s / 3600), m = Math.round((s % 3600) / 60); return h ? `${h}h ${String(m).padStart(2, '0')}m` : `${m} min` }
const ago = (t) => { const s = Math.max(0, (Date.now() - t) / 1000); return s < 60 ? Math.round(s) + 's' : s < 3600 ? Math.round(s / 60) + 'm' : Math.round(s / 3600) + 'h' }
const SPIN = '⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏'
const css = (v, d) => getComputedStyle(document.documentElement).getPropertyValue(v).trim() || d
const clean = (e) => String((e && e.message) || e || 'something went wrong').replace(/^(Error: )+/, '')

function useTicker(ms, on = true) {
  const [, set] = useState(0)
  useEffect(() => { if (!on) return; const t = setInterval(() => { if (!document.hidden) set((x) => x + 1) }, ms); return () => clearInterval(t) }, [ms, on])
}

// ------------------------------------------------------------------ the screen
// Frames arrive in small batches, each with a delay, so playback stays smooth at 15 fps.
//   video: real pixels (up to 176x99), scaled up smoothly
//   ascii / dots: the picture drawn in characters
// On top: a soft phosphor glow that breathes with the music, static between tracks.
const FONT = { ascii: 6, dots: 6 }
const MAXPX = 176
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v)
const unb64 = typeof Uint8Array.fromBase64 === 'function' ? (s) => Uint8Array.fromBase64(s)
  : (s) => { const b = atob(s), u = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return u }
function Screen({ color, mode, title }) {
  const cv = useRef(null), box = useRef(null), last = useRef(null), dims = useRef({ cols: 0, rows: 0, cw: 5, ch: 8, W: 0, H: 0 })
  const live = useRef({ color, mode, title }); live.current = { color, mode, title }
  const api = useRef({})

  useEffect(() => {
    const c = cv.current, ctx = c.getContext('2d')
    const px = document.createElement('canvas'), pctx = px.getContext('2d')          // the frame at its real size
    const gl = document.createElement('canvas'), gctx = gl.getContext('2d')          // a small blurred copy, for the glow
    let img = null, visible = true, raf = 0, idleT = 0, dpr = 1
    const timers = new Set()
    const fx = { tuneAt: -1e9, firstAt: -1e9, lv: 0, slow: 0, env: 0 }
    const isVideo = () => live.current.mode === 'video'
    const size = () => FONT[live.current.mode] || 6
    const font = () => `${size()}px "JetBrains Mono", ui-monospace, monospace`

    function measure() {
      const r = box.current.getBoundingClientRect(), avail = Math.max(80, r.width - 4)
      dpr = Math.min(devicePixelRatio || 1, 2)
      let cols, rows, cw, ch
      if (isVideo()) {
        cols = Math.min(MAXPX, Math.floor(avail / 2)); rows = Math.round((cols * 9) / 16)
        cw = ch = avail / cols
      } else {
        ctx.font = font()
        cw = ctx.measureText('M').width; ch = size() * (live.current.mode === 'dots' ? 1.18 : 1.05)
        cols = Math.max(20, Math.floor(avail / cw)); rows = Math.max(8, Math.round((cols * cw * 9) / 16 / ch))
      }
      const W = cols * cw, H = rows * ch
      dims.current = { cols, rows, cw, ch, W, H }
      c.width = Math.round(W * dpr); c.height = Math.round(H * dpr)
      c.style.width = W + 'px'; c.style.height = H + 'px'
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      gl.width = Math.max(8, Math.round(W / 9)); gl.height = Math.max(5, Math.round(H / 9))
      last.current = null; img = null
      report(); draw(performance.now())
    }
    const report = () => bridge.request('tape.view', { cols: dims.current.cols, rows: dims.current.rows, visible }).catch(() => {})

    // phosphor glow: a tiny copy of the screen stretched back up is a free blur; add it on top, brighter on the beat
    function glow(src, base, beat = 1) {
      const { W, H } = dims.current
      gctx.imageSmoothingEnabled = true
      gctx.clearRect(0, 0, gl.width, gl.height); gctx.drawImage(src, 0, 0, gl.width, gl.height)
      ctx.save(); ctx.globalCompositeOperation = 'lighter'; ctx.globalAlpha = clamp(base + fx.env * 0.5 * beat, 0, 1)
      ctx.imageSmoothingEnabled = true; ctx.drawImage(gl, 0, 0, W, H); ctx.restore()
    }
    function pulse() { fx.env = Math.max(clamp((fx.lv - fx.slow) * 2.6, 0, 1), fx.env * 0.82) }

    function paintVideo(rgb) {
      const { cols, rows, W, H } = dims.current
      if (!img || px.width !== cols || px.height !== rows) { px.width = cols; px.height = rows; img = pctx.createImageData(cols, rows) }
      const d = img.data, mono = !live.current.color, n = cols * rows
      let sum = 0
      for (let j = 0; j < n * 3; j += 30) sum += rgb[j + 1]
      const bright = sum / (n / 10) / 255                                      // ~0 dark scene .. 1 white scene
      for (let i = 0, j = 0, k = 0; i < n; i++, j += 3, k += 4) {
        if (mono) { const y = 0.2126 * rgb[j] + 0.7152 * rgb[j + 1] + 0.0722 * rgb[j + 2]; d[k] = y; d[k + 1] = y * 0.7; d[k + 2] = y * 0.32 }
        else { d[k] = rgb[j]; d[k + 1] = rgb[j + 1]; d[k + 2] = rgb[j + 2] }
        d[k + 3] = 255
      }
      pctx.putImageData(img, 0, 0)
      ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'medium'
      ctx.drawImage(px, 0, 0, W, H)
      glow(px, 0.22 * (1 - bright) ** 2, 1 - bright * 0.8)
    }
    function paintText(f, rgb) {
      const { cw, ch, cols } = dims.current
      ctx.font = font(); ctx.textBaseline = 'top'
      const lines = f.chars.split('\n'), fc = f.cols || cols
      if (!rgb) { ctx.fillStyle = css('--acc', '#ffb454'); for (let y = 0; y < lines.length; y++) ctx.fillText(lines[y], 0, y * ch) }
      else {
        let prev = ''
        for (let y = 0; y < lines.length; y++) {
          const L = lines[y]
          for (let x = 0; x < L.length; x++) {
            const s = L[x]; if (s === ' ' || s === '⠀') continue
            const k = (y * fc + x) * 3, r = rgb[k], g = rgb[k + 1], b = rgb[k + 2]
            const mx = Math.max(r, g, b, 1), lift = Math.min(2.4, 210 / mx)        // keep dark colours legible on black
            const st = `rgb(${Math.min(255, r * lift) | 0},${Math.min(255, g * lift) | 0},${Math.min(255, b * lift) | 0})`
            if (st !== prev) { ctx.fillStyle = st; prev = st }
            ctx.fillText(s, x * cw, y * ch)
          }
        }
      }
      glow(c, 0.3)
    }
    function paint(f, t) {
      const { W, H } = dims.current
      ctx.fillStyle = css('--screen', '#07080b'); ctx.fillRect(0, 0, W, H)
      const rgb = f.colors ? (f._rgb ||= unb64(f.colors)) : null
      if (f.mode === 'video') { if (rgb) paintVideo(rgb) } else paintText(f, live.current.color ? rgb : null)
      // the first moments of a new track: the picture tears and settles
      const age = t - fx.firstAt
      if (age < 420) {
        const k = 1 - age / 420
        for (let i = 0; i < 6; i++) {
          const y = Math.random() * H, h = 2 + Math.random() * H * 0.08, dx = (Math.random() - 0.5) * W * 0.12 * k
          ctx.drawImage(c, 0, y * dpr, c.width, h * dpr, dx, y, W, h)
        }
      }
    }

    // between tracks: TV static, with a bright band rolling through
    function staticNoise(t) {
      const { W, H } = dims.current
      const w = 96, h = 54
      if (px.width !== w || px.height !== h) { px.width = w; px.height = h; img = null }
      const im = pctx.createImageData(w, h), d = im.data, band = ((t / 6) % (h + 20)) - 10
      for (let y = 0; y < h; y++) {
        const boost = Math.abs(y - band) < 3 ? 1.6 : 1
        for (let x = 0; x < w; x++) { const k = (y * w + x) * 4, v = Math.random() * 110 * boost; d[k] = v; d[k + 1] = v; d[k + 2] = v * 1.05; d[k + 3] = 255 }
      }
      pctx.putImageData(im, 0, 0)
      ctx.imageSmoothingEnabled = false; ctx.drawImage(px, 0, 0, W, H)
      img = null
    }

    // idle: a cassette whose reels turn while a track loads, at rest when nothing plays
    const REEL = ['|', '/', '─', '\\']
    function cassette(t) {
      const { W, H } = dims.current
      const fs = 7, cw = fs * 0.6, ch = fs * 1.15, cols = Math.floor(W / cw), rows = Math.floor(H / ch)
      const fg = css('--fg', '#e6e1d6'), dim = css('--dim', '#6c6f7a'), acc = css('--acc', '#ffb454'), bg = css('--screen', '#07080b')
      ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H)
      ctx.font = `${fs}px "JetBrains Mono", ui-monospace, monospace`; ctx.textBaseline = 'top'
      const spin = live.current.title ? REEL[Math.floor(t / 140) % 4] : '·'
      const label = (live.current.title || 'insert a tape').slice(0, 22).padEnd(22, ' ')
      const art = ['╭────────────────────────────╮', '│ ┌────────────────────────┐ │', `│ │ ${label} │ │`, '│ └────────────────────────┘ │',
        '│    ╭───╮  ┌──────┐  ╭───╮  │', `│    │ ${spin} │  │▒▒▒▒▒▒│  │ ${spin} │  │`, '│    ╰───╯  └──────┘  ╰───╯  │', '│     ╱‾‾‾‾‾‾‾‾‾‾‾‾‾‾‾‾╲     │', '╰────────────────────────────╯']
      const w = art[0].length, x0 = Math.max(0, Math.floor((cols - w) / 2)), y0 = Math.max(0, Math.floor((rows - art.length) / 2))
      ctx.fillStyle = dim; ctx.globalAlpha = 0.3
      const hiss = ' .·:'
      for (let y = 0; y < rows; y++) { let s = ''; for (let x = 0; x < cols; x++) { const v = Math.sin(x * 0.31 + y * 0.7 + t / 900) + Math.sin(x * 0.07 - t / 1300 + y * 0.2); s += hiss[Math.max(0, Math.min(3, Math.floor((v + 2) * 0.55)))] } ctx.fillText(s, 0, y * ch) }
      ctx.globalAlpha = 1
      for (let i = 0; i < art.length; i++) { ctx.fillStyle = bg; ctx.fillRect((x0 - 1) * cw, (y0 + i) * ch, (w + 2) * cw, ch); ctx.fillStyle = i === 2 ? acc : fg; ctx.fillText(art[i], x0 * cw, (y0 + i) * ch) }
    }

    const stage = (t) => (last.current ? (t - fx.firstAt < 420 ? 'settle' : 'live') : live.current.title && t - fx.tuneAt < 1300 ? 'static' : 'cassette')
    function draw(t) {
      const st = stage(t)
      if (st === 'cassette') cassette(t); else if (st === 'static') staticNoise(t); else paint(last.current, t)
    }
    function loop(t) {
      raf = 0; if (!visible) return
      const st = stage(t)
      if (st === 'live') return                                    // frames drive the screen from here
      if (st !== 'cassette' || t - idleT > 130) { idleT = t; draw(t) }
      raf = requestAnimationFrame(loop)
    }
    const kick = () => { if (visible && !raf) raf = requestAnimationFrame(loop) }
    const clearTimers = () => { for (const t of timers) clearTimeout(t); timers.clear() }

    const off = bridge.on('tape.frames', (b) => {
      const want = live.current.mode
      if (b.cols !== dims.current.cols || b.rows !== dims.current.rows || (b.mode && b.mode !== want)) return
      if (b.still) clearTimers()
      if (typeof b.lvl === 'number') { fx.lv = clamp((b.lvl + 36) / 30, 0, 1); fx.slow = fx.slow * 0.85 + fx.lv * 0.15 }
      for (const f of b.frames) {
        f.cols = b.cols; f.mode = b.mode || want
        const id = setTimeout(() => {
          timers.delete(id)
          const now = performance.now()
          if (!last.current) { fx.firstAt = now; kick() }
          last.current = f; pulse()
          if (visible) paint(f, now)
        }, f.d)
        timers.add(id)
      }
    })
    const setVis = (v) => { if (v !== visible) { visible = v; report(); kick() } }
    const ro = new ResizeObserver(() => { clearTimeout(ro.t); ro.t = setTimeout(measure, 120) }); ro.observe(box.current)
    const io = new IntersectionObserver(([e]) => setVis(e.isIntersecting && !document.hidden)); io.observe(box.current)
    const vis = () => setVis(!document.hidden)
    document.addEventListener('visibilitychange', vis)
    document.fonts.ready.then(measure)
    api.current = {
      measure: () => { clearTimers(); fx.tuneAt = performance.now(); measure() },
      draw: () => draw(performance.now()),
      tune: () => { clearTimers(); last.current = null; fx.tuneAt = performance.now(); kick() },
    }
    kick()
    return () => { off(); ro.disconnect(); io.disconnect(); document.removeEventListener('visibilitychange', vis); cancelAnimationFrame(raf); clearTimers(); visible = false; report() }
  }, [])
  useEffect(() => { api.current.measure && api.current.measure() }, [mode])
  useEffect(() => { api.current.draw && api.current.draw() }, [color])
  useEffect(() => { api.current.tune && api.current.tune() }, [title])
  return html`<div class="screen" ref=${box}><canvas ref=${cv} aria-label="the music video"></canvas><div class="scan" aria-hidden="true"></div></div>`
}

// ------------------------------------------------------------------ text-drawn controls
function useCols(ref) {
  const [n, setN] = useState(30)
  useEffect(() => {
    const el = ref.current; if (!el) return
    const probe = document.createElement('span'); probe.textContent = '0000000000'; probe.style.cssText = 'position:absolute;visibility:hidden;white-space:pre'; el.appendChild(probe)
    const ro = new ResizeObserver(() => setN(Math.max(8, Math.floor(el.clientWidth / (probe.getBoundingClientRect().width / 10)))))
    ro.observe(el); return () => { ro.disconnect(); probe.remove() }
  }, [])
  return n
}
function Progress({ pos, dur, onSeek }) {
  const ref = useRef(null), n = useCols(ref)
  const k = dur > 0 ? Math.min(n - 1, Math.round((pos / dur) * (n - 1))) : 0
  const bar = '━'.repeat(k) + '●' + '─'.repeat(Math.max(0, n - k - 1))
  const click = (e) => { if (!dur) return; const r = ref.current.getBoundingClientRect(); onSeek(((e.clientX - r.left) / r.width) * dur) }
  return html`<div class="prog" ref=${ref} onClick=${click} role="slider" aria-label="Seek" aria-valuemin="0" aria-valuemax=${Math.round(dur || 0)} aria-valuenow=${Math.round(pos)} title="click to jump"><span class="done">${bar.slice(0, k + 1)}</span>${bar.slice(k + 1)}</div>`
}
function Volume({ v, onSet }) {
  const blocks = 10, on = Math.round((v / 100) * blocks)
  return html`<span class="vol" onWheel=${(e) => { e.preventDefault(); onSet(v + (e.deltaY < 0 ? 5 : -5)) }} title=${'volume ' + v + '% (scroll, or + / -)'}>
    vol ${Array.from({ length: blocks }, (_, i) => html`<button class=${i < on ? 'on' : ''} onClick=${() => onSet(((i + 1) / blocks) * 100)} aria-label=${'volume ' + (i + 1) * 10}>${i < on ? '█' : '░'}</button>`)} <span class="pc">${v}%</span>
  </span>`
}

// ------------------------------------------------------------------ app
function App() {
  const [s, setS] = useState(null)
  const [stamp, setStamp] = useState(Date.now())
  const [url, setUrl] = useState('')
  const [note, setNote] = useState(null)              // {text, bad}
  const [openId, setOpenId] = useState(null)          // which tape is open on the shelf
  const [detail, setDetail] = useState(null)          // its tracks
  const [sel, setSel] = useState(0)
  const [naming, setNaming] = useState(null)          // 'new' | tape id being renamed
  const [confirmDel, setConfirmDel] = useState(false)
  const [copyFor, setCopyFor] = useState(null)        // track whose "add to…" menu is open
  const [help, setHelp] = useState(false)
  const [fleet, setFleet] = useState(null)
  const input = useRef(null), nameInput = useRef(null), noteT = useRef(0)

  const say = useCallback((text, bad) => { if (!text) return; setNote({ text, bad }); clearTimeout(noteT.current); noteT.current = setTimeout(() => setNote(null), bad ? 7000 : 3500) }, [])
  const call = useCallback(async (n, i) => { try { const r = await bridge.request(n, i); if (r && r.message) say(r.message); return r } catch (e) { say(clean(e), true); return null } }, [])

  useEffect(() => {
    bridge.request('tape.state').then((x) => { setS(x); setStamp(Date.now()) }).catch((e) => say(clean(e), true))
    const off = bridge.on('tape.state', (x) => { setS(x); setStamp(Date.now()) })
    const pull = () => bridge.request('tape.fleet').then(setFleet).catch(() => {})
    pull(); const offF = bridge.on('tape.fleet', setFleet)
    const t = setInterval(() => { if (!document.hidden && !orca) pull() }, 15000)
    return () => { off(); offF(); clearInterval(t) }
  }, [])

  const tapes = s ? s.tapes : []
  const open = tapes.find((t) => t.id === openId) || null
  const openSig = open ? open.id + ':' + open.count + ':' + open.syncedAt : ''
  useEffect(() => { if (!open) { setDetail(null); return } bridge.request('tape.tracks', { id: open.id }).then(setDetail).catch((e) => say(clean(e), true)) }, [openSig])
  useEffect(() => { setSel(0); setConfirmDel(false); setCopyFor(null) }, [openId])
  useEffect(() => { if (naming && nameInput.current) nameInput.current.focus() }, [naming])

  const p = s ? s.player : null
  const playing = !!(p && !p.paused && p.title)
  useTicker(250, playing)
  useTicker(1000, !!(fleet && fleet.calling && fleet.calling.length))
  useTicker(90, !!(s && s.busy) || !!(p && p.loading))
  const pos = p ? Math.min(p.dur || Infinity, p.pos + (playing && !p.loading ? (Date.now() - stamp) / 1000 : 0)) : 0
  const spin = SPIN[Math.floor(Date.now() / 90) % SPIN.length]
  const from = s && tapes.find((t) => t.id === s.from)
  const cur = s && s.current
  const mixes = tapes.filter((t) => t.kind === 'mix')
  const target = open && open.kind === 'mix' ? open : tapes.find((t) => t.id === 'singles')
  const rows = open ? (detail && detail.id === open.id ? detail.tracks : []) : tapes

  const add = async (e) => { e.preventDefault(); const u = url.trim(); if (!u) return; setUrl(''); const r = await call('tape.add', { url: u, into: target && target.id }); if (r && r.tape && !(open && open.id === r.tape)) setOpenId(r.tape) }
  const submitName = async (e) => {
    e.preventDefault(); const v = nameInput.current.value.trim(); const n = naming; setNaming(null); if (!v) return
    if (n === 'new') { const r = await call('tape.create', { name: v }); if (r && r.tape) setOpenId(r.tape) } else await call('tape.rename', { id: n, name: v })
  }
  const playRow = (i) => { if (open) call('tape.play', { id: open.id, index: i }); else if (tapes[i]) setOpenId(tapes[i].id) }

  // keyboard: everything works without the mouse
  useEffect(() => {
    const h = (e) => {
      if (e.target && e.target.tagName === 'INPUT') { if (e.key === 'Escape') { e.target.blur(); setNaming(null) } return }
      if (e.metaKey || e.ctrlKey || e.altKey) return
      const k = e.key, n = rows.length
      if (k === ' ') { e.preventDefault(); call('tape.toggle') }
      else if (k === 'n') call('tape.next')
      else if (k === 'p') call('tape.prev')
      else if (k === 'ArrowRight') call('tape.seek', { rel: 10 })
      else if (k === 'ArrowLeft') call('tape.seek', { rel: -10 })
      else if (k === '+' || k === '=') call('tape.volume', { v: (p ? p.vol : 70) + 5 })
      else if (k === '-') call('tape.volume', { v: (p ? p.vol : 70) - 5 })
      else if (k === 'j' || k === 'ArrowDown') { e.preventDefault(); setSel((x) => Math.min(n - 1, x + 1)) }
      else if (k === 'k' || k === 'ArrowUp') { e.preventDefault(); setSel((x) => Math.max(0, x - 1)) }
      else if (k === 'Enter') playRow(sel)
      else if (k === 'Backspace' || k === 'h' || k === 'Escape') { if (open) setOpenId(null) }
      else if (k === 'a' || k === '/') { e.preventDefault(); input.current && input.current.focus() }
      else if (k === 'c' && s) call('tape.opt', { color: !s.color })
      else if (k === 'd' && s) call('tape.opt', { mode: { video: 'ascii', ascii: 'dots', dots: 'video' }[s.mode] || 'video' })
      else if (k === 's' && s) call('tape.opt', { shuffle: !s.shuffle })
      else if (k === 'r' && s) call('tape.opt', { repeat: !s.repeat })
      else if (k === '?') setHelp((x) => !x)
    }
    window.addEventListener('keydown', h); return () => window.removeEventListener('keydown', h)
  }, [s, p, rows, sel, open])

  const nCall = fleet && fleet.calling ? fleet.calling.length : 0
  const fresh = tapes.length <= 1 && !tapes.some((t) => t.count)

  return html`<div class="tape">
    <header class="top">
      <span class="brand">tape<span class="blink">_</span></span>
      <span class="sig">${playing ? html`<span class="rec">●</span> playing` : p && p.title ? '‖ paused' : 'idle'}<button class="q" onClick=${() => setHelp(!help)} aria-label="Keys and help" aria-pressed=${help}>?</button></span>
    </header>

    ${s && s.missing && s.missing.length ? html`<section class="box needs">
      <span class="legend">needs ${s.missing.length === 1 ? 'one thing' : s.missing.length + ' things'}</span>
      <p>Tape plays music through free tools that are not on this machine yet: <b>${s.missing.join(', ')}</b>. Install ${s.missing.length === 1 ? 'it' : 'them'} in a terminal:</p>
      ${s.install && html`<pre class="cmd">${s.install.cmd}</pre>`}
      ${s.install && s.install.note && html`<p class="dim">${s.install.note}</p>`}
      <button onClick=${() => call('tape.recheck')}>[ check again ]</button>
    </section>` : null}

    ${s && ((s.botHit && s.browsers && s.browsers.length) || s.login) ? html`<section class="box needs login">
      <span class="legend">${s.login ? 'browser login' : 'YouTube is blocking this computer'}</span>
      ${s.login
        ? html`<p>Tape is using your <b>${s.login}</b> YouTube login to get past the bot check. Songs are fetched as you, nothing is stored by Tape.</p>
               ${s.keyring && html`<p><b>One more step:</b> ${s.login} keeps its login locked in the desktop keyring, and yt-dlp needs one small package to open it. Run this in a terminal, then press play:</p><pre class="cmd">${s.keyring.cmd}</pre>`}
               <button onClick=${() => call('tape.login', { browser: '' })}>[ turn off ]</button>`
        : html`<p>YouTube says this computer looks like a bot. Tape can borrow the YouTube login from a browser you are already signed in to. It is off until you pick one, and only yt-dlp reads it, on this machine.</p>
               <div class="seg">${s.browsers.map((b) => html`<button onClick=${() => call('tape.login', { browser: b })}>${b}</button>`)}</div>`}
    </section>` : null}

    <section class="box deck">
      <span class="legend">
        <span class="seg" role="radiogroup" aria-label="How the video is drawn (d)">
          ${[['video', 'the real picture'], ['ascii', 'drawn in letters'], ['dots', 'drawn in braille dots']].map(([m, tip]) => html`<button role="radio" aria-checked=${!!s && s.mode === m} class=${s && s.mode === m ? 'on' : ''} onClick=${() => call('tape.opt', { mode: m })} title=${tip + ' · d switches'}>${m}</button>`)}
        </span>
        <button class=${'chip' + (s && s.color ? ' on' : '')} aria-pressed=${!!(s && s.color)} onClick=${() => call('tape.opt', { color: !s.color })} title="colour or amber mono (c)">${s && !s.color ? '○ mono' : '● colour'}</button>
      </span>
      <${Screen} color=${s ? s.color : true} mode=${s ? s.mode : 'video'} title=${p && p.title} />
      <div class="np">
        <div class="t" title=${p && p.title}>${p && p.title ? p.title : 'nothing playing'}</div>
        <div class="m">${p && p.loading ? html`<span class="acc">${spin}</span> loading…` : from ? html`from <button class="lnk" onClick=${() => setOpenId(from.id)}>${from.name}</button> · ${s.qi + 1} of ${s.qn}${p.channel ? ' · ' + p.channel : ''}` : 'pick a tape below, or paste a link'}</div>
        <div class="time"><span>${mmss(pos)}</span><${Progress} pos=${pos} dur=${p ? p.dur : 0} onSeek=${(t) => call('tape.seek', { t })} /><span>${mmss(p && p.dur)}</span></div>
        <div class="ctl">
          <button onClick=${() => call('tape.prev')} disabled=${!s || !s.hasPrev} title="previous (p)">|◀</button>
          <button class="play" onClick=${() => call('tape.toggle')} title="play / pause (space)">${playing ? '‖' : '▶'}</button>
          <button onClick=${() => call('tape.next')} disabled=${!s || !s.hasNext} title=${s && s.qi >= 0 && !s.hasNext ? 'last track. Turn on loop to go round' : 'next (n)'}>▶|</button>
          <span class="sp"></span>
          <button class=${'tog' + (s && s.shuffle ? ' on' : '')} onClick=${() => call('tape.opt', { shuffle: !s.shuffle })} aria-pressed=${!!(s && s.shuffle)} title="shuffle tapes when you play them (s)">shuf</button>
          <button class=${'tog' + (s && s.repeat ? ' on' : '')} onClick=${() => call('tape.opt', { repeat: !s.repeat })} aria-pressed=${!!(s && s.repeat)} title="start the tape again when it ends (r)">loop</button>
        </div>
        <div class="ctl2"><${Volume} v=${p ? p.vol : 70} onSet=${(v) => call('tape.volume', { v })} /></div>
      </div>
    </section>

    <form class=${'add' + (s && s.busy ? ' busy' : '')} onSubmit=${add}>
      <span class="ps">${s && s.busy ? html`<span class="acc">${spin}</span>` : '>'}</span>
      <input ref=${input} value=${url} onInput=${(e) => setUrl(e.currentTarget.value)} placeholder=${s && s.busy ? s.busy.what + '…' : 'paste a youtube link or playlist'} spellcheck="false" aria-label="Paste a YouTube link" disabled=${!!(s && s.busy)} />
      <button type="submit" title="add (enter)">⏎</button>
    </form>
    <div class=${'hint' + (note ? (note.bad ? ' bad' : ' good') : '')} role="status">${note ? (note.bad ? '! ' : '✓ ') + note.text : html`playlists become a new tape · videos go into <b>${target ? target.name : 'Singles'}</b>`}</div>

    ${help && html`<section class="box helpbox"><span class="legend">keys</span>
      <div class="keysgrid">${[['space', 'play / pause'], ['n  p', 'next / previous'], ['← →', 'seek 10s'], ['+  -', 'volume'], ['j  k', 'move'], ['enter', 'open / play'], ['h  esc', 'back to shelf'], ['a', 'paste a link'], ['d', 'video / ascii / dots'], ['c', 'colour'], ['s  r', 'shuffle / loop']].map(([k, v]) => html`<span class="k">${k}</span><span>${v}</span>`)}</div>
      <p>Tape plays YouTube through <b>mpv</b> on your machine; the picture is the video, decoded small and drawn in characters. Private playlists won't load: set them to <b>Unlisted</b> on YouTube.</p>
    </section>`}

    <section class="box list">
      ${!open ? html`<span class="legend">shelf <b>${tapes.length}</b> <button class="lgbtn" onClick=${() => setNaming('new')} title="make your own mix">+ new mix</button></span>`
        : html`<span class="legend"><button class="lgbtn" onClick=${() => setOpenId(null)} title="back (h)">‹ shelf</button> <span class="sep">/</span> <b>${open.name}</b></span>`}

      ${naming && html`<form class="namer" onSubmit=${submitName}><span class="acc">${naming === 'new' ? 'name:' : 'rename:'}</span><input ref=${nameInput} defaultValue=${naming === 'new' ? '' : (open && open.name) || ''} placeholder=${naming === 'new' ? 'late night coding' : ''} onBlur=${() => setTimeout(() => setNaming(null), 150)} /><button type="submit">ok</button></form>`}

      ${!open && fresh && html`<div class="guide">
        <p><span class="acc">1</span> copy a YouTube playlist or video link (Share → Copy link)</p>
        <p><span class="acc">2</span> paste it in the box above and press enter</p>
        <p><span class="acc">3</span> open the tape and press play. Make mixes with <b>+ new mix</b></p>
      </div>`}

      ${!open && tapes.map((t, i) => html`<div key=${t.id} class=${'row tp' + (i === sel ? ' sel' : '') + (s.from === t.id ? ' cur' : '')} onClick=${() => setOpenId(t.id)} onMouseEnter=${() => setSel(i)} title=${t.kind === 'youtube' ? 'YouTube playlist' + (t.syncedAt ? ', synced ' + ago(t.syncedAt) + ' ago' : '') : 'your mix'}>
          <span class="g">${s.from === t.id && playing ? html`<span class="eq"><i></i><i></i><i></i></span>` : t.kind === 'youtube' ? '▣' : '◇'}</span>
          <span class="nm">${t.name}</span>
          <span class="rt">${t.count} trk${t.duration ? ' · ' + long(t.duration) : ''}</span>
          <span class="acts"><button onClick=${(e) => { e.stopPropagation(); call('tape.play', { id: t.id }) }} title="play this tape">▶</button></span>
        </div>`)}

      ${open && html`<div class="tapebar">
          <button onClick=${() => call('tape.play', { id: open.id, shuffle: false })} disabled=${!open.count}>▶ play</button>
          <button onClick=${() => call('tape.play', { id: open.id, shuffle: true })} disabled=${!open.count}>⤮ shuffle</button>
          ${open.kind === 'youtube' && html`<button onClick=${() => call('tape.sync', { id: open.id })} title=${'fetch the playlist again from YouTube' + (open.syncedAt ? ', last synced ' + ago(open.syncedAt) + ' ago' : '')}>⟳ sync</button>`}
          ${open.id !== 'singles' && html`<button onClick=${() => setNaming(open.id)}>✎ rename</button>`}
          ${open.id !== 'singles' && (confirmDel ? html`<button class="danger" onClick=${async () => { setConfirmDel(false); const id = open.id; setOpenId(null); await call('tape.delete', { id }) }}>really delete?</button>` : html`<button onClick=${() => setConfirmDel(true)}>× delete</button>`)}
        </div>
        <div class="tmeta">${open.kind === 'youtube' ? 'youtube playlist' : 'your mix'} · ${open.count} tracks${open.duration ? ' · ' + long(open.duration) : ''}${open.kind === 'mix' ? ' · links you paste now land here' : ''}</div>
        ${!detail ? html`<div class="empty"><span class="acc">${spin}</span> reading…</div>` : !rows.length ? html`<div class="empty">empty. Paste a video link above, or add tracks from another tape with <b>+</b></div>` : ''}
        ${rows.map((t, j) => {
          const here = s.from === open.id && cur && cur.id === t.id
          return html`<div key=${t.id + j}>
            <div class=${'row trk' + (j === sel ? ' sel' : '') + (here ? ' cur' : '')} onClick=${() => call('tape.play', { id: open.id, index: j })} onMouseEnter=${() => setSel(j)} title=${t.title}>
              <span class="g">${here && playing ? html`<span class="eq"><i></i><i></i><i></i></span>` : String(j + 1).padStart(2, '0')}</span>
              <span class="nm">${t.title}</span>
              <span class="rt">${mmss(t.duration)}</span>
              <span class="acts">
                ${mixes.some((m) => m.id !== open.id) && html`<button onClick=${(e) => { e.stopPropagation(); setCopyFor(copyFor === t.id ? null : t.id) }} title="add to one of your mixes">+</button>`}
                ${open.kind === 'mix' && html`<button onClick=${(e) => { e.stopPropagation(); call('tape.removeTrack', { id: open.id, trackId: t.id }) }} title="remove from this mix">×</button>`}
              </span>
            </div>
            ${copyFor === t.id && html`<div class="copyto">add to: ${mixes.filter((m) => m.id !== open.id).map((m) => html`<button onClick=${() => { setCopyFor(null); call('tape.copy', { id: open.id, trackId: t.id, to: m.id }) }}>${m.name}</button>`)}</div>`}
          </div>`
        })}`}
    </section>

    ${fleet && html`<section class=${'box fleet' + (nCall ? ' hot' : '')}>
      <span class="legend">elsewhere ${nCall ? html`<b class="acc">· ${nCall} need${nCall === 1 ? 's' : ''} you</b>` : html`<span class="dimtxt">· agents in other workspaces</span>`}</span>
      ${[...(fleet.calling || []), ...(fleet.working || [])].map((a) => html`<div class=${'row ag ' + (a.state === 'working' ? 'w' : 'c')} key=${a.key} onClick=${() => call('tape.focus', a)} title=${(a.title ? a.title + '\n' : '') + 'click to jump there'}>
        <span class="g">${a.state === 'working' ? '●' : '▲'}</span><span class="who">${a.agent}</span><span class="nm">${a.where}</span><span class="rt">${a.state === 'working' ? ago(a.since) : 'waiting ' + mmss((Date.now() - a.since) / 1000)}</span>
      </div>`)}
      ${(fleet.finished || []).slice(0, 3).map((a) => html`<div class="row ag d" key=${a.key} onClick=${() => call('tape.focus', a)} title=${(a.title ? a.title + '\n' : '') + 'finished. Click to jump there'}>
        <span class="g">✓</span><span class="who">${a.agent}</span><span class="nm">${a.where}</span><span class="rt">${ago(a.since)} ago</span></div>`)}
      ${!(fleet.calling || []).length && !(fleet.working || []).length && !(fleet.finished || []).length && html`<div class="empty">all quiet. Nothing is running or waiting on you</div>`}
    </section>`}
  </div>`
}

render(html`<${App} />`, document.getElementById('root'))
