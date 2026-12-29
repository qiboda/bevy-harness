// Real engine, renderer, Cargo jobs, MCP and ChatGPT bridge. No account or model call.
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'

const exe = resolve(process.argv[2] ?? 'target/debug/bevy-harness.exe')
const project = resolve(process.argv[3] ?? '../bevy')
const debugTools = process.argv.includes('--debug-tools')
const { ChatGPT } = await import(pathToFileURL(resolve(process.argv[4] ?? 'agent', 'chatgpt.mjs')).href)
const { agentInstructions } = await import(
  pathToFileURL(resolve(process.argv[4] ?? 'agent', 'instructions.mjs')).href
)
const home = await mkdtemp(join(tmpdir(), 'visual-agent-'))
const scene = 'bevy/example/3d_scene'
const orbit = 'bevy/example/animated_transform'
const frame = 80
const ready = Promise.withResolvers()
const paused = Promise.withResolvers()
const detached = Promise.withResolvers()

async function run(target, control, test) {
  const threadId = target
  const agent = new ChatGPT((event) => ({
    notify() {},
    close() {},
    async request(method, params) {
      if (method === 'initialize') return {}
      if (method === 'account/read') return { account: { type: 'chatgpt' } }
      if (method === 'thread/start') {
        assert.equal(params.isolatedDynamicTools, true)
        const brp = params.dynamicTools.find((t) => t.name === 'bevy_brp')
        assert.equal(brp.inputSchema.properties.method.enum.includes('stepping.enable'), control)
        assert.equal(brp.inputSchema.properties.method.enum.includes('harness.camera'), control)
        for (const method of ['harness.performance', 'harness.pick', 'harness.camera_status']) {
          assert.ok(brp.inputSchema.properties.method.enum.includes(method))
        }
        assert.ok(params.dynamicTools.some((t) => t.name === 'bevy_scene'))
        for (const method of ['world.mutate_components', 'world.spawn_entity', 'world.despawn_entity']) {
          assert.equal(brp.inputSchema.properties.method.enum.includes(method), control)
          assert.equal(params.baseInstructions.includes(method), control)
        }
        assert.ok(params.dynamicTools.some((t) => t.name === 'bevy_screenshot'))
        return {
          isolatedDynamicTools: true,
          thread: { id: threadId },
          modelProvider: 'openai',
          model: 'fixture',
        }
      }
      assert.equal(method, 'turn/start')
      const call = async (tool, fields = {}) => {
        const result = await event({
          method: 'item/tool/call',
          params: { threadId, tool, arguments: fields },
        })
        if (!result.success) throw Error(result.contentItems[0].text)
        const data = JSON.parse(result.contentItems[0].text)
        if (tool === 'bevy_screenshot') {
          const block = result.contentItems[1]
          assert.equal(block.type, 'inputImage')
          assert.match(block.imageUrl.slice(0, 34), /^data:image\/png;base64,iVBOR/)
          assert.ok(data.image.width > 0 && data.image.height > 0)
          assert.equal(data.image.headless, true)
          console.log(target, data.image.frame, data.image.width, data.image.height, data.comparison)
        }
        return data
      }
      const wait = async (state, runId) => {
        let after = 0
        for (;;) {
          const r = await call('bevy_status', { after, waitMs: 2500, ...(runId ? { runId } : {}) })
          after = r.lines.at(-1)?.n ?? after
          if (r.summary.state !== 'running') {
            assert.equal(r.summary.state, state, JSON.stringify(r.lines.slice(-8)))
            return r.summary
          }
          if (state === 'running' && r.summary.brpPort) return r.summary
          await delay(200)
        }
      }
      const start = async (mode) => {
        await call('bevy_start', {
          target,
          mode,
          headless: true,
          capture: mode === 'frame',
          frames: frame,
          features: ['bevy_ci_testing'],
          timeout: 600,
        })
        return wait(mode === 'frame' ? 'success' : 'running')
      }
      const stop = async () => {
        await call('bevy_stop')
        return wait('stopped')
      }
      await test({
        call,
        start,
        stop,
        wait,
        brp: (method, params) => call('bevy_brp', { method, params }),
      })
      await event({
        method: 'item/completed',
        params: { threadId, item: { type: 'agentMessage', text: 'ok' } },
      })
      await event({ method: 'turn/completed', params: { threadId, turn: { status: 'completed' } } })
    },
  }))
  try {
    await agent.run(
      { exe, project, home, target, prompt: 'test' },
      ['--mcp', '--project', project, '--agent-read', ...(control ? ['--control'] : [])],
      agentInstructions({ target, control }),
      () => {},
      {},
    )
  } catch (error) {
    for (const latch of [ready, paused, detached]) latch.resolve(null)
    throw error
  } finally {
    await agent.close()
  }
}
try {
  const results = await Promise.allSettled([
    run(scene, false, async ({ call, start, stop, brp }) => {
      const saved = await start('frame')
      assert.equal(saved.screenshot.frame, frame)
      const repeat = await start('frame')
      assert.equal(repeat.screenshot.frame, frame)
      assert.notEqual(repeat.id, saved.id)
      const pic = await call('bevy_screenshot', { id: repeat.id, baselineId: saved.id })
      assert.equal(pic.image.solid, false)
      assert.ok(pic.comparison.changedPercent <= 0.5)
      await assert.rejects(call('bevy_screenshot', { id: '../invalid' }))
      const live = await start('run')
      ready.resolve(live.brpPort)
      assert.ok(await paused.promise)
      await assert.rejects(brp('stepping.enable'), /未授权/)
      await assert.rejects(brp('harness.camera', { action: 'enable', session: 'readonly' }), /未授权/)
      await assert.rejects(brp('world.spawn_entity', { components: {} }), /未授权/)
      assert.equal((await brp('stepping.status')).enabled, false)
      const check = await call('bevy_screenshot', { baselineId: saved.id })
      assert.equal(check.image.solid, false)
      if (debugTools) {
        const perf = await brp('harness.performance')
        assert.ok(perf.samples > 0 && perf.samples <= 240 && perf.fps > 0 && perf.p95_ms > 0)
        assert.ok(perf.entities > 0 && perf.archetypes > 0)
        assert.equal((await brp('harness.camera_status')).active, false)
        assert.ok((await brp('harness.pick', { x: 0.5, y: 0.44 }))?.entity)
      }
      const result = await stop()
      assert.ok(result.screenshot)
      detached.resolve(true)
    }),
    run(orbit, true, async ({ call, start, stop, brp }) => {
      const live = await start('run')
      const port = await ready.promise
      assert.ok(port && port !== live.brpPort)
      // Wait for the GPU to finish pipeline creation before freezing Update.
      let visible = false
      for (let n = 0; n < 10 && !visible; n++) {
        await delay(500)
        visible = !(await call('bevy_screenshot')).image.solid
      }
      assert.ok(visible, 'animated_transform never rendered')
      await brp('stepping.enable')
      const first = await brp('stepping.status')
      assert.ok(first.enabled && first.cursor)
      paused.resolve(true)
      const transform = 'bevy_transform::components::transform::Transform'
      const name = 'bevy_ecs::name::Name'
      const positions = await brp('world.query', { data: { components: [name, transform] } })
      const planet = positions.find((row) => row.components[name] === 'planet')
      assert.ok(planet)
      const tree = await call('bevy_scene', { view: 'hierarchy', search: 'satellite', runId: live.id })
      assert.deepEqual(
        tree.items[0].ancestors.map((n) => n.name),
        ['planet', 'orbit_controller'],
      )
      assert.equal(tree.items[0].ancestors[0].entity, planet.entity)
      const { entity } = await brp('world.spawn_entity', { components: { [name]: 'AgentProbe' } })
      assert.equal((await call('bevy_scene', { view: 'entities', entity })).items[0].name, 'AgentProbe')
      await brp('world.despawn_entity', { entity })
      assert.equal((await call('bevy_scene', { view: 'entities', entity })).total, 0)
      const position = async () =>
        (
          await brp('world.get_components', {
            entity: planet.entity,
            components: [transform],
            strict: true,
          })
        )[transform].translation
      const frozen = await position()
      assert.equal((await call('bevy_screenshot')).image.solid, false)
      assert.deepEqual(await position(), frozen)
      assert.deepEqual((await brp('stepping.status')).cursor, first.cursor)
      await brp('stepping.step_frame')
      const next = await brp('stepping.status')
      assert.ok(next.enabled)
      assert.notDeepEqual(next.cursor, first.cursor)
      await brp('stepping.continue_frame')
      assert.ok((await brp('stepping.status')).enabled)
      assert.notDeepEqual(await position(), frozen)
      assert.ok(await detached.promise)
      await brp('stepping.disable')
      assert.equal((await brp('stepping.status')).enabled, false)
      const result = await stop()
      await call('bevy_screenshot', { id: result.id })
    }),
  ])
  for (const r of results) if (r.status === 'rejected') throw r.reason
  // This example contains only UI and a Camera2d without an explicit UI target.
  await run('bevy/example/borders', true, async ({ start, call, wait }) => {
    const saved = await start('frame')
    const pic = await call('bevy_screenshot', { id: saved.id })
    assert.equal(pic.image.frame, frame)
    assert.equal(pic.image.solid, false, 'offscreen UI is missing')
    const a = await start('run')
    const b = await call('bevy_start', {
      target: scene,
      mode: 'run',
      headless: true,
      parallel: true,
      features: ['bevy_ci_testing'],
      timeout: 300,
    })
    const other = await wait('running', b.id)
    assert.notEqual(other.brpPort, a.brpPort)
    assert.equal(
      (await call('bevy_status', { list: true })).filter((t) => t.state === 'running').length,
      2,
    )
    await assert.rejects(call('bevy_stop'), /runId/)
    await assert.rejects(call('bevy_screenshot'), /runId/)
    await assert.rejects(call('bevy_brp', { method: 'app.info' }), /runId/)
    await assert.rejects(call('bevy_scene', { view: 'state' }), /runId/)
    await call('bevy_brp', { method: 'stepping.enable', runId: a.id })
    assert.equal((await call('bevy_brp', { method: 'stepping.status', runId: b.id })).enabled, false)
    assert.equal((await call('bevy_brp', { method: 'stepping.status', runId: a.id })).enabled, true)
    assert.equal((await call('bevy_scene', { view: 'state', runId: b.id })).stepping.enabled, false)
    const pausedState = await call('bevy_scene', { view: 'state', runId: a.id })
    assert.equal(pausedState.stepping.enabled, true)
    assert.equal(pausedState.virtualTime.paused, true)
    await call('bevy_screenshot', { runId: a.id })
    if (debugTools) {
      const live = (method, params = {}, runId = b.id) => call('bevy_brp', { method, params, runId })
      const camera = (action, args = {}) =>
        live('harness.camera', { action, session: 'test-3d', ...args })
      let hit
      for (let retry = 0; retry < 12 && !hit; retry++) {
        await delay(200)
        hit = await live('harness.pick', { x: 0.5, y: 0.44 })
      }
      assert.ok(hit?.entity && hit.camera)
      assert.equal((await camera('enable', { camera: hit.camera })).camera, hit.camera)
      assert.equal((await live('harness.camera_status', {}, a.id)).active, false)
      await assert.rejects(camera('disable', { session: 'another-session' }), /另一会话/)
      await camera('focus', { entity: hit.entity })
      await camera('orbit', { dx: 0.08, dy: 0.015 })
      await camera('zoom', { delta: 1 })
      const moved = await call('bevy_screenshot', { runId: b.id })
      assert.equal(moved.image.solid, false)
      assert.equal((await live('harness.pick', { x: 0.5, y: 0.5 })).entity, hit.entity)
      await camera('reset')
      assert.equal((await camera('disable')).active, false)
      assert.equal((await live('harness.camera_status')).active, false)
      console.log('PASS: performance, scene picking, camera focus, orbit, zoom and session isolation')
    }
    await call('bevy_stop', { runId: a.id })
    await wait('stopped', a.id)
    await assert.rejects(call('bevy_brp', { method: 'app.info', runId: a.id }))
    await assert.rejects(call('bevy_scene', { view: 'entities', runId: a.id }))
    await assert.rejects(call('bevy_screenshot', { runId: a.id }))
    assert.equal((await call('bevy_status', { runId: b.id })).summary.brpPort, other.brpPort)
    await call('bevy_stop', { runId: b.id })
    await wait('stopped', b.id)
  })
  console.log(
    'PASS: isolated concurrent offscreen runs, pause, steps, PNG, history, comparison, UI, mock Codex inputImage',
  )
} finally {
  await rm(home, { recursive: true, force: true, maxRetries: 4 })
}
