import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import {
  applyPreset,
  atomConfirmation,
  atomPanel,
  collectPlugins,
  parsePlugin,
  pluginPreferences,
  pluginStorageKey,
  presetProblem,
  renderTemplate,
} from '../src/plugins.ts'

const base = { apiVersion: 1, id: 'team.smoke', name: '冒烟测试', version: '1.0.0' }
const check = { name: '快速检查', mode: 'check' }
const frame = { name: '截图', mode: 'frame', frames: 120, capture: true }
const manifest = { ...base, presets: [check] }
const parse = (fields) => parsePlugin(JSON.stringify({ ...base, ...fields }))

test('内置清单与示例均可通过公开接口加载，ID 不冲突', async () => {
  const manifests = [
    'src/plugins/overview.json',
    'src/plugins/frames.json',
    'src/plugins/atom-ability.json',
    'src/plugins/atom-data.json',
    'src/plugins/atom-terrain.json',
    'examples/plugins/quick-check.json',
  ].map((name) => parsePlugin(readFileSync(new URL('../' + name, import.meta.url), 'utf8')))
  const result = await collectPlugins(manifests, [], { files: [], errors: [] })
  assert.deepEqual(result.errors, [])
  assert.equal(result.plugins.length, 6)
  assert.deepEqual(result.plugins.map(atomPanel), [
    undefined,
    undefined,
    'ability',
    'data',
    'terrain',
    undefined,
  ])
  for (const source of ['local', 'project']) {
    for (const plugin of result.plugins.slice(2, 5)) {
      assert.equal(atomPanel({ ...plugin, source }), undefined)
    }
  }
  assert.equal(atomPanel({ source: 'builtin', manifest: { id: 'atom.other' } }), undefined)
})

test('接入确认绑定当前预览和入口方式，锁定或计划过期时不能提交', () => {
  const plan = { state: 'available', automatic: false, token: 'preview' }
  assert.deepEqual(atomConfirmation(plan, plan, false), { automatic: false, token: 'preview' })
  const template = { ...plan, automatic: true }
  assert.deepEqual(atomConfirmation(template, template, false), { automatic: true, token: 'preview' })
  assert.equal(atomConfirmation(plan, plan, true), undefined)
  for (const other of [
    undefined,
    template,
    { ...plan, token: 'updated' },
    { ...plan, state: 'installed' },
    { ...plan, state: 'unavailable' },
  ]) {
    assert.equal(atomConfirmation(other, plan, false), undefined)
    assert.equal(atomConfirmation(plan, other, false), undefined)
  }
  const empty = { ...plan, token: '' }
  assert.equal(atomConfirmation(empty, empty, false), undefined)
})

test('模板只替换一层白名单变量，不解析运行时传入的模板', () => {
  const text = '目标 {{ target.name }} / {{project.name}}'
  parse({ panel: [{ type: 'text', text }] })
  const values = { 'target.name': '{{project.name}}', 'project.name': '<示例>' }
  assert.equal(renderTemplate(text, values), '目标 {{project.name}} / <示例>')
  assert.throws(() => parse({ panel: [{ type: 'text', text: '{{' + ' '.repeat(30000) + 'x' }] }))
  assert.throws(() => parse({ panel: [{ type: 'text', text: '{{target.name + 1}}' }] }))
})

test('面板和预设可以单独提供，也可以同时注册', () => {
  const panel = [
    { type: 'text', text: '当前目标 {{target.name}}' },
    { type: 'metrics', items: [{ label: '目标', value: '{{target.name}}' }] },
    { type: 'history', scope: 'target', limit: 5 },
    { type: 'targets', kind: 'example', filter: '3d', limit: 5 },
  ]
  assert.deepEqual(parse({ panel }).panel, panel)
  assert.equal(parse(manifest).presets[0].mode, 'check')
  assert.equal(parse({ panel, presets: [check, frame] }).presets[1].frames, 120)
})

test('清单大小按 UTF-8 字节计算，包含空白', () => {
  const text = JSON.stringify(manifest)
  const full = text + ' '.repeat(32 * 1024 - Buffer.byteLength(text))
  assert.equal(parsePlugin(full).id, base.id)
  assert.throws(() => parsePlugin(full + ' '))
})

test('拒绝未知字段、模板、无贡献清单和无效面板', () => {
  for (const text of ['{', 'null', '[]']) assert.throws(() => parsePlugin(text))
  for (const fields of [
    {},
    { panel: [], presets: [] },
    { ...manifest, apiVersion: 2 },
    { ...manifest, id: '../other' },
    { ...manifest, script: 'test.js' },
    { ...manifest, presets: [check, check] },
    { ...manifest, presets: [{ ...check, capture: true }] },
    { ...manifest, presets: [{ ...check, perfetto: true }] },
    { ...manifest, presets: [{ ...check, headless: true }] },
    { ...manifest, presets: [{ ...check, target: 'other/bin/test' }] },
    { ...manifest, presets: [{ ...check, autoBrp: false }] },
    { panel: [{ type: 'iframe' }] },
    { panel: [{ type: 'text', text: '{{agent.key}}' }] },
    { panel: [{ type: 'metrics', items: [{ label: '目标', value: '{{agent.key}}' }] }] },
    { panel: [{ type: 'history', scope: 'all' }] },
    { panel: [{ type: 'targets', limit: 0 }] },
  ])
    assert.throws(() => parse(fields), JSON.stringify(fields))
})

test('同版本清单变更、文件改名和来源改变都不会继承启用状态', async () => {
  const fingerprint = async (item, name = 'a.json') => {
    const { plugins } = await collectPlugins([], [], {
      files: [{ name, text: JSON.stringify(item) }],
      errors: [],
    })
    return plugins[0].fingerprint
  }
  const original = await fingerprint(manifest)
  assert.equal(await fingerprint(manifest), original)
  assert.notEqual(await fingerprint({ ...manifest, presets: [{ ...check, release: true }] }), original)
  assert.notEqual(await fingerprint(manifest, 'b.json'), original)
  const { plugins, errors } = await collectPlugins([], [null, manifest], { files: [], errors: [] })
  assert.equal(errors.length, 1)
  assert.notEqual(plugins[0].fingerprint, original)
})

test('本机安装、启停、替换与卸载仅保存对应项目的清单和启用指纹', async () => {
  assert.notEqual(pluginStorageKey('/game'), pluginStorageKey('/copy'))
  const file = { name: 'file.json', text: JSON.stringify({ ...manifest, id: 'shared.plugin' }) }
  const catalog = { files: [file], errors: [] }
  const local = pluginPreferences([], [], { id: manifest.id, manifest })
  assert.deepEqual(local, { installed: [manifest], enabled: [] })
  const { plugins } = await collectPlugins([], local.installed, catalog)
  const [installed, project] = plugins
  const enabled = pluginPreferences(plugins, [project], { toggle: installed })
  assert.deepEqual(enabled.installed, [manifest])
  assert.deepEqual(enabled.enabled, [project.fingerprint, installed.fingerprint])
  const disabled = pluginPreferences(plugins, plugins, { toggle: installed })
  assert.deepEqual(disabled.enabled, [project.fingerprint])
  const next = { ...manifest, version: '1.1.0' }
  assert.deepEqual(pluginPreferences(plugins, plugins, { id: manifest.id, manifest: next }), {
    installed: [next],
    enabled: [project.fingerprint],
  })
  assert.deepEqual(pluginPreferences(plugins, plugins, { id: manifest.id }), {
    installed: [],
    enabled: [project.fingerprint],
  })
})

test('预设遵守 Cargo 任务参数范围，不能注入命令或覆盖用户参数', () => {
  parse({ presets: [{ ...frame, frames: 1_000_000, timeout: 86400, features: ['game/debug'] }] })
  for (const invalid of [
    { mode: 'build' },
    { args: ['--help'] },
    { features: ['--release'] },
    { features: ['two words'] },
    { timeout: 86401 },
    { timeout: 0 },
    { frames: 1.5 },
    { frames: 0 },
    { frames: 1_000_001 },
    { capture: 'true' },
  ])
    assert.throws(() => parse({ presets: [{ ...frame, ...invalid }] }), JSON.stringify(invalid))
})

test('同名 ID 保留先注册项，错误按文件隔离，不影响后续项目插件', async () => {
  const local = { ...manifest, id: 'team.local' }
  const project = { ...manifest, id: 'team.project' }
  const { plugins, errors } = await collectPlugins([manifest], [local], {
    files: [
      { name: 'bad.json', text: '{' },
      { name: 'duplicate.json', text: JSON.stringify({ ...manifest, name: '覆盖' }) },
      { name: 'ok.json', text: JSON.stringify(project) },
    ],
    errors: ['读取失败'],
  })
  assert.deepEqual(
    plugins.map((p) => [p.source, p.manifest.id]),
    [
      ['builtin', base.id],
      ['local', local.id],
      ['project', project.id],
    ],
  )
  assert.equal(plugins[0].manifest.name, base.name)
  assert.equal(errors.length, 3)
  for (const label of ['读取失败', 'bad.json', 'duplicate.json'])
    assert.ok(errors.some((error) => error.includes(label)))
})

test('按目标类型和实际支持的 Bevy 特性判断预设是否可用', () => {
  const target = { kind: 'bin', ci: 'ci', harness: 'harness', visual: 'visual', trace: 'trace' }
  assert.equal(presetProblem(check, { kind: 'lib' }), '')
  assert.equal(presetProblem(frame, target), '')
  for (const kind of ['lib', 'test']) assert.ok(presetProblem({ mode: 'run' }, { ...target, kind }))
  for (const key of ['ci', 'harness', 'visual'])
    assert.ok(presetProblem(frame, { ...target, [key]: null }))
  assert.ok(presetProblem({ mode: 'run', perfetto: true }, { ...target, trace: null }))
})

test('应用预设保留当前目标、参数和日志，清除旧基准和采集选项', () => {
  const spec = {
    target: 'demo/bin/demo',
    mode: 'frame',
    args: ['--title', 'a b'],
    log: 'debug',
    features: [],
    release: false,
    timeout: null,
    frames: 60,
    symbols: false,
    headless: true,
    capture: true,
    perfetto: true,
    baselineId: 'old',
  }
  const next = applyPreset(spec, check)
  assert.equal(next.mode, 'check')
  for (const key of ['target', 'args', 'log']) assert.deepEqual(next[key], spec[key])
  for (const key of ['baselineId', 'headless', 'capture', 'perfetto']) assert.ok(!next[key])
  assert.equal(spec.baselineId, 'old')
  for (const preset of [frame, { mode: 'run', headless: true }]) {
    const run = applyPreset({ ...next, autoBrp: false }, preset)
    assert.equal(run.autoBrp, true)
    assert.equal(run[preset.capture ? 'capture' : 'headless'], true)
  }
})
