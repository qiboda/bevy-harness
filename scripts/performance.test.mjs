import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'
import {
  appendPoint,
  decodePerformance,
  performanceError,
  plot,
  pollPerformance,
} from '../src/performance.ts'

const empty = {
  frame: null,
  elapsed_ms: null,
  samples: 0,
  fps: null,
  low_fps: null,
  frame_ms: null,
  mean_ms: null,
  p95_ms: null,
  max_ms: null,
  entities: 13,
  archetypes: 8,
  resources: 6,
  components: 20,
  diagnostics: [],
}
const sample = {
  ...empty,
  frame: 123,
  elapsed_ms: 2500,
  samples: 120,
  fps: 50,
  low_fps: 25,
  frame_ms: 14,
  mean_ms: 20,
  p95_ms: 31,
  max_ms: 40,
  diagnostics: [{ path: 'render/opaque/elapsed_gpu', value: 0.8, unit: 'ms' }],
}

test('可读取无渲染和无计时的实例，缺失测量不生成零值曲线', () => {
  assert.deepEqual(decodePerformance(empty), empty)
  const history = appendPoint([], empty, 0)
  assert.deepEqual(plot(history, '帧率', 10).lines, ['', ''])
  assert.deepEqual(plot(history, '帧耗时', 10).lines, ['', ''])
  assert.match(plot(history, '实体', 10).lines[0], /^M100/)
})

test('允许新增字段，拒绝无效性能数据并解释不支持的引擎版本', () => {
  assert.deepEqual(decodePerformance({ ...sample, extra: true }), sample)
  for (const data of [
    undefined,
    {},
    { ...sample, mean_ms: NaN },
    { ...sample, fps: Infinity },
    { ...sample, samples: 241 },
    { ...sample, entities: -1 },
    { ...sample, diagnostics: [{ value: 1 }] },
  ]) {
    assert.throws(() => decodePerformance(data), /不兼容/)
  }
  assert.match(performanceError('BRP -32601 • failed'), /harness.performance/)
  assert.equal(performanceError('游戏已断开'), '游戏已断开')
})

test('历史按 60 秒和条数双重限制，丢弃重复帧，计数或时钟倒退时重新开始', () => {
  let history = []
  for (let i = 0; i < 200; i++) history = appendPoint(history, { ...sample, frame: i }, i * 500)
  assert.equal(history.length, 121)
  assert.equal(history[0].at, 39500)
  assert.equal(history[0].diagnostics, undefined)
  const duplicate = appendPoint(history, { ...sample, frame: 199 }, 99800)
  assert.equal(duplicate, history)
  assert.equal(appendPoint(history, sample, 100000).length, 1)
  assert.equal(appendPoint(history, { ...sample, frame: 210, elapsed_ms: 200 }, 100000).length, 1)
  assert.equal(appendPoint(history, { ...sample, frame: 225 }, 161000).length, 1)
  for (let i = 200; i < 400; i++) history = appendPoint(history, { ...sample, frame: i }, 100000 + i)
  assert.equal(history.length, 121)
  assert.equal(history.at(-1).frame, 399)
})

test('曲线按时间戳定位，暂停或缺少 1% Low 时断开', () => {
  const history = [0, 10000, 10500, 11000, 15000].map((at, i) => ({
    ...sample,
    at,
    low_fps: i === 2 ? null : 25,
  }))
  const graph = plot(history, '帧率', 10)
  assert.equal(graph.points.length, 4)
  assert.equal(graph.x(graph.points[0]), 50)
  assert.equal(graph.x(graph.points.at(-1)), 100)
  assert.equal(graph.y(0), 100)
  assert.equal(graph.y(graph.limit), 0)
  assert.ok(graph.limit >= sample.fps)
  assert.equal(graph.lines[0].replace(/[^ML]/g, ''), 'MLLM')
  assert.equal(graph.lines[1].replace(/[^ML]/g, ''), 'MMM')
  assert.equal(plot(history, '帧耗时', 30).points.length, 5)
})

test('轮询等待上次响应，停止后忽略尚在途的请求', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const pending = []
  const received = []
  const stop = pollPerformance(
    () => new Promise((resolve) => pending.push(resolve)),
    (s) => received.push(s),
    assert.fail,
  )
  await setImmediate()
  t.mock.timers.tick(1500)
  assert.equal(pending.length, 1)
  pending[0](sample)
  await setImmediate()
  assert.deepEqual(received, [sample])
  t.mock.timers.tick(499)
  assert.equal(pending.length, 1)
  t.mock.timers.tick(1)
  assert.equal(pending.length, 2)
  stop()
  pending[1](empty)
  await setImmediate()
  t.mock.timers.tick(500)
  assert.equal(pending.length, 2)
  assert.deepEqual(received, [sample])
})

test('断开后停止轮询，立即卸载时不访问游戏', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const errors = []
  const read = async () => {
    throw new Error('无法连接')
  }
  pollPerformance(read, assert.fail, (err) => errors.push(err))()
  await setImmediate()
  assert.deepEqual(errors, [])
  const stop = pollPerformance(read, assert.fail, (err) => errors.push(err))
  await setImmediate()
  t.mock.timers.tick(3000)
  await setImmediate()
  stop()
  assert.deepEqual(errors, ['Error: 无法连接'])
})
