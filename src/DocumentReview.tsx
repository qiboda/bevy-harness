import { memo, useCallback, useEffect, useMemo, useState } from 'react'
import { ArrowLeft, Check, FileDiff, X } from 'lucide-react'
import {
  content,
  documentDiff,
  inlineChanges,
  updateReviews,
  type DiffLine,
  type ReviewList,
} from './documentDiff'
import { invoke, type DocumentReview, type ReviewPreview } from './types'
import { Busy } from './ui'
import './document-review.css'

export function useDocumentReviews(
  visible: boolean,
  agentBusy: boolean,
  revision: number,
  documentRevision: number,
  onCount: (n: number) => void,
) {
  const [list, setList] = useState<ReviewList>({ items: [] })
  const [error, fail] = useState('')
  useEffect(() => {
    let disposed = false
    let timer: number
    const sync = async () => {
      try {
        const rows = await invoke<DocumentReview[]>('document_reviews')
        if (disposed) return
        fail('')
        setList((prev) => updateReviews(prev, rows))
        onCount(rows.length)
      } catch (e) {
        if (!disposed) fail('无法获取文档修改 · ' + String(e))
      }
      if (!disposed && visible && agentBusy) timer = window.setTimeout(sync, 1200)
    }
    sync()
    return () => {
      disposed = true
      clearTimeout(timer)
    }
  }, [visible, agentBusy, revision, documentRevision, onCount])

  const current = list.items.find((row) => row.id === list.active)
  const open = useCallback((active?: string) => setList((prev) => ({ ...prev, active })), [])
  const remove = (id: string) =>
    setList((prev) =>
      updateReviews(
        prev,
        prev.items.filter((row) => row.id !== id),
      ),
    )
  return { items: list.items, current, open, remove, error }
}

function ending(text: string) {
  return text.endsWith('\r\n') ? 'CRLF' : text.endsWith('\n') ? 'LF' : '无末尾换行'
}

const Comparison = memo(function Comparison({ preview }: { preview: ReviewPreview }) {
  const [full, expand] = useState(false)
  const { rows, added, removed, raw } = useMemo(
    () => documentDiff(preview.before, preview.after, full),
    [preview, full],
  )
  return (
    <>
      <div className="reviewLegend">
        <span>
          修改前 <b>{raw ? removed + ' 行' : '−' + removed}</b>
        </span>
        <span>
          修改建议 <b>{raw ? added + ' 行' : '+' + added}</b>
        </span>
        {full && <button onClick={() => expand(false)}>折叠未修改行</button>}
      </div>
      <div className="reviewDiff scroll grow" key={String(full)}>
        {preview.before === null && <div className="reviewNew">新建文档 · 接受后才会创建文件</div>}
        {preview.before && !preview.after && <div className="reviewNew warn">接受后将清空这篇文档</div>}
        {raw && <div className="reviewNew muted">全文对比 · 内容较多，已显示两份完整文本</div>}
        {raw ? (
          <div className="reviewRow raw">
            <pre className="minus">{preview.before}</pre>
            <pre className="plus">{preview.after}</pre>
          </div>
        ) : (
          rows.map((row, i) => {
            if ('skipped' in row)
              return (
                <button className="reviewFold" key={i} onClick={() => expand(true)}>
                  展开 {row.skipped} 行未修改内容
                </button>
              )
            const { left, right, equal } = row
            const parts = !equal && left && right ? inlineChanges(left.text, right.text) : undefined
            const changedEnding = left && right && ending(left.text) !== ending(right.text)
            const cell = (line: DiffLine | undefined, side: 'minus' | 'plus') => {
              if (!line) return <div className="reviewBlank" />
              return (
                <div className={'reviewLine ' + (equal ? '' : side)}>
                  <span aria-hidden="true">{line.n}</span>
                  <span aria-hidden="true">{equal ? '' : side === 'minus' ? '−' : '+'}</span>
                  <code>
                    {parts
                      ? parts.map((part, j) => {
                          if (side === 'minus' ? part.added : part.removed) return null
                          return part.added || part.removed ? (
                            <mark key={j}>{part.value}</mark>
                          ) : (
                            part.value
                          )
                        })
                      : content(line.text)}
                    {changedEnding && <small>{ending(line.text)}</small>}
                  </code>
                </div>
              )
            }
            return (
              <div key={i} className={'reviewRow' + (equal ? ' same' : '')}>
                {cell(left, 'minus')}
                {cell(right, 'plus')}
              </div>
            )
          })
        )}
      </div>
    </>
  )
})

type Props = {
  current: DocumentReview
  items: DocumentReview[]
  open: (id?: string) => void
  resolved: (item: DocumentReview, accepted: boolean) => void
}

export function DocumentReviewPanel({ current, items, open, resolved }: Props) {
  const { id, path, lane, busy } = current
  const [preview, show] = useState<ReviewPreview>()
  const [saving, save] = useState(false)
  const [error, fail] = useState('')
  useEffect(() => {
    let disposed = false
    invoke<ReviewPreview>('document_review', { id, path, lane })
      .then((view) => {
        if (!disposed) show(view)
      })
      .catch((e) => {
        if (!disposed) fail(String(e))
      })
    return () => {
      disposed = true
    }
  }, [id, path, lane])

  const decide = async (accept: boolean) => {
    if (saving || busy || !preview || (accept && preview.conflict)) return
    fail('')
    save(true)
    try {
      await invoke('decide_document_review', { id, lane, path, accept })
      resolved(current, accept)
    } catch (e) {
      fail(String(e))
      save(false)
    }
  }
  return (
    <section className="panel documentReview" aria-label="审阅文档修改">
      <div className="row reviewHead">
        <button className="icon" title="返回正文，稍后审阅" onClick={() => open()}>
          <ArrowLeft />
        </button>
        <FileDiff className="accent" />
        <select
          className="grow"
          aria-label="待审阅文档"
          value={id}
          title={path}
          disabled={saving}
          onChange={(e) => open(e.target.value)}
        >
          {items.map((row) => (
            <option key={row.id} value={row.id}>
              {row.lane ? '工作区 ' + row.lane : '主项目'} · {row.path}
              {row.created ? '（新建）' : ''}
            </option>
          ))}
        </select>
        <small>
          {items.indexOf(current) + 1} / {items.length}
        </small>
      </div>
      {preview ? (
        <Comparison preview={preview} />
      ) : (
        <div className="empty grow">{!error && <Busy />}</div>
      )}
      {(error || preview?.conflict) && (
        <p role="alert" className="reviewAlert warn">
          {error || '当前文件已变化或无法读取。请核对正文，拒绝旧建议后重新生成。'}
        </p>
      )}
      <div className="row reviewActions">
        <small className="grow">
          {busy
            ? 'Agent 工作中，完成后可操作'
            : lane
              ? '仅影响工作区 ' + lane
              : items.length > 1
                ? '仅处理当前文档'
                : '尚未写入主项目'}
        </small>
        <button
          className="secondary"
          disabled={!preview || saving || busy}
          onClick={() => decide(false)}
        >
          <X />
          拒绝修改
        </button>
        <button
          className="primary"
          disabled={!preview || saving || busy || preview.conflict}
          onClick={() => decide(true)}
        >
          {saving ? <Busy /> : <Check />}接受修改
        </button>
      </div>
    </section>
  )
}
