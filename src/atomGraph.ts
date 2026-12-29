import type { AtomEdge, AtomNode, AtomParam, AtomScript } from './atomScript'

export type Point = { x: number; y: number }
export type AtomCard = Point & {
  node: AtomNode
  height: number
  outputs: string[]
  sources: string[]
  targets: string[]
  params: AtomParam[]
}
export type AtomWire = AtomEdge & { via: Point[] }
export type AtomDrawing = Pick<AtomScript, 'meta' | 'values'> & {
  cards: Map<string, AtomCard>
  wires: AtomWire[]
}
export const cardWidth = 198
export const rowHeight = 25
export const headerHeight = 54
export const visibleParams = 3

function ports(edges: AtomEdge[], field: 'input' | 'output') {
  return [...new Set(edges.map((edge) => edge[field]))]
}

export function cardFor(node: AtomNode, edges: AtomEdge[]): AtomCard {
  const outgoing = edges.filter((edge) => edge.from === node.id)
  const outputs = ports(
    outgoing.filter((e) => e.kind === 'exec'),
    'output',
  )
  const sources = ports(
    outgoing.filter((e) => e.kind === 'data'),
    'output',
  )
  const targets = ports(
    edges.filter((e) => e.to === node.id && e.kind === 'data'),
    'input',
  )
  const params = node.inputs.filter((p) => !targets.includes(p.name))
  const rows =
    Math.max(outputs.length, 1) +
    Math.max(sources.length, targets.length) +
    Math.min(visibleParams + 1, params.length)
  return {
    node,
    x: 0,
    y: 0,
    outputs,
    sources,
    targets,
    params,
    height: headerHeight + rows * rowHeight + 8,
  }
}

function pin(card: AtomCard, wire: AtomEdge, out: boolean): Point {
  const i =
    wire.kind === 'exec'
      ? out
        ? card.outputs.indexOf(wire.output)
        : 0
      : Math.max(1, card.outputs.length) +
        (out ? card.sources.indexOf(wire.output) : card.targets.indexOf(wire.input))
  return { x: card.x + (out ? cardWidth : 0), y: card.y + headerHeight + (i + 0.5) * rowHeight }
}

// Dagre routes long links past intervening cards. Direct links use the actual pin positions.
export function wirePath(cards: Map<string, AtomCard>, wire: AtomWire) {
  const source = cards.get(wire.from)!
  const target = cards.get(wire.to)!
  const a = pin(source, wire, true)
  const b = pin(target, wire, false)
  let path = 'M' + a.x + ',' + a.y
  let prev = a
  function curve(to: Point) {
    const dx = Math.max(22, Math.abs(to.x - prev.x) * 0.48)
    path +=
      ' C' + (prev.x + dx) + ',' + prev.y + ' ' + (to.x - dx) + ',' + to.y + ' ' + to.x + ',' + to.y
    prev = to
  }
  if (b.x <= a.x) {
    const y = Math.min(target.y, source.y) - 26
    const right = a.x + 26
    const left = b.x - 26
    return (
      path +
      ` Q${right},${a.y} ${right},${a.y - 20} V${y + 16}` +
      ` Q${right},${y} ${a.x},${y} H${b.x}` +
      ` Q${left},${y} ${left},${y + 16} V${b.y - 20}` +
      ` Q${left},${b.y} ${b.x},${b.y}`
    )
  }
  for (const p of wire.via) curve(p)
  curve(b)
  return path
}

export function fitCards(cards: Map<string, AtomCard>, width: number, height: number, margin = 34) {
  const boxes = [...cards.values()]
  const left = Math.min(...boxes.map((b) => b.x))
  const top = Math.min(...boxes.map((b) => b.y))
  const w = Math.max(...boxes.map((b) => b.x + cardWidth)) - left
  const h = Math.max(...boxes.map((b) => b.y + b.height)) - top
  const k = Math.max(0.01, Math.min(1.15, (width - margin * 2) / w, (height - margin * 2) / h))
  return { k, x: (width - w * k) / 2 - left * k, y: (height - h * k) / 2 - top * k }
}

export function zoomAt(view: Point & { k: number }, factor: number, point: Point) {
  const k = Math.max(0.01, Math.min(2.5, view.k * factor))
  return {
    k,
    x: point.x - ((point.x - view.x) * k) / view.k,
    y: point.y - ((point.y - view.y) * k) / view.k,
  }
}
