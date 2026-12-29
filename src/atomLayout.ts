import { Graph, layout } from '@dagrejs/dagre'
import { cardFor, cardWidth, type AtomDrawing, type Point } from './atomGraph.ts'
import type { AtomScript } from './atomScript'

export function layoutAtom({ nodes, edges, meta, values }: AtomScript): AtomDrawing {
  const graph = new Graph({ multigraph: true })
  graph.setGraph({ rankdir: 'LR', ranksep: 64, nodesep: 34, edgesep: 16, ranker: 'tight-tree' })
  const cards = new Map(nodes.map((node) => [node.id, cardFor(node, edges)]))
  // Prefix script IDs so that names such as "__proto__" remain ordinary graph keys.
  const key = (id: string) => 'node:' + id
  for (const [id, card] of cards) graph.setNode(key(id), { width: cardWidth, height: card.height })
  edges.forEach((edge, i) =>
    graph.setEdge(key(edge.from), key(edge.to), { weight: edge.kind === 'exec' ? 3 : 1 }, String(i)),
  )
  // Dagre's reordering treats each node as a single pin. Keep the script's
  // output order so parallel branches don't cross immediately after the split.
  layout(graph, { disableOptimalOrderHeuristic: true })
  for (const [id, card] of cards) {
    const pos = graph.node(key(id))
    card.x = pos.x - cardWidth / 2
    card.y = pos.y - card.height / 2
  }
  // Align execution pins on linear chains even when the cards have different heights.
  if (new Set([...cards.values()].map((c) => c.x)).size === cards.size) {
    for (const c of cards.values()) c.y = 0
  }
  const wires = edges.map((edge, i) => {
    const points = graph.edge(key(edge.from), key(edge.to), String(i)).points as Point[]
    return { ...edge, via: points.length > 3 ? points.slice(1, -1) : [] }
  })
  return { meta, values, cards, wires }
}
