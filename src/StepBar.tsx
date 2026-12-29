import type { Connection } from './types'
import { useEffect, useRef, useState } from 'react'
import { Pause, Play, StepForward, SkipForward, Crosshair, RefreshCw } from 'lucide-react'
import { rpc } from './types'
import './game-view.css'

export type Cursor = { schedule: string; system: string }
type StepState = { enabled: boolean; schedules: string[]; cursor: Cursor | null }
type Props = { port: Connection; onStep?: () => void; locate?: (cursor: Cursor) => void }

// RemoteLast queues the command. Its effect is observable on the next frame.
export function StepBar({ port, onStep, locate }: Props) {
  const [state, setState] = useState<StepState>()
  const [error, setError] = useState('')
  const [working, wait] = useState(false)
  const [attempt, retry] = useState(0)
  const generation = useRef(0)
  useEffect(() => {
    const version = ++generation.current
    let timer: number
    async function poll() {
      try {
        const status = await rpc<StepState>(port, 'stepping.status')
        if (version !== generation.current) return
        setState(status)
      } catch (e) {
        if (version !== generation.current) return
        setError('无法读取单步状态 · ' + String(e))
        setState(undefined)
        return
      }
      timer = window.setTimeout(poll, 1100)
    }
    if (!working) poll()
    return () => {
      generation.current++
      clearTimeout(timer)
    }
  }, [port, working, attempt])

  const command = async (action: string) => {
    if (working) return
    wait(true)
    setError('')
    try {
      await rpc(port, 'stepping.' + action)
      const next = await rpc<StepState>(port, 'stepping.status')
      setState(next)
      if (next.enabled !== (action !== 'disable')) throw Error('游戏尚未确认暂停状态')
      onStep?.()
    } catch (e) {
      setError(String(e))
    } finally {
      wait(false)
    }
  }
  const cursor = state?.cursor
  const paused = !!state?.enabled
  return (
    <div className="row stepBar">
      <button
        className="secondary"
        disabled={!state || working}
        onClick={() => command(paused ? 'disable' : 'enable')}
        title="暂停 Update 和虚拟时间，保持渲染与调试连接"
      >
        {paused ? <Play /> : <Pause />}
        {paused ? '恢复' : '暂停'}
      </button>
      <button
        className="secondary"
        disabled={!paused || working}
        onClick={() => command('step_frame')}
        title="执行游标指向的一个系统，随后暂停"
      >
        <StepForward />
        单步
      </button>
      <button
        className="secondary"
        disabled={!paused || working}
        onClick={() => command('continue_frame')}
        title="继续到当前调度轮结束或下一个断点"
      >
        <SkipForward />
        跑完本轮
      </button>
      {error ? (
        <>
          <small role="alert" className="warn ellipsis" title={error}>
            {error}
          </small>
          <button
            className="icon"
            title="重新查询单步状态"
            disabled={working}
            onClick={() => {
              setError('')
              retry((n) => n + 1)
            }}
          >
            <RefreshCw />
          </button>
        </>
      ) : (
        <small className="row grow">
          <span className={paused ? 'warn' : ''}>
            {!state ? '连接中' : paused ? '已暂停' : '运行中'}
          </span>
          {cursor && (
            <code className="ellipsis" title={cursor.system}>
              {cursor.schedule} · 下一个 {cursor.system}
            </code>
          )}
        </small>
      )}
      {locate && cursor && (
        <button className="icon" title="在调度图定位下一个系统" onClick={() => locate(cursor)}>
          <Crosshair />
        </button>
      )}
    </div>
  )
}
