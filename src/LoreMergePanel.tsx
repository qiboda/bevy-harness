import { memo, useEffect, useMemo, useState } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  Check,
  FileDiff,
  GitBranch,
  GitMerge,
  RefreshCw,
  TriangleAlert,
} from 'lucide-react'
import { invoke } from './types'
import { Busy, CopyButton, Modal } from './ui'
import { loreDiff } from './lore'
import {
  conflictBlocks,
  mergeRequest,
  messageError,
  resolutionLabel,
  reviewMerge,
  type MergeFile,
  type MergePreview,
  type MergeResolution,
} from './loreMerge'
import './lore-merge.css'

type Props = {
  root: string
  copies: { key: string; root: string }[]
  initialLane: string
  busy: boolean
  setMerging: (value: boolean) => void
  close: () => void
  merged: (message: string) => void
}
type Choice = MergeResolution['choice']

const actions = { add: '新增', modify: '修改', delete: '删除' }
const colors = { add: 'accent', modify: '', delete: 'red' }

function Endpoints({ preview }: { preview: MergePreview }) {
  const tip = (label: string, { branch, revision }: MergePreview['source']) => (
    <div className="row grow" title={branch + ' · ' + revision}>
      <GitBranch />
      <small>{label}</small>
      <code className="ellipsis">{branch}</code>
      <code className="accent">{revision.slice(0, 10)}</code>
    </div>
  )
  return (
    <div className="panel mergeEndpoints row">
      {tip('来源', preview.source)}
      <ArrowRight />
      {tip('主项目', preview.target)}
      <small title={preview.baseRevision}>
        共同祖先 <code>{preview.baseRevision.slice(0, 10)}</code>
      </small>
    </div>
  )
}

const Patch = memo(function Patch({ file }: { file: MergeFile }) {
  const diff = file.conflict ? undefined : loreDiff(file.patch)
  return (
    <>
      <div className="toolbar row">
        <FileDiff />
        <code className="ellipsis grow" title={file.path}>
          {file.path}
        </code>
        {diff && (diff.added > 0 || diff.removed > 0) && (
          <>
            <code className="accent">+{diff.added}</code>
            <code className="red">−{diff.removed}</code>
          </>
        )}
        <CopyButton text={file.path} title="复制文件路径" />
      </div>
      {file.patch ? (
        <div className="loreDiff grow scroll" tabIndex={0} aria-label="文件差异">
          <pre>
            {(diff?.blocks ?? conflictBlocks(file.patch)).map((block, i) => (
              <span
                key={i}
                className={block.kind}
                data-label={'label' in block ? block.label : undefined}
              >
                {block.text}
              </span>
            ))}
          </pre>
        </div>
      ) : (
        <div className="empty grow">二进制文件或没有可显示的文本差异</div>
      )}
    </>
  )
})

function FilePreview({
  file,
  choice,
  decide,
}: {
  file: MergeFile
  choice?: Choice
  decide: (value: Choice) => void
}) {
  return (
    <section className="panel" aria-label="合并预览">
      <Patch key={file.path} file={file} />
      {file.conflict ? (
        <div className="row mergeDecision" role="group" aria-label="处理文件冲突">
          <small className="warn grow">
            <TriangleAlert /> 按整份文件选择
          </small>
          {(['mine', 'theirs'] as const).map((value) => (
            <button
              key={value}
              className="secondary"
              aria-pressed={choice === value}
              onClick={() => decide(value)}
            >
              {choice === value && <Check />}
              {resolutionLabel(file, value)}
            </button>
          ))}
        </div>
      ) : (
        <small className="row mergeDecision">
          {file.autoMerged && <span className="accent">已自动合并双方改动</span>}
          {file.action === 'delete' ? '合并后将删除主项目中的这个文件' : '主项目 → 合并结果'}
        </small>
      )}
    </section>
  )
}

export default function LoreMerge({
  root,
  copies,
  initialLane,
  busy,
  setMerging,
  close,
  merged,
}: Props) {
  const [lane, choose] = useState(() =>
    copies.some((item) => item.key === initialLane) ? initialLane : copies[0]?.key || '',
  )
  const [reload, refresh] = useState(0)
  const [preview, show] = useState<MergePreview>()
  const [error, fail] = useState('')
  const [saving, save] = useState(false)
  const restart = (next: string) => {
    if (saving) return
    // Unmount the old review immediately. Even identical paths need fresh choices on a new comparison.
    show(undefined)
    fail('')
    choose(next)
    refresh((n) => n + 1)
  }
  useEffect(() => {
    if (!lane) return
    let ignore = false
    invoke<MergePreview>('lore_compare', { root, lane })
      .then((result) => {
        if (!ignore) show(result)
      })
      .catch((e) => {
        if (!ignore) fail(String(e))
      })
    return () => {
      ignore = true
    }
  }, [root, lane, reload])

  const merge = async (selected: Map<string, Choice>, message: string) => {
    if (!preview || saving || busy) return
    const request = mergeRequest(preview, selected, message)
    if (!request) return
    save(true)
    setMerging(true)
    try {
      const revision = await invoke<string>('lore_merge', { root, lane, ...request })
      merged('已合并到主项目 · ' + revision.slice(0, 10))
    } catch (e) {
      show(undefined)
      fail(String(e))
    } finally {
      save(false)
      setMerging(false)
    }
  }

  return (
    <>
      <div className="heading">
        <button className="icon" title="返回版本" disabled={saving} onClick={close}>
          <ArrowLeft />
        </button>
        <h1>分支对比</h1>
        <select
          aria-label="来源工作区"
          value={lane}
          title={copies.find((copy) => copy.key === lane)?.root}
          disabled={saving || !copies.length}
          onChange={(e) => restart(e.target.value)}
        >
          {copies.map((copy) => (
            <option key={copy.key} value={copy.key}>
              工作区 · {copy.key}
            </option>
          ))}
        </select>
        <ArrowRight />
        <span className="grow">主项目</span>
        <button
          className="secondary"
          disabled={saving || !lane || (!preview && !error)}
          onClick={() => restart(lane)}
        >
          <RefreshCw /> 重新对比
        </button>
      </div>
      {error && (
        <div className="errorBar" role="alert">
          {error}
        </div>
      )}
      {!lane ? (
        <div className="empty grow">请先在 Agent 页新建 Lore 工作区</div>
      ) : preview ? (
        <Review {...{ preview, lane, busy, saving, merge }} />
      ) : error ? (
        <div className="empty grow">请核对两个工作区的版本后重新对比。</div>
      ) : (
        <div className="empty grow" role="status">
          <Busy /> 正在对比两个分支的检查点…
        </div>
      )}
    </>
  )
}

function Review({
  preview,
  lane,
  busy,
  saving,
  merge,
}: {
  preview: MergePreview
  lane: string
  busy: boolean
  saving: boolean
  merge: (selected: Map<string, Choice>, message: string) => void
}) {
  const [selected, select] = useState(() => new Map<string, Choice>())
  const [confirm, ask] = useState(false)
  const [message, edit] = useState('合并工作区 ' + lane)
  const [onlyConflicts, filter] = useState(false)
  const files = useMemo(
    () => [...preview.files].sort((a, b) => Number(b.conflict) - Number(a.conflict)),
    [preview],
  )
  const [file, open] = useState(files[0])
  const review = useMemo(() => reviewMerge(preview, selected), [preview, selected])
  const { conflicts, pending, automatic, kept, resolutions } = review
  const activity = busy ? '请先停止运行任务并等待 Agent 完成' : ''
  const reason = preview.blocked || activity || review.blocked
  const invalid = messageError(message)
  return (
    <>
      <Endpoints preview={preview} />
      {preview.blocked && (
        <p className="loreBlocked warn scroll" role="alert">
          {preview.blocked}
        </p>
      )}
      {files.length ? (
        <div className="loreGrid mergeGrid grow">
          <section className="panel" aria-label="合并文件列表">
            <div className="toolbar row">
              <h2 className="grow">文件变更 · {files.length}</h2>
              {!!conflicts.length && (
                <label className="row">
                  <input
                    type="checkbox"
                    checked={onlyConflicts}
                    onChange={(e) => {
                      filter(e.target.checked)
                      if (e.target.checked && !file.conflict) open(conflicts[0])
                    }}
                  />
                  仅冲突 · {conflicts.length}
                </label>
              )}
            </div>
            <div className="scroll grow">
              {(onlyConflicts ? conflicts : files).map((item) => {
                const value = selected.get(item.path)
                return (
                  <button
                    key={item.path}
                    className="row mergeFile"
                    title={item.path}
                    aria-pressed={file === item}
                    onClick={() => open(item)}
                  >
                    <small className={colors[item.action]}>
                      {item.mineDeleted ? '恢复' : actions[item.action]}
                    </small>
                    <span className="grow ellipsis">{item.path}</span>
                    {item.conflict ? (
                      <small className={value ? 'accent' : 'warn'}>
                        {value ? resolutionLabel(item, value) : '冲突'}
                      </small>
                    ) : item.autoMerged ? (
                      <small>自动合并</small>
                    ) : null}
                  </button>
                )
              })}
            </div>
          </section>
          <FilePreview
            file={file}
            choice={selected.get(file.path)}
            decide={(value) => select(new Map(selected).set(file.path, value))}
          />
        </div>
      ) : (
        <div className="panel empty grow">
          <GitMerge /> 没有可合并的变更
        </div>
      )}
      <div className="row mergeActions">
        <small className="grow" role="status">
          {preview.blocked ? '仅查看差异' : activity}
          {!!pending.length && <span className="warn">还有 {pending.length} 个文件冲突待处理</span>}
          {!reason && (
            <>
              共 {files.length} 个文件
              {automatic > 0 && ' · 自动合并 ' + automatic + ' 个'}
              {conflicts.length > 0 && ' · 已处理全部 ' + conflicts.length + ' 个冲突'}
            </>
          )}
        </small>
        <button
          className="primary"
          disabled={!!reason || saving}
          title={reason}
          onClick={() => ask(true)}
        >
          <GitMerge /> 合并到主项目
        </button>
      </div>
      {confirm && (
        <Modal title="确认合并到主项目" close={() => ask(false)} locked={saving}>
          <div className="mergeConfirm">
            <p>
              将工作区 <code>{lane}</code> 的检查点 <code>{preview.source.revision.slice(0, 10)}</code>{' '}
              合入主项目{' '}
              <code>
                {preview.target.branch} · {preview.target.revision.slice(0, 10)}
              </code>
              。将创建包含两个父版本的 Lore 检查点。来源工作区保持不变。
            </p>
            <small>
              共 {files.length} 个文件 · 冲突 {conflicts.length} 个
              {conflicts.length > 0 &&
                ' · 保留主项目 ' + kept + ' 个 · 采用来源 ' + (resolutions.length - kept) + ' 个'}
            </small>
            <div className="scroll" tabIndex={0} aria-label="合并文件与冲突选择">
              {files.map((item) => {
                const choice = selected.get(item.path)
                return (
                  <div key={item.path} className="row">
                    <code className="grow">{item.path}</code>
                    <small
                      className={
                        choice === 'mine' ? (item.mineDeleted ? 'red' : '') : colors[item.action]
                      }
                    >
                      {choice
                        ? resolutionLabel(item, choice)
                        : item.autoMerged
                          ? '自动合并'
                          : actions[item.action]}
                    </small>
                  </div>
                )
              })}
            </div>
            <label>
              合并说明
              <input value={message} disabled={saving} onChange={(e) => edit(e.target.value)} />
            </label>
            {!saving && (invalid || reason) && (
              <small className="warn" role="alert">
                {invalid || reason}
              </small>
            )}
            <div className="row end">
              <button className="secondary" disabled={saving} onClick={() => ask(false)}>
                取消
              </button>
              <button
                className="primary"
                disabled={saving || !!reason || !!invalid}
                onClick={() => merge(selected, message)}
              >
                {saving ? <Busy /> : <GitMerge />}
                {saving ? '正在合并…' : '确认合并'}
              </button>
            </div>
          </div>
        </Modal>
      )}
    </>
  )
}
