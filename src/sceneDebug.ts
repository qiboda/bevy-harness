export type Point = { x: number; y: number }
export type Hit = {
  entity: string
  name: string | null
  camera: string
  distance: number
  position: [number, number, number]
  bounds: Point & { width: number; height: number }
  method: 'triangle' | 'aabb' | 'sprite'
}
export type CameraState = {
  active: boolean
  camera: string | null
  cameras: { entity: string; name: string; kind: '2d' | '3d' }[]
  position: [number, number, number] | null
  distance: number | null
}
type Motion = { action: 'orbit' | 'pan'; dx: number; dy: number } | { action: 'zoom'; delta: number }
export type CameraAction =
  | Motion
  | { action: 'enable'; camera?: string }
  | { action: 'reset' | 'disable' | 'heartbeat' }
  | { action: 'focus'; entity: string }
type Command = CameraAction & { session: string; camera?: string }

// The interactive layer is exactly the size of the displayed image, excluding letterboxing.
export function shotPoint(
  rect: Pick<DOMRect, 'left' | 'top' | 'width' | 'height'>,
  clientX: number,
  clientY: number,
) {
  const x = (clientX - rect.left) / rect.width
  const y = (clientY - rect.top) / rect.height
  if (x >= 0 && x <= 1 && y >= 0 && y <= 1) return { x, y }
}

export function checkedHit(value: Hit | null) {
  if (value === null) return null
  const b = value?.bounds
  if (
    !b ||
    typeof value.entity !== 'string' ||
    !value.entity ||
    typeof value.camera !== 'string' ||
    (value.name != null && typeof value.name !== 'string') ||
    !['triangle', 'aabb', 'sprite'].includes(value.method) ||
    ![b.x, b.y, b.width, b.height].every((v) => Number.isFinite(v) && v >= 0 && v <= 1.0001) ||
    b.x + b.width > 1.0001 ||
    b.y + b.height > 1.0001 ||
    !Array.isArray(value.position) ||
    value.position.length !== 3 ||
    !value.position.every(Number.isFinite) ||
    !Number.isFinite(value.distance)
  )
    throw Error('游戏返回了无效的拾取结果')
  return value
}

export function debugError(reason: unknown) {
  const message = String(reason)
  return /-32601|method not found|unknown method/i.test(message)
    ? '当前实例不支持场景调试。请使用带此功能的 harness 引擎重新编译，并启用自动连接。'
    : message
}

const clamp = (n: number, max: number) => Math.max(-max, Math.min(n, max))
// Serialize writes per connection. Merge adjacent deltas, but keep the order of
// different operations (e.g. rotating the camera changes the axes of a pan).
export function debugCamera(io: {
  send: (command: Command) => Promise<CameraState>
  update: (state: CameraState) => void
  fail: (reason: unknown) => void
}) {
  let session = ''
  let camera: string | undefined
  const queue: CameraAction[] = []
  let sending = false
  let closed = false
  let exiting = false
  async function pump() {
    if (sending) return
    sending = true
    try {
      while (queue.length) {
        const next = queue.shift()!
        if (next.action === 'enable' && !camera) session = crypto.randomUUID()
        if (!camera && next.action !== 'enable') continue
        const result = await io.send({
          ...next,
          session,
          camera: next.action === 'enable' ? next.camera : camera,
        })
        if (next.action === 'disable') {
          camera = undefined
          exiting = false
        } else {
          if (
            result.active !== true ||
            typeof result.camera !== 'string' ||
            !Array.isArray(result.position) ||
            result.position.length !== 3 ||
            !result.position.every(Number.isFinite) ||
            !Number.isFinite(result.distance) ||
            !Array.isArray(result.cameras) ||
            !result.cameras.every(
              (c) =>
                typeof c?.entity === 'string' &&
                typeof c.name === 'string' &&
                ['2d', '3d'].includes(c.kind),
            ) ||
            !result.cameras.some((c) => c.entity === result.camera) ||
            (next.action !== 'enable' && result.camera !== camera)
          )
            throw Error('调试相机已失效，请重新开启')
          camera = result.camera
        }
        if (!closed && !exiting && next.action !== 'heartbeat') io.update(result)
      }
    } catch (e) {
      exiting = true
      queue.length = 0
      if (camera) await io.send({ action: 'disable', session, camera }).catch(() => {})
      camera = undefined
      exiting = false
      if (!closed) io.fail(e)
    } finally {
      sending = false
    }
  }
  function command(next: CameraAction) {
    if (closed || exiting) return
    if (next.action === 'heartbeat' && (sending || !camera)) return
    if (next.action === 'disable') {
      if (!camera && !sending) return
      exiting = true
      queue.length = 0
    } else if (next.action === 'reset' || next.action === 'enable') queue.length = 0
    const last = queue.at(-1)
    if (next.action === 'zoom') {
      if (last?.action === 'zoom') queue.pop()
      next = {
        action: 'zoom',
        delta: clamp(next.delta + (last?.action === 'zoom' ? last.delta : 0), 10),
      }
    } else if (next.action === 'pan' || next.action === 'orbit') {
      const merge = last?.action === next.action ? last : undefined
      if (merge) queue.pop()
      next = {
        action: next.action,
        dx: clamp(next.dx + (merge?.dx ?? 0), 2),
        dy: clamp(next.dy + (merge?.dy ?? 0), 2),
      }
    }
    if (queue.length < 16) queue.push(next)
    void pump()
  }
  return {
    command,
    dispose() {
      // If enable is in flight the release runs after Bevy returns the actual camera ID.
      command({ action: 'disable' })
      closed = true
    },
  }
}
