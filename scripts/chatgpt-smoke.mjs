// Simulate only Codex app-server. Run the actual permission-scoped MCP child and Cargo.
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { attachments } from './agent-attachments.mjs'
const exe = resolve(process.argv[2] ?? 'target/debug/bevy-harness.exe')
const agentDir = resolve(process.argv[3] ?? 'agent')
const { ChatGPT } = await import(pathToFileURL(join(agentDir, 'chatgpt.mjs')).href)
const { agentInstructions } = await import(pathToFileURL(join(agentDir, 'instructions.mjs')).href)
const temp = await mkdtemp(join(tmpdir(), 'bevy-chatgpt-'))
const project = join(temp, 'game')
const home = join(temp, 'private')
const threadId = 'isolated-thread'
const target = 'probe/bin/probe'
const computer = process.argv.includes('--computer')
const art = computer || process.argv.includes('--art')
const args = ['--mcp', '--project', project, '--atom-root', join(temp, 'private-atom-root')]
const input = { exe, project, home, target, prompt: '创建测试示例，整理游戏总览和核心玩法文档。' }
async function run(sessionId, isolated = true, signedIn = true) {
  const edit = !sessionId
  const imports = []
  const agent = new ChatGPT((event) => ({
    notify: () => {},
    close: () => {},
    async request(method, params) {
      assert.doesNotMatch(JSON.stringify(params), /private-atom-root|--atom-root/)
      if (method === 'initialize') return {}
      if (method === 'account/read') return { account: signedIn ? { type: 'chatgpt' } : null }
      if (method === 'thread/start') {
        assert.equal(params.isolatedDynamicTools, true)
        assert.equal(params.ephemeral, true)
        assert.equal(params.modelProvider, 'openai')
        assert.deepEqual(params.environments, [])
        assert.match(params.baseInstructions, /Foam-compatible Markdown/)
        assert.ok(params.baseInstructions.includes('docs/index.md'))
        assert.ok(params.baseInstructions.includes('[[战斗#闪避]]'))
        assert.equal(params.baseInstructions.includes('File editing is disabled'), !edit)
        assert.equal(params.baseInstructions.includes('copyable draft'), !edit)
        const names = params.dynamicTools.map((t) => t.name)
        assert.ok(names.every((name) => name.startsWith('bevy_')))
        assert.equal(names.includes('bevy_edit'), edit)
        assert.equal(names.includes('bevy_blender'), edit && art)
        assert.equal(names.includes('bevy_computer'), edit && computer)
        assert.ok(names.includes('bevy_scene'))
        assert.ok(names.includes('bevy_atom'))
        assert.ok(params.baseInstructions.includes('bevy_atom'))
        assert.ok(params.baseInstructions.includes('bevy_scene'))
        assert.ok(params.baseInstructions.includes('Scene control is disabled'))
        const brp = params.dynamicTools.find((t) => t.name === 'bevy_brp')
        for (const method of ['world.mutate_components', 'world.spawn_entity', 'world.despawn_entity'])
          assert.ok(!brp.inputSchema.properties.method.enum.includes(method))
        return {
          isolatedDynamicTools: isolated,
          thread: { id: threadId },
          modelProvider: 'openai',
          model: 'fixture',
        }
      }
      assert.equal(method, 'turn/start')
      assert.ok(isolated && signedIn)
      assert.equal(params.threadId, threadId)
      assert.ok(!params.input[0].text.includes('Foam'))
      if (sessionId) {
        assert.match(params.input[0].text, /verified target/)
        assert.equal(params.input.length, 1)
        assert.ok(!params.input[0].text.includes('PLAYER_COUNT'))
      } else {
        assert.equal(params.input[0].text, input.prompt)
        assert.ok(params.input[1].text.includes(attachments[0].data))
        assert.ok(params.input[2].text.includes('icon.png'))
        assert.deepEqual(params.input[3], {
          type: 'image',
          url: 'data:image/png;base64,' + attachments[1].data,
        })
      }
      const call = async (tool, fields = {}) => {
        const result = await event({
          method: 'item/tool/call',
          params: { threadId, tool, arguments: fields },
        })
        assert.ok(result.success, result.contentItems[0].text.slice(0, 300))
        const data = JSON.parse(result.contentItems[0].text)
        if (data.frame) {
          assert.equal(result.contentItems[1].type, 'inputImage')
          assert.ok(result.contentItems[1].imageUrl.startsWith('data:image/png;base64,iVBOR'))
        }
        return data
      }
      await assert.rejects(call('shell'))
      const preview = await call('bevy_atom', { target, plugin: 'terrain' })
      assert.deepEqual(Object.keys(preview.plugins), ['terrain'])
      assert.ok(!('source' in preview.plugins.terrain))
      assert.doesNotMatch(JSON.stringify(preview), /private-atom-root/)
      await assert.rejects(call('bevy_atom', { target, install: true }))
      if (edit && art) {
        const result = await call('bevy_blender', {
          name: 'token',
          format: computer ? 'draft' : 'glb',
          objects: [{ shape: 'cylinder', size: [1, 1, 0.2], bevel: 0.04, color: '#f6cb52' }],
        })
        const imported = computer
          ? await call('bevy_computer', { action: 'export', frame: result.frame, format: 'glb' })
          : result
        assert.equal(imported.assetPath, 'generated/token.glb')
        assert.equal((await readFile(join(project, imported.path))).length, imported.bytes)
      } else {
        await assert.rejects(call('bevy_blender'))
        await assert.rejects(call('bevy_computer'))
      }
      if (edit) {
        await call('bevy_edit', { path: 'examples/probe.rs', before: '', after: 'fn main() {}\n' })
        for (const [path, after] of [
          ['docs/核心玩法.md', '# 核心玩法\n## 移动\n方向键移动。'],
          ['docs/index.md', '# 游戏设计\n[[核心玩法#移动|移动规则]]'],
        ]) {
          const draft = await call('bevy_edit', { path, before: '旧版', after })
          assert.equal(draft.pendingReview, true)
          assert.equal(draft.saved, false)
          assert.equal((await call('bevy_read', { path })).text, after)
          assert.equal(await readFile(join(project, path), 'utf8'), '旧版')
          const revert = await call('bevy_edit', { path, before: after, after: '旧版' })
          assert.equal(revert.pendingReview, false)
        }
      } else {
        assert.equal((await call('bevy_read', { path: 'docs/index.md' })).text, '旧版')
        await assert.rejects(
          call('bevy_edit', { path: 'docs/index.md', before: '核心玩法', after: '关卡' }),
        )
        await assert.rejects(call('bevy_edit', { path: 'oops.rs', before: '', after: '// no' }))
      }
      const data = await call('bevy_project', { refresh: true })
      const example = data.targets.find((t) => t.kind === 'example')
      assert.equal(example.key, 'probe/example/probe')
      if (edit) {
        await call('bevy_start', { target: example.key, mode: 'check' })
        let report
        do {
          report = await call('bevy_status', { waitMs: 5000 })
        } while (report.summary.state === 'running')
        assert.equal(report.summary.state, 'success')
      }
      await event({
        method: 'item/completed',
        params: { threadId, item: { type: 'agentMessage', text: edit ? 'verified target' : 'resumed' } },
      })
      await event({ method: 'turn/completed', params: { threadId, turn: { status: 'completed' } } })
    },
  }))
  try {
    const turn = await agent.run(
      {
        ...input,
        prompt: edit ? input.prompt : '检查刚才的文档。',
        sessionId,
        attachments: sessionId ? [] : attachments,
      },
      [
        ...args,
        edit ? '--agent-edit' : '--agent-read',
        ...(edit && art ? ['--agent-art', target] : []),
        ...(edit && computer ? ['--agent-computer'] : []),
      ],
      agentInstructions({ target, edit, art: edit && art, computer: edit && computer }),
      (kind, text) => {
        if (kind === 'result') imports.push(text)
      },
      {},
    )
    assert.deepEqual(imports, art && edit ? ['已导入 · assets/generated/token.glb'] : [])
    return turn
  } finally {
    await agent.close()
  }
}
try {
  await mkdir(join(project, 'src'), { recursive: true })
  await writeFile(
    join(project, 'Cargo.toml'),
    '[package]\nname="probe"\nversion="0.1.0"\nedition="2024"\n',
  )
  await writeFile(join(project, 'src/main.rs'), 'fn main() {}\n')
  await mkdir(join(project, 'docs'))
  await writeFile(join(project, 'docs/核心玩法.md'), '旧版')
  await writeFile(join(project, 'docs/index.md'), '旧版')
  await assert.rejects(run(null, true, false), /登录/)
  await assert.rejects(run(null, false), /隔离/)
  const result = await run()
  assert.match(result.sessionId, /^chatgpt-[a-f0-9]{32}$/)
  const log = await readFile(join(home, 'sessions/chatgpt', result.sessionId, 'chatgpt.jsonl'), 'utf8')
  assert.equal(JSON.parse(log.split('\n')[1]).text, input.prompt)
  assert.deepEqual(
    JSON.parse(log.split('\n')[1]).attachments,
    attachments.map((a) => a.info),
  )
  assert.ok(!log.includes('PLAYER_COUNT') && !log.includes(attachments[1].data))
  const next = await run(result.sessionId)
  assert.equal(next.sessionId, result.sessionId)
  assert.equal(next.text, 'resumed')
  assert.equal(await readFile(join(project, 'examples/probe.rs'), 'utf8'), 'fn main() {}\n')
  console.log(
    'PASS: ChatGPT auth, isolation, MCP permissions, example discovery, Cargo check and resume',
  )
} finally {
  await rm(temp, { recursive: true, force: true, maxRetries: 4 })
}
