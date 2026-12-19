// Browser preview for Tape: runs the real engine, serves the UI, and stands in for Orca's
// request/post bridge with HTTP + server-sent events. Usage: node dev/server.mjs  ->  http://127.0.0.1:8770
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createEngine } from '../engine/engine.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const UI = path.join(here, '..', 'ui')
const STORE = path.join(here, '.store.json')
const PORT = +process.env.PORT || 8770

const clients = new Set()
const post = (event, data) => { const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`; for (const c of clients) c.write(msg) }
const store = {
  get: async (k) => { try { return JSON.parse(fs.readFileSync(STORE, 'utf8'))[k] ?? null } catch (e) { return null } },
  set: async (k, v) => { let d = {}; try { d = JSON.parse(fs.readFileSync(STORE, 'utf8')) } catch (e) {} d[k] = v; fs.writeFileSync(STORE, JSON.stringify(d, null, 1)) },
}
const engine = createEngine({ post, store, log: console })

// a pretend fleet so the "elsewhere" strip has something to show outside Orca
const t0 = Date.now()
const fleet = () => ({
  calling: [{ key: 'a1', agent: 'claude', state: 'blocked', since: t0 - 161e3, where: 'shop-api / fix-checkout', title: 'Approve: rm -rf build/' }],
  working: [
    { key: 'a2', agent: 'codex', state: 'working', since: t0 - 14 * 60e3, where: 'docs-site / main', title: 'Write migration tests' },
    { key: 'a3', agent: 'gemini', state: 'working', since: t0 - 3 * 60e3, where: 'infra / feat/rate-limit', title: 'Summarise PR #412' },
  ],
  finished: [{ key: 'a4', agent: 'opencode', state: 'done', since: Date.now() - 9 * 60e3, where: 'shop-api / audit', title: 'Fix flaky CI' }],
})
const handlers = { ...engine.handlers, 'tape.fleet': async () => fleet(), 'tape.focus': async () => true }

const TYPES = { '.html': 'text/html', '.mjs': 'text/javascript', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.png': 'image/png' }
http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x')
  if (u.pathname === '/events') {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' })
    res.write(': hi\n\n'); clients.add(res); req.on('close', () => clients.delete(res)); return
  }
  if (u.pathname.startsWith('/api/') && req.method === 'POST') {
    let body = ''; for await (const c of req) body += c
    const name = u.pathname.slice(5), h = handlers[name]
    res.setHeader('content-type', 'application/json')
    if (!h) { res.writeHead(404); res.end(JSON.stringify({ error: 'unknown ' + name })); return }
    try { res.end(JSON.stringify({ output: await h(body ? JSON.parse(body) : {}) })) }
    catch (e) { res.writeHead(400); res.end(JSON.stringify({ error: e.message })) }
    return
  }
  const f = path.normalize(path.join(UI, u.pathname === '/' ? 'index.html' : u.pathname))
  if (!f.startsWith(UI) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); res.end(); return }
  res.writeHead(200, { 'content-type': TYPES[path.extname(f)] || 'application/octet-stream', 'cache-control': 'no-store' })
  fs.createReadStream(f).pipe(res)
}).listen(PORT, '127.0.0.1', () => console.log(`tape preview on http://127.0.0.1:${PORT}`))

for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => { engine.dispose(); process.exit(0) })
