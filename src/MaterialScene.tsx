import { useEffect, useMemo, useState } from 'react'
import { ArrowLeft, MonitorPlay, Play, Square } from 'lucide-react'
import { elapsed, invoke, states, type Picture, type Summary, type Target } from './types'
import { Busy } from './ui'

export type SceneActions = {
  targets: Target[]
  summary?: Summary
  locked: boolean
  start: (key: string, frames: number) => void
  stop: (id: string) => void
}

type Props = SceneActions & { selected: Target; choose: (key: string) => void }

export default function MaterialScene({
  targets,
  selected,
  choose,
  summary,
  locked,
  start,
  stop,
}: Props) {
  const [frames, setFrames] = useState(120)
  const valid = Number.isInteger(frames) && frames >= 1 && frames <= 1_000_000
  const options = useMemo(
    () =>
      targets.map((t) => (
        <option key={t.key} value={t.key}>
          {t.key}
        </option>
      )),
    [targets],
  )
  const spec = summary?.spec
  const run =
    spec?.target === selected.key && spec.mode === 'frame' && spec.capture && spec.headless
      ? summary
      : undefined
  const running = run?.state === 'running'
  return (
    <section className="page assetsPage">
      <div className="heading">
        <h1>材质场景</h1>
        <button className="secondary" onClick={() => choose('')}>
          <ArrowLeft />
          返回资产
        </button>
      </div>
      <div className="panel assetDetail materialScene">
        <div className="row materialSceneControls">
          <label className="row grow">
            运行目标
            <select
              className="grow"
              value={selected.key}
              title={selected.key}
              disabled={running || locked}
              onChange={(e) => choose(e.target.value)}
            >
              {options}
            </select>
          </label>
          <label className="row">
            退出帧
            <input
              type="number"
              min={1}
              max={1_000_000}
              required
              aria-invalid={!valid}
              value={running ? run.spec.frames : frames || ''}
              disabled={running || locked}
              onChange={(e) => setFrames(Number(e.target.value))}
            />
          </label>
          {running ? (
            <button className="danger" onClick={() => stop(run.id)}>
              <Square />
              停止
            </button>
          ) : (
            <button
              className="primary"
              disabled={locked || !valid}
              onClick={() => start(selected.key, frames)}
            >
              <Play />
              离屏运行
            </button>
          )}
        </div>
        <p className="materialSceneNotice">
          使用目标自身的材质、灯光和相机。点击「离屏运行」将执行项目代码，并将退出帧截图保存到历史。
        </p>
        {!valid && !running && (
          <p className="materialSceneNotice red" role="alert">
            退出帧须为 1 到 1,000,000 之间的整数。
          </p>
        )}
        <div className="materialStage grow" role="status">
          {running ? (
            <>
              <Busy />
              <h2>正在编译或运行目标 · {elapsed(run.duration)}</h2>
              <p>等待第 {run.spec.frames} 帧截图，可在运行台查看日志。</p>
            </>
          ) : run?.state === 'success' && run.screenshot ? (
            <SceneFrame key={run.id} id={run.id} />
          ) : run ? (
            <>
              <h2 className={run.state === 'stopped' ? 'warn' : 'red'}>
                {run.state === 'success' ? '没有保存退出帧截图' : '任务' + states[run.state]}
              </h2>
              <p>请在历史中查看这次任务的日志。</p>
            </>
          ) : (
            <>
              <MonitorPlay />
              <h2>预览项目中的自定义材质</h2>
              <p>选择包含该材质的程序或示例，设置资源加载完成后的退出帧。</p>
            </>
          )}
        </div>
      </div>
    </section>
  )
}

// Read the saved result by task ID only. The live BRP connection may be a different game.
function SceneFrame({ id }: { id: string }) {
  const [picture, show] = useState<Picture>()
  const [error, fail] = useState('')
  useEffect(() => {
    let ignore = false
    invoke<Picture>('screenshot', { port: 0, id })
      .then((result) => {
        if (!ignore) show(result)
      })
      .catch((e) => {
        if (!ignore) fail(String(e))
      })
    return () => {
      ignore = true
    }
  }, [id])
  if (error)
    return (
      <pre className="scroll red" role="alert">
        {error}
      </pre>
    )
  if (!picture) return <Busy />
  return (
    <>
      <img src={'data:image/png;base64,' + picture.data} alt="材质场景退出帧" />
      <small>
        已保存第 {picture.frame} 帧 · {picture.width} × {picture.height} px
        {picture.solid && <span className="warn"> · 画面为纯色，可调大退出帧再试</span>}
      </small>
    </>
  )
}
