import { Graph, graphlib, layout } from '@dagrejs/dagre'
import type { Link } from './schedule'

const nodeWidth = 200
const nodeHeight = 62
export type LayoutInput = { ids: string[]; links: Link[] }
export type Drawing = {
  nodeWidth: number
  nodeHeight: number
  width: number
  height: number
  boxes: { id: string; x: number; y: number }[]
  lines: (Link & { path: string })[]
}

// Separate disconnected islands. A single Dagre pass would stack hundreds of
// independent system/type-set pairs in one extremely tall column.
export function layoutSchedule({ ids, links }: LayoutInput): Drawing {
  const graph = new Graph({ multigraph: true })
  for (const id of ids) graph.setNode(id, { width: nodeWidth, height: nodeHeight })
  links.forEach((link, i) => graph.setEdge(link.from, link.to, {}, String(i)))
  const islands = graphlib.alg.components(graph).map((members) => {
    const part = new Graph({ multigraph: true })
    part.setGraph({ rankdir: 'LR', nodesep: 20, ranksep: 64, edgesep: 12 })
    for (const id of members) {
      part.setNode(id, graph.node(id))
      for (const edge of graph.outEdges(id) ?? []) part.setEdge(edge, {})
    }
    if (part.edgeCount()) layout(part, { disableOptimalOrderHeuristic: members.length > 100 })
    else {
      part.setNode(members[0], { x: nodeWidth / 2, y: nodeHeight / 2 })
      part.setGraph({ width: nodeWidth, height: nodeHeight })
    }
    return part
  })
  islands.sort((a, b) => b.graph().height - a.graph().height || b.graph().width - a.graph().width)
  const gap = 32
  const area = islands.reduce(
    (total, g) => total + (g.graph().width + gap) * (g.graph().height + gap),
    0,
  )
  const wrap = Math.max(Math.sqrt(area * 1.8), ...islands.map((g) => g.graph().width))
  const drawing: Drawing = { width: 0, height: 0, nodeWidth, nodeHeight, boxes: [], lines: [] }
  let x = 0,
    y = 0
  for (const part of islands) {
    const { width, height } = part.graph()
    if (x && x + width > wrap) {
      x = 0
      y = drawing.height + gap
    }
    for (const id of part.nodes()) {
      const pos = part.node(id)
      drawing.boxes.push({ id, x: x + pos.x - nodeWidth / 2, y: y + pos.y - nodeHeight / 2 })
    }
    for (const edge of part.edges()) {
      const points = part.edge(edge).points as { x: number; y: number }[]
      const path = 'M' + points.map((p) => p.x + x + ',' + (p.y + y)).join(' L')
      drawing.lines.push({ ...links[Number(edge.name)], path })
    }
    drawing.width = Math.max(drawing.width, x + width)
    drawing.height = Math.max(drawing.height, y + height)
    x += width + gap
  }
  return drawing
}
