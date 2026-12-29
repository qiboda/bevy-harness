import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Activity, Check, Download, RefreshCw } from 'lucide-react'
import { type Summary, invoke } from './types'
import { fileSize } from './assets'
import { Busy, Modal } from './ui'
import './perfetto.css'

const origin = 'https://ui.perfetto.dev'

function ExportTrace({ id }: { id: string }) {
  const [busy, wait] = useState(false)
  const [saved, done] = useState(false)
  const [error, fail] = useState('')
  return (
    <>
      {error && (
        <small role="alert" className="red">
          {error}
        </small>
      )}
      <button
        className="secondary"
        disabled={busy}
        onClick={async () => {
          fail('')
          wait(true)
          try {
            done(await invoke<boolean>('export_trace', { id }))
          } catch (e) {
            fail(String(e))
          } finally {
            wait(false)
          }
        }}
      >
        {busy ? <Busy /> : saved ? <Check /> : <Download />}
        {saved ? '已导出' : '导出 JSON'}
      </button>
    </>
  )
}

function Viewer({ run }: { run: Summary }) {
  const frame = useRef<HTMLIFrameElement>(null)
  const [status, setStatus] = useState('正在连接 Perfetto…')
  const [error, fail] = useState('')
  const [attempt, retry] = useState(0)
  useEffect(() => {
    const viewer = frame.current!.contentWindow!
    let cancelled = false
    setStatus('正在连接 Perfetto…')
    fail('')
    const ping = window.setInterval(() => viewer.postMessage('PING', origin), 200)
    const timeout = window.setTimeout(() => {
      cleanup()
      fail('无法连接 ui.perfetto.dev，请检查网络或导出 JSON 在本机查看。')
    }, 20000)
    const cleanup = () => {
      clearInterval(ping)
      clearTimeout(timeout)
      window.removeEventListener('message', receive)
    }
    async function receive(event: MessageEvent) {
      if (event.origin !== origin || event.source !== viewer || event.data !== 'PONG') return
      cleanup()
      setStatus('正在读取本机跟踪…')
      try {
        const bytes = await invoke<ArrayBuffer>('perfetto_trace', { id: run.id })
        if (cancelled) return
        // Transfer a stream so the viewer doesn't cache the recording or need a second full copy.
        const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))
        viewer.postMessage(
          {
            perfetto: {
              stream,
              bytesTotal: run.trace?.bytes,
              title: run.spec.target,
              fileName: run.id + '.json',
              shareable: false,
              downloadable: false,
            },
          },
          origin,
          [stream],
        )
        setStatus('')
      } catch (e) {
        if (!cancelled) fail(String(e))
      }
    }
    window.addEventListener('message', receive)
    return () => {
      cancelled = true
      cleanup()
    }
  }, [run.id, attempt])
  return (
    <div className="traceViewer">
      <div className="row">
        <code className="grow ellipsis">{run.spec.target}</code>
        <small>
          {run.trace?.events.toLocaleString()} 个事件 · {fileSize(run.trace!.bytes)}
        </small>
        {run.trace?.partial && <small className="warn">部分记录</small>}
        <ExportTrace id={run.id} />
      </div>
      <div className="traceSurface">
        <iframe
          key={attempt}
          title="Perfetto 时间线"
          sandbox="allow-scripts allow-same-origin"
          referrerPolicy="no-referrer"
          src={origin + '/#!/?mode=embedded'}
          ref={frame}
        />
        {(error || status) && (
          <div className="empty">
            {error ? (
              <>
                <p role="alert">{error}</p>
                <button className="secondary" onClick={() => retry(attempt + 1)}>
                  <RefreshCw />
                  重试
                </button>
              </>
            ) : (
              <>
                <Busy />
                {status}
              </>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

export function TraceButton({ run, details }: { run: Summary; details?: boolean }) {
  const [open, show] = useState(false)
  const trace = run.trace
  if (!trace) return <p className="traceHint warn">Perfetto 未采集到有效事件，请检查运行日志。</p>
  const button = (
    <>
      <button
        className="shortcutLink"
        title="在 ui.perfetto.dev 嵌入页中加载本次跟踪，内容可能包含本机文件路径"
        onClick={() => show(true)}
      >
        <Activity />
        Perfetto
      </button>
      {open &&
        createPortal(
          <Modal title="Perfetto · 性能时间线" close={() => show(false)}>
            <Viewer run={run} />
          </Modal>,
          document.body,
        )}
    </>
  )
  return details ? (
    <div className="traceRow">
      {button}
      <small>
        {trace.events.toLocaleString()} 个事件 · {fileSize(trace.bytes)}
      </small>
      {trace.partial && (
        <small className="warn" title="任务中断或超过 256 MiB，已保留完整事件">
          部分记录
        </small>
      )}
      <span className="grow" />
      <ExportTrace id={run.id} />
    </div>
  ) : (
    button
  )
}
