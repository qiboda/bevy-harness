import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
const children = []
function session() {
  const p = spawn(
    process.argv[2] || 'target/debug/bevy-harness.exe',
    ['--mcp', '--project', process.argv[3] || '../bevy'],
    { stdio: ['pipe', 'pipe', 'inherit'] },
  )
  children.push(p)
  const lines = createInterface({ input: p.stdout })[Symbol.asyncIterator]()
  let id = 0
  return async (name, args = {}) => {
    p.stdin.write(
      JSON.stringify({
        jsonrpc: '2.0',
        method: 'tools/call',
        id: ++id,
        params: { name, arguments: args },
      }) + '\n',
    )
    const r = JSON.parse((await lines.next()).value).result
    if (r.isError) throw Error(r.content[0].text)
    return JSON.parse(r.content[0].text)
  }
}
async function launch(name) {
  const call = session()
  const s = await call('bevy_start', { target: 'bevy/example/' + name, mode: 'run', timeout: 300 })
  assert(s.managedBrp)
  assert(s.command.includes('bevy_harness'))
  for (;;) {
    const r = await call('bevy_status')
    assert.equal(r.summary.state, 'running', JSON.stringify(r.lines.slice(-10)))
    if (r.summary.brpPort) {
      const info = await call('bevy_brp', { method: 'app.info' })
      const stats = await call('bevy_brp', { method: 'world.summarize' })
      console.log(name, r.summary.brpPort, info.bevy_version, stats.total_entities)
      return { call, port: r.summary.brpPort }
    }
    await delay(500)
  }
}
try {
  const [a, b] = await Promise.all([launch('3d_scene'), launch('server')])
  assert.notEqual(a.port, b.port)
  await a.call('bevy_stop')
  await delay(500)
  await b.call('bevy_brp', { method: 'app.info' })
  await b.call('bevy_stop')
  console.log('BRP isolated ports OK')
} finally {
  for (const c of children) c.stdin.end()
}
