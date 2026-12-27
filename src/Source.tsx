import { memo, useEffect, useState } from 'react'
import { FileCode2, Maximize2, Minimize2, RefreshCw, Star, ChevronRight } from 'lucide-react'
import hljs from 'highlight.js/lib/core'
import rust from 'highlight.js/lib/languages/rust'
import { type Target, kinds, invoke } from './types'
import { Busy, CopyButton, Glyph, desc } from './ui'
import { Scene } from './Scene'

hljs.registerLanguage('rust', rust)

const RustCode = memo(function RustCode({ source }: { source: string }) {
  // Only inject the escaped output of the Rust highlighter. Large files stay plain text.
  const highlighted = source.length <= 100_000 && hljs.highlight(source, { language: 'rust' }).value
  const numbers = source
    .split('\n')
    .map((_, i) => i + 1)
    .join('\n')
  return (
    <pre className="source">
      <span aria-hidden="true" className="lineNumbers">
        {numbers}
      </span>
      {highlighted ? <code dangerouslySetInnerHTML={{ __html: highlighted }} /> : <code>{source}</code>}
    </pre>
  )
})

export function Source({
  t,
  starred,
  toggle,
  max,
  zoom,
}: {
  t: Target
  starred: boolean
  toggle: () => void
  max: boolean
  zoom: () => void
}) {
  const [code, setCode] = useState<string>()
  const [err, setErr] = useState('')
  const [revision, reload] = useState(0)
  useEffect(() => {
    let ignore = false
    setCode(undefined)
    setErr('')
    invoke<string>('source', { target: t.key })
      .then((s) => {
        if (!ignore) setCode(s)
      })
      .catch((e) => {
        if (!ignore) setErr(String(e))
      })
    return () => {
      ignore = true
    }
  }, [t, revision])
  const description =
    t.description || t.title !== t.name
      ? desc(t)
      : code?.match(/^\/\/!\s*(.+)/)?.[1] || t.path.replaceAll('\\', '/')
  return (
    <section className="panel sourcePane">
      {!max && (
        <div className="targetInfo">
          <Scene />
          <div className="targetText">
            <div className="row crumb">
              <Glyph category={t.category} />
              {kinds[t.kind]}
              <ChevronRight />
              <span className="ellipsis" title={t.category}>
                {t.category}
              </span>
              {t.package !== 'bevy' && (
                <>
                  <ChevronRight />
                  <span className="ellipsis">{t.package}</span>
                </>
              )}
            </div>
            <div className="row targetTitle">
              <h1 className="ellipsis" title={t.key}>
                {t.name}
              </h1>
              <button
                className={'icon ' + (starred ? 'saved' : '')}
                aria-pressed={starred}
                title={starred ? '取消收藏' : '收藏目标'}
                onClick={toggle}
              >
                <Star />
              </button>
            </div>
            <p title={description}>{description}</p>
          </div>
        </div>
      )}
      <div className="toolbar fileBar row">
        <FileCode2 />
        <code className="grow ellipsis" title={t.path}>
          {t.path.replaceAll('\\', '/')}
        </code>
        <button className="icon" title="重新读取源码" onClick={() => reload((r) => r + 1)}>
          <RefreshCw />
        </button>
        <CopyButton text={code ?? ''} title="复制源码" />
        <button className="icon" title={max ? '还原' : '展开源码'} onClick={zoom}>
          {max ? <Minimize2 /> : <Maximize2 />}
        </button>
      </div>
      <div className="scroll grow sourceView" aria-label="入口源码" tabIndex={0}>
        {err ? (
          <p className="sourceMessage red">{err}</p>
        ) : code === undefined ? (
          <div className="sourceMessage">
            <Busy />
          </div>
        ) : (
          <RustCode source={code} />
        )}
      </div>
    </section>
  )
}
