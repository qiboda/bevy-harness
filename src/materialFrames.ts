import type { MaterialSpec } from './types'

type Request = { session: string; id: string; spec: MaterialSpec }
type Handlers = {
  render: (frame: Request) => Promise<ArrayBuffer>
  cancel: (id: string) => Promise<void>
  display: (spec: MaterialSpec, bytes: ArrayBuffer) => void
  fail: (message: string) => void
  busy: (value: boolean) => void
}

// Sample the latest edit instead of queueing every pointer event. Keep displaying
// completed intermediate frames during a drag, but never across material switches.
export function materialFrames(io: Handlers) {
  let session = crypto.randomUUID()
  let lastId = ''
  let pending: MaterialSpec | undefined
  let active = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let disposed = false

  const current = (frame: Request) => frame.id === lastId && frame.session === session
  const pump = async () => {
    timer = undefined
    if (!pending || disposed || active) return
    active = true
    const frame = { session, id: crypto.randomUUID(), spec: pending }
    lastId = frame.id
    pending = undefined
    try {
      const png = await io.render(frame)
      if (current(frame) && (!pending || sameMaterial(frame, pending))) io.display(frame.spec, png)
    } catch (e) {
      if (current(frame) && !pending) io.fail(String(e))
    } finally {
      lastId = ''
      active = false
      if (pending) timer = setTimeout(pump, 0)
      else if (!disposed) io.busy(false)
    }
  }
  function stop() {
    clearTimeout(timer)
    timer = undefined
    pending = undefined
    if (!disposed) io.busy(false)
    if (lastId) {
      const id = lastId
      lastId = ''
      void io.cancel(id).catch((e) => {
        if (!disposed && !lastId && !pending) io.fail(String(e))
      })
    }
  }
  return {
    request(spec: MaterialSpec, reload = false) {
      if (disposed) return
      if (reload) session = crypto.randomUUID()
      pending = spec
      io.busy(true)
      if (active || timer !== undefined) return
      timer = setTimeout(pump, 20)
    },
    stop,
    dispose() {
      disposed = true
      stop()
    },
  }
}

function sameMaterial(frame: Request, next: MaterialSpec) {
  return frame.spec.model === next.model && frame.spec.materialIndex === next.materialIndex
}
