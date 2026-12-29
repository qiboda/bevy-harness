import { useEffect, useState } from 'react'
import { PackageCheck, PackagePlus, RefreshCw } from 'lucide-react'
import { invoke, type AtomStatus, type Project, type Target } from './types'
import { Busy, Modal } from './ui'
import './atom.css'

type Props = {
  project: Project
  target: Target
  updated: (p: Project) => void
  locked: boolean
}

function Registration() {
  return (
    <p>
      在入口文件声明 <code>mod atom_plugin;</code>，在 <code>DefaultPlugins</code> 后添加{' '}
      <code>.add_plugins(atom_plugin::AtomPlugin)</code>。要体验 <kbd>Q</kbd> 键演示，再添加{' '}
      <code>{'.add_plugins(atom_plugin::pulse_demo::<Player>)'}</code>，将 <code>Player</code>{' '}
      换成你的角色标记组件。
    </p>
  )
}

export function AtomInstall({ project, target, updated, locked }: Props) {
  const [status, setStatus] = useState<AtomStatus>()
  const [revision, refresh] = useState(0)
  const [confirm, showConfirm] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, fail] = useState('')
  const { root } = project
  const { key } = target

  useEffect(() => {
    let ignore = false
    setStatus(undefined)
    fail('')
    invoke<AtomStatus>('atom_status', { root, target: key })
      .then((result) => {
        if (!ignore) setStatus(result)
      })
      .catch((e) => {
        if (!ignore) fail(String(e))
      })
    return () => {
      ignore = true
    }
  }, [root, key, revision])

  async function install() {
    if (busy || locked || status?.state !== 'available') return
    setBusy(true)
    fail('')
    try {
      const next = await invoke<Project>('install_atom', {
        root,
        target: key,
        automatic: status.automatic,
      })
      showConfirm(false)
      refresh((n) => n + 1)
      updated(next)
    } catch (e) {
      fail(String(e))
    } finally {
      setBusy(false)
    }
  }

  const available = status?.state === 'available'
  const installed = status?.state === 'installed'
  const lockHint = '请等当前任务结束后再接入游戏。'
  const close = () => {
    showConfirm(false)
    if (error) refresh((n) => n + 1)
  }
  return (
    <section className="atomInstall">
      <div className="row">
        {installed && <PackageCheck className="accent" />}
        <div className="grow">
          {status && <p>{status.message}</p>}
          {!status && error && (
            <p className="red" role="alert">
              {error}
            </p>
          )}
          {available && locked && <small>{lockHint}</small>}
        </div>
        {available && (
          <button className="primary" disabled={locked || busy} onClick={() => showConfirm(true)}>
            <PackagePlus /> 接入游戏
          </button>
        )}
        <button
          className="icon"
          title="重新检查 ATOM 依赖"
          disabled={busy || (!status && !error)}
          onClick={() => refresh((n) => n + 1)}
        >
          {status || error ? <RefreshCw /> : <Busy />}
        </button>
      </div>
      {installed &&
        status.source &&
        (status.automatic ? (
          <p>
            运行游戏后按 <kbd>Q</kbd> 施放脉冲，角色会短暂放大。
          </p>
        ) : (
          <Registration />
        ))}
      {confirm && available && (
        <Modal title="接入 ATOM 技能与数据" close={close} locked={busy}>
          <dl className="atomLocations">
            <dt>目标游戏</dt>
            <dd>
              <code>{root}</code>
            </dd>
            <dt>本地源码</dt>
            <dd>
              <code>{status.source}</code>
            </dd>
          </dl>
          <p>请确认你信任这份 ATOM 源码。构建游戏时，Cargo 会编译这些代码。</p>
          <ul className="atomChanges">
            <li>
              复制 6 个 crate 的 Rust 源码、技能与数据表示例到 <code>plugins/atom/</code>。
            </li>
            <li>
              更新根目录的 <code>Cargo.toml</code>，添加 <code>atom_ability</code> 和{' '}
              <code>atom_data</code>，共用游戏现有的 Bevy。
            </li>
            <li>
              新增 <code>src/atom_plugin.rs</code> 和三份示例资产
              <div>
                <code>assets/datatables/LayerTagConfig.json</code>
              </div>
              <div>
                <code>assets/data/ability_graphs/pulse.ability</code>
              </div>
              <div>
                <code>assets/data/buffs/pulse.buff</code>
              </div>
            </li>
            <li>
              {status.automatic ? (
                <>
                  更新模板入口 <code>src/main.rs</code>，运行游戏后按 <kbd>Q</kbd> 可让角色短暂放大。
                </>
              ) : (
                '保留自定义入口，接入后需手动注册插件。'
              )}
            </li>
          </ul>
          {!status.automatic && <Registration />}
          <p>停用工作台插件会保留这些项目改动。</p>
          {locked && <p className="warn">{lockHint}</p>}
          {error && (
            <p className="red" role="alert">
              {error}
            </p>
          )}
          <div className="row end">
            <button className="secondary" disabled={busy} onClick={close}>
              取消
            </button>
            <button className="primary" disabled={busy || locked} onClick={install}>
              {busy ? (
                <>
                  <Busy /> 正在接入
                </>
              ) : (
                '确认接入'
              )}
            </button>
          </div>
        </Modal>
      )}
    </section>
  )
}
