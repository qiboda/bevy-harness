import { useEffect, useRef, useState } from 'react'
import { Box, FileCode2, FileText, ImageIcon, X } from 'lucide-react'
import type { AgentAttachment, AgentAttachmentInfo } from './types'
import { fileSize } from './assets'
import { imageUrl } from './attachments'
import { Modal } from './ui'
import './attachments.css'

export function AttachmentList({
  items,
  remove,
  disabled,
}: {
  items: { info: AgentAttachmentInfo; data?: string; sourceLabel?: string; assetLabel?: string }[]
  remove?: (index: number) => void
  disabled?: boolean
}) {
  const [preview, show] = useState<AgentAttachment>()
  const list = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (list.current && remove) list.current.scrollTop = list.current.scrollHeight
  }, [items.length])
  if (!items.length) return null
  return (
    <div ref={list} className="attachmentList" aria-label={remove ? '待发送附件' : '已附文件'}>
      {items.map(({ info, data, sourceLabel, assetLabel }, i) => {
        const image = info.mimeType !== 'text/plain'
        const contents = (
          <>
            {image && data ? (
              <img src={imageUrl({ info, data })} alt="" draggable={false} />
            ) : image ? (
              <ImageIcon />
            ) : assetLabel ? (
              <Box />
            ) : sourceLabel ? (
              <FileCode2 />
            ) : (
              <FileText />
            )}
            <span className="ellipsis">
              {info.name}
              <small>
                {sourceLabel && (assetLabel || '代码引用') + ' · '}
                {fileSize(info.bytes)}
              </small>
            </span>
          </>
        )
        return (
          <div
            className={'attachment' + (sourceLabel ? ' sourceAttachment' : '')}
            key={i}
            title={sourceLabel ?? info.name}
          >
            {data ? (
              <button aria-label={'预览 ' + info.name} onClick={() => show({ info, data })}>
                {contents}
              </button>
            ) : (
              contents
            )}
            {remove && (
              <button
                className="icon"
                disabled={disabled}
                title={'移除 ' + info.name}
                onClick={() => remove(i)}
              >
                <X />
              </button>
            )}
          </div>
        )
      })}
      {preview && (
        <Modal title={preview.info.name} close={() => show(undefined)}>
          {preview.info.mimeType === 'text/plain' ? (
            <pre className="attachmentPreview">{preview.data}</pre>
          ) : (
            <img className="attachmentPreview" src={imageUrl(preview)} alt={preview.info.name} />
          )}
        </Modal>
      )}
    </div>
  )
}
