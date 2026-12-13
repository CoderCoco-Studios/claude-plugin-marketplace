import type { Op, Row, RowKind, Segment } from '../types'

/** A file with more display blocks than this on one side is not matched. */
const MAX_BLOCKS = 5_000
/** Word matching is quadratic: a larger edited block is removed then added. */
const MAX_WORD_PAIRS = 4_000_000
/** A larger stretch of changed blocks is not paired up. */
const MAX_BLOCK_PAIRS = 40_000

type Style = Omit<Segment, 'text' | 'op'>
/** `isHidden`: drawn only where it differs, such as a link target. */
type Token = Style & { text: string; isHidden?: boolean }

type Item = {
  /** `fence` is a code fence's language, drawn only when it changes. */
  kind: RowKind | 'fence'
  prefix: string
  /** The prefix as compared: an ordered item's number left out. */
  marker: string
  /** One cell, except for a table row. */
  cells: Token[][]
  hasGap: boolean
}

const BLOCK_START = /^\s*(#{1,6}\s|[-*+]\s|\d+[.)]\s|>|\||```|~~~|<)/
const FENCE = /^\s*(`{3,}|~{3,})(.*)$/
const RULE = /^\s*([-*_])(\s*\1){2,}\s*$/
const TABLE_DIVIDER = /^\s*\|?[\s:|-]*-[\s:|-]*\|?\s*$/

// Code, bold, underscore bold (several words only, so `__init__` stays), italic
// with either marker, then an image or link whose target may hold parentheses.
const INLINE =
  /`([^`]+)`|\*\*(.+?)\*\*|(?<!\w)__(?!\s)([^_]*\s[^_]*)(?<!\s)__(?!\w)|(?<![\w*])\*(?![\s*])(.+?)(?<![\s*])\*(?![\w*])|(?<!\w)_(?![\s_])(.+?)(?<![\s_])_(?!\w)|(!?)\[([^\]]*)\]\(((?:[^()]|\([^()]*\))*)\)/

/** Words and punctuation, each carrying the space after it. */
function words(text: string, style: Style): Token[] {
  return (text.match(/\s+|[\p{L}\p{N}_]+\s*|[^\s\p{L}\p{N}_]+\s*/gu) ?? []).map(t => ({ ...style, text: t }))
}

/** Inline Markdown as styled words, the marker characters dropped. */
function inline(text: string, style: Style = {}): Token[] {
  const found = INLINE.exec(text)

  if (!found) return words(text, style)

  const [whole, code, strong, strong2, em, em2, bang, label, target] = found
  const before = text.slice(0, found.index)
  const after = text.slice(found.index + whole.length)
  const bold = strong ?? strong2
  const italic = em ?? em2
  const inner =
    code !== undefined
      ? words(code, { ...style, code: true })
      : bold !== undefined
        ? inline(bold, { ...style, bold: true })
        : italic !== undefined
          ? inline(italic, { ...style, italic: true })
          : bang
            ? words(whole, style)
            : inline(label!, { ...style, link: true })

  // A space after a closing marker belongs to the last word inside it.
  const space = /^\s+/.exec(after)?.[0] ?? ''
  const last = inner.at(-1)

  if (last && space) inner[inner.length - 1] = { ...last, text: last.text + space }

  if (label !== undefined && !bang)
    inner.push({ ...style, text: space ? `(${target}) ` : ` (${target})`, isHidden: true })

  return [...words(before, style), ...inner, ...inline(after.slice(space.length), style)]
}

function parse(source: string): Item[] {
  const lines = source
    .replace(/\r\n?/g, '\n')
    .replace(/\t/g, '    ')
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/g, '')
    .split('\n')
  const items: Item[] = []
  let fence = ''
  let hasGap = false

  const push = (kind: Item['kind'], prefix: string, cells: Token[][], marker = prefix) => {
    items.push({ kind, prefix, marker, cells, hasGap: hasGap && items.length > 0 })
    hasGap = false
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!
    const [, run, info = ''] = FENCE.exec(line) ?? []

    if (fence) {
      if (run && run[0] === fence[0] && run.length >= fence.length && !info.trim()) fence = ''
      else push('code', '  ', [[{ text: line || ' ' }]])
      continue
    }

    if (run) {
      fence = run
      push('fence', '  ', [[{ text: info.trim() }]])
      continue
    }

    if (!line.trim()) {
      hasGap = true
      continue
    }

    let found: RegExpExecArray | null

    if ((found = /^(#{1,6})\s+(.*)$/.exec(line))) {
      push('heading', `${found[1]} `, [inline(found[2]!)])
    } else if (RULE.test(line)) {
      push('rule', '', [[{ text: '────────' }]])
    } else if (/^\s*\|/.test(line)) {
      if (TABLE_DIVIDER.test(line)) continue
      const cells = line.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/)
      push('table', '', cells.map(cell => inline(cell.trim())))
    } else if ((found = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(line))) {
      const [, indent, mark] = found
      let body = found[3]!
      while (lines[i + 1]?.startsWith(' ') && !BLOCK_START.test(lines[i + 1]!)) body += ` ${lines[++i]!.trim()}`
      const bullet = /\d/.test(mark!) ? mark! : '•'
      push('list', `${indent}${bullet} `, [inline(body)], `${indent}${bullet.replace(/\d+/, '#')} `)
    } else if ((found = /^\s*>\s?(.*)$/.exec(line))) {
      let body = found[1]!.trim()
      for (let next; body && (next = /^\s*>\s?(.*)$/.exec(lines[i + 1] ?? '')); i++) {
        if (!next[1]!.trim() || BLOCK_START.test(next[1]!)) break
        body += ` ${next[1]!.trim()}`
      }
      // A bare `>` only separates the quote's paragraphs.
      if (body) push('quote', '▎ ', [inline(body)])
      else hasGap = true
    } else if (/^\s*</.test(line)) {
      push('raw', '', [words(line, {})])
    } else {
      let body = line.trim()
      while (lines[i + 1]?.trim() && !BLOCK_START.test(lines[i + 1]!) && !RULE.test(lines[i + 1]!))
        body += ` ${lines[++i]!.trim()}`
      push('para', '', [inline(body)])
    }
  }

  return items
}

const tokenKey = (t: Token) =>
  `${t.text.trim()}\u0000${t.bold ? 'b' : ''}${t.italic ? 'i' : ''}${t.code ? 'c' : ''}${t.link ? 'l' : ''}${t.isHidden ? 'h' : ''}`

/** Index pairs of the longest common subsequence. */
function common(a: string[], b: string[]): [number, number][] {
  let head = 0
  let tail = 0

  while (head < a.length && head < b.length && a[head] === b[head]) head++
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++

  const rows = a.length - head - tail
  const columns = b.length - head - tail
  // Both sides are bounded well under 65,536 by the limits above.
  const table = Array.from({ length: rows + 1 }, () => new Uint16Array(columns + 1))

  for (let i = rows - 1; i >= 0; i--)
    for (let j = columns - 1; j >= 0; j--)
      table[i]![j] =
        a[head + i] === b[head + j] ? table[i + 1]![j + 1]! + 1 : Math.max(table[i + 1]![j]!, table[i]![j + 1]!)

  const pairs: [number, number][] = []

  for (let k = 0; k < head; k++) pairs.push([k, k])
  for (let i = 0, j = 0; i < rows && j < columns; ) {
    if (a[head + i] === b[head + j]) pairs.push([head + i++, head + j++])
    else if (table[i + 1]![j]! >= table[i]![j + 1]!) i++
    else j++
  }
  for (let k = tail; k > 0; k--) pairs.push([a.length - k, b.length - k])

  return pairs
}

const mark = (tokens: Token[], op: Op): (Token & { op: Op })[] => tokens.map(t => ({ ...t, op }))

/** Neighbours drawn alike become one segment. */
function merge(tokens: (Token & { op: Op })[]): Segment[] {
  return tokens.reduce<Segment[]>((merged, { isHidden: _, ...s }) => {
    const last = merged.at(-1)
    if (last && last.op === s.op && tokenKey({ ...last, text: '' }) === tokenKey({ ...s, text: '' }))
      merged[merged.length - 1] = { ...last, text: last.text + s.text }
    else merged.push(s)
    return merged
  }, [])
}

function diffTokens(before: Token[], after: Token[]): Segment[] {
  const out: (Token & { op: Op })[] = []
  let i = 0
  let j = 0

  for (const [x, y] of [...common(before.map(tokenKey), after.map(tokenKey)), [before.length, after.length] as const]) {
    out.push(...mark(before.slice(i, x), 'del'), ...mark(after.slice(j, y), 'add'))
    if (y < after.length) out.push({ ...after[y]!, op: 'same' })
    i = x + 1
    j = y + 1
  }

  return merge(out.filter(t => !(t.isHidden && t.op === 'same')))
}

const itemKey = (item: Item) =>
  `${item.kind}\u0000${item.marker}\u0000${item.cells.map(c => c.map(tokenKey).join('\u0001')).join('\u0002')}`

const shownWords = (item: Item) =>
  item.cells
    .flat()
    .filter(t => !t.isHidden)
    .map(t => t.text.trim())
    .filter(Boolean)

/** How alike two blocks are, 0 to 1; 0 where they cannot be an edit of each other. */
function similarity(a: Item, b: Item): number {
  if (a.kind !== b.kind || a.kind === 'code' || a.kind === 'rule') return 0
  if (a.kind === 'fence') return 0.5

  const size = (item: Item) => item.cells.reduce((n, c) => n + c.length, 0)
  if (size(a) * size(b) > MAX_WORD_PAIRS) return 0

  const left = shownWords(a)
  const right = shownWords(b)
  const counts = new Map<string, number>()
  let shared = 0

  for (const w of left) counts.set(w, (counts.get(w) ?? 0) + 1)
  for (const w of right) {
    const n = counts.get(w) ?? 0
    if (n > 0) {
      shared++
      counts.set(w, n - 1)
    }
  }

  // The shared words over the two blocks' average length.
  const score = (2 * shared) / (left.length + right.length || 1)

  return score >= 0.4 ? score : 0
}

type Pair = [Item | undefined, Item | undefined]

/** Pairs the edited blocks of one changed stretch, keeping document order. */
function align(before: Item[], after: Item[]): Pair[] {
  if (before.length * after.length > MAX_BLOCK_PAIRS)
    return [...before.map((a): Pair => [a, undefined]), ...after.map((b): Pair => [undefined, b])]

  const scores = before.map(a => after.map(b => similarity(a, b)))
  const best = Array.from({ length: before.length + 1 }, () => new Float64Array(after.length + 1))

  for (let i = before.length - 1; i >= 0; i--)
    for (let j = after.length - 1; j >= 0; j--) {
      const paired = scores[i]![j]! > 0 ? best[i + 1]![j + 1]! + scores[i]![j]! : 0
      best[i]![j] = Math.max(best[i + 1]![j]!, best[i]![j + 1]!, paired)
    }

  const pairs: Pair[] = []
  let i = 0
  let j = 0

  while (i < before.length || j < after.length) {
    const score = scores[i]?.[j] ?? 0
    if (score > 0 && best[i]![j] === best[i + 1]![j + 1]! + score) pairs.push([before[i++], after[j++]])
    else if (i < before.length && (j >= after.length || best[i]![j] === best[i + 1]![j]!))
      pairs.push([before[i++], undefined])
    else pairs.push([undefined, after[j++]])
  }

  return pairs
}

type Draft = Omit<Row, 'segments' | 'kind'> & { kind: Item['kind']; cells: Segment[][] }

function draft([a, b]: Pair): Draft {
  const item = (b ?? a)!
  const count = Math.max(a?.cells.length ?? 0, b?.cells.length ?? 0)
  const whole = (tokens: Token[], op: Op) => merge(mark(tokens.filter(t => !t.isHidden), op))
  const cells = Array.from({ length: count }, (_, i) =>
    a && b ? diffTokens(a.cells[i] ?? [], b.cells[i] ?? []) : whole(item.cells[i] ?? [], a ? 'del' : 'add'),
  )
  let prefix = item.prefix

  if (a && b && a.marker !== b.marker) {
    // A changed marker is content: it moves into the text, old then new.
    cells[0] = [{ text: a.prefix, op: 'del' }, { text: b.prefix, op: 'add' }, ...(cells[0] ?? [])]
    prefix = ''
  }

  const isChanged = !a || !b || cells.some(c => c.some(s => s.op !== 'same'))

  return { kind: item.kind, prefix, hasGap: item.hasGap, isChanged, cells }
}

const width = (cell: Segment[] | undefined) => (cell ?? []).reduce((n, s) => n + s.text.length, 0)

/** Joins each row's cells, padding the columns of every run of table rows. */
function join(drafts: Draft[]): Row[] {
  const rows: Row[] = []

  for (let start = 0; start < drafts.length; ) {
    let end = start + 1
    if (drafts[start]!.kind === 'table') while (drafts[end]?.kind === 'table') end++

    const group = drafts.slice(start, end)
    const widths: number[] = []
    for (const { cells } of group) cells.forEach((c, i) => (widths[i] = Math.max(widths[i] ?? 0, width(c))))

    for (const { cells, kind, ...row } of group) {
      const segments = cells.flatMap((cell, i): Segment[] => {
        if (i === cells.length - 1) return cell
        const pad = ' '.repeat(widths[i]! - width(cell))
        return [...cell, { text: `${pad} │ `, op: 'same' }]
      })
      rows.push({ ...row, kind: kind === 'fence' ? 'code' : kind, segments })
    }

    start = end
  }

  return rows
}

// @spec MDD-021, MDD-022, MDD-023, MDD-024, MDD-025, MDD-026, MDD-027, MDD-028
// @spec MDD-029, MDD-030, MDD-031, MDD-032, MDD-033, MDD-034, MDD-037, MDD-044
// @spec MDD-045, MDD-046
export function diffMarkdown(before: string, after: string): Row[] {
  const old = parse(before)
  const now = parse(after)

  if (old.length > MAX_BLOCKS || now.length > MAX_BLOCKS)
    throw new Error(`Too large to compare: over ${MAX_BLOCKS} blocks`)

  const pairs: Pair[] = []
  let i = 0
  let j = 0

  for (const [x, y] of [...common(old.map(itemKey), now.map(itemKey)), [old.length, now.length] as const]) {
    pairs.push(...align(old.slice(i, x), now.slice(j, y)))
    if (y < now.length) pairs.push([old[x], now[y]])
    i = x + 1
    j = y + 1
  }

  const drafts: Draft[] = []
  let hasGap = false

  for (const pair of pairs) {
    const row = draft(pair)
    // A fence line is drawn only where one fence's language became another's.
    if (row.kind === 'fence' && !(pair[0] && pair[1] && row.isChanged)) {
      hasGap ||= row.hasGap
      continue
    }
    drafts.push(hasGap ? { ...row, hasGap: true } : row)
    hasGap = false
  }

  return join(drafts)
}
