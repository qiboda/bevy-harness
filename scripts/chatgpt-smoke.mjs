// Simulate only Codex app-server. Run the actual permission-scoped MCP child and Cargo.
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
const exe = resolve(process.argv[2] ?? 'target/debug/bevy-harness.exe')
const { ChatGPT } = await import(pathToFileURL(resolve(process.argv[3] ?? 'agent', 'chatgpt.mjs')).href)
const temp = await mkdtemp(join(tmpdir(), 'bevy-chatgpt-'))
const project = join(temp, 'game')
const home = join(temp, 'private')
const threadId = 'isolated-thread'
const target = 'probe/bin/probe'
const args = ['--mcp', '--project', project]
const input = { exe, project, home, target, prompt: 'Create a test target' }
async function run(sessionId, isolated = true, signedIn = true) {
  const edit = !sessionId
  const agent = new ChatGPT((event) => ({
    notify: () => {},
    close: () => {},
    async request(method, params) {
      if (method === 'initialize') return {}
      if (method === 'account/read') return { account: signedIn ? { type: 'chatgpt' } : null }
      if (method === 'thread/start') {
        assert.equal(params.isolatedDynamicTools, true)
        assert.equal(params.ephemeral, true)
        assert.equal(params.modelProvider, 'openai')
        assert.deepEqual(params.environments, [])
        const names = params.dynamicTools.map((t) => t.name)
        assert.ok(names.every((name) => name.startsWith('bevy_')))
        assert.equal(names.includes('bevy_edit'), edit)
        const brp = params.dynamicTools.find((t) => t.name === 'bevy_brp')
        assert.ok(!brp.inputSchema.properties.method.enum.includes('world.mutate_components'))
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
      if (sessionId) assert.match(params.input[0].text, /verified target/)
      const call = async (tool, fields = {}) => {
        const result = await event({
          method: 'item/tool/call',
          params: { threadId, tool, arguments: fields },
        })
        assert.ok(result.success, JSON.stringify(result.contentItems))
        return JSON.parse(result.contentItems[0].text)
      }
      await assert.rejects(call('shell'))
      if (edit) {
        await call('bevy_edit', { path: 'examples/probe.rs', before: '', after: 'fn main() {}\n' })
      } else {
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
    return await agent.run(
      { ...input, sessionId },
      [...args, edit ? '--agent-edit' : '--agent-read'],
      'Bevy test',
      () => {},
      {},
    )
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
  await assert.rejects(run(null, true, false), /登录/)
  await assert.rejects(run(null, false), /隔离/)
  const result = await run()
  assert.match(result.sessionId, /^chatgpt-[a-f0-9]{32}$/)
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
