import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  Check,
  Copy,
  X,
  LoaderCircle,
  Box,
  Boxes,
  Orbit,
  Sun,
  Image,
  MousePointer2,
  AudioLines,
  Gamepad2,
  PanelTop,
  FileCode2,
  Network,
  Layers3,
  Activity,
  FlaskConical,
  Package,
} from 'lucide-react'
import { type Target } from './types'

export async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    const el = document.createElement('textarea')
    el.value = text
    const focus = document.activeElement
    const parent = document.querySelector('dialog[open]') ?? document.body
    parent.append(el)
    try {
      el.select()
      return document.execCommand('copy')
    } catch {
      return false
    } finally {
      el.remove()
      if (focus instanceof HTMLElement) focus.focus({ preventScroll: true })
    }
  }
}

export function CopyButton({ text, label, title }: { text: string; label?: string; title?: string }) {
  const [done, set] = useState(false)
  return (
    <button
      className={label ? 'secondary' : 'icon'}
      type="button"
      title={done ? '已复制' : title || label || '复制'}
      disabled={!text}
      onClick={async () => {
        if (!(await copyText(text))) return
        set(true)
        setTimeout(() => set(false), 1400)
      }}
    >
      {done ? <Check className="accent" /> : <Copy />}
      {label && (done ? '已复制' : label)}
    </button>
  )
}
export function Busy() {
  return <LoaderCircle className="spin" />
}
export function Modal({
  title,
  children,
  close,
  locked = false,
}: {
  title: string
  children: ReactNode
  close: () => void
  locked?: boolean
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    ref.current?.showModal()
  }, [])
  return (
    <dialog
      aria-label={title}
      ref={ref}
      onCancel={(e) => {
        e.preventDefault()
        if (!locked) close()
      }}
      onClick={(e) => {
        if (!locked && e.target === ref.current) close()
      }}
    >
      <div>
        <div className="row">
          <h2>{title}</h2>
          <span className="grow" />
          <button className="icon" disabled={locked} onClick={close} title="关闭">
            <X />
          </button>
        </div>
        {children}
      </div>
    </dialog>
  )
}
export function Glyph({ category }: { category: string }) {
  const set: [RegExp, typeof Box, string][] = [
    [/Remote/i, Network, '#78d7c6'],
    [/2D|Sprite/i, Layers3, '#80b5f8'],
    [/3D|Mesh/i, Box, '#bb9cf5'],
    [/Anim/i, Orbit, '#efac78'],
    [/Audio/i, AudioLines, '#eb92b6'],
    [/UI|Window/i, PanelTop, '#76baf2'],
    [/Asset|Texture/i, Image, '#7bd4dc'],
    [/Game/i, Gamepad2, '#eeae7f'],
    [/Light|Shader/i, Sun, '#e6c368'],
    [/Input/i, MousePointer2, '#f3a28b'],
    [/ECS/i, Boxes, '#9ac4fe'],
    [/Stress|Diagnostic/i, Activity, '#e89f9d'],
    [/测试/, FlaskConical, '#75ccb8'],
    [/应用程序|库/, Package, '#a2cbea'],
  ]
  const [, Icon, color] = set.find(([re]) => re.test(category)) || [null, FileCode2, '#95a5b7']
  return <Icon style={{ color }} />
}
export function desc(t: Target) {
  return (
    (
      {
        'bevy/example/server': '启动支持远程检查的 3D 场景，通过 BRP 查看实体并编辑组件。',
        'bevy/example/3d_scene': '使用基础几何体、光照与相机渲染一个简单的 3D 场景。',
        'bevy/example/app_under_test': '通过远程协议测试按钮的鼠标点击与键盘交互。',
        'bevy/example/bloom_2d': '在 2D 场景中演示泛光后处理效果。',
      } as Record<string, string>
    )[t.key] ||
    t.description ||
    t.title
  )
}
