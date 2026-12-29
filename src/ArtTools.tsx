import { useEffect, useState } from 'react'
import { Box, Monitor, Image, Check, PencilLine } from 'lucide-react'
import { invoke, type ArtStatus, type ArtPermission } from './types'
import { Modal } from './ui'
import './art.css'

type Props = {
  permission: ArtPermission
  edit: boolean
  provider: string
  pkg: string
  close: () => void
  apply: (permission: ArtPermission) => void
}

export function ArtTools({ permission, edit, provider, pkg, close, apply }: Props) {
  const [writing, setWriting] = useState(edit || permission !== 'off')
  const [art, setArt] = useState(permission !== 'off')
  const [computer, setComputer] = useState(permission === 'computer')
  const [status, setStatus] = useState<ArtStatus>()
  const [error, fail] = useState('')
  useEffect(() => {
    invoke<ArtStatus>('art_status')
      .then(setStatus)
      .catch((e) => fail(String(e)))
  }, [])
  const canUse = writing && art
  return (
    <Modal title="美术工具" close={close}>
      <form
        className="artOptions"
        onSubmit={(e) => {
          e.preventDefault()
          apply(!canUse ? 'off' : computer ? 'computer' : 'assets')
        }}
      >
        <div className="artPrograms">
          <span>
            <Box />
            Blender{' '}
            <small className={status?.blender ? 'accent' : ''}>
              {error ? '检测失败' : !status ? '检测中' : status.blender ? '已找到' : '未找到'}
            </small>
          </span>
          <span>
            <Image />
            FFmpeg{' '}
            <small className={status?.ffmpeg ? 'accent' : ''}>
              {error ? '检测失败' : !status ? '检测中' : status.ffmpeg ? '已找到' : '未找到'}
            </small>
          </span>
        </div>
        {error && <p className="red">{error}</p>}
        {status && (!status.blender || !status.ffmpeg) && (
          <p>缺少的工具可安装后加入 PATH 并重启工作台。两款工具可以单独使用。</p>
        )}
        <label className="row">
          <input
            type="checkbox"
            checked={writing}
            disabled={edit}
            onChange={(e) => {
              setWriting(e.target.checked)
              setArt(false)
              setComputer(false)
            }}
          />
          <PencilLine />
          {edit ? '已允许编辑文件' : '本轮允许编辑文件'}
        </label>
        <small>
          {edit ? '可在输入区取消此权限。' : '随本轮美术工具一起生效，允许修改项目源码和清单。'}
        </small>
        <label className="row">
          <input
            type="checkbox"
            disabled={!writing}
            checked={canUse}
            onChange={(e) => {
              setArt(e.target.checked)
              setComputer(false)
            }}
          />
          <Box />
          本轮允许创作并导入资产
        </label>
        <small>
          用 Blender 生成 GLB 模型或透明 PNG，用 FFmpeg 缩放贴图。仅在包 <b>{pkg}</b> 的{' '}
          <code>assets/generated/</code> 下新增资产，不覆盖同名文件。
        </small>
        <label className="row">
          <input
            type="checkbox"
            disabled={!canUse}
            checked={canUse && computer}
            onChange={(e) => setComputer(e.target.checked)}
          />
          <Monitor />
          本轮允许 Computer Use
        </label>
        <small>
          允许 {provider} 在专用 Blender
          窗口内点击、拖动、滚动和使用快捷键。视口截图和物体信息会交给本轮模型运行时处理，支持图像的模型可接收截图。请勿在该窗口打开其他内容。
        </small>
        <div className="row end">
          <button type="button" className="secondary" onClick={close}>
            取消
          </button>
          <button className="primary">
            <Check />
            应用
          </button>
        </div>
      </form>
    </Modal>
  )
}
