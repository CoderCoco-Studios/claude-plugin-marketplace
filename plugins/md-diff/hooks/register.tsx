import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import { diffMarkdown } from './diff'
import type { Diff, Row, Segment } from '../types'

const PANE = 'md-diff'
const TOOL = 'mcp__md-diff__md_diff'
const CONTEXT = 2
const BUDGET = 90_000
const MAX_ROWS = 1_500

const state = atom({ plugin: 'md-diff', key: 'diff' } as const, null, { shape: 'diff-1' })

// @spec MDD-009, MDD-010, MDD-011, MDD-012, MDD-013, MDD-014, MDD-015
// @spec MDD-016, MDD-017, MDD-018, MDD-019, MDD-020
async function load($: EngineInterface, file: string, from: string, to: string): Promise<Diff> {
  for (const rev of [from, to])
    if (rev.startsWith('-')) throw new Error(`Not a revision: ${rev}`)

  let cwd: string | undefined
  const git = (args: string[]) => $.process.run(['git', ...args], cwd ? { cwd } : {})

  const top = await git(['rev-parse', '--show-toplevel'])
  if (top.exitCode !== 0) throw new Error('The working directory is not inside a Git repository')

  for (const rev of [from, to]) {
    const found = await git(['rev-parse', '--verify', '--quiet', '--end-of-options', `${rev}^{commit}`])
    if (found.exitCode !== 0) throw new Error(`Unknown revision: ${rev}`)
  }

  let path = file.replace(/^@/, '').replace(/(?<=.)\/+$/, '')

  if (path.startsWith('/')) {
    const root = top.stdout.trim()
    if (!path.startsWith(`${root}/`)) throw new Error(`${path} is outside the repository ${root}`)
    path = path.slice(root.length + 1)
    cwd = root
  } else {
    // `rev:./path` is read from the working directory, a bare one from the root.
    path = `./${path.replace(/^\.\//, '')}`
  }

  const show = async (rev: string) => {
    // An empty listing is the one sign that the path is absent: a failure is not.
    const listed = await git(['ls-tree', '--end-of-options', rev, '--', path])
    if (listed.exitCode !== 0) throw new Error(listed.stderr.trim() || `Could not list ${file} at ${rev}`)

    const entries = listed.stdout.split('\n').filter(Boolean)
    if (entries.length === 0) return null
    if (entries.length > 1 || !/^\d+ blob /.test(entries[0]!))
      throw new Error(`${file} is a directory or not a file at ${rev}`)

    const got = await git(['show', '--end-of-options', `${rev}:${path}`])
    if (got.isStdoutTruncated) throw new Error(`${file} is too large: over 4 MiB`)
    if (got.exitCode !== 0) throw new Error(got.stderr.trim() || `Could not read ${file} at ${rev}`)

    return got.stdout
  }
  const [before, after] = [await show(from), await show(to)]

  if (before === null && after === null) throw new Error(`${file} is in neither ${from} nor ${to}`)

  return {
    title: `${file}  ${from} → ${to}`,
    rows: diffMarkdown(before ?? '', after ?? ''),
    isExpanded: false,
  }
}

/** Loads the diff into the pane and opens it; answers what to say about it. */
// @spec MDD-007, MDD-008, MDD-042
async function show($: EngineInterface, file: string, from: string, to: string) {
  const diff = await load($, file, from, to)
  await update($, state, () => diff)
  const opened = await $.ui.open({ id: PANE, title: 'Markdown diff', columns: 90 })
  const changed = diff.rows.filter(r => r.isChanged).length
  const summary = `${diff.title}: ${changed} changed block${changed === 1 ? '' : 's'}.`

  return opened.isPlaced
    ? `${summary} Shown in the Markdown diff pane.`
    : `${summary} The pane is not drawn yet: ${opened.reason}`
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** Rows to draw; a number stands for that many unchanged rows left out. */
function visible(diff: Diff): (Row | number)[] {
  if (diff.isExpanded) return diff.rows

  const near = diff.rows.map(() => false)
  diff.rows.forEach((row, i) => {
    if (row.isChanged) near.fill(true, Math.max(0, i - CONTEXT), i + CONTEXT + 1)
  })

  const out: (Row | number)[] = []
  diff.rows.forEach((row, i) => {
    const last = out.at(-1)
    if (near[i] || row.kind === 'heading') out.push(row)
    else if (typeof last === 'number') out[out.length - 1] = last + 1
    else out.push(1)
  })

  return out
}

// @spec MDD-001, MDD-002, MDD-003, MDD-004, MDD-005, MDD-006
export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'mddiff',
      description: 'Show a Markdown file’s changes between two commits: <file> <from> [to]',
    })
    await $.tool.register({
      name: 'md_diff',
      description:
        'Open a pane showing the user an inline, suggestion-style diff of a Markdown file between two git revisions (deletions struck through in red, additions in green). Use when the user wants to see or review how a Markdown document changed. `to` defaults to HEAD.',
      inputSchema: {
        type: 'object',
        properties: {
          file: { type: 'string', description: 'Path of the Markdown file' },
          from: { type: 'string', description: 'Older commit hash or revision' },
          to: { type: 'string', description: 'Newer commit hash or revision' },
        },
        required: ['file', 'from'],
      },
      isDeferred: false,
    })

    return next(e)
  })

  on('command.run', { command: 'mddiff' }, async ($, e) => {
    const [file, from, to = 'HEAD'] = (e.args.match(/"[^"]*"|\S+/g) ?? []).map(a => a.replace(/^"|"$/g, ''))

    if (!file || !from) return { text: 'Usage: /mddiff <file> <from> [to]' }

    try {
      return { text: await show($, file, from, to) }
    } catch (error) {
      return { text: `md-diff: ${message(error)}` }
    }
  })

  on('tool.run', { tool: TOOL }, async ($, e) => {
    const input = e as unknown as { file?: unknown; from?: unknown; to?: unknown }

    if (typeof input.file !== 'string' || typeof input.from !== 'string')
      return { deny: 'md_diff needs a string `file` and `from`.' }

    try {
      return { result: await show($, input.file, input.from, typeof input.to === 'string' ? input.to : 'HEAD') }
    } catch (error) {
      return { deny: message(error) }
    }
  })

  // @spec MDD-035, MDD-036, MDD-038, MDD-039, MDD-040, MDD-041, MDD-043
  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button } = $.ui.resolve(e)
    const diff = await read($, state)

    if (!diff) return <Text dimColor>Run /mddiff &lt;file&gt; &lt;from&gt; [to]</Text>

    const piece = (s: Segment) => (
      <Text
        bold={s.bold}
        italic={s.italic}
        underline={s.link}
        strikethrough={s.op === 'del'}
        color={s.code && s.op === 'same' ? 'suggestion' : undefined}
        backgroundColor={s.op === 'del' ? 'diffRemoved' : s.op === 'add' ? 'diffAdded' : undefined}
      >
        {s.text}
      </Text>
    )

    const shown: (Row | number)[] = []
    let spent = 0
    let isCut = false

    for (const row of visible(diff)) {
      spent += typeof row === 'number' ? 30 : row.prefix.length + row.segments.reduce((n, s) => n + s.text.length, 0)
      if (spent > BUDGET || shown.length >= MAX_ROWS) {
        isCut = true
        break
      }
      shown.push(row)
    }

    return (
      <Box flexDirection="column">
        <Text bold>{diff.title}</Text>
        <Box>
          <Button
            key="expand"
            label={diff.isExpanded ? 'Collapse unchanged' : 'Show all'}
            onPress={() => update($, state, d => d && { ...d, isExpanded: !d.isExpanded })}
          />
        </Box>
        {!diff.rows.some(r => r.isChanged) && <Text dimColor>No changes.</Text>}
        <Box flexDirection="column" overflowY="scroll">
          {shown.map(row =>
            typeof row === 'number' ? (
              <Text dimColor>
                ⋯ {row} unchanged block{row === 1 ? '' : 's'}
              </Text>
            ) : (
              <Box marginTop={row.hasGap ? 1 : 0}>
                <Text
                  bold={row.kind === 'heading'}
                  color={row.kind === 'heading' ? 'claude' : undefined}
                  dimColor={row.kind === 'quote' || row.kind === 'rule'}
                >
                  {row.kind === 'heading' ? <Text dimColor>{row.prefix}</Text> : row.prefix}
                  {row.segments.map(piece)}
                </Text>
              </Box>
            ),
          )}
          {isCut && <Text color="warning">Too long to draw: the rest is cut off.</Text>}
        </Box>
      </Box>
    )
  })
}
