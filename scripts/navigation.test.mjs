import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'
import { readPosition, rememberPosition, resumeWorkspace } from '../src/navigation.ts'

const project = { root: '/game', targets: [{ key: 'hero' }, { key: 'level' }] }
const active = { project, tasks: [], agentBusy: false }
const first = { id: '1', state: 'running', spec: { target: 'hero' } }
const second = { id: '2', state: 'running', spec: { target: 'level' } }
const position = { page: 'foam', home: false, target: 'level', currentOnly: false, archiveId: '' }

beforeEach(() => {
  const data = new Map()
  Object.defineProperty(globalThis, 'sessionStorage', {
    configurable: true,
    value: {
      getItem: (key) => data.get(key) ?? null,
      setItem: (key, value) => data.set(key, value),
    },
  })
})

test('idle reload restores the current tab, target and note only for the open project', () => {
  const note = { path: 'docs/level.md', section: '地形' }
  rememberPosition('workspace', project.root, position)
  rememberPosition('document', project.root, note)
  const restored = resumeWorkspace(active)
  assert.equal(restored.home, false)
  assert.equal(restored.page, 'foam')
  assert.equal(restored.target, 'level')
  assert.deepEqual(readPosition('document', project.root), note)
  const other = { ...project, root: '/other' }
  assert.equal(resumeWorkspace({ ...active, project: other }).page, 'run')
  assert.equal(readPosition('document', other.root), undefined)
})

test('reload respects an explicit return to the launcher without hiding running jobs', () => {
  rememberPosition('workspace', project.root, { ...position, home: true })
  assert.equal(resumeWorkspace(active).home, true)
  assert.equal(resumeWorkspace({ ...active, agentBusy: true }).home, false)
  assert.equal(resumeWorkspace({ ...active, tasks: [first] }).home, false)
})

test('ECS restores the selected view for the current project only', () => {
  rememberPosition('workspace', project.root, { ...position, page: 'ecs', ecsView: 'schedule' })
  const restored = resumeWorkspace(active)
  assert.equal(restored.page, 'ecs')
  assert.equal(restored.ecsView, 'schedule')
  const other = { ...project, root: '/other' }
  assert.equal(resumeWorkspace({ ...active, project: other }).ecsView, 'entities')
  rememberPosition('workspace', project.root, { ...position, page: 'ecs' })
  assert.equal(resumeWorkspace(active).ecsView, 'entities')
})

test('a saved schedule page reopens in ECS with the same running instance', () => {
  rememberPosition('workspace', project.root, { ...position, page: 'schedule', taskId: first.id })
  const restored = resumeWorkspace({ ...active, tasks: [second, first] })
  assert.equal(restored.page, 'ecs')
  assert.equal(restored.ecsView, 'schedule')
  assert.equal(restored.summary, first)
})

test('the selected task and the target being browsed can differ across reloads', () => {
  rememberPosition('workspace', project.root, { ...position, taskId: first.id })
  const restored = resumeWorkspace({ ...active, tasks: [second, first] })
  assert.equal(restored.summary, first)
  assert.equal(restored.target, 'level')
  const stopped = { ...first, state: 'stopped' }
  assert.equal(resumeWorkspace({ ...active, tasks: [stopped] }).summary, stopped)
})

test('a missing position keeps an idle project open and never guesses between live jobs', () => {
  sessionStorage.setItem('workspace', 'broken')
  assert.equal(resumeWorkspace(active).page, 'run')
  assert.equal(resumeWorkspace(active).home, false)
  assert.equal(resumeWorkspace({ ...active, agentBusy: true }).page, 'agent')
  assert.equal(resumeWorkspace({ ...active, tasks: [first] }).summary, first)
  const multiple = resumeWorkspace({ ...active, tasks: [first, second] })
  assert.equal(multiple.page, 'tasks')
  assert.equal(multiple.summary, undefined)
})
