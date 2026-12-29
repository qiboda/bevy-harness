import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import {
  AudioLines,
  Box,
  Contrast,
  FileCode2,
  FileQuestion,
  Grid2X2,
  Image,
  Orbit,
  Scan,
  TriangleAlert,
  ZoomIn,
  ZoomOut,
} from 'lucide-react'
import { readAsset, type AssetCatalog, type AssetEntry } from './types'
import { fileName, fileSize, kindOf, previewUrl } from './assets'
import { supportsMaterial } from './material'
import type { SourceQuote } from './attachments'
import { Busy, CopyButton } from './ui'
import './material.css'

const ModelPreview = lazy(() => import('./ModelPreview'))
const MaterialPreview = lazy(() => import('./MaterialPreview'))
const loading = (
  <div className="assetMessage">
    <Busy />
  </div>
)
type PreviewProps = { asset: AssetEntry; catalog: AssetCatalog }

function stopOnUnmount(media: HTMLMediaElement | null) {
  if (media) return () => media.pause()
}

export function AssetPreview({
  asset,
  catalog,
  projectRoot,
  quote,
  initialMaterialIndex,
}: PreviewProps & {
  projectRoot: string
  quote: (quotes: SourceQuote[]) => void
  initialMaterialIndex?: number
}) {
  const materialIndex =
    kindOf(asset) === 'model' &&
    initialMaterialIndex !== undefined &&
    Number.isInteger(initialMaterialIndex) &&
    initialMaterialIndex >= 0
      ? initialMaterialIndex
      : undefined
  const [native, setNative] = useState(materialIndex !== undefined)
  if (!supportsMaterial(asset)) return <FilePreview {...{ asset, catalog }} />
  const kind = kindOf(asset)
  const Icon = kind === 'model' ? Box : kind === 'text' ? FileCode2 : Image
  return (
    <>
      <div className="row materialBar">
        <div className="segment" aria-label="预览方式" role="group">
          <button aria-pressed={!native} className={native ? '' : 'on'} onClick={() => setNative(false)}>
            <Icon />
            {kind === 'model' ? '模型' : kind === 'text' ? '源码' : '原图'}
          </button>
          <button aria-pressed={native} className={native ? 'on' : ''} onClick={() => setNative(true)}>
            <Orbit />
            原生材质
          </button>
        </div>
        {native && (
          <small>
            Bevy · {kind === 'text' ? asset.path.split('.').pop()?.toUpperCase() : 'StandardMaterial'}
          </small>
        )}
      </div>
      {native ? (
        <Suspense fallback={loading}>
          <MaterialPreview
            {...{ asset, catalog, projectRoot, quote }}
            initialMaterialIndex={materialIndex}
          />
        </Suspense>
      ) : (
        <FilePreview {...{ asset, catalog }} />
      )}
    </>
  )
}

export function FilePreview({ asset, catalog }: PreviewProps) {
  const kind = kindOf(asset)
  const [data, setData] = useState<ArrayBuffer>()
  const [url, setUrl] = useState('')
  const [error, fail] = useState('')
  const tooLarge = asset.bytes > asset.limit
  useEffect(() => {
    if (kind === 'other' || tooLarge) return
    let ignore = false
    let objectUrl: string | undefined
    let font: FontFace | undefined
    readAsset(catalog.target, asset.path)
      .then(async (bytes) => {
        if (ignore) return
        if (kind === 'font') {
          font = await new FontFace('AssetSample', bytes).load()
          if (ignore) return
          document.fonts.add(font)
        } else if (kind === 'image' || kind === 'audio' || kind === 'video') {
          objectUrl = previewUrl(asset, bytes)
          setUrl(objectUrl)
        }
        setData(bytes)
      })
      .catch((e) => {
        if (!ignore) fail(kind === 'font' ? '字体无法加载，请检查文件格式。' : String(e))
      })
    return () => {
      ignore = true
      if (objectUrl) URL.revokeObjectURL(objectUrl)
      if (font) document.fonts.delete(font)
    }
  }, [asset, catalog, kind, tooLarge])

  if (kind === 'other' || tooLarge || error)
    return (
      <div className="assetMessage" role="status">
        {error ? <TriangleAlert /> : <FileQuestion />}
        <p>
          {error ||
            (kind === 'other'
              ? '此格式暂不支持预览。'
              : '文件超过 ' + fileSize(asset.limit) + ' 的预览上限。')}
        </p>
      </div>
    )
  if (!data) return loading
  const onError = () => fail('无法解码此文件，请检查文件内容和编码格式。')

  if (kind === 'image') return <ImagePreview url={url} name={fileName(asset.path)} onError={onError} />
  if (kind === 'model')
    return (
      <Suspense fallback={loading}>
        <ModelPreview {...{ data, asset, catalog, fail }} />
      </Suspense>
    )
  if (kind === 'text') {
    const text = new TextDecoder().decode(data)
    return (
      <>
        <div className="scroll grow sourceView" tabIndex={0}>
          <pre className="source">
            <span aria-hidden="true" className="lineNumbers">
              {text
                .split('\n')
                .map((_, i) => i + 1)
                .join('\n')}
            </span>
            <code>{text}</code>
          </pre>
        </div>
        <div className="row assetControls">
          <small>UTF-8</small>
          <span className="grow" />
          <CopyButton text={text} title="复制文本" />
        </div>
      </>
    )
  }
  if (kind === 'font')
    return (
      <div className="assetMessage">
        <textarea
          aria-label="试写字体"
          className="assetFont"
          spellCheck={false}
          defaultValue={
            'Bevy Harness\nABCDEFGHIJKLMNOPQRSTUVWXYZ\nabcdefghijklmnopqrstuvwxyz\n0123456789 !? @#%&\n你好，世界'
          }
        />
        <small>点击文字试写，仅在预览中生效</small>
      </div>
    )
  return (
    <div className="assetMessage">
      {kind === 'audio' ? (
        <>
          <AudioLines className="accent" />
          <audio ref={stopOnUnmount} src={url} controls preload="metadata" onError={onError} />
        </>
      ) : (
        <video ref={stopOnUnmount} src={url} controls preload="metadata" onError={onError} />
      )}
    </div>
  )
}

function ImagePreview({ url, name, onError }: { url: string; name: string; onError: () => void }) {
  const pane = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState<{ width: number; height: number }>()
  const [zoom, setZoom] = useState<number>()
  const [light, setLight] = useState(false)
  const [pixels, setPixels] = useState<boolean>()
  const pixelated = pixels ?? (!!size && Math.max(size.width, size.height) <= 128)
  const maxZoom = size ? Math.max(16, 4096 / Math.max(size.width, size.height)) : 16
  const scale = (factor: number) => {
    if (!size || !pane.current) return
    const { clientWidth, clientHeight } = pane.current
    const current = zoom ?? Math.min(clientWidth / size.width, clientHeight / size.height)
    setZoom(Math.min(maxZoom, Math.max(0.01, current * factor)))
  }
  return (
    <>
      <div className={'scroll assetImage' + (light ? ' light' : '')} ref={pane}>
        <img
          src={url}
          alt={name}
          className={pixelated ? 'pixelated' : undefined}
          style={zoom && size ? { width: size.width * zoom, height: size.height * zoom } : undefined}
          onLoad={({ currentTarget }) =>
            setSize({ width: currentTarget.naturalWidth, height: currentTarget.naturalHeight })
          }
          onError={onError}
        />
      </div>
      <div className="row assetControls">
        <small className="grow">{size && size.width + ' × ' + size.height + ' px'}</small>
        <button
          className="icon"
          title="像素显示"
          aria-pressed={pixelated}
          onClick={() => setPixels(!pixelated)}
        >
          <Grid2X2 />
        </button>
        <button
          className="icon"
          title="切换预览底色"
          aria-pressed={light}
          onClick={() => setLight(!light)}
        >
          <Contrast />
        </button>
        <span className="separator" />
        <button className="icon" title="缩小" disabled={zoom === 0.01} onClick={() => scale(0.8)}>
          <ZoomOut />
        </button>
        <button className="originalSize" title="原始大小" onClick={() => setZoom(1)}>
          {zoom ? Math.round(zoom * 100) + '%' : '1:1'}
        </button>
        <button className="icon" title="放大" disabled={zoom === maxZoom} onClick={() => scale(1.25)}>
          <ZoomIn />
        </button>
        <button
          className="icon"
          title="适应窗口"
          aria-pressed={!zoom}
          onClick={() => setZoom(undefined)}
        >
          <Scan />
        </button>
      </div>
    </>
  )
}
