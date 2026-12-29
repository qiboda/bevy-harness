import assert from 'node:assert/strict'
import { test } from 'node:test'
import { cardWidth, fitCards, wirePath, zoomAt } from '../src/atomGraph.ts'
import { layoutAtom } from '../src/atomLayout.ts'
import { parseAtomScript } from '../src/atomScript.ts'

const draw = (source) => layoutAtom(parseAtomScript(source))

test('Buff 的启动和周期触发同一节点，结束分支排在它下方', () => {
  const { cards, wires } = draw(
    'entry: buff.entry { start [tick: burn.tick] looper [tick] end [stop: burn.out] }',
  )
  assert.ok(cards.get('tick').y < cards.get('stop').y)
  assert.deepEqual(cards.get('entry').outputs, ['start', 'looper', 'end'])
  assert.equal(wires.length, 3)
})
const close = (n, expected) => assert.ok(Math.abs(n - expected) < 1e-6, n + ' ≠ ' + expected)

// Read start and end in SVG coordinates without depending on the intermediate curve controls.
function endpoints(cards, wire) {
  const path = wirePath(cards, wire)
  assert.doesNotMatch(path, /NaN|Infinity|undefined/)
  const pairs = [...path.matchAll(/(-?[\d.]+),(-?[\d.]+)/g)].map(([, x, y]) => ({ x: +x, y: +y }))
  const first = pairs[0]
  const last = pairs.at(-1)
  const source = cards.get(wire.from)
  const target = cards.get(wire.to)
  close(first.x, source.x + cardWidth)
  close(last.x, target.x)
  assert.ok(first.y > source.y && first.y < source.y + source.height)
  assert.ok(last.y > target.y && last.y < target.y + target.height)
  return { first, last, pairs }
}

function assertFits(cards, width = 480, height = 280) {
  const view = fitCards(cards, width, height)
  assert.ok(view.k > 0 && view.k <= 1.15)
  for (const card of cards.values()) {
    const x = view.x + card.x * view.k
    const y = view.y + card.y * view.k
    assert.ok(x >= 0 && x + cardWidth * view.k <= width)
    assert.ok(y >= 0 && y + card.height * view.k <= height)
    for (const other of cards.values()) {
      if (card === other) continue
      assert.ok(
        Math.abs(card.x - other.x) >= cardWidth ||
          card.y + card.height <= other.y ||
          other.y + other.height <= card.y,
      )
    }
  }
}

test('同一对节点之间的执行线和两条数据线各自连接不同锚点', () => {
  const { cards, wires } = draw(
    'scan: find.targets { finish [hit: apply.damage { units = scan.hits, amount = scan.power, scale = 2 }] }',
  )
  assert.deepEqual(cards.get('scan').sources, ['hits', 'power'])
  assert.deepEqual(cards.get('hit').targets, ['units', 'amount'])
  assert.deepEqual(
    cards.get('hit').params.map((p) => p.name),
    ['scale'],
  )
  const pins = wires.map((wire) => endpoints(cards, wire))
  assert.equal(pins.length, 3)
  assert.equal(new Set(pins.map((p) => p.first.y)).size, 3)
  assert.equal(new Set(pins.map((p) => p.last.y)).size, 3)
  close(pins[0].first.y, pins[0].last.y)
  assertFits(cards)
})

test('分支和汇合保留所有执行入口，跨列连线绕过中间节点', () => {
  const { cards, wires } = draw(
    'root: buff.entry { start [a: wait { done [sink] }] looper [b: wait { done [sink] }] end [sink: result] }',
  )
  assertFits(cards)
  const merged = wires.filter((wire) => wire.to === 'sink')
  assert.equal(merged.length, 3)
  assert.equal(new Set(merged.map((w) => endpoints(cards, w).last.y)).size, 1)
  const skip = merged.find((w) => w.from === 'root')
  assert.ok(skip.via.length > 0)
  for (const point of skip.via) {
    for (const id of ['a', 'b']) {
      const card = cards.get(id)
      assert.ok(
        point.x <= card.x ||
          point.x >= card.x + cardWidth ||
          point.y <= card.y ||
          point.y >= card.y + card.height,
      )
    }
  }
})

test('特殊 ID 和孤立节点按原名保留，无连线也能适配画布', () => {
  const { cards, wires } = draw(
    '__proto__: event { fire [constructor: action { done [toString: sink] }] } hasOwnProperty: solo',
  )
  assert.deepEqual([...cards.keys()], ['__proto__', 'constructor', 'toString', 'hasOwnProperty'])
  assert.equal(wires.length, 2)
  for (const wire of wires) endpoints(cards, wire)
  assertFits(cards)
  const single = draw('solo: external.trigger')
  assert.equal(single.wires.length, 0)
  assertFits(single.cards, 940, 640)
})

test('自连和反向连线从右侧引出并绕回左侧，拖动后跟随对应节点', () => {
  const { cards, wires } = draw('a: event { step [b: act { loop [a] repeat [b] }] }')
  assert.equal(wires.length, 3)
  const before = wires.map((wire) => endpoints(cards, wire))
  wires.forEach((wire, i) => {
    if (wire.from === 'b') {
      const top = Math.min(cards.get(wire.from).y, cards.get(wire.to).y)
      assert.ok(before[i].pairs.some((p) => p.y < top))
    }
  })
  const moved = cards.get('b')
  moved.x += 81
  moved.y -= 42
  wires.forEach((wire, index) => {
    const after = endpoints(cards, wire)
    for (const [key, id] of [
      ['first', wire.from],
      ['last', wire.to],
    ]) {
      close(after[key].x - before[index][key].x, id === 'b' ? 81 : 0)
      close(after[key].y - before[index][key].y, id === 'b' ? -42 : 0)
    }
  })
  assertFits(cards)
})

test('缩放以指针为锚点，到达缩放上下限时位置仍保持不变', () => {
  const { cards } = draw('a: event { start [b: action] }')
  const view = fitCards(cards, 530, 310)
  const pointer = { x: 127, y: 211 }
  const x = (pointer.x - view.x) / view.k
  const y = (pointer.y - view.y) / view.k
  for (const factor of [0.7, 1.2, 0.0001, 100]) {
    const next = zoomAt(view, factor, pointer)
    close(next.k, Math.min(2.5, Math.max(0.01, view.k * factor)))
    close(next.x + x * next.k, pointer.x)
    close(next.y + y * next.k, pointer.y)
  }
})
