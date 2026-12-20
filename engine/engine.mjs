// Tape engine: YouTube (and anything yt-dlp/mpv understand) as a little terminal radio.
//   audio  -> one mpv process (audio only), driven over its JSON IPC socket
//   video  -> ffmpeg decodes a tiny copy slightly ahead of the music (only while the screen is
//             visible); frames are held until the audio reaches them, then sent as ASCII/braille
//   tapes  -> your playlists: imported YouTube playlists (re-syncable) and your own mixes
// No Orca APIs in here: the host passes post(event, data), store {get,set} and log.

import { spawn } from 'node:child_process'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs'
import { frameToAscii, frameToBraille, frameToPixels, fit, SX, SY } from './ascii.mjs'

const FPS = 15
const isUrl = (u) => typeof u === 'string' && /^https?:\/\/\S+$/i.test(u.trim())
const uid = () => Math.random().toString(36).slice(2, 10)
const SINGLES = 'singles'

// Apps started from a desktop launcher often get a short PATH; look where these tools usually live too.
{
  const extra = ['/opt/homebrew/bin', '/usr/local/bin', path.join(os.homedir(), '.local/bin')]
  const parts = (process.env.PATH || '').split(path.delimiter)
  process.env.PATH = parts.concat(extra.filter((d) => !parts.includes(d))).join(path.delimiter)
}

// Tape plays through three free tools. If any is missing, tell the user the one line that installs them.
const TOOLS = ['mpv', 'yt-dlp', 'ffmpeg']
const hasTool = (bin) => new Promise((resolve) => {
  const p = spawn(bin, ['--version'], { stdio: 'ignore' })
  p.on('error', () => resolve(false)); p.on('close', () => resolve(true))
})
function installHint(missing) {
  if (!missing.length) return null
  const list = missing.join(' ')
  if (process.platform === 'darwin') return { cmd: `brew install ${list}`, note: 'needs Homebrew (brew.sh)' }
  if (process.platform === 'win32') return { cmd: list, note: 'Tape has not been tested on Windows yet' }
  let id = ''
  try { const r = fs.readFileSync('/etc/os-release', 'utf8'); id = ((r.match(/^ID=(.*)$/m) || [])[1] || '') + ' ' + ((r.match(/^ID_LIKE=(.*)$/m) || [])[1] || '') } catch (e) {}
  if (/fedora|rhel|centos/.test(id)) return { cmd: `sudo dnf install ${list}`, note: missing.includes('ffmpeg') ? 'full ffmpeg comes from RPM Fusion; ffmpeg-free also works' : null }
  if (/arch/.test(id)) return { cmd: `sudo pacman -S ${list}`, note: null }
  if (/debian|ubuntu/.test(id)) return { cmd: `sudo apt install ${list}`, note: missing.includes('yt-dlp') ? "if YouTube links fail, apt's yt-dlp is too old: pipx install yt-dlp" : null }
  return { cmd: list, note: 'install these with your package manager' }
}

// Chromium-family browsers keep cookies encrypted with the desktop keyring; on Linux yt-dlp needs
// Python's secretstorage module to read them. Firefox does not need it.
function keyringHint(browser) {
  if (process.platform !== 'linux' || !browser || browser === 'firefox') return Promise.resolve(null)
  return new Promise((resolve) => {
    const p = spawn('python3', ['-c', 'import secretstorage'], { stdio: 'ignore' })
    p.on('error', () => resolve(null))
    p.on('close', (code) => {
      if (code === 0) return resolve(null)
      let id = ''
      try { const r = fs.readFileSync('/etc/os-release', 'utf8'); id = ((r.match(/^ID=(.*)$/m) || [])[1] || '') + ' ' + ((r.match(/^ID_LIKE=(.*)$/m) || [])[1] || '') } catch (e) {}
      const cmd = /fedora|rhel|centos/.test(id) ? 'sudo dnf install python3-secretstorage' : /arch/.test(id) ? 'sudo pacman -S python-secretstorage' : /debian|ubuntu/.test(id) ? 'sudo apt install python3-secretstorage' : 'python3 -m pip install --user secretstorage'
      resolve({ cmd })
    })
  })
}

function run(cmd, args, { timeout = 60000 } = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] })
    let out = '', err = ''
    const t = setTimeout(() => { p.kill('SIGKILL'); reject(new Error(cmd + ' took too long')) }, timeout)
    p.stdout.on('data', (d) => (out += d)); p.stderr.on('data', (d) => (err += d))
    p.on('error', (e) => { clearTimeout(t); reject(new Error(e.code === 'ENOENT' ? cmd + ' is not installed' : e.message)) })
    p.on('close', (code) => { clearTimeout(t); if (code === 0) return resolve(out); const e = new Error(friendly(err)); e.kind = kindOf(err); reject(e) })
  })
}
// yt-dlp speaks in stack traces; say what it means
const lastError = (err) => (err || '').trim().split('\n').filter((l) => /ERROR/.test(l)).pop() || (err || '').trim().split('\n').pop() || 'failed'
function kindOf(err) {
  const e = lastError(err)
  if (/cookies?|keyring|keychain|secretstorage|could not find .* browser|profile/i.test(e) && /cookie|browser|keyring/i.test(e)) return 'cookies'
  if (/not a bot/i.test(e)) return 'bot'
  if (/private/i.test(e)) return 'private'
  if (/does not exist|not found|unavailable/i.test(e)) return 'gone'
  if (/sign in|confirm your age|age-restricted|members/i.test(e)) return 'signin'
  if (/unsupported url/i.test(e)) return 'unsupported'
  return 'other'
}
function friendly(err) {
  const e = lastError(err)
  const kind = kindOf(err)
  if (kind === 'bot') return 'YouTube is asking this computer to prove it is not a bot, so it will not give Tape this song right now'
  if (kind === 'cookies') return 'Tape could not read the browser login (' + e.replace(/^ERROR:\s*/, '').slice(0, 120) + '). Pick another browser in the sign-in box, or turn it off'
  if (kind === 'private') return 'that playlist or video is private. Set it to Unlisted on YouTube and paste it again'
  if (kind === 'gone') return 'YouTube says that link is unavailable'
  if (kind === 'signin') return 'YouTube wants a sign-in for this one (age-restricted or members only)'
  if (/unsupported url/i.test(e)) return 'that link is not something Tape can play'
  return e.replace(/^ERROR:\s*(\[[^\]]+\]\s*)?/, '').slice(0, 200)
}
const thumbOf = (x) => (x.thumbnails && x.thumbnails.length ? x.thumbnails[x.thumbnails.length - 1].url : x.thumbnail) || null
const trackFrom = (e) => ({ id: e.id || uid(), url: e.url && isUrl(e.url) ? e.url : e.webpage_url || 'https://www.youtube.com/watch?v=' + e.id, title: e.title || 'untitled', duration: e.duration || null, channel: e.channel || e.uploader || null, thumb: thumbOf(e) })

// browsers yt-dlp can borrow a YouTube login from, and where each keeps its profile
const BROWSERS = {
  chrome: ['.config/google-chrome', 'Library/Application Support/Google/Chrome'],
  chromium: ['.config/chromium', 'snap/chromium/common/chromium'],
  brave: ['.config/BraveSoftware/Brave-Browser', 'Library/Application Support/BraveSoftware/Brave-Browser'],
  edge: ['.config/microsoft-edge', 'Library/Application Support/Microsoft Edge'],
  vivaldi: ['.config/vivaldi'],
  firefox: ['.mozilla/firefox', 'snap/firefox/common/.mozilla/firefox', '.var/app/org.mozilla.firefox/.mozilla/firefox', 'Library/Application Support/Firefox'],
}
const browsersHere = () => Object.keys(BROWSERS).filter((b) => BROWSERS[b].some((d) => fs.existsSync(path.join(os.homedir(), d))))

export function createEngine({ post, store, log = console }) {
  const S = {
    tapes: [],                         // [{id, name, kind: 'youtube'|'mix', url?, syncedAt?, tracks: [...]}]
    queue: [], qi: -1, from: null,     // what is playing and which tape it came from
    shuffle: false, repeat: false,
    player: { title: null, channel: null, pos: 0, dur: 0, paused: true, vol: 70, loading: false, error: null },
    view: { cols: 0, rows: 0, visible: false, color: true, mode: 'video' },
    busy: null,                        // { what, url } while a link is being fetched
    missing: [],                       // tools that are not installed
    keyring: null,                     // { cmd } when the chosen browser's cookies cannot be decrypted yet
    login: '',                         // browser whose YouTube login yt-dlp may use ('' = off, the default)
    botHit: false,                     // YouTube refused a song as a bot check since the last one that played
  }
  let jsArgs = []
  const probe = (async () => {
    try {
      const help = await run('yt-dlp', ['--help'], { timeout: 15000 })
      if (/--js-runtimes/.test(help) && (await hasTool('node'))) jsArgs = ['--js-runtimes', 'node']
    } catch (e) { /* yt-dlp missing: checkTools says so */ }
  })()
  async function checkTools() {
    const ok = await Promise.all(TOOLS.map(hasTool))
    S.missing = TOOLS.filter((_, i) => !ok[i])
    if (S.missing.length) log.warn('missing tools', S.missing.join(', '))
    pub(); return { missing: S.missing }
  }
  checkTools()
  let posAt = Date.now()

  // ---------------------------------------------------------------- persistence
  const save = () => store.set('tape.v2', { tapes: S.tapes, vol: S.player.vol, shuffle: S.shuffle, repeat: S.repeat, color: S.view.color, mode: S.view.mode, login: S.login }).catch((e) => log.warn('save failed', e.message))
  const ensureSingles = () => { if (!S.tapes.find((t) => t.id === SINGLES)) S.tapes.push({ id: SINGLES, name: 'Singles', kind: 'mix', tracks: [] }) }
  const ready = (async () => {
    try {
      const d = await store.get('tape.v2')
      if (d) { S.tapes = d.tapes || []; S.player.vol = d.vol ?? 70; S.shuffle = !!d.shuffle; S.repeat = !!d.repeat; S.view.color = d.color ?? true; S.view.mode = d.mode || 'video'; S.login = BROWSERS[d.login] ? d.login : '' }
      else {
        const old = await store.get('tape.v1')              // carry over the first version's library
        if (old && old.library) {
          for (const it of old.library) {
            if (it.kind === 'playlist') S.tapes.push({ id: it.id, name: it.title, kind: 'youtube', url: it.url, syncedAt: Date.now(), tracks: (it.entries || []).map((e) => ({ ...e, channel: null })) })
            else { ensureSingles(); S.tapes.find((t) => t.id === SINGLES).tracks.push({ id: it.id, url: it.url, title: it.title, duration: it.duration, channel: it.channel, thumb: it.thumb }) }
          }
          S.player.vol = old.vol ?? 70
          save()
        }
      }
    } catch (e) { log.warn('load failed', e.message) }
    ensureSingles()
    S.keyring = await keyringHint(S.login)
  })()

  // ---------------------------------------------------------------- state broadcast (coalesced; tracks travel separately)
  let stateTimer = null
  const pub = () => { if (!stateTimer) stateTimer = setTimeout(() => { stateTimer = null; post('tape.state', snapshot()) }, 80) }
  const tapeInfo = (t) => ({ id: t.id, name: t.name, kind: t.kind, url: t.url || null, count: t.tracks.length, duration: t.tracks.reduce((a, x) => a + (x.duration || 0), 0), syncedAt: t.syncedAt || null })
  const snapshot = () => ({
    tapes: S.tapes.map(tapeInfo), from: S.from, qi: S.qi, qn: S.queue.length, current: S.queue[S.qi] || null,
    hasNext: S.qi >= 0 && (S.qi + 1 < S.queue.length || S.repeat), hasPrev: S.qi >= 0,
    shuffle: S.shuffle, repeat: S.repeat, player: S.player, color: S.view.color, mode: S.view.mode, busy: S.busy,
    missing: S.missing, install: installHint(S.missing),
    login: S.login, keyring: S.keyring, browsers: browsersHere(), botHit: S.botHit,
  })
  const tape = (id) => { const t = S.tapes.find((x) => x.id === id); if (!t) throw new Error('that tape no longer exists'); return t }

  // ---------------------------------------------------------------- mpv
  let mpv = null, sock = null, buf = '', reqId = 0
  const pending = new Map()
  const sockPath = path.join(os.tmpdir(), `tape-mpv-${process.pid}.sock`)
  function startMpv() {
    if (mpv && sock) return Promise.resolve()
    try { fs.unlinkSync(sockPath) } catch (e) {}
    mpv = spawn('mpv', ['--no-video', '--idle=yes', '--no-terminal', '--force-window=no', '--input-ipc-server=' + sockPath,
      '--ytdl=no', '--cache=yes', '--demuxer-max-bytes=8MiB', '--demuxer-max-back-bytes=2MiB',
      '--volume=' + S.player.vol, '--audio-display=no', '--osc=no'], { stdio: 'ignore' })
    mpv.on('exit', () => { mpv = null; sock = null; S.player.paused = true; stopVideo(); pub() })
    mpv.on('error', (e) => { S.player.error = e.code === 'ENOENT' ? 'mpv is not installed' : e.message; mpv = null; pub() })
    return new Promise((resolve, reject) => {
      let tries = 0
      const go = () => {
        const c = net.connect(sockPath)
        c.on('connect', () => { sock = c; wire(c); resolve() })
        c.on('error', () => { c.destroy(); if (++tries > 60) reject(new Error('mpv did not start')); else setTimeout(go, 100) })
      }
      go()
    })
  }
  function wire(c) {
    c.on('data', (d) => {
      buf += d
      let i
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1)
        if (!line) continue
        let m; try { m = JSON.parse(line) } catch (e) { continue }
        if (m.request_id && pending.has(m.request_id)) { const p = pending.get(m.request_id); pending.delete(m.request_id); m.error === 'success' ? p.resolve(m.data) : p.reject(new Error(m.error)) }
        else if (m.event) onMpv(m)
      }
    })
    ;['time-pos', 'duration', 'pause', 'media-title', 'volume', 'paused-for-cache'].forEach((n, i) => cmd(['observe_property', i + 1, n]).catch(() => {}))
    // a loudness meter on the audio path, so the screen can pulse with the music (optional)
    cmd(['af', 'add', '@lv:lavfi=[astats=metadata=1:reset=1:measure_perchannel=none:measure_overall=RMS_level]']).catch(() => {})
  }
  function cmd(c) {
    if (!sock) return Promise.reject(new Error('player not running'))
    const id = ++reqId
    return new Promise((resolve, reject) => { pending.set(id, { resolve, reject }); sock.write(JSON.stringify({ command: c, request_id: id }) + '\n'); setTimeout(() => { if (pending.delete(id)) reject(new Error('player did not answer')) }, 8000) })
  }
  let lastPosPub = 0
  function onMpv(m) {
    if (m.event === 'property-change') {
      const v = m.data
      if (m.name === 'time-pos') { if (v != null) { S.player.pos = v; posAt = Date.now(); if (posAt - lastPosPub > 1000) { lastPosPub = posAt; pub() } } return }
      if (m.name === 'duration') S.player.dur = v || S.player.dur
      else if (m.name === 'pause') { S.player.paused = !!v; v ? stopVideo() : restartVideo() }
      else if (m.name === 'volume') S.player.vol = Math.round(v || 0)
      else if (m.name === 'paused-for-cache') S.player.loading = !!v
      pub()
    } else if (m.event === 'file-loaded') {
      S.player.loading = false; S.player.error = null; S.botHit = false; loaded = true; fails = 0; pub()
      if (resumeAt > 1) cmd(['seek', resumeAt, 'absolute']).catch(() => {})
      resumeAt = 0
      restartVideo()
    } else if (m.event === 'end-file') {
      if (m.reason !== 'eof' && m.reason !== 'error') return                   // stop / redirect: we asked for it
      const cur = S.queue[S.qi], pos = S.player.pos, dur = S.player.dur
      log.info('track ended', m.reason, m.file_error || '', `${pos.toFixed(1)}/${(dur || 0).toFixed(0)}s`, 'try', tries)
      // YouTube sometimes refuses a stream link (HTTP 403), at the start or a few seconds in, and
      // mpv reports that as the end of the file. A track that "ends" well before its length failed:
      // fetch a fresh link and carry on from the same second. Only skip after that fails twice.
      const early = m.reason === 'eof' && dur > 20 && pos < dur - 8
      if (m.reason === 'eof' && !early) { next(true).catch(() => {}); return }
      if (cur && tries < 2) {
        tries++
        S.player.loading = true; S.player.error = null; pub()
        setTimeout(() => { if (S.queue[S.qi] === cur) load(S.qi, { resume: Math.max(0, pos - 1), auto: true }).catch(() => {}) }, 700)
        return
      }
      loaded = false
      giveUp(cur, Object.assign(new Error('YouTube would not play “' + ((cur || {}).title || 'this track') + '”'), { kind: 'stream' }))
    }
  }
  const clock = () => S.player.pos + (S.player.paused || S.player.loading ? 0 : (Date.now() - posAt) / 1000)

  // ---------------------------------------------------------------- tapes
  async function add({ url, into }) {
    if (!isUrl(url)) throw new Error('paste a full link that starts with https://')
    url = url.trim()
    S.busy = { what: 'reading the link', url }; pub()
    try {
      const raw = await run('yt-dlp', ['-J', '--flat-playlist', '--no-warnings', ...cookieArgs(), '--', url], { timeout: 120000 })
      const d = JSON.parse(raw)
      if (d._type === 'playlist') {
        const tracks = (d.entries || []).filter((e) => e && (e.url || e.id)).map(trackFrom)
        const existing = S.tapes.find((t) => t.kind === 'youtube' && t.url === url)
        if (existing) { existing.tracks = tracks; existing.syncedAt = Date.now(); save(); return { tape: existing.id, message: `“${existing.name}” is already on your shelf, so it was synced: ${tracks.length} tracks` } }
        const t = { id: uid(), name: d.title || 'YouTube playlist', kind: 'youtube', url, syncedAt: Date.now(), tracks }
        S.tapes.unshift(t); save()
        return { tape: t.id, message: `new tape “${t.name}” with ${tracks.length} tracks` }
      }
      const target = S.tapes.find((t) => t.id === into && t.kind === 'mix') || S.tapes.find((t) => t.id === SINGLES)
      const tr = trackFrom(d)
      if (target.tracks.some((x) => x.url === tr.url)) return { tape: target.id, message: `already in “${target.name}”` }
      target.tracks.push(tr); save()
      return { tape: target.id, message: `added “${tr.title}” to “${target.name}”` }
    } finally { S.busy = null; pub() }
  }
  async function sync({ id }) {
    const t = tape(id)
    if (t.kind !== 'youtube') throw new Error('only YouTube playlists can be synced')
    S.busy = { what: 'syncing ' + t.name, url: t.url }; pub()
    try {
      const d = JSON.parse(await run('yt-dlp', ['-J', '--flat-playlist', '--no-warnings', ...cookieArgs(), '--', t.url], { timeout: 120000 }))
      const before = t.tracks.length
      t.tracks = (d.entries || []).filter((e) => e && (e.url || e.id)).map(trackFrom); t.syncedAt = Date.now(); save()
      const diff = t.tracks.length - before
      return { message: `synced “${t.name}”: ${t.tracks.length} tracks${diff ? ` (${diff > 0 ? '+' : ''}${diff})` : ', nothing new'}` }
    } finally { S.busy = null; pub() }
  }
  function create({ name }) { const t = { id: uid(), name: String(name || '').trim().slice(0, 60) || 'New mix', kind: 'mix', tracks: [] }; S.tapes.splice(S.tapes.findIndex((x) => x.id === SINGLES), 0, t); save(); pub(); return { tape: t.id, message: `made “${t.name}”. Paste links while it is open to fill it` } }
  function rename({ id, name }) { const t = tape(id); t.name = String(name || '').trim().slice(0, 60) || t.name; save(); pub(); return { message: 'renamed to “' + t.name + '”' } }
  function del({ id }) { if (id === SINGLES) throw new Error('Singles is where loose videos live, so it stays'); const t = tape(id); S.tapes = S.tapes.filter((x) => x !== t); if (S.from === id) S.from = null; save(); pub(); return { message: `removed “${t.name}”` } }
  function tracks({ id }) { const t = tape(id); return { ...tapeInfo(t), tracks: t.tracks.slice(0, 2000) } }
  function removeTrack({ id, trackId }) { const t = tape(id); if (t.kind !== 'mix') throw new Error('this tape mirrors a YouTube playlist; edit it on YouTube and sync'); t.tracks = t.tracks.filter((x) => x.id !== trackId); save(); pub(); return { message: 'removed' } }
  function copy({ id, trackId, to }) {
    const tr = tape(id).tracks.find((x) => x.id === trackId), dst = tape(to)
    if (!tr) throw new Error('track not found'); if (dst.kind !== 'mix') throw new Error('you can only add tracks to your own mixes')
    if (dst.tracks.some((x) => x.url === tr.url)) return { message: `already in “${dst.name}”` }
    dst.tracks.push({ ...tr, id: uid() }); save(); pub(); return { message: `added to “${dst.name}”` }
  }
  function moveTape({ id, dir }) { const i = S.tapes.findIndex((x) => x.id === id), j = i + (dir < 0 ? -1 : 1); if (i < 0 || j < 0 || j >= S.tapes.length) return {}; const [x] = S.tapes.splice(i, 1); S.tapes.splice(j, 0, x); save(); pub(); return {} }

  // ---------------------------------------------------------------- playback
  async function play({ id, index, shuffle }) {
    const t = tape(id)
    if (!t.tracks.length) throw new Error(`“${t.name}” is empty`)
    let q = t.tracks.slice(), start = Math.max(0, Math.min(index || 0, q.length - 1))
    if (shuffle ?? S.shuffle) {
      const first = index != null ? q.splice(start, 1)[0] : null      // a track you clicked plays first
      for (let i = q.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [q[i], q[j]] = [q[j], q[i]] }
      if (first) q.unshift(first)
      start = 0
    }
    S.queue = q; S.from = t.id
    await load(start)
    return {}
  }
  let tries = 0, resumeAt = 0, fails = 0, loadSeq = 0, loaded = false
  // tries: stream retries for this track; resumeAt: where to pick up after one;
  // fails: songs in a row that would not start (so a block never turns into a skip-spree)
  async function load(i, { resume, auto } = {}) {
    if (i < 0 || i >= S.queue.length) return
    if (resume == null) tries = 0
    if (!auto) fails = 0
    resumeAt = resume || 0
    const my = ++loadSeq
    S.qi = i
    const t = S.queue[i]
    loaded = false
    Object.assign(S.player, { title: t.title, channel: t.channel || null, pos: resumeAt, dur: t.duration || 0, loading: true, paused: false, error: null }); posAt = Date.now()
    stopVideo(); pub()
    let src = t.url
    try { src = (await resolve(t, { fresh: resume != null })).audio }
    catch (e) {
      if (my !== loadSeq) return
      if (e.kind !== 'unsupported') { giveUp(t, e); return }                  // anything yt-dlp cannot read, mpv may still open itself
    }
    if (my !== loadSeq) return
    await startMpv()
    await cmd(['loadfile', src, 'replace'])
    await cmd(['set_property', 'pause', false])
    if (resume == null) showArt(t)
  }
  // a song that would not start. Retrying a bot check only adds to it, so: say why, try the next
  // song, and stop after a couple in a row instead of racing through the whole playlist.
  function giveUp(t, e) {
    fails++
    S.player.loading = false
    const bot = e.kind === 'bot', limit = bot ? 2 : 3
    if (bot) S.botHit = true
    log.info('could not start', e.kind || 'other', e.message, 'fails', fails)
    if (fails >= limit) {
      S.player.paused = true
      S.player.error = bot ? 'YouTube keeps asking this computer to prove it is not a bot, so Tape stopped. Wait a while and press play again' : e.message + ' (stopped after ' + fails + ' in a row)'
      pub(); return
    }
    S.player.error = e.message + ', trying the next one'; pub()
    setTimeout(() => { if (S.queue[S.qi] === t) next(true).catch(() => {}) }, 1500)
  }
  async function next(auto = false) {
    if (S.qi < 0) return {}
    let i = S.qi + 1
    if (i >= S.queue.length) {
      if (!S.repeat) { if (auto) { S.player.paused = true; stopVideo(); pub() } return { message: auto ? '' : 'end of the tape. Turn on loop to go round again' } }
      i = 0
    }
    await load(i, { auto }); return {}
  }
  async function prev() { if (S.qi < 0) return {}; if (clock() > 4 || S.qi === 0) { await seek({ t: 0 }); return {} } await load(S.qi - 1); return {} }
  async function toggle() {
    if (S.player.loading) return {}
    if (!mpv || S.qi < 0 || !loaded) {
      if (S.queue.length) { await load(Math.max(0, S.qi)); return {} }
      const t = S.tapes.find((x) => x.tracks.length); if (t) return play({ id: t.id }); return { message: 'nothing to play yet. Paste a YouTube link first' }
    }
    await cmd(['cycle', 'pause']); return {}
  }
  async function seek({ t, rel }) {
    if (!mpv || S.qi < 0) return {}
    if (rel != null) await cmd(['seek', rel, 'relative']); else await cmd(['seek', Math.max(0, t), 'absolute'])
    setTimeout(restartVideo, 200)
    return {}
  }
  async function volume({ v }) { S.player.vol = Math.max(0, Math.min(130, Math.round(v))); if (mpv) await cmd(['set_property', 'volume', S.player.vol]).catch(() => {}); save(); pub(); return {} }
  function opt({ shuffle, repeat, color, mode }) {
    if (shuffle != null) S.shuffle = !!shuffle; if (repeat != null) S.repeat = !!repeat; if (color != null) S.view.color = !!color
    if (MODES.includes(mode) && mode !== S.view.mode) S.view.mode = mode       // the panel re-measures and reports; frames follow at once
    save(); pub(); return {}
  }
  async function stop() { stopVideo(); if (mpv) await cmd(['stop']).catch(() => {}); Object.assign(S.player, { paused: true, title: null, channel: null, pos: 0, dur: 0 }); S.qi = -1; S.queue = []; S.from = null; pub(); return {} }

  // ---------------------------------------------------------------- the picture
  // ffmpeg decodes from slightly ahead of the music; frames wait in a small queue and go out when
  // the audio clock reaches them, batched (Orca allows 200 posts per 10 s), so the picture never
  // runs behind and never needs a restart just because the stream took a second to open.
  let ff = null, ffBase = 0, ffN = 0, ffAt = 0, lead = 1.5, vq = [], tick = null, art = null, shown = null, seq = 0, starting = false, warned = null
  const MW = 256, MH = 144                                                     // what ffmpeg decodes; every look is cut from this
  const streams = new Map()
  const cookieArgs = () => (S.login ? ['--cookies-from-browser', S.login] : [])
  async function setLogin({ browser }) {
    const b = BROWSERS[browser] ? browser : ''
    if (b === S.login && !browser) return {}
    S.login = b; streams.clear(); fails = 0; S.player.error = null; S.botHit = false
    S.keyring = await keyringHint(b)
    log.info('browser login', b || 'off', S.keyring ? '(needs secretstorage)' : ''); save(); pub()
    return { message: b ? 'Tape will use your ' + b + ' login for YouTube. Press play' : 'browser login is off' }
  }
  const MODES = ['video', 'ascii', 'dots']
  const grid = () => (S.view.mode === 'video' ? [1, 1] : [SX, SY])           // source pixels per cell
  function convert(rgb) {
    const { cols, rows, mode } = S.view, [gx, gy] = grid()
    const px = fit(rgb, MW, MH, cols * gx, rows * gy)
    return (mode === 'dots' ? frameToBraille : mode === 'video' ? frameToPixels : frameToAscii)(px, cols, rows)
  }
  let lvl = -60
  const meter = () => cmd(['get_property', 'af-metadata/lv']).then((m) => { const v = parseFloat(m && m['lavfi.astats.Overall.RMS_level']); lvl = Number.isFinite(v) ? v : -60 }).catch(() => {})
  const pack = (f) => ({ chars: f.chars, colors: Buffer.from(f.colors).toString('base64') })
  const scaleTo = `scale=${MW}:${MH}:force_original_aspect_ratio=increase:flags=area,crop=${MW}:${MH}`

  // One yt-dlp call per song returns the audio link and the video link together (half the
  // requests YouTube sees), and the exact reason when it refuses. Links last about an hour.
  const VIDEO_SEL = 'bv*[height<=360][vcodec!*=av01]/bv*[height<=480]/b[height<=480]/b'
  const inflight = new Map()
  async function resolve(t, { fresh = false } = {}) {
    if (fresh) streams.delete(t.url)
    const hit = streams.get(t.url)
    if (hit && Date.now() - hit.at < 3600e3) return hit
    if (inflight.has(t.url)) return inflight.get(t.url)
    const job = (async () => {
      await probe
      const out = await run('yt-dlp', ['-g', '--no-warnings', '--no-playlist', ...jsArgs, ...cookieArgs(), '-f', 'bestaudio/best,' + VIDEO_SEL, '--', t.url], { timeout: 60000 })
      const urls = out.split('\n').map((x) => x.trim()).filter(isUrl)
      if (!urls.length) throw Object.assign(new Error('no stream found for that link'), { kind: 'other' })
      const r = { audio: urls[0], video: urls[1] || null, at: Date.now() }
      streams.set(t.url, r)
      return r
    })().finally(() => inflight.delete(t.url))
    inflight.set(t.url, job)
    return job
  }
  function stopVideo() { seq++; starting = false; if (ff) { try { ff.kill('SIGKILL') } catch (e) {} ff = null } vq = []; clearInterval(tick); tick = null }

  async function restartVideo() {
    const t = S.queue[S.qi]
    stopVideo()
    if (!S.view.visible || !t || S.player.paused || !mpv) return
    const my = seq
    let url
    starting = true
    try { url = (await resolve(t)).video; if (!url) return }
    catch (e) { if (warned !== t) { warned = t; log.warn('video', e.message) } return }       // audio-only: the cover stays up
    finally { if (my === seq) starting = false }
    if (my !== seq) return
    const start = clock() + lead, size = MW * MH * 3
    const p = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-threads', '1', '-ss', start.toFixed(2), '-re', '-i', url, '-an', '-sn',
      '-vf', `fps=${FPS},${scaleTo}`, '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1'], { stdio: ['ignore', 'pipe', 'pipe'] })
    let errText = ''
    p.stderr.on('data', (d) => { if (errText.length < 800) errText += d })
    p.on('error', (e) => log.warn('video', e.code === 'ENOENT' ? 'ffmpeg is not installed' : e.message))
    p.on('close', (code) => {
      if (code && ff === p) { log.warn('video stopped', code, errText.trim().slice(0, 300)); streams.delete(t.url) }   // a refused link: fetch a fresh one next time
    })
    ff = p; ffBase = start; ffN = 0; ffAt = Date.now()
    let acc = Buffer.alloc(0)
    p.stdout.on('data', (d) => {
      if (ff !== p) return
      acc = acc.length ? Buffer.concat([acc, d]) : d
      while (acc.length >= size) {
        const frame = Buffer.from(acc.subarray(0, size)); acc = acc.subarray(size)
        vq.push({ t: ffBase + ffN / FPS, rgb: frame }); ffN++
        if (vq.length > FPS * 8) vq.shift()
      }
    })
    p.on('exit', () => { if (ff === p) ff = null })
    tick = setInterval(() => {
      if (my !== seq) return
      const now = clock(), { cols, rows, mode } = S.view
      while (vq.length > 1 && vq[1].t <= now - 0.05) vq.shift()                    // late frames are dropped, never shown
      const due = []
      while (vq.length && vq[0].t < now + 0.2) { const f = vq.shift(); if (f.t >= now - 0.15) due.push(f) }
      meter()
      if (due.length) {
        if (!cols || !rows) return
        // Orca drops posts over 256 KiB, so big pictures go out in several smaller batches
        let batch = [], bytes = 0
        const flush = () => { if (batch.length) post('tape.frames', { cols, rows, mode, lvl, frames: batch }); batch = []; bytes = 0 }
        shown = { t: S.queue[S.qi], rgb: due[due.length - 1].rgb }                 // so a paused screen can be redrawn in another look
        for (const f of due) {
          const out = { d: Math.max(0, Math.round((f.t - now) * 1000)), ...pack(convert(f.rgb)) }
          const n = out.chars.length * 3 + out.colors.length
          if (bytes + n > 180e3) flush()
          batch.push(out); bytes += n
        }
        flush(); return
      }
      // nothing due: if the stream has fallen behind the music for a while, start further ahead
      const newest = ffBase + ffN / FPS
      if (Date.now() - ffAt > 4000 && newest < now - 1) { lead = Math.min(6, lead + 1.5); restartVideo() }
    }, 200)
  }

  // when no video is running: the last frame shown (paused), else the cover, decoded once per track
  // and redrawn in whatever look and size the panel has now
  function emitStill() {
    const { cols, rows, mode, visible } = S.view, cur = S.queue[S.qi]
    const src = shown && shown.t === cur ? shown.rgb : art && art.t === cur ? art.rgb : null
    if (!src || !cols || !rows || !visible) return
    post('tape.frames', { cols, rows, mode, still: true, frames: [{ d: 0, ...pack(convert(src)) }] })
  }
  async function showArt(t) {
    art = null
    if (!t || !t.thumb) return
    try {
      const rgb = await new Promise((resolve, reject) => {
        const p = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-i', t.thumb, '-frames:v', '1', '-vf', scaleTo, '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1'], { stdio: ['ignore', 'pipe', 'ignore'] })
        const chunks = []; p.stdout.on('data', (d) => chunks.push(d)); p.on('error', reject)
        p.on('close', (c) => (c === 0 ? resolve(Buffer.concat(chunks)) : reject(new Error('cover'))))
      })
      if (S.queue[S.qi] !== t || rgb.length !== MW * MH * 3) return
      art = { t, rgb }
      if (!ff) emitStill()
    } catch (e) { /* no cover, no problem */ }
  }

  function view({ cols, rows, visible }) {
    const nc = Math.max(8, Math.min(240, cols | 0)), nr = Math.max(4, Math.min(140, rows | 0))
    const changed = nc !== S.view.cols || nr !== S.view.rows
    Object.assign(S.view, { cols: nc, rows: nr, visible: !!visible })
    if (!S.view.visible) { stopVideo(); return {} }
    if (!ff) { emitStill(); if (!starting) restartVideo() }                       // something to look at straight away
    return {}
  }

  function dispose() { stopVideo(); if (mpv) { try { mpv.kill() } catch (e) {} } try { fs.unlinkSync(sockPath) } catch (e) {} }

  const handlers = {
    'tape.state': async () => { await ready; return snapshot() },
    'tape.tracks': tracks, 'tape.add': add, 'tape.sync': sync, 'tape.create': create, 'tape.rename': rename, 'tape.delete': del,
    'tape.removeTrack': removeTrack, 'tape.copy': copy, 'tape.moveTape': moveTape,
    'tape.play': play, 'tape.toggle': toggle, 'tape.next': () => next(false), 'tape.prev': prev, 'tape.jump': ({ index }) => load(index).then(() => ({})),
    'tape.recheck': checkTools, 'tape.login': setLogin,
    'tape.seek': seek, 'tape.volume': volume, 'tape.opt': opt, 'tape.stop': stop, 'tape.view': view,
  }
  return { handlers, dispose, state: S, ready }
}
