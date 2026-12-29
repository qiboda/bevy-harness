import { useEffect, useState } from 'react'
import { PackageCheck, PackagePlus, RefreshCw } from 'lucide-react'
import { atomConfirmation, type AtomPlugin } from './plugins'
import { invoke, type AtomStatus, type Project, type Target } from './types'
import { Busy, Modal } from './ui'
import './atom.css'

type Props = {
  plugin: AtomPlugin
  project: Project
  target: Target
  updated: (p: Project) => void
  locked: boolean
}

const names = { ability: '技能', data: '数据表', terrain: '体素地形' }

function Registration({ plugin, automatic }: { plugin: AtomPlugin; automatic: boolean }) {
  if (automatic) {
    if (plugin === 'data')
      return (
        <p>
          模板入口会注册 <code>atom_data::DataRegistryPlugin</code>，可通过 <code>DataRegistry</code>{' '}
          访问表数据。
        </p>
      )
    if (plugin === 'terrain') return <p>模板入口会注册地形插件，并为 3D 相机设置地形锚点和加载中心。</p>
    return (
      <p>
        运行游戏后按 <kbd>Q</kbd> 施放脉冲，角色会短暂放大。
      </p>
    )
  }
  if (plugin === 'data') {
    return (
      <p>
        在 <code>DefaultPlugins</code> 后添加 <code>.add_plugins(atom_data::DataRegistryPlugin)</code>。
        已注册技能插件 <code>AtomPlugin</code> 时，由它注册数据表，请勿重复添加。
      </p>
    )
  }
  if (plugin === 'terrain') {
    return (
      <p>
        在 <code>DefaultPlugins</code> 后添加{' '}
        <code>.add_plugins(atom_terrain::ResidentTerrainPlugin)</code>。 给 3D 相机根实体添加{' '}
        <code>TerrainAnchor</code>，移动时将相机的世界坐标同步到该组件和
        <code>TerrainFocus</code> 资源。
      </p>
    )
  }
  return (
    <p>
      在入口文件声明 <code>mod atom_plugin;</code>，在 <code>DefaultPlugins</code> 后添加{' '}
      <code>.add_plugins(atom_plugin::AtomPlugin)</code>。要体验 <kbd>Q</kbd> 键演示，再添加{' '}
      <code>{'.add_plugins(atom_plugin::pulse_demo::<Player>)'}</code>，将 <code>Player</code>{' '}
      换成你的角色标记组件。<code>AtomPlugin</code> 会复用已注册的 <code>DataRegistryPlugin</code>。
    </p>
  )
}

export function AtomInstall({ plugin, project, target, updated, locked }: Props) {
  const [status, setStatus] = useState<AtomStatus>()
  const [revision, refresh] = useState(0)
  const [preview, showPreview] = useState<AtomStatus>()
  const [busy, setBusy] = useState(false)
  const [error, fail] = useState('')
  const { root } = project
  const { key } = target

  useEffect(() => {
    let ignore = false
    showPreview(undefined)
    setStatus(undefined)
    fail('')
    invoke<AtomStatus>('atom_status', { root, target: key, plugin })
      .then((result) => {
        if (!ignore) setStatus(result)
      })
      .catch((e) => {
        if (!ignore) fail(String(e))
      })
    return () => {
      ignore = true
    }
  }, [root, key, plugin, revision])

  const confirmation = atomConfirmation(status, preview, locked || busy || !!error)

  async function install() {
    if (!confirmation) return
    setBusy(true)
    fail('')
    try {
      const next = await invoke<Project>('install_atom', {
        root,
        target: key,
        plugin,
        ...confirmation,
      })
      showPreview(undefined)
      refresh((n) => n + 1)
      updated(next)
    } catch (e) {
      fail(String(e))
    } finally {
      setBusy(false)
    }
  }

  const available = status?.state === 'available' && !!status.token
  const installed = status?.state === 'installed'
  const lockHint = '请等当前任务结束后再接入游戏。'
  const close = () => {
    showPreview(undefined)
    if (error) refresh((n) => n + 1)
  }
  return (
    <section className="atomInstall">
      <div className="row">
        {installed && <PackageCheck className="accent" />}
        <div className="grow">
          {status && <p>{status.message}</p>}
          {status?.version && (
            <small>
              运行库 v{status.version}
              {status.entry && (
                <>
                  {' '}
                  · <code>{status.entry}</code>
                </>
              )}
            </small>
          )}
          {!status && error && (
            <p className="red" role="alert">
              {error}
            </p>
          )}
          {available && locked && <small>{lockHint}</small>}
        </div>
        {available && (
          <button className="primary" disabled={locked || busy} onClick={() => showPreview(status)}>
            <PackagePlus /> 接入游戏
          </button>
        )}
        <button
          className="icon"
          title={'重新检查 ATOM ' + names[plugin] + '依赖'}
          disabled={busy || (!status && !error)}
          onClick={() => refresh((n) => n + 1)}
        >
          {status || error ? <RefreshCw /> : <Busy />}
        </button>
      </div>
      {installed && status.source && <Registration plugin={plugin} automatic={status.automatic} />}
      {preview && (
        <Modal
          title={'接入 ATOM ' + names[plugin] + ' · v' + preview.version}
          close={close}
          locked={busy}
        >
          <dl className="atomLocations">
            <dt>目标游戏</dt>
            <dd>
              <code>{key}</code>
              <div>{root}</div>
            </dd>
            <dt>本地源码</dt>
            <dd>
              <code>{preview.source}</code>
            </dd>
            <dt>注册入口</dt>
            <dd>
              <code>{preview.entry}</code>
            </dd>
            {!!preview.requires.length && (
              <>
                <dt>所需插件</dt>
                <dd>
                  <code>{preview.requires.join('、')}</code>
                </dd>
              </>
            )}
          </dl>
          {!!preview.crates.length && (
            <>
              <h3>
                复制 {preview.crates.length} 个 crate 到 <code>plugins/atom/</code>
              </h3>
              <ul className="atomChanges atomCrates">
                {preview.crates.map((name) => (
                  <li key={name}>
                    <code>{name}</code>
                  </li>
                ))}
              </ul>
            </>
          )}
          {!!preview.files.length && (
            <>
              <h3>新增或更新的项目文件</h3>
              <ul className="atomChanges">
                {preview.files.map((path) => (
                  <li key={path}>
                    <code>{path}</code>
                  </li>
                ))}
              </ul>
            </>
          )}
          <h3>{preview.automatic ? '自动注册到模板入口' : '保留自定义入口，需手动注册'}</h3>
          <Registration plugin={plugin} automatic={preview.automatic} />
          <p>请确认你信任这份源码。Cargo 会编译其中的代码，停用工作台插件会保留项目改动。</p>
          {locked && <p className="warn">{lockHint}</p>}
          {error && (
            <p className="red" role="alert">
              {error}
            </p>
          )}
          <div className="row end">
            <button className="secondary" disabled={busy} onClick={close}>
              {error ? '关闭并重新检查' : '取消'}
            </button>
            <button className="primary" disabled={!confirmation} onClick={install}>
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
