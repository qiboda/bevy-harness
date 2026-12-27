import { useEffect, useState } from 'react'
import { Check, Download, FolderGit2, HardDrive } from 'lucide-react'
import { invoke, type EngineMode, type EngineStatus, type Project } from './types'
import { Busy, Modal } from './ui'

const labels = { shared: '工作台共享', project: '项目独立' }
export type EngineOptions = Record<EngineMode, EngineStatus> & {
  current: EngineMode | null
  currentPath: string
}

export function EngineChoice({
  mode,
  engine,
  choose,
}: {
  mode: EngineMode
  engine: EngineStatus
  choose: (mode: EngineMode) => void
}) {
  return (
    <div className="engineChoice" role="group" aria-label="引擎位置">
      <div className="row">
        <span>引擎位置</span>
        <span className="grow" />
        <small>{engine.development ? '开发引擎 · 本地源码' : 'qiboda/bevy · harness'}</small>
      </div>
      <div className="segment">
        {(['shared', 'project'] as const).map((id) => (
          <button
            type="button"
            key={id}
            className={mode === id ? 'on' : ''}
            aria-pressed={mode === id}
            onClick={() => choose(id)}
          >
            {id === 'shared' ? <HardDrive /> : <FolderGit2 />}
            {labels[id]}
          </button>
        ))}
      </div>
      <div className="row engineHint">
        {engine.ready ? <Check className="accent" /> : <Download />}
        {engine.ready ? '已就绪' : '将下载'} ·{' '}
        {mode === 'shared' ? '多个游戏共用一份引擎' : '仅此项目使用，单独占用磁盘空间'}
      </div>
      <code className="ellipsis" title={engine.path}>
        {engine.path}
      </code>
    </div>
  )
}

export function EngineDialog({
  initial,
  close,
  update,
}: {
  initial?: EngineOptions
  close: () => void
  update: (project: Project, shared: EngineStatus) => void
}) {
  const [options, setOptions] = useState<EngineOptions | undefined>(initial)
  const [mode, select] = useState<EngineMode>(initial?.current ?? 'shared')
  const [pending, wait] = useState(false)
  const [error, fail] = useState('')
  useEffect(() => {
    if (initial) return
    invoke<EngineOptions>('engine_options')
      .then((data) => {
        setOptions(data)
        select(data.current ?? 'shared')
      })
      .catch((e) => fail(String(e)))
  }, [])
  const apply = async () => {
    if (!options || pending) return
    wait(true)
    fail('')
    try {
      const next = await invoke<Project>('switch_project_engine', { mode, repair: !!initial })
      update(next, mode === 'shared' ? { ...options.shared, ready: true } : options.shared)
    } catch (e) {
      fail(String(e))
    } finally {
      wait(false)
    }
  }
  const same = options?.current === mode
  const ready = options?.[mode].ready
  return (
    <Modal title={initial ? '原引擎路径不可用' : '切换引擎位置'} close={close} locked={pending}>
      {options ? (
        <div className="engineDialog">
          <p>
            {initial
              ? '未找到引擎，请选择位置后重新打开游戏。'
              : '当前使用' + (options.current ? labels[options.current] : '其他路径')}
            <code>{options.currentPath}</code>
          </p>
          <fieldset disabled={pending}>
            <EngineChoice
              mode={mode}
              engine={options[mode]}
              choose={(id) => {
                select(id)
                fail('')
              }}
            />
          </fieldset>
          <p>将更新当前游戏的 Cargo.toml，保留原引擎和本地修改。切回已有副本时可直接复用。</p>
          <div className="row end">
            <button className="secondary" disabled={pending} onClick={close}>
              取消
            </button>
            <button className="primary" disabled={pending || (same && ready)} onClick={apply}>
              {pending && <Busy />}
              {pending
                ? ready
                  ? '切换中…'
                  : '正在下载并验证…'
                : same
                  ? ready
                    ? '当前已使用'
                    : '重新下载引擎'
                  : ready
                    ? '确认切换'
                    : '下载并切换'}
            </button>
          </div>
        </div>
      ) : (
        !error && (
          <p className="row">
            <Busy />
            正在检查引擎位置…
          </p>
        )
      )}
      {error && (
        <div className="red startError scroll" role="alert">
          {error}
        </div>
      )}
    </Modal>
  )
}
