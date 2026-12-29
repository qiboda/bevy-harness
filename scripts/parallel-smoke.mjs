// Real offline Lore instances, stdio, Cargo and CLI. Two simulated Codex App Servers.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, isAbsolute, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { crc32, deflateSync } from 'node:zlib'

const exe = resolve(process.argv[2] ?? 'target/debug/bevy-harness.exe')
const { ChatGPT } = await import(pathToFileURL(resolve(process.argv[3] ?? 'agent', 'chatgpt.mjs')).href)
const loreExe = [
  process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'BevyHarness/tools/lore-0.16.0/lore.exe'),
  ...(process.env.PATH ?? '')
    .split(delimiter)
    .filter(isAbsolute)
    .map((dir) => join(dir, process.platform === 'win32' ? 'lore.exe' : 'lore')),
].find((file) => file && existsSync(file))
assert.ok(loreExe, '请先运行 npm run lore:install 安装 Lore CLI 0.16.0')
const loreEnv = Object.fromEntries(
  Object.entries(process.env).filter(
    ([key]) => !/^(LORE|BEVY_HARNESS|OPENAI|DEEPSEEK|DSH|CODEX)_/i.test(key),
  ),
)
const parent = await mkdtemp(join(tmpdir(), 'harness-parallel-'))
const main = join(parent, 'game')
const keys = ['alpha', 'beta']
const target = 'example_game/bin/example_game'
const fixture = `fn main() {
 let choice="original";
 println!("variant={}",choice);
 if let Ok(out)=std::env::var("BEVY_HARNESS_CAPTURE_PATH") {
    std::fs::copy(format!("{}.png",choice),out).unwrap();
    eprintln!("BEVY_HARNESS_CAPTURED=80");
 }
}`
function png(red) {
  const field = (n) => {
    const buf = Buffer.alloc(4)
    buf.writeUInt32BE(n)
    return buf
  }
  const chunk = (name, bytes) => {
    const data = Buffer.concat([Buffer.from(name), bytes])
    return Buffer.concat([field(bytes.length), data, field(crc32(data))])
  }
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', Buffer.concat([field(2), field(1), Buffer.from([8, 2, 0, 0, 0])])),
    chunk('IDAT', deflateSync(Buffer.from([0, 0, 0, 0, red, 32, 32]))),
    chunk('IEND', Buffer.alloc(0)),
  ])
}
function cli(args, status = 0) {
  const r = spawnSync(exe, args, { encoding: 'utf8', windowsHide: true, timeout: 90000 })
  assert.equal(r.status, status, r.stderr + ' ' + r.stdout)
  if (status === 2) {
    assert.ok(r.stderr.trim())
    assert.equal(r.stdout.trim(), '')
    return r.stderr.trim()
  }
  return JSON.parse(r.stdout)
}
function lore(cwd, ...args) {
  const result = spawnSync(loreExe, ['--offline', '--json', '--non-interactive', ...args], {
    cwd,
    env: loreEnv,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 90000,
  })
  if (result.error) throw result.error
  const events = result.stdout
    .trim()
    .split(/\r?\n/)
    .map((line) => JSON.parse(line))
  const complete = events.find((e) => e.tagName === 'complete')?.data
  assert.equal(result.status, 0, 'Lore ' + args[0] + ' failed (' + complete?.error?.errorCode + ')')
  assert.equal(complete?.status, 0)
  return events
}
function loreState(root, changes = []) {
  const events = lore(root, 'status', '--scan')
  const { repository, branchName, revision } = events.find(
    (e) => e.tagName === 'repositoryStatusRevision',
  ).data
  assert.ok(repository && branchName && revision && !/^0+$/.test(revision))
  const files = events
    .filter((e) => e.tagName === 'repositoryStatusFile' && e.data.type !== 'directory')
    .map((e) => e.data.path)
  assert.deepEqual(files, changes)
  return { repository, branchName, revision }
}
async function session(project, threadId, run) {
  const home = join(parent, 'home-' + threadId)
  const agent = new ChatGPT((event) => ({
    notify() {},
    close() {},
    async request(method, params) {
      if (method === 'initialize') return {}
      if (method === 'account/read') return { account: { type: 'chatgpt' } }
      if (method === 'thread/start') {
        assert.equal(params.isolatedDynamicTools, true)
        assert.ok(params.dynamicTools.some((t) => t.name === 'bevy_regression'))
        return {
          isolatedDynamicTools: true,
          thread: { id: threadId },
          modelProvider: 'openai',
          model: 'fixture',
        }
      }
      assert.equal(method, 'turn/start')
      const call = async (tool, fields = {}) => {
        const r = await event({
          method: 'item/tool/call',
          params: { threadId, tool, arguments: fields },
        })
        if (!r.success) throw Error(r.contentItems[0].text)
        if (tool === 'bevy_screenshot') assert.equal(r.contentItems[1].type, 'inputImage')
        return JSON.parse(r.contentItems[0].text)
      }
      const wait = async (runId) => {
        for (;;) {
          const r = await call('bevy_status', { runId, waitMs: 2000 })
          assert.equal(r.summary.id, runId)
          if (r.summary.state !== 'running') return r
        }
      }
      await run(call, wait)
      await event({
        method: 'item/completed',
        params: { threadId, item: { type: 'agentMessage', text: 'ok' } },
      })
      await event({ method: 'turn/completed', params: { threadId, turn: { status: 'completed' } } })
    },
  }))
  try {
    await agent.run(
      { exe, project, home, target, prompt: 'test' },
      ['--mcp', '--project', project, '--isolated', '--agent-edit'],
      'test',
      () => {},
      {},
    )
  } finally {
    await agent.close()
  }
}
try {
  await mkdir(join(main, 'src'), { recursive: true })
  await writeFile(
    join(main, 'Cargo.toml'),
    '[package]\nname="example_game"\nversion="0.1.0"\nedition="2024"\n[features]\nbevy_harness=[]\nbevy_harness_visual=[]\nbevy_ci_testing=[]\n',
  )
  await writeFile(join(main, 'src', 'main.rs'), fixture)
  for (const [name, color] of [
    ['original', 20],
    ['alpha', 24],
    ['beta', 80],
  ])
    await writeFile(join(main, name + '.png'), png(color))
  let baselineId
  cli(['--regress', '--project', main], 2)
  cli(['--regress', '--project', main, '--jobs', '0'], 2)
  await session(main, 'master', async (call, wait) => {
    const job = await call('bevy_start', {
      target,
      mode: 'frame',
      headless: true,
      capture: true,
      frames: 80,
      timeout: 60,
    })
    assert.equal((await wait(job.id)).summary.state, 'success')
    baselineId = cli([
      '--regress',
      '--project',
      main,
      '--approve',
      job.id,
      '--name',
      'reference',
    ]).baselineId
  })
  assert.match(cli(['--agent-copy', main, 'alpha'], 2), /Lore/)
  assert.ok(!existsSync(join(main, '.lore')) && !existsSync(join(parent, 'game-agent-alpha')))
  // Cargo has already run. Only the fixtures and ignore rules belong in the checkpoint.
  await writeFile(join(main, '.loreignore'), 'target/\nCargo.lock\n')
  lore(main, 'repository', 'create', '--use-shared-store', 'harness-parallel')
  lore(
    main,
    'stage',
    '--',
    '.loreignore',
    'Cargo.toml',
    'src/main.rs',
    'original.png',
    'alpha.png',
    'beta.png',
  )
  lore(main, 'commit', '--', 'Initial game fixtures')
  const initial = loreState(main)
  const copies = keys.map((key) => cli(['--agent-copy', main, key]))
  const states = copies.map(({ root }) => loreState(root))
  for (const state of states) {
    assert.equal(state.repository, initial.repository)
    assert.equal(state.revision, initial.revision)
  }
  assert.equal(new Set([initial, ...states].map((state) => state.branchName)).size, 3)
  cli(['--agent-copy', main, 'alpha'], 2)
  cli(['--regress', '--project', main, '--baseline', '../bad'], 2)
  cli(['--regress', '--project', main, '--jobs', '17'], 2)
  const ids = copies.map(() => Promise.withResolvers())
  const results = await Promise.allSettled(
    copies.map(({ key, root }, i) =>
      session(root, key, async (call, wait) => {
        await assert.rejects(call('bevy_brp', { method: 'app.info' }), /独立工作区/)
        await assert.rejects(call('bevy_scene', { view: 'state' }), /独立工作区/)
        assert.equal((await call('bevy_regression'))[0].id, baselineId)
        await call('bevy_edit', {
          path: 'src/main.rs',
          before: '"original"',
          after: JSON.stringify(key),
        })
        const job = await call('bevy_regression', { baselineId })
        ids[i].resolve(job.id)
        const other = await ids[1 - i].promise
        assert.ok(other && other !== job.id)
        await assert.rejects(call('bevy_stop', { runId: other }), /当前会话/)
        await assert.rejects(call('bevy_status', { runId: other }), /当前会话/)
        await assert.rejects(call('bevy_scene', { view: 'entities', runId: other }), /当前会话/)
        const { summary, lines } = await wait(job.id)
        assert.ok(lines.some((l) => l.text === 'variant=' + key))
        assert.equal(summary.state, i ? 'regression' : 'success')
        assert.equal(summary.regression.comparison.changedPercent, i ? 50 : 0)
        const photo = await call('bevy_screenshot', { id: job.id, baselineId })
        assert.equal(photo.comparison.changedPercent, i ? 50 : 0)
        assert.equal((await call('bevy_history')).length, 1)
      }).finally(() => ids[i].resolve(null)),
    ),
  )
  for (const r of results) if (r.status === 'rejected') throw r.reason
  for (const [i, { root }] of copies.entries()) {
    const result = cli(['--regress', '--project', root, '--jobs', '2'], i ? 1 : 0)
    assert.equal(result.passed, !i)
    assert.equal(result.results[0].regression.comparison.changedPercent, i ? 50 : 0)
    assert.deepEqual(loreState(root, ['src/main.rs']), states[i])
  }
  assert.deepEqual(loreState(main), initial)
  assert.equal(await readFile(join(main, 'src', 'main.rs'), 'utf8'), fixture)
  console.log(
    'PASS: offline Lore branches, concurrent agents, isolated edits, Cargo, history, screenshots, approved references, CLI success and regression exit codes',
  )
} finally {
  try {
    // Deregister only this fixture's instances, including the dirty agent copies.
    for (const root of [...keys.map((key) => join(parent, 'game-agent-' + key)), main]) {
      if (existsSync(join(root, '.lore', 'instance')))
        lore(parent, '--repository', root, 'repository', 'instance', 'delete')
    }
  } finally {
    await rm(parent, { recursive: true, force: true, maxRetries: 4 })
  }
}
