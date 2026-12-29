import { z } from 'zod'

const count = z.int().nonnegative()
const metric = z.number().positive().nullable()
const snapshot = z.object({
  frame: count.nullable(),
  elapsed_ms: z.number().nonnegative().nullable(),
  samples: count.max(240),
  fps: metric,
  low_fps: metric,
  frame_ms: metric,
  mean_ms: metric,
  p95_ms: metric,
  max_ms: metric,
  entities: count,
  archetypes: count,
  components: count,
  resources: count,
  diagnostics: z
    .array(
      z.object({
        path: z.string().min(1).max(192),
        unit: z.string().max(16),
        value: z.number().nonnegative(),
      }),
    )
    .max(16),
})
export type Snapshot = z.infer<typeof snapshot>
export type Point = Omit<Snapshot, 'diagnostics'> & { at: number }

export function decodePerformance(value: unknown): Snapshot {
  const result = snapshot.safeParse(value)
  if (!result.success) throw new Error('性能数据格式不兼容，请检查工作台和游戏引擎版本。')
  return result.data
}

export function performanceError(reason: unknown) {
  const message = String(reason)
  return /-32601|method not found|unknown method/i.test(message)
    ? '当前游戏不支持 harness.performance。请更新 harness 引擎并启用 bevy_harness，重新编译后再连接。'
    : message
}

// Never queue BRP requests while a previous response is outstanding. The
// caller can stop a subscription while the desktop is still awaiting IPC.
export function pollPerformance(
  read: () => Promise<unknown>,
  onSample: (sample: Snapshot) => void,
  onError: (reason: string) => void,
) {
  let stopped = false
  let timer: ReturnType<typeof setTimeout>
  async function refresh() {
    if (stopped) return
    try {
      const value = await read()
      if (stopped) return
      onSample(decodePerformance(value))
      timer = setTimeout(refresh, 500)
    } catch (reason) {
      if (!stopped) onError(performanceError(reason))
    }
  }
  // StrictMode may immediately clean up and resubscribe on mount.
  queueMicrotask(refresh)
  return () => {
    stopped = true
    clearTimeout(timer)
  }
}

// Use a monotonic client clock. The game's real clock and counter can restart
// while a manual connection reuses the same port.
export function appendPoint(history: Point[], sample: Snapshot, at: number): Point[] {
  const { diagnostics: _, ...metrics } = sample
  const last = history.at(-1)
  if (last) {
    const { frame, elapsed_ms } = sample
    if (
      (frame !== null && last.frame !== null && frame < last.frame) ||
      (elapsed_ms !== null && last.elapsed_ms !== null && elapsed_ms < last.elapsed_ms)
    ) {
      history = []
    } else if (frame !== null && frame === last.frame && elapsed_ms === last.elapsed_ms) {
      return history
    }
  }
  return [...history.filter((point) => at - point.at <= 60000).slice(-120), { ...metrics, at }]
}

export const series = {
  帧耗时: { keys: ['mean_ms', 'p95_ms'], labels: ['平均', 'P95'], unit: 'ms' },
  帧率: { keys: ['fps', 'low_fps'], labels: ['平均', '1% Low'], unit: 'FPS' },
  实体: { keys: ['entities'], labels: ['实体总数'], unit: '' },
} as const
export type Mode = keyof typeof series

// Coordinates are percentages of the plot. Start a new line after a missing
// measurement or interrupted polling instead of interpolating through a pause.
export function plot(history: Point[], mode: Mode, seconds: number) {
  const { keys } = series[mode]
  const end = history.at(-1)?.at ?? 0
  const points = history.filter((point) => end - point.at <= seconds * 1000)
  const values = points.flatMap((point) => keys.map((key) => point[key] ?? 0))
  const peak = Math.max(mode === '实体' ? 4 : 1, ...values)
  const magnitude = 10 ** Math.floor(Math.log10(peak / 4))
  const limit = Math.ceil(peak / 4 / magnitude) * magnitude * 4
  const x = (point: Point) => 100 - (end - point.at) / (seconds * 10)
  const y = (value: number) => 100 - (value / limit) * 100
  const lines = keys.map((key) => {
    let previous: Point | undefined
    return points
      .map((point) => {
        const value = point[key]
        const join = previous && point.at - previous.at < 2000
        previous = value === null ? undefined : point
        return value === null ? '' : (join ? 'L' : 'M') + x(point).toFixed(2) + ' ' + y(value).toFixed(2)
      })
      .join('')
  })
  return { points, lines, limit, x, y, end }
}
