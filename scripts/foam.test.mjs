import assert from 'node:assert/strict'
import { test } from 'node:test'
import { addReference, imagePath, indexNotes, resolver, wikiLink, withReferences } from '../src/foam.ts'

test('文档引用按完整路径、章节和选文去重，更精确的引用代替整篇路径', () => {
  const file = { path: 'docs/游侠/index.md', section: '' }
  const second = { path: 'docs/海港/index.md', section: '地图' }
  const excerpt = { ...file, quote: '按住方向键移动。' }
  const another = { ...file, quote: '空格闪避。' }
  const original = [file, second]
  const next = addReference(original, excerpt)
  assert.deepEqual(next, [second, excerpt])
  assert.deepEqual(original, [file, second])
  assert.equal(addReference(next, excerpt), next)
  assert.equal(addReference(next, second), next)
  assert.deepEqual(addReference(next, another), [second, excerpt, another])
  assert.equal(addReference(next, file, true), next)
  assert.equal(addReference(next, { path: 'other.md', section: '' }, true), next)
  assert.deepEqual(addReference([], file, true), [file])
})

test('引用保留用户问题、目标章节和多行选文，不携带其余正文或预设写入要求', () => {
  const prompt = '这里的数值一致吗？'
  const quote = '冷却 "三秒"。\n- 可以连续触发。'
  assert.equal(withReferences(prompt, []), prompt)
  const text = withReferences(prompt, [
    { path: 'docs/核心玩法.md', section: '闪避', text: '未选取的正文' },
    { path: 'docs/角色/游侠.md', section: '', quote },
  ])
  assert.ok(text.startsWith(prompt + '\n'))
  assert.ok(text.includes('"docs/核心玩法.md" · 章节 "闪避"'))
  assert.ok(text.includes('"docs/角色/游侠.md"'))
  assert.ok(text.includes(JSON.stringify(quote)))
  assert.doesNotMatch(text, /未选取的正文|更新游戏文档|请修改/)
})

test('右键复制的文档双链可从不同目录定位同名文件与章节', () => {
  const dest = { path: 'docs/关卡/index.md', section: '灯油与地图' }
  const link = wikiLink(dest)
  assert.equal(link, '[[/docs/关卡/index#灯油与地图]]')
  const notes = indexNotes([
    { path: 'docs/其他/index.md', text: link },
    { path: 'docs/其他/docs/关卡/index.md', text: '# 同名文件' },
    { path: dest.path, text: '## 灯油与地图' },
  ])
  const source = notes.find((note) => note.path === 'docs/其他/index.md')
  assert.deepEqual(source.links, [dest.path])
  assert.deepEqual(resolver(notes)(source.path, '#foam/' + encodeURIComponent(link.slice(2, -2))), dest)
  assert.equal(wikiLink({ path: 'bad#name.md', section: '' }), undefined)
})

test('Foam resolves Chinese titles, aliases, sections and relative Markdown links', () => {
  const notes = indexNotes([
    { path: 'README.md', text: '[设计](docs/index.md)' },
    { path: 'docs/index.md', text: '# 总览\n[[hero#移动|主角]] 和 [[玩家]]。\n\n[[关卡/序章]]' },
    {
      path: 'docs/actors/hero.md',
      text: '---\r\ntitle: "玩家"\r\n---\r\n# 主角\n## 移动\n[返回](../index.md)',
    },
    { path: 'docs/关卡/序章.md', text: '[[docs/actors/hero]]\n\n[[#剧情]]' },
  ])
  const [home] = notes
  assert.equal(home.title, '总览')
  assert.deepEqual(home.links, ['docs/actors/hero.md', 'docs/关卡/序章.md'])
  assert.deepEqual(home.backlinks, ['README.md', 'docs/actors/hero.md'])
  const hero = notes.find((n) => n.title === '玩家')
  assert.equal(hero.text.startsWith('# 主角'), true)
  assert.deepEqual(hero.backlinks, ['docs/index.md', 'docs/关卡/序章.md'])
  const resolve = resolver(notes)
  assert.deepEqual(resolve(home.path, '#foam/' + encodeURIComponent('hero#移动')), {
    path: hero.path,
    section: '移动',
  })
  assert.deepEqual(resolve(home.path, '#剧情'), { path: home.path, section: '剧情' })
})

test('code, unresolved links and ambiguous names never create false backlinks', () => {
  const notes = indexNotes([
    {
      path: 'index.md',
      text: [
        '[[boss]] [[未知]]',
        '`[[hero]]`',
        '```rs',
        '[[hero]]',
        '```',
        '[设计][a]',
        '',
        '[a]: ./stage/boss.md',
      ].join('\n'),
    },
    { path: 'stage/boss.md', text: '[[boss]]' },
    { path: 'enemy/boss.md', text: '' },
    { path: 'hero.md', text: '' },
  ])
  const resolve = resolver(notes)
  assert.deepEqual(notes[0].links, ['stage/boss.md'])
  assert.equal(resolve('index.md', '#foam/boss'), undefined)
  assert.equal(resolve('stage/scene.md', '#foam/boss')?.path, 'stage/boss.md')
  assert.equal(resolve('index.md', 'https://example.com/hero.md'), undefined)
  assert.equal(resolve('index.md', '../hero.md'), undefined)
})

test('images may be workspace-relative, never remote, hidden or above the game root', () => {
  const image = (url) => imagePath('docs/story.md', url)
  assert.equal(image('../assets/hero%20icon.png'), 'assets/hero icon.png')
  assert.equal(image('插图/海港.webp'), 'docs/插图/海港.webp')
  for (const url of [
    '//host/a.png',
    'file:///c:/hero.png',
    'https://example.com/p.png',
    '%2e%2e/../a.png',
    '.git/a.png',
    'a.svg',
    'a.md',
    '%ff.png',
  ]) {
    assert.equal(image(url), undefined)
  }
})
