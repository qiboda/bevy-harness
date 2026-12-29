import { useEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react'
import {
  Boxes,
  Crosshair,
  Focus,
  Move,
  MousePointer2,
  Orbit,
  RotateCcw,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react'
import { rpc, type Connection, type Picture } from './types'
import { Busy } from './ui'
import {
  checkedHit,
  debugCamera,
  debugError,
  shotPoint,
  type CameraAction,
  type CameraState,
  type Hit,
  type Point,
} from './sceneDebug'
import './scene-debug.css'

type Props = {
  connection: Connection
  shot?: Picture
  toolbar: (tools: ReactNode, cameraActive: boolean) => ReactNode
  inspect: (id: string) => void
  redraw: () => void
  freezeImage: () => void
  busy: boolean
  stale: boolean
}
type Drag = { id: number; x: number; y: number; moved: boolean; pan: boolean; button: number }
const methods = { triangle: '三角形', aabb: '包围盒估算', sprite: '精灵' }
const xyz = (vector: number[]) => vector.map((v) => v.toFixed(2)).join(', ')

// FramePanel keys this subtree by instance. History, comparisons and connection
// changes unmount it, which also releases any outstanding camera session.
export function SceneViewport({
  connection,
  shot,
  toolbar,
  inspect,
  redraw,
  freezeImage,
  busy,
  stale,
}: Props) {
  const [picking, pickMode] = useState(false)
  const [finding, query] = useState(false)
  const [selected, select] = useState<{ hit: Hit; point: Point; frame: number }>()
  const [message, note] = useState('')
  const [camera, setCamera] = useState<CameraState>()
  const [switching, wait] = useState(false)
  const [pan, setPan] = useState(false)
  const hit = selected && selected.frame === shot?.frame && !stale ? selected.hit : undefined
  const active = camera?.cameras.find((c) => c.entity === camera.camera)
  const flat = active?.kind === '2d'
  const interactive = !!(picking || active) && !switching && !stale
  const controller = useRef<ReturnType<typeof debugCamera> | null>(null)
  const drag = useRef<Drag | null>(null)
  const image = useRef<HTMLDivElement>(null)
  const token = useRef(0)
  useEffect(() => {
    const control = debugCamera({
      send: (cmd) => rpc<CameraState>(connection, 'harness.camera', cmd),
      update(state) {
        setCamera(state.active ? state : undefined)
        wait(false)
        redraw()
      },
      fail(error) {
        wait(false)
        setCamera(undefined)
        note(debugError(error))
        redraw()
      },
    })
    controller.current = control
    return () => {
      token.current++
      controller.current = null
      control.dispose()
    }
  }, [connection, redraw])
  useEffect(() => {
    if (!camera?.camera) return
    image.current?.focus({ preventScroll: true })
    const timer = window.setInterval(() => controller.current?.command({ action: 'heartbeat' }), 2000)
    return () => clearInterval(timer)
  }, [camera?.camera])

  function cancelPick() {
    token.current++
    query(false)
    select(undefined)
    note('')
  }
  function control(action: CameraAction) {
    if (switching) return
    cancelPick()
    if (action.action === 'disable' || action.action === 'enable') {
      drag.current = null
      wait(true)
      setPan(false)
    }
    controller.current?.command(action)
  }
  function focus() {
    if (!hit || switching) return
    // The picked viewport can have a different camera than the default pass.
    if (hit.camera !== camera?.camera) control({ action: 'enable', camera: hit.camera })
    control({ action: 'focus', entity: hit.entity })
  }
  const exit = () => {
    if (active) control({ action: 'disable' })
    else cancelPick()
    pickMode(false)
  }
  async function pick(point: Point) {
    if (!shot || stale) return
    freezeImage()
    const serial = ++token.current
    query(true)
    select(undefined)
    note('')
    try {
      const result = checkedHit(await rpc<Hit | null>(connection, 'harness.pick', point))
      if (serial !== token.current) return
      if (result) select({ hit: result, point, frame: shot.frame })
      else note('未命中可拾取的对象')
    } catch (error) {
      if (serial === token.current) note(debugError(error))
    } finally {
      if (serial === token.current) query(false)
    }
  }

  function down(e: PointerEvent<HTMLDivElement>) {
    if (!interactive || !e.isPrimary || (e.button !== 0 && !active)) return
    e.preventDefault()
    e.currentTarget.focus({ preventScroll: true })
    e.currentTarget.setPointerCapture(e.pointerId)
    drag.current = {
      id: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      moved: false,
      button: e.button,
      pan: flat || pan || e.shiftKey || e.button !== 0,
    }
  }
  function move(e: PointerEvent<HTMLDivElement>) {
    const d = drag.current
    if (!d || !interactive || d.id !== e.pointerId) return
    const x = e.clientX - d.x,
      y = e.clientY - d.y
    if (!d.moved && Math.hypot(x, y) < 4) return
    d.x = e.clientX
    d.y = e.clientY
    d.moved = true
    if (!active) return
    const { width, height } = e.currentTarget.getBoundingClientRect()
    if (width && height) control({ action: d.pan ? 'pan' : 'orbit', dx: x / width, dy: y / height })
  }
  function up(e: PointerEvent<HTMLDivElement>) {
    const d = drag.current
    if (!d || d.id !== e.pointerId) return
    drag.current = null
    if (!interactive || d.moved || d.button !== 0 || Math.hypot(e.clientX - d.x, e.clientY - d.y) >= 4)
      return
    const point = shotPoint(e.currentTarget.getBoundingClientRect(), e.clientX, e.clientY)
    if (point) void pick(point)
  }
  function key(e: React.KeyboardEvent<HTMLDivElement>) {
    if (e.ctrlKey || e.altKey || e.metaKey || e.nativeEvent.isComposing || !interactive) return
    const k = e.key.toLowerCase()
    if (k === 'escape') exit()
    else if (k === 'f' && hit) focus()
    else if (!active) return
    else if (k === 'r') control({ action: 'reset' })
    else if (['+', '=', '-'].includes(k)) control({ action: 'zoom', delta: k === '-' ? -1 : 1 })
    else {
      const dx = Number(k === 'arrowright' || k === 'd') - Number(k === 'arrowleft' || k === 'a')
      const dy = Number(k === 'arrowdown' || k === 's') - Number(k === 'arrowup' || k === 'w')
      if (!dx && !dy) return
      control({ action: 'pan', dx: -dx * 0.05, dy: -dy * 0.05 })
    }
    e.preventDefault()
  }

  const tools = (
    <div className="row sceneTools">
      <button
        className="secondary"
        aria-pressed={picking || !!active}
        disabled={!shot || stale || switching || !!active}
        title={
          active ? '调试相机中直接点击即可拾取' : '在当前场景中点击拾取实体，可先暂停以定位运动中的对象'
        }
        onClick={() => {
          cancelPick()
          pickMode(!picking)
          if (!picking) {
            requestAnimationFrame(() => image.current?.focus({ preventScroll: true }))
          }
        }}
      >
        <MousePointer2 />
        拾取
      </button>
      <button
        className="secondary"
        aria-pressed={!!active}
        disabled={switching || (!active && (!shot || stale))}
        title={active ? '退出调试相机并返回游戏视角' : '临时控制渲染视角，点击对象可拾取'}
        onClick={() => (active ? exit() : control({ action: 'enable' }))}
      >
        {switching ? <Busy /> : <Orbit />}
        {active ? '退出相机' : '调试相机'}
      </button>
    </div>
  )
  return (
    <>
      {toolbar(tools, !!active || switching)}
      {active && camera && (
        <div className="row cameraBar">
          {camera.cameras.length > 1 ? (
            <select
              aria-label="调试视角"
              value={active.entity}
              disabled={switching}
              onChange={(e) => control({ action: 'enable', camera: e.target.value })}
            >
              {camera.cameras.map((c) => (
                <option key={c.entity} value={c.entity}>
                  {c.kind.toUpperCase()} · {c.name || c.entity}
                </option>
              ))}
            </select>
          ) : (
            <span className="accent ellipsis">
              {active.kind.toUpperCase()} · {active.name || active.entity}
            </span>
          )}
          {!flat && (
            <div className="segment">
              <button className={!pan ? 'on' : ''} aria-pressed={!pan} onClick={() => setPan(false)}>
                <Orbit />
                环绕
              </button>
              <button className={pan ? 'on' : ''} aria-pressed={pan} onClick={() => setPan(true)}>
                <Move />
                平移
              </button>
            </div>
          )}
          <button
            className="icon"
            title="拉近 (+)"
            onClick={() => control({ action: 'zoom', delta: 1 })}
          >
            <ZoomIn />
          </button>
          <button
            className="icon"
            title="拉远 (-)"
            onClick={() => control({ action: 'zoom', delta: -1 })}
          >
            <ZoomOut />
          </button>
          <button
            className="icon"
            title="重置为游戏视角 (R)"
            onClick={() => control({ action: 'reset' })}
          >
            <RotateCcw />
          </button>
          <span className="grow" />
          {camera.position && (
            <code className="ellipsis" title="世界坐标">
              {xyz(camera.position)}
            </code>
          )}
          <small>
            {flat ? '视野高度' : '距离'} {camera.distance?.toFixed(2)}
          </small>
        </div>
      )}
      <div className="frameStage liveScene">
        {shot ? (
          <div
            ref={image}
            className={'viewportImage' + (interactive ? (active ? ' moving' : ' picking') : '')}
            style={{
              aspectRatio: shot.width + '/' + shot.height,
              width: 'min(100cqw, ' + (100 * shot.width) / shot.height + 'cqh)',
            }}
            tabIndex={interactive ? 0 : -1}
            onPointerDown={down}
            onPointerMove={move}
            onPointerUp={up}
            onLostPointerCapture={() => {
              drag.current = null
            }}
            onKeyDown={key}
            onWheel={(e) => {
              if (active && interactive && !e.ctrlKey && e.deltaY)
                control({ action: 'zoom', delta: -e.deltaY / (e.deltaMode ? 3 : 120) })
            }}
            onContextMenu={(e) => {
              if (active) {
                e.preventDefault()
                e.stopPropagation()
              }
            }}
          >
            <img src={'data:image/png;base64,' + shot.data} alt="游戏截图" draggable={false} />
            {hit && selected && (
              <>
                <div
                  className="hitBounds"
                  style={{
                    left: selected.hit.bounds.x * 100 + '%',
                    top: selected.hit.bounds.y * 100 + '%',
                    width: selected.hit.bounds.width * 100 + '%',
                    height: selected.hit.bounds.height * 100 + '%',
                  }}
                />
                <Crosshair
                  className="hitPoint"
                  style={{ left: selected.point.x * 100 + '%', top: selected.point.y * 100 + '%' }}
                />
              </>
            )}
          </div>
        ) : busy ? (
          <Busy />
        ) : null}
      </div>
      {(picking || active || hit || message || switching) && (
        <div className="row pickBar" role="status">
          {finding || switching ? (
            <>
              <Busy />
              {finding ? '正在拾取…' : '正在切换视角…'}
            </>
          ) : message ? (
            <>
              <span className="warn grow ellipsis" title={message}>
                {message}
              </span>
              <button className="icon" title="关闭提示" onClick={cancelPick}>
                <X />
              </button>
            </>
          ) : hit ? (
            <>
              <Crosshair />
              <strong className="ellipsis" title={hit.name || hit.entity}>
                {hit.name || '未命名实体'}
              </strong>
              <code>{hit.entity}</code>
              <span className={hit.method === 'aabb' ? 'warn' : ''}>{methods[hit.method]}</span>
              <code
                className="grow ellipsis"
                title={'世界坐标 · ' + xyz(hit.position) + ' · 距离 ' + hit.distance.toFixed(2)}
              >
                {xyz(hit.position)}
              </code>
              <button className="secondary" title="用调试相机聚焦实体 (F)" onClick={focus}>
                <Focus />
                聚焦
              </button>
              <button className="secondary" onClick={() => inspect(hit.entity)}>
                <Boxes />在 ECS 中查看
              </button>
              <button className="icon" title="清除拾取" onClick={cancelPick}>
                <X />
              </button>
            </>
          ) : (
            <>
              <MousePointer2 />
              <span className="ellipsis">
                {active
                  ? (flat ? '拖动平移' : '拖动' + (pan ? '平移' : '环绕') + ' · Shift + 拖动平移') +
                    ' · 滚轮缩放 · 点击拾取 · 画面聚焦时按 Esc 退出'
                  : '点击画面拾取当前场景中的实体。定位运动中的对象时，建议先暂停游戏。'}
              </span>
            </>
          )}
        </div>
      )}
    </>
  )
}
