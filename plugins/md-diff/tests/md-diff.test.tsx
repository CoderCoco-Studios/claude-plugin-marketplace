import { expect, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On } from 'claude-code'

import { diffMarkdown } from '../hooks/diff'
import type { Row, Segment } from '../types'

const show = (row: Row) =>
  row.segments
    .map(s => (s.op === 'del' ? `[-${s.text}-]` : s.op === 'add' ? `{+${s.text}+}` : s.text))
    .join('')

const texts = (rows: Row[], op: Segment['op']) =>
  rows.flatMap(r => r.segments).filter(s => s.op === op).map(s => s.text).join(' ')

const changed = (rows: Row[]) => rows.filter(r => r.isChanged)

// ---- blocks ----

// @spec MDD-021
test('each Markdown block becomes a row of its kind', async () => {
  const source = '# h\n\np\n\n- l\n\n> q\n\n```\nc\n```\n\n| t |\n|---|\n\n---\n\n<div>'
  expect(diffMarkdown(source, source).map(r => r.kind)).toEqual([
    'heading', 'para', 'list', 'quote', 'code', 'table', 'rule', 'raw',
  ])
})

// @spec MDD-022
test('rewrapping a paragraph, list item or quote is no change', async () => {
  for (const [wrapped, flat] of [
    ['one two\nthree', 'one two three'],
    ['- one two\n  three', '- one two three'],
    ['> one two\n> three', '> one two three'],
  ]) {
    const rows = diffMarkdown(wrapped!, flat!)
    expect(rows).toHaveLength(1)
    expect(changed(rows)).toHaveLength(0)
  }
})

// @spec MDD-023
test('a fence closes only on a matching bare fence', async () => {
  const long = '````\n```\nx\n````'
  expect(diffMarkdown(long, long).map(show)).toEqual(['```', 'x'])

  const info = '```\n```js\na\n```'
  expect(diffMarkdown(info, info).map(show)).toEqual(['```js', 'a'])
})

// @spec MDD-024
test('control characters are removed and tabs become spaces', async () => {
  const rows = diffMarkdown('a\r\n', 'a\u001b[31m\tb\r\n')
  const all = rows.flatMap(r => r.segments).map(s => s.text).join('')
  expect(all.length).toBeGreaterThan(0)
  expect(/[\u0000-\u0009\u000b-\u001f]/.test(all)).toBe(false)
})

// @spec MDD-025
test('underscores inside or around a word are not emphasis', async () => {
  for (const source of ['call __init__ now', 'a__b__c', 'snake_case_name']) {
    const [row] = diffMarkdown(source, source)
    expect(show(row!)).toBe(source)
    expect(row!.segments.some(s => s.bold || s.italic)).toBe(false)
  }
})

// ---- comparing ----

// @spec MDD-026, MDD-028
test('a moved block is removed in one place and added in the other', async () => {
  const rows = diffMarkdown('alpha one\n\nbeta two\n\ngamma three', 'beta two\n\ngamma three\n\nalpha one')
  expect(rows.map(show)).toEqual(['[-alpha one-]', 'beta two', 'gamma three', '{+alpha one+}'])
})

// @spec MDD-027
test('blocks sharing 40% of their average length are one edit', async () => {
  // 2 shared of an average of 5 words.
  expect(diffMarkdown('aa bb cc dd ee', 'aa bb ff gg hh')).toHaveLength(1)
  // 1 shared of an average of 5 words.
  expect(diffMarkdown('aa bb cc dd ee', 'aa ii ff gg hh')).toHaveLength(2)
})

// @spec MDD-027
test('the pairs sharing the most are chosen', async () => {
  const rows = diffMarkdown('red green blue yellow', 'red green pink brown\n\nred green blue black')
  expect(rows.map(r => r.segments.some(s => s.op === 'same'))).toEqual([false, true])
})

// @spec MDD-029
test('an edited block is compared word by word', async () => {
  const [row] = diffMarkdown('Run npm install now.', 'Run bun install now.')
  expect(show(row!)).toBe('Run [-npm -]{+bun +}install now.')
})

// @spec MDD-030
test('a formatting-only change shows old and new', async () => {
  const [row] = diffMarkdown('a big deal', 'a **big** deal')
  expect(show(row!)).toBe('a [-big -]{+big +}deal')
  expect(row!.segments.find(s => s.op === 'add')!.bold).toBe(true)
})

// @spec MDD-031
test('code lines are compared whole and keep indentation', async () => {
  const rows = diffMarkdown('```js\n  a()\n  b(1)\n```', '```js\n  a()\n  b(2)\n```')
  expect(rows.map(show)).toEqual(['  a()', '[-  b(1)-]', '{+  b(2)+}'])
})

// @spec MDD-032, MDD-037
test('table cells are compared by column and lined up', async () => {
  const rows = diffMarkdown('| k | v |\n|---|---|\n| long | 1 |', '| k | v |\n|---|---|\n| long | 2 |')
  expect(rows.map(show)).toEqual(['k    │ v', 'long │ [-1-]{+2+}'])
})

// @spec MDD-033
test('a new link target or fence language is shown', async () => {
  const link = diffMarkdown('see [docs](http://old.example)', 'see [docs](http://new.example)')
  expect(changed(link)).toHaveLength(1)
  expect(texts(link, 'del')).toMatch(/old\.example/)
  expect(texts(link, 'add')).toMatch(/new\.example/)

  const fence = diffMarkdown('```js\nx\n```', '```ts\nx\n```')
  expect(texts(fence, 'del')).toMatch(/js/)
  expect(texts(fence, 'add')).toMatch(/ts/)
})

// @spec MDD-034
test('an oversized block is removed then added', async () => {
  const words = Array.from({ length: 3000 }, (_, i) => `w${i}`).join(' ')
  const rows = diffMarkdown(words, `${words} end`)
  expect(rows).toHaveLength(2)
  expect(rows.map(r => new Set(r.segments.map(s => s.op)))).toEqual([new Set(['del']), new Set(['add'])])
})

// @spec MDD-044
test('a file with too many blocks is too large', async () => {
  const many = Array.from({ length: 10_001 }, (_, i) => `p${i}`).join('\n\n')
  expect(() => diffMarkdown(many, many)).toThrow(/too large/i)
})

// @spec MDD-045
test('a markup-only change shows both markers', async () => {
  for (const [before, after, old, now] of [
    ['## Title', '### Title', '##', '###'],
    ['- item', '1. item', '•', '1.'],
  ]) {
    const rows = diffMarkdown(before!, after!)
    expect(changed(rows)).toHaveLength(1)
    expect(texts(rows, 'del').trim()).toBe(old!)
    expect(texts(rows, 'add').trim()).toBe(now!)
  }
})

// @spec MDD-046
test('renumbering a list is no change', async () => {
  const rows = diffMarkdown('1. aaa\n2. bbb', '1. aaa\n2. inserted here\n3. bbb')
  expect(changed(rows).map(show)).toEqual(['{+inserted here+}'])
})

// ---- the mod ----

type Files = Record<string, Record<string, string | { isTruncated?: boolean; isBroken?: boolean }>>

const ran = (exitCode: number, stdout = '', stderr = '', isStdoutTruncated = false) => ({
  value: { exitCode, stdout, stderr, isStdoutTruncated, isStderrTruncated: false },
})

/** Stands for Git: `files[rev][path]`, a path ending in `/` being a directory. */
function repo(on: On, files: Files, isRepo = true) {
  const calls: { argv: readonly string[]; cwd?: string }[] = []
  const clean = (path: string) => path.replace(/^\.\//, '').replace(/^\/repo\//, '')

  on('process.run', (_, e) => {
    calls.push({ argv: e.argv, cwd: e.init?.cwd })
    const [, command] = e.argv
    const last = e.argv.at(-1)!

    if (!isRepo) return ran(128, '', 'fatal: not a git repository')
    if (command === 'rev-parse') {
      if (e.argv.includes('--show-toplevel')) return ran(0, '/repo\n')
      const rev = last.replace('^{commit}', '')
      return files[rev] ? ran(0, 'abc\n') : ran(1)
    }
    if (command === 'ls-tree') {
      const rev = e.argv[e.argv.indexOf('--') - 1]!
      const path = clean(last)
      if (files[rev]?.[`${path}/`] !== undefined) return ran(0, `040000 tree abc\t${path}\n`)
      return ran(0, files[rev]?.[path] === undefined ? '' : `100644 blob abc\t${path}\n`)
    }
    if (command === 'show') {
      const at = last.indexOf(':')
      const file = files[last.slice(0, at)]?.[clean(last.slice(at + 1))]
      if (typeof file === 'string') return ran(0, file)
      if (file?.isTruncated) return ran(0, 'cut', '', true)
      return ran(128, '', 'fatal: unable to read object')
    }
    return ran(1, '', `unexpected: ${e.argv.join(' ')}`)
  })

  return calls
}

const placed = (on: On, isPlaced = true) =>
  on('ui.open', () => ({ value: isPlaced ? { isPlaced } : { isPlaced, reason: 'too narrow' } }))

const slash = ($: Engine, args: string) =>
  $.command.run({
    command: 'mddiff',
    args,
    origin: { kind: 'composer' },
    presentation: { isFullscreen: true, columns: 160 },
  })

const call = ($: Engine, input: Record<string, unknown>) =>
  $.tool.call({ tool: 'mcp__md-diff__md_diff', ...input } as never)

const PANE = {
  plugin: 'md-diff',
  component: 'Pane',
  requestId: 'md-diff',
  props: {
    title: 'Markdown diff',
    isFocused: false,
    bodyColumns: 80,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 20 },
    view: {},
  },
} as const

const two = (before: string, after: string): Files => ({ old: { 'a.md': before }, HEAD: { 'a.md': after } })

// @spec MDD-001
test('a session registers the command and the tool', async ($, on) => {
  const commands: string[] = []
  const tools: { name: string; isDeferred?: unknown }[] = []
  on('command.register', (_, e) => {
    commands.push(e.name)
    return { value: { command: e.name } }
  })
  on('tool.register', (_, e) => {
    tools.push(e)
    return { value: { tool: 'mcp__md-diff__md_diff' } }
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))

  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })

  expect(commands).toEqual(['mddiff'])
  expect(tools.map(t => [t.name, t.isDeferred])).toEqual([['md_diff', false]])
})

// @spec MDD-002, MDD-007, MDD-012, MDD-013
test('both entry points compare against HEAD and answer a summary only', async ($, on) => {
  const calls = repo(on, two('secret old words', 'secret new words'))
  placed(on)

  const typed = await slash($, 'a.md old')
  const tool = await call($, { file: 'a.md', from: 'old' })

  for (const text of [typed.text!, String(tool.result)]) {
    expect(text).toMatch(/a\.md/)
    expect(text).toMatch(/old.*HEAD/)
    expect(text).toMatch(/1 changed block/)
    expect(text.includes('secret')).toBe(false)
  }
  expect(calls.every(c => c.argv[0] === 'git')).toBe(true)
  expect(calls.filter(c => c.argv[1] === 'show').every(c => c.cwd === undefined)).toBe(true)
})

// @spec MDD-003, MDD-014
test('quoted paths and a leading @ are accepted', async ($, on) => {
  repo(on, { old: { 'my doc.md': 'a b c x', 'a.md': 'a b c x' }, new: { 'my doc.md': 'a b c y', 'a.md': 'a b c y' } })
  placed(on)

  expect((await slash($, '"my doc.md" old new')).text).toMatch(/1 changed block/)
  expect((await slash($, '@a.md old new')).text).toMatch(/1 changed block/)
})

// @spec MDD-004, MDD-005
test('missing arguments are refused', async ($, on) => {
  const calls = repo(on, {})

  expect((await slash($, 'a.md')).text).toMatch(/Usage: \/mddiff/)
  const denied = await call($, { file: 'a.md' })
  expect(denied.isError).toBe(true)
  expect(denied.text).toMatch(/from/)
  expect(calls).toHaveLength(0)
})

// @spec MDD-006, MDD-010
test('an unknown revision is reported to both callers', async ($, on) => {
  repo(on, two('a', 'b'))

  expect((await slash($, 'a.md nope')).text).toMatch(/unknown revision.*nope/i)
  const denied = await call($, { file: 'a.md', from: 'nope' })
  expect(denied.isError).toBe(true)
  expect(denied.text).toMatch(/nope/)
})

// @spec MDD-008
test('a pane that is not drawn is said, with the reason', async ($, on) => {
  repo(on, two('a', 'b'))
  placed(on, false)

  expect((await slash($, 'a.md old')).text).toMatch(/not drawn.*too narrow/i)
})

// @spec MDD-009
test('an option-like revision never reaches Git', async ($, on) => {
  const calls = repo(on, two('a', 'b'))

  expect((await slash($, 'a.md --output=x')).text).toMatch(/revision/i)
  expect(calls).toHaveLength(0)
})

// @spec MDD-011
test('outside a repository says so', async ($, on) => {
  repo(on, {}, false)

  const { text } = await slash($, 'a.md old')
  expect(text).toMatch(/not.*git repository/i)
  expect(text!.includes('nknown revision')).toBe(false)
})

// @spec MDD-015
test('an absolute path outside the repository is reported', async ($, on) => {
  repo(on, two('a', 'b'))

  expect((await slash($, '/etc/a.md old')).text).toMatch(/outside/)
})

// @spec MDD-016
test('a directory is reported', async ($, on) => {
  repo(on, { old: { 'docs/': '' }, HEAD: { 'docs/': '' } })

  expect((await slash($, 'docs old')).text).toMatch(/directory/i)
})

// @spec MDD-017, MDD-018
test('a file on one side only is added or removed; on neither is reported', async ($, on) => {
  repo(on, { old: {}, HEAD: { 'a.md': 'brand new' } })
  placed(on)

  expect((await slash($, 'a.md old')).text).toMatch(/1 changed block/)
  expect((await slash($, 'a.md HEAD old')).text).toMatch(/1 changed block/)
  expect((await slash($, 'gone.md old')).text).toMatch(/neither/i)
})

// @spec MDD-019, MDD-020
test('a failed or cut read is reported, not treated as absent', async ($, on) => {
  repo(on, {
    old: { 'a.md': { isBroken: true }, 'big.md': { isTruncated: true } },
    HEAD: { 'a.md': 'x', 'big.md': 'x' },
  })

  expect((await slash($, 'a.md old')).text).toMatch(/unable to read/)
  expect((await slash($, 'big.md old')).text).toMatch(/too large|over 4 MiB/i)
})

// ---- the pane ----

const paragraphs = (count: number, word: string) =>
  ['# Title', ...Array.from({ length: count }, (_, i) => `para ${i} ${word}`)].join('\n\n')

async function draw($: Engine, on: On, before: string, after: string) {
  repo(on, two(before, after))
  placed(on)
  await slash($, 'a.md old')
  return $.ui.mount({ ...PANE, surface: 'terminal' })
}

// @spec MDD-035, MDD-036
test('changes are struck or highlighted inline, with formatting applied', async ($, on) => {
  const ui = await draw($, on, 'run **npm** now', 'run **bun** now')

  const old = await ui.find({ type: 'Text', text: /^npm $/ })
  expect([old!.props.strikethrough, old!.props.backgroundColor, old!.props.bold]).toEqual([true, 'diffRemoved', true])
  const added = await ui.find({ type: 'Text', text: /^bun $/ })
  expect([added!.props.backgroundColor, added!.props.bold]).toEqual(['diffAdded', true])
  expect(await ui.find({ type: 'Text', text: /\*\*/ })).toBeUndefined()
  await ui.unmount()
})

// @spec MDD-038, MDD-039
test('unchanged blocks collapse around the change until expanded', async ($, on) => {
  const before = paragraphs(12, 'same')
  const ui = await draw($, on, before, before.replace('para 6 same', 'para 6 edited'))

  for (const n of [4, 5, 7, 8]) expect(await ui.find({ type: 'Text', text: new RegExp(`para ${n} `) })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /para 3 / })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /Title/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /4 unchanged blocks/ })).toBeDefined()

  await ui.press({ key: 'expand' })
  expect(await ui.find({ type: 'Text', text: /para 0 / })).toBeDefined()
  await ui.press({ key: 'expand' })
  expect(await ui.find({ type: 'Text', text: /para 0 / })).toBeUndefined()
  await ui.unmount()
})

// @spec MDD-040
test('no differences says so and can still be expanded', async ($, on) => {
  const same = paragraphs(3, 'same')
  const ui = await draw($, on, same, same)

  expect(await ui.find({ type: 'Text', text: /No changes/ })).toBeDefined()
  await ui.press({ key: 'expand' })
  expect(await ui.find({ type: 'Text', text: /para 2 / })).toBeDefined()
  await ui.unmount()
})

// @spec MDD-041
test('a diff too long to draw ends with a notice', async ($, on) => {
  const ui = await draw($, on, '', paragraphs(4000, 'word '.repeat(10)))

  expect(await ui.find({ type: 'Text', text: /cut off/ })).toBeDefined()
  await ui.unmount()
})

// @spec MDD-042
test('a new comparison replaces the last one, collapsed', async ($, on) => {
  const before = paragraphs(12, 'same')
  const ui = await draw($, on, before, `${before}\n\nmore`)

  await ui.press({ key: 'expand' })
  await slash($, 'a.md old')
  expect(await ui.find({ type: 'Text', text: /para 0 / })).toBeUndefined()
  await ui.unmount()
})

// @spec MDD-043
test('the diff and its expansion come from session state', async ($, on) => {
  const row = { kind: 'para', prefix: '', segments: [{ text: 'kept', op: 'same' }], isChanged: false, hasGap: false }
  const diff = { title: 'a.md', rows: Array.from({ length: 9 }, () => row), isExpanded: true }
  // What a reloaded module finds: the value the copy before it wrote.
  on('state.get', () => ({ value: { value: { shape: 'diff-1', value: diff }, version: 1 } }) as never)

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })

  expect(await ui.find({ type: 'Text', text: /unchanged/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /kept/ })).toBeDefined()
  await ui.unmount()
})
