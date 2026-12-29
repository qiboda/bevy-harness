import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { checkedHit, debugCamera, shotPoint } from '../src/sceneDebug.ts'

test('使用显示图像的边界，忽略留黑、无效大小与非数值坐标', () => {
  const image = { left: 125, top: 20, width: 800, height: 450 }
  assert.deepEqual(shotPoint(image, 525, 245), { x: 0.5, y: 0.5 })
  assert.deepEqual(shotPoint(image, 125, 470), { x: 0, y: 1 })
  for (const [x, y] of [
    [124, 60],
    [926, 25],
    [500, 19],
    [525, 471],
    [NaN, 55],
  ])
    assert.equal(shotPoint(image, x, y), undefined)
  assert.equal(shotPoint({ ...image, width: 0 }, 125, 66), undefined)
})

test('拾取命中保留实体代次，拒绝无效边框和世界坐标', () => {
  const hit = {
    entity: '2v1',
    name: null,
    camera: '4v0',
    distance: 3.5,
    method: 'aabb',
    bounds: { x: 0.1, y: 0.2, width: 0.9, height: 0.4 },
    position: [0, 3, 5],
  }
  assert.deepEqual(checkedHit(hit), hit)
  assert.equal(checkedHit(null), null)
  for (const change of [
    { entity: 45 },
    { bounds: { ...hit.bounds, width: 1 } },
    { position: [1, Infinity, 2] },
    { method: 'screen' },
  ])
    assert.throws(() => checkedHit({ ...hit, ...change }), /无效的拾取/)
})

const view = {
  active: true,
  camera: '20v0',
  cameras: [{ entity: '20v0', kind: '3d', name: '' }],
  position: [1, 2, 3],
  distance: 5,
}
function harness() {
  const sent = [],
    states = [],
    failures = []
  const driver = debugCamera({
    send: (request) => {
      const pending = Promise.withResolvers()
      sent.push({ request, ...pending })
      return pending.promise
    },
    update: (status) => states.push(status),
    fail: (err) => failures.push(err),
  })
  const resolve = async (index, value = view) => {
    sent[index].resolve(value)
    await flush()
  }
  return { ...driver, sent, states, failures, resolve }
}

test('相机一次只发一条命令，合并相邻拖动量并保持动作顺序', async () => {
  const h = harness()
  h.command({ action: 'enable' })
  h.command({ action: 'focus', entity: '42v5' })
  for (let i = 0; i < 80; i++) h.command({ action: 'orbit', dx: 0.125, dy: -0.001 })
  h.command({ action: 'pan', dx: 0.1, dy: 0 })
  h.command({ action: 'zoom', delta: -20 })
  h.command({ action: 'heartbeat' })
  assert.equal(h.sent.length, 1)
  for (let i = 0; i < 5; i++) await h.resolve(i)
  const commands = h.sent.map((s) => s.request)
  assert.deepEqual(
    commands.map((c) => c.action),
    ['enable', 'focus', 'orbit', 'pan', 'zoom'],
  )
  assert.equal(commands[1].entity, '42v5')
  assert.equal(commands[2].dx, 2)
  assert.ok(Math.abs(commands[2].dy + 0.08) < 1e-6)
  assert.equal(commands[4].delta, -10)
  assert.ok(commands.slice(1).every((c) => c.session === commands[0].session && c.camera === '20v0'))
  h.command({ action: 'heartbeat' })
  await h.resolve(5)
  assert.equal(h.states.length, 5)
  h.dispose()
  assert.equal(h.sent.at(-1).request.action, 'disable')
  assert.equal(h.failures.length, 0)
})

test('切换实例时若开启命令未返回，迟到的响应只触发原实例释放', async () => {
  const h = harness()
  h.command({ action: 'enable' })
  h.command({ action: 'focus', entity: '3v0' })
  h.dispose()
  h.command({ action: 'reset' })
  await h.resolve(0)
  assert.deepEqual(h.sent[1].request, {
    action: 'disable',
    session: h.sent[0].request.session,
    camera: '20v0',
  })
  await h.resolve(1, { active: false, camera: null, cameras: [] })
  assert.equal(h.sent.length, 2)
  assert.equal(h.states.length, 0)
})

test('不同会话不能共享控制权，失败后不执行积压的操作', async () => {
  const a = harness(),
    b = harness()
  a.command({ action: 'enable' })
  b.command({ action: 'enable' })
  assert.notEqual(a.sent[0].request.session, b.sent[0].request.session)
  b.command({ action: 'reset' })
  b.sent[0].reject(Error('busy'))
  await flush()
  assert.equal(b.failures.length, 1)
  assert.equal(b.sent.length, 1)
  a.dispose()
  await a.resolve(0)
})

test('异常视角数据不会交给画面，清理过程中忽略新操作', async () => {
  const h = harness()
  h.command({ action: 'enable' })
  await h.resolve(0)
  h.command({ action: 'pan', dx: 0, dy: 0.1 })
  await h.resolve(1, { ...view, position: [0, null, 0] })
  assert.equal(h.sent[2].request.action, 'disable')
  h.command({ action: 'enable' })
  await h.resolve(2, { active: false, camera: null, cameras: [] })
  assert.equal(h.sent.length, 3)
  assert.equal(h.states.length, 1)
  assert.equal(h.failures.length, 1)
})
