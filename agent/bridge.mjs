import { createInterface } from 'node:readline'
import { mkdir, readFile, writeFile, unlink } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { promptBlocks } from './attachments.mjs'
import { artTools, reportImport } from './art.mjs'
import { agentInstructions } from './instructions.mjs'

// Resolve only files shipped alongside this bridge. Do not search PATH, npm
// globals, the game's node_modules, or the user's DSH home.
const modules = join(import.meta.dirname, 'node_modules', '@deepseek-ai')
const version = '0.4.0-rc.1'
async function localPackage(name) {
  const directory = join(modules, name)
  const manifest = JSON.parse(await readFile(join(directory, 'package.json'), 'utf8'))
  if (manifest.name !== '@deepseek-ai/' + name || manifest.version !== version)
    throw Error('Invalid packaged version of ' + name + ' (expected ' + version + ')')
  return directory
}
const lines = createInterface({ input: process.stdin, crlfDelay: Infinity })
let runtime,
  stopping = false,
  secret = ''
const safe = (text) => (secret ? String(text).replaceAll(secret, '[redacted]') : String(text))
function emit(kind, text, extra = {}) {
  process.stdout.write(JSON.stringify({ kind, text: safe(text).slice(0, 100000), ...extra }) + '\n')
}
const actions = {
  bevy_project: '检索工作区',
  bevy_atom: '预览 ATOM 插件接入',
  bevy_files: '浏览目录',
  bevy_read: '读取文件',
  bevy_source: '读取入口',
  bevy_edit: '编辑文件',
  bevy_lore: '查看本机版本',
  bevy_checkpoint: '创建工作区检查点',
  bevy_blender: 'Blender 创作',
  bevy_texture: 'FFmpeg 贴图',
  bevy_computer: '操作 Blender 视口',
  bevy_start: '启动任务',
  bevy_status: '检查运行状态',
  bevy_history: '查询运行历史',
  bevy_brp: '调用 BRP',
  bevy_scene: '查询游戏场景',
  bevy_screenshot: '查看游戏画面',
  bevy_regression: '视觉回归测试',
  bevy_stop: '停止任务',
}
const artCalls = new Set()
function observe({ method, params }) {
  if (method !== 'session.event') return
  const { type, data } = params.event
  if (type === 'tool/call') {
    const name = data.name.replace(/^mcp__bevy__/, '')
    if (artTools.has(name)) artCalls.add(data.callId)
    let args = {}
    try {
      args = JSON.parse(data.arguments) ?? {}
    } catch {}
    const details = [
      args.mode,
      args.target,
      args.plugin,
      args.path,
      args.method,
      args.view,
      args.schedule,
      args.entity,
      args.search,
      args.name,
      args.action,
      args.format,
    ]
      .filter((v) => typeof v === 'string')
      .join(' · ')
    const label = name === 'bevy_edit' && /\.md$/i.test(args.path) ? '拟定文档修改' : actions[name]
    emit('tool', [label ?? name, details].filter(Boolean).join(' · '))
  } else if (type === 'tool/result') {
    if (artCalls.delete(data.message.toolCallId) && !data.message.isError)
      reportImport(emit, data.message.content)
    if (data.message.isError) emit('warning', data.error?.reason ?? '工具执行失败')
  } else if (type === 'turn/start') {
    emit('progress', '正在分析项目')
  }
}
function environment(home) {
  const env = {}
  for (const [k, v] of Object.entries(process.env)) {
    if (!/^(?:DSH_|DEEPSEEK_|BEVY_HARNESS_|OPENAI_|CODEX_|NODE_OPTIONS$|NODE_PATH$)/i.test(k)) env[k] = v
  }
  return {
    ...env,
    DSH_HOME: home,
    DSH_TELEMETRY_DISABLED: '1',
    DSH_PRIMARY_RUNTIME: '',
    DEEPSEEK_API_KEY: secret,
  }
}

async function run(input) {
  if (!input.prompt.trim() && input.attachments?.length) input.prompt = '请分析附件。'
  const { project, home, exe, port, model, prompt, sessionId, control, edit, target, toolchain } = input
  const art = edit === true && input.art === true
  const computer = art && input.computer === true
  const args = [
    '--mcp',
    '--project',
    project,
    '--toolchain',
    toolchain,
    '--port',
    String(port),
    ...(input.isolated ? ['--isolated'] : []),
    edit ? '--agent-edit' : '--agent-read',
    ...(input.atomRoot && !input.documentsOnly ? ['--atom-root', input.atomRoot] : []),
    ...(input.documentsOnly ? ['--documents-only'] : []),
    ...(control ? ['--control'] : []),
    ...(art ? ['--agent-art', target] : []),
    ...(computer ? ['--agent-computer'] : []),
  ]
  const instructions = agentInstructions({
    target,
    edit,
    control,
    art,
    computer,
    isolated: input.isolated,
    documentsOnly: input.documentsOnly,
  })
  if (model === 'chatgpt') {
    const { ChatGPT } = await import('./chatgpt.mjs')
    if (stopping) return
    runtime = new ChatGPT()
    try {
      const result = await runtime.run(input, args, instructions, emit, actions)
      if (!stopping) emit('final', result.text, { sessionId: result.sessionId })
    } finally {
      await runtime.close()
    }
    return
  }
  secret = input.apiKey || process.env.BEVY_HARNESS_API_KEY || ''
  if (!secret) throw Error('请在「设置 → DeepSeek API」配置密钥，或设置 BEVY_HARNESS_API_KEY。')
  const client = await localPackage('dsh-sdk-client')
  const dsh = await localPackage('dsh')
  await localPackage('dsh-mcp-client')
  await localPackage('dsh-sdk-protocol')
  const { DeepSeekHarness } = await import(pathToFileURL(join(client, 'lib/index.js')).href)
  const env = environment(home)
  // Only the offline integration test supplies this loopback endpoint.
  const testURL = process.env.BEVY_HARNESS_TEST_URL
  if (testURL) {
    if (!/^http:\/\/127\.0\.0\.1:\d+$/u.test(testURL) || secret !== 'test-key')
      throw Error('Invalid test endpoint')
    env.DEEPSEEK_BASE_URL = testURL
  }
  const patch = [
    ...['persistent-bash', 'persistent-pwsh', 'terminal-bash', 'terminal-pwsh', 'tool-fs'].map((id) => ({
      id,
      disabled: true,
    })),
    { id: 'system-prompt', config: { personaPrefix: instructions } },
    { id: 'llm-deepseek', config: { baseURL: testURL || 'https://api.deepseek.com/anthropic' } },
    {
      insert: [
        {
          id: 'bevy-harness-tools',
          name: '@deepseek-ai/dsh-mcp-client',
          config: {
            serverName: 'bevy',
            transport: 'stdio',
            command: exe,
            cwd: project,
            args,
            failOnStartupError: true,
            env: { DEEPSEEK_API_KEY: '', BEVY_HARNESS_API_KEY: '' },
          },
        },
      ],
    },
  ]
  await mkdir(home, { recursive: true })
  const launch = join(home, randomUUID() + '.patch.yml')
  await writeFile(launch, JSON.stringify(patch), { flag: 'wx', mode: 0o600 })
  try {
    if (stopping) return
    runtime = new DeepSeekHarness({
      dshBin: join(dsh, 'lib/bin.js'),
      profile: 'sdk-minimal',
      patches: [launch],
      cwd: resolve(project),
      processCwd: resolve(project),
      dshHome: home,
      env,
      provider: 'deepseek-official',
      model,
      initializeTimeoutMs: 45000,
    })
    emit('progress', '启动独立 DSH ' + version)
    await runtime.start()
    if (stopping) return
    const session = sessionId ? await runtime.resumeSession(sessionId) : runtime.session()
    emit('progress', sessionId ? '已恢复对话' : '已连接 Bevy 工具', { sessionId: session.id })
    const result = await session.run(promptBlocks(prompt, input.attachments), {
      onNotification: observe,
    })
    if (stopping) return
    const end = result.events.findLast((e) => e.type === 'turn/end')?.data.reason
    if (
      !result.finalResponse ||
      end?.kind === 'error' ||
      /^(?:error|failed|aborted|failure)$/u.test(result.finishReason)
    ) {
      throw Error(
        end?.error?.message ||
          result.finalResponse ||
          '运行未产生回复 · ' + (result.finishReason ?? 'unknown'),
      )
    }
    emit('final', result.finalResponse, { sessionId: result.sessionId, reason: result.finishReason })
  } finally {
    try {
      await runtime?.close()
    } finally {
      await unlink(launch).catch(() => {})
    }
  }
}
lines.once('line', (line) => {
  lines.on('line', (command) => {
    if (command === 'stop') {
      stopping = true
      runtime?.close().catch(() => {})
    }
  })
  Promise.resolve()
    .then(() => run(JSON.parse(line)))
    .catch((error) => {
      if (!stopping) emit('error', error.message ?? String(error))
      process.exitCode = 1
    })
    .finally(() => {
      lines.close()
      process.stdin.destroy()
    })
})
