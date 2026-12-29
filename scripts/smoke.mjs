import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import assert from 'node:assert/strict'
import { setTimeout as pause } from 'node:timers/promises'
import { resolve } from 'node:path'

const exe =
  process.argv[2] || resolve('target/debug/bevy-harness' + (process.platform === 'win32' ? '.exe' : ''))
const project = resolve(process.argv[3] || '../bevy')
const control = process.argv.includes('--control')
const perfetto = process.argv.includes('--perfetto')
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
  assert.equal(tools.length, 11)
  assert.ok(tools.some((t) => t.name === 'bevy_atom'))
  assert.ok(tools.some((t) => t.name === 'bevy_scene'))
  assert.ok(tools.some((t) => t.name === 'bevy_regression'))
  assert.ok(tools.some((t) => t.name === 'bevy_screenshot'))
  const methods = tools.find((t) => t.name === 'bevy_brp').inputSchema.properties.method.enum
  assert(methods.includes('schedule.list') && methods.includes('schedule.graph'))
  assert(methods.includes('assets.inspect'))
  for (const method of ['world.mutate_components', 'world.spawn_entity', 'world.despawn_entity']) {
    assert.equal(methods.includes(method), control)
    if (!control) await assert.rejects(brp(method, {}), /未授权/)
  }
  assert.equal(methods.includes('stepping.enable'), control)
  const target = 'bevy/example/server'
  const p = await call('bevy_project', { search: target })
  assert.equal(p.targets[0].key, target)
  assert((await call('bevy_source', { target })).source.includes('RemoteHttpPlugin'))
  if (!control) await assert.rejects(brp('input.key', { key_code: 'Space' }), /未授权/)
  await assert.rejects(brp('app.info'), /无法连接/)
  if (perfetto) assert.equal(p.targets[0].trace, 'trace_chrome')
  const first = await call('bevy_start', { target, mode: 'frame', frames: 45, log: 'info', perfetto })
  console.log(first.command)
  assert.equal(await waitDone(), 'success')
  const archived = (await call('bevy_history', { id: first.id })).summary
  assert.equal(archived.code, 0)
  if (perfetto) {
    assert.match(first.command, /trace_chrome/)
    assert.ok(archived.trace.events > 0 && archived.trace.bytes > 0)
    assert.equal(archived.trace.partial, false)
    console.log('Perfetto', archived.trace)
  }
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
  if (process.argv.includes('--assets')) {
    const rows = await brp('world.query', {
      data: {},
      filter: { with: ['bevy_mesh::components::Mesh3d'] },
    })
    assert(rows.length > 0)
    const entity = rows[0].entity
    const result = await call('bevy_brp', {
      runId: live.id,
      method: 'assets.inspect',
      params: { entity },
    })
    assert(result.references.some((r) => r.entity === entity && r.slot === 'mesh' && r.path === null))
    assert(result.references.some((r) => r.entity === entity && r.slot === 'material'))
    await assert.rejects(brp('assets.inspect', { path: '../private.png' }), /-32602|relative/)
    console.log('Read-only asset inspection OK')
  }
  const summary = await brp('world.summarize')
  console.log('summary', summary.total_entities, summary.total_archetypes)
  const data = await brp('world.inspect', { entity: entities[0].entity, include_relationships: true })
  console.log('entity', JSON.stringify(data).slice(0, 850))
  assert(data.components.length)
  // Engines predating the optional inspection extension omit this field.
  if ('relationships' in data) assert(Array.isArray(data.relationships))
  const schedules = await brp('schedule.list')
  assert(schedules.schedule_labels.includes('PostUpdate'))
  const { schedule_data: graph } = await brp('schedule.graph', { schedule_label: 'PostUpdate' })
  assert(graph.systems.length && graph.system_sets.length && graph.hierarchy.length)
  assert(graph.dependency.length)
  console.log('schedule', graph.name, graph.systems.length, 'systems', graph.dependency.length, 'edges')
  const scene = (view, args = {}) => call('bevy_scene', { view, runId: live.id, ...args })
  const state = await scene('state')
  assert.ok(state.app.bevy_version && state.world.total_entities > 0)
  assert.ok(!('archetype_summaries' in state.world))
  assert.ok((await scene('schedule')).schedule_labels.includes('Update'))
  const update = await scene('schedule', { schedule: 'Update', search: 'move_cube' })
  assert.ok(update.items.some((n) => 'System' in n.id))
  assert.ok(update.membership.length > 0)
  const cameras = await scene('cameras')
  const lights = await scene('lights')
  assert.ok(cameras.items.some((row) => row.matched.some((t) => t.endsWith('::Camera3d'))))
  assert.ok(lights.items.some((row) => row.matched.some((t) => t.endsWith('::PointLight'))))
  const resources = await scene('resources', { search: 'TestResource' })
  const { resource } = resources.items.find((r) => r.resource.endsWith('::TestResource'))
  assert.equal((await scene('resources', { resource })).serialized_value.bar, false)
  assert.equal((await scene('state', { resource })).resource.serialized_value.bar, false)
  const colliders = await scene('colliders')
  assert.equal(colliders.total, 0)
  console.log('Scene queries OK', cameras.total, 'cameras', lights.total, 'lights')
  if (p.targets[0].visual) {
    if (control) {
      await brp('stepping.enable')
      assert.equal((await brp('stepping.status')).enabled, true)
    }
    const shot = await rpc('tools/call', { name: 'bevy_screenshot', arguments: {} })
    assert.equal(shot.isError, false, shot.content[0].text)
    assert.equal(JSON.parse(shot.content[0].text).image.headless, false)
    assert.equal(shot.content[1].mimeType, 'image/png')
    if (control) await brp('stepping.disable')
    console.log('Windowed game capture OK')
  }
  if (control) {
    const component = 'bevy_transform::components::transform::Transform'
    const [row] = await brp('world.query', { data: { components: [component] } })
    const name = 'bevy_ecs::name::Name'
    const { entity } = await brp('world.spawn_entity', {
      components: { [name]: 'SceneProbe', [component]: row.components[component] },
    })
    assert.equal((await scene('entities', { search: 'sceneprobe' })).items[0].entity, entity)
    assert.equal((await scene('hierarchy', { entity })).items[0].parent, null)
    assert.ok((await scene('components', { entity })).items.includes(component))
    const x = row.components[component].translation[0]
    const write = (value) =>
      brp('world.mutate_components', { entity, component, path: 'translation.x', value })
    await write(x + 1)
    const read = await brp('world.get_components', { entity, components: [component], strict: true })
    assert.equal(read[component].translation[0], x + 1)
    const inspected = await scene('components', { entity, component })
    assert.equal(inspected.serialized_value.translation[0], x + 1)
    await write(x)
    await brp('world.despawn_entity', { entity })
    assert.equal((await scene('entities', { entity })).total, 0)
    await brp('input.key', { key_code: 'KeyA' })
    console.log('Spawn, Transform write/read/restore, despawn and input.key OK')
  }
  await call('bevy_stop')
  assert.equal(await waitDone(), 'stopped')
  await assert.rejects(scene('state'), /已结束/)
  await assert.rejects(brp('app.info'), /无法连接/)
  console.log('MCP + Bevy smoke OK')
} finally {
  child.stdin.end()
  clearTimeout(timer)
}
