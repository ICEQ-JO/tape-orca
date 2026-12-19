// Tape inside Orca: hosts the engine in the plugin worker, feeds the side panel,
// keeps the status bar in sync, and watches for agents that need you in other workspaces.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import { createEngine } from '../engine/engine.mjs'

export default async function activate(orca) {
  const log = { info: (...a) => { try { orca.log(a.join(' ')) } catch (e) {} }, warn: (...a) => { try { orca.log('warn: ' + a.join(' ')) } catch (e) {} } }
  const call = (m, p) => orca.host.call(m, p)

  // an mpv left behind by a worker that died hard: stop it before starting fresh
  for (const f of fs.readdirSync(os.tmpdir()).filter((x) => /^tape-mpv-\d+\.sock$/.test(x))) {
    const pid = Number(f.match(/\d+/)[0])
    let alive = true; try { process.kill(pid, 0) } catch (e) { alive = false }
    if (!alive) { spawnSync('pkill', ['-f', f]); try { fs.unlinkSync(os.tmpdir() + '/' + f) } catch (e) {} }
  }

  const post = (event, data) => { try { orca.panels.post(event, data) } catch (e) {} if (event === 'tape.state') status(data) }
  const store = {
    get: async (key) => { const r = await call('storage.get', { key }); return r ? r.value : null },
    set: async (key, value) => { await call('storage.set', { key, value }) },
  }
  const engine = createEngine({ post, store, log })
  for (const [name, fn] of Object.entries(engine.handlers)) orca.panels.handle(name, (input) => fn(input || {}))
  for (const s of ['exit', 'SIGTERM', 'SIGINT']) process.on(s, () => { engine.dispose(); if (s !== 'exit') process.exit(0) })

  // ---------------------------------------------------------------- elsewhere: agents in other workspaces
  let fleet = { calling: [], working: [], finished: [] }, fleetSig = '', scanning = false, again = false
  async function scan() {
    if (scanning) { again = true; return }
    scanning = true
    try {
      const ws = (await call('workspace.list', { includeStatus: true })) || []
      const list = Array.isArray(ws) ? ws : ws.workspaces || []
      const busy = list.filter((w) => w.status && w.status.state && w.status.state !== 'inactive')
      const calling = [], working = [], finished = []
      const cutoff = Date.now() - 30 * 60e3
      for (const w of busy.slice(0, 30)) {
        let agents = []
        try { const r = await call('agents.list', { workspaceId: w.id }); agents = Array.isArray(r) ? r : (r && r.agents) || [] } catch (e) { continue }
        const where = [w.project, w.branch || w.name].filter(Boolean).join(' / ')
        for (const a of agents) {
          const row = { key: a.terminalId || a.sessionId || w.id + a.agent, agent: a.agent || 'agent', state: a.state, since: a.stateStartedAt || Date.now(), where, title: (a.task && a.task.title) || a.title || null, terminalId: a.terminalId || null, workspaceId: w.id }
          if (a.state === 'blocked' || a.state === 'waiting') calling.push(row)
          else if (a.state === 'working') working.push(row)
          else if (a.state === 'done' && row.since > cutoff) finished.push(row)
        }
      }
      calling.sort((a, b) => a.since - b.since); working.sort((a, b) => a.since - b.since); finished.sort((a, b) => b.since - a.since)
      fleet = { calling, working, finished: finished.slice(0, 5) }
      const sig = JSON.stringify(fleet)
      if (sig !== fleetSig) { fleetSig = sig; post('tape.fleet', fleet); status() }
    } catch (e) { log.warn('scan', e && e.message) }
    finally { scanning = false; if (again) { again = false; setTimeout(scan, 300) } }
  }
  let debounce = null
  const soon = () => { clearTimeout(debounce); debounce = setTimeout(scan, 400) }
  try { orca.events.on('agent.status.changed', soon) } catch (e) {}
  try { orca.events.on('workspace.changed', soon) } catch (e) {}
  setInterval(scan, 30000)
  scan()

  orca.panels.handle('tape.fleet', async () => fleet)
  orca.panels.handle('tape.focus', async (a) => {
    if (a && a.terminalId) { try { await call('terminal.focus', { terminalId: a.terminalId }); return true } catch (e) {} }
    if (a && a.workspaceId) { await call('workspace.open', { workspaceId: a.workspaceId }); return true }
    return false
  })

  // ---------------------------------------------------------------- status bar + commands
  let last = null, statusSig = ''
  function status(st) {
    if (st) last = st
    const p = last && last.player
    const n = fleet.calling.length
    const song = p && p.title ? (p.paused ? '‖ ' : '♪ ') + (p.title.length > 34 ? p.title.slice(0, 33) + '…' : p.title) : 'tape'
    const text = (n ? `▲${n} · ` : '') + song
    const tooltip = (n ? fleet.calling.map((a) => `${a.agent} needs you in ${a.where}`).join('\n') + '\n\n' : '') + (p && p.title ? p.title + (p.paused ? ' (paused)' : '') + '\nClick to play or pause' : 'Click to play your library')
    const sig = text + tooltip + n
    if (sig === statusSig) return
    statusSig = sig
    call('statusBar.update', { id: 'tape', text, tooltip, tone: n ? 'warning' : p && p.title && !p.paused ? 'accent' : 'neutral', icon: n ? 'bell' : p && !p.paused && p.title ? 'play' : 'pause' }).catch(() => {})
  }
  orca.commands.register('tape.toggle', () => engine.handlers['tape.toggle']())
  orca.commands.register('tape.next', () => engine.handlers['tape.next']())
  orca.commands.register('tape.prev', () => engine.handlers['tape.prev']())
  orca.commands.register('tape.stop', () => engine.handlers['tape.stop']())

  await engine.ready
  status({ player: { title: null, paused: true } })
  log.info('tape ready')
}
