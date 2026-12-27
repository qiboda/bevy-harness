import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import assert from 'node:assert/strict'
import { setTimeout as pause } from 'node:timers/promises'
import { resolve } from 'node:path'

const exe =
  process.argv[2] || resolve('target/debug/bevy-harness' + (process.platform === 'win32' ? '.exe' : ''))
const project = resolve(process.argv[3] || '../bevy')
const control = process.argv.includes('--control')
const child = spawn(
  exe,
  [
    '--mcp',
    '--project',
    project,
    ...(process.env.HARNESS_TOOLCHAIN ? ['--toolchain', process.env.HARNESS_TOOLCHAIN] : []),
    ...(control ? ['--control'] : []),
  ],
  { stdio: ['pipe', 'pipe', 'inherit'] },
)
const reader = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
let id = 0
const timer = setTimeout(() => {
  child.stdin.end()
  throw new Error('smoke timeout')
}, 900000)
async function rpc(method, params) {
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) + '\n')
  const { value, done } = await reader.next()
  assert(!done, 'MCP process closed unexpectedly')
  const message = JSON.parse(value)
  assert.equal(message.id, id)
  assert(!message.error, JSON.stringify(message.error))
  return message.result
}
async function call(name, args = {}) {
  const r = await rpc('tools/call', { name, arguments: args })
  if (r.isError) throw new Error(r.content[0].text)
  return JSON.parse(r.content[0].text)
}
const brp = (method, params) => call('bevy_brp', { method, params })
let after = 0
async function status() {
  const r = await call('bevy_status', { after })
  for (const line of r.lines) {
    console.log(line.text)
    after = line.n
  }
  return r.summary.state
}
async function waitDone() {
  let state
  do {
    await pause(300)
    state = await status()
  } while (state === 'running')
  return state
}
try {
  const init = await rpc('initialize', {
    protocolVersion: '2025-11-25',
    capabilities: {},
    clientInfo: { name: 'smoke', version: '1' },
  })
  assert.equal(init.serverInfo.name, 'bevy-harness')
  child.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n')
  const { tools } = await rpc('tools/list', {})
  assert.equal(tools.length, 7)
  const target = 'bevy/example/server'
  const p = await call('bevy_project', { search: target })
  assert.equal(p.targets[0].key, target)
  assert((await call('bevy_source', { target })).source.includes('RemoteHttpPlugin'))
  if (!control) await assert.rejects(brp('input.key', { key_code: 'Space' }), /未授权/)
  await assert.rejects(brp('app.info'), /无法连接/)
  const first = await call('bevy_start', { target, mode: 'frame', frames: 45, log: 'info' })
  console.log(first.command)
  assert.equal(await waitDone(), 'success')
  assert.equal((await call('bevy_history', { id: first.id })).summary.code, 0)
  after = 0
  const live = await call('bevy_start', {
    target,
    mode: 'run',
    features: ['bevy_ci_testing'],
    log: 'info',
  })
  console.log(live.command)
  await assert.rejects(call('bevy_start', { target, mode: 'run' }), /已有任务/)
  for (;;) {
    await pause(500)
    assert.equal(await status(), 'running')
    try {
      console.log(await brp('app.info'))
      break
    } catch (e) {
      if (!/无法连接|等待应用启动/.test(e.message)) throw e
    }
  }
  const entities = await brp('world.query', { data: { option: ['bevy_ecs::name::Name'] } })
  console.log(entities.length, 'entities', entities.slice(0, 2))
  assert(entities.length > 0)
  const summary = await brp('world.summarize')
  console.log('summary', summary.total_entities, summary.total_archetypes)
  const data = await brp('world.inspect', { entity: entities[0].entity })
  console.log('entity', JSON.stringify(data).slice(0, 850))
  assert(data.components.length)
  if (control) {
    const component = 'bevy_transform::components::transform::Transform'
    const [row] = await brp('world.query', { data: { components: [component] } })
    const entity = row.entity
    const x = row.components[component].translation[0]
    const write = (value) =>
      brp('world.mutate_components', { entity, component, path: 'translation.x', value })
    await write(x + 1)
    const read = await brp('world.get_components', { entity, components: [component], strict: true })
    assert.equal(read[component].translation[0], x + 1)
    await write(x)
    await brp('input.key', { key_code: 'KeyA' })
    console.log('Transform write/read/restore and input.key OK')
  }
  await call('bevy_stop')
  assert.equal(await waitDone(), 'stopped')
  await assert.rejects(brp('app.info'), /无法连接/)
  console.log('MCP + Bevy smoke OK')
} finally {
  child.stdin.end()
  clearTimeout(timer)
}
