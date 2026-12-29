import { useEffect, useRef, useState } from 'react'
import { FileText, TextQuote, X } from 'lucide-react'
import type { NoteReference } from './foam'
import { Modal } from './ui'

type Props = { items: NoteReference[]; remove: (index: number) => void }

export function NoteReferences({ items, remove }: Props) {
  const list = useRef<HTMLDivElement>(null)
  const [preview, show] = useState<NoteReference>()
  useEffect(() => {
    if (list.current) list.current.scrollTop = list.current.scrollHeight
  }, [items])
  if (!items.length) return null
  return (
    <div className="noteReferences scroll" aria-label="待发送的文档引用" ref={list}>
      {items.map((item, i) => {
        const { path, section, quote } = item
        const label = path + (section ? '#' + section : '')
        return (
          <div className="row noteReference" key={i}>
            {quote ? (
              <button className="grow" title={'预览选文 ' + label} onClick={() => show(item)}>
                <TextQuote />
                <span className="grow ellipsis">
                  {label}
                  <small className="ellipsis">{quote}</small>
                </span>
              </button>
            ) : (
              <>
                <FileText />
                <span className="grow ellipsis" title={label}>
                  {label}
                </span>
              </>
            )}
            <button className="icon" title={'移除引用 ' + label} onClick={() => remove(i)}>
              <X />
            </button>
          </div>
        )
      })}
      {preview && (
        <Modal title="引用选文" close={() => show(undefined)}>
          <code>{preview.path}</code>
          <pre className="attachmentPreview">{preview.quote}</pre>
        </Modal>
      )}
    </div>
  )
}
