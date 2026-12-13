---
parent: high-level-design
prefix: MDD
---

# md-diff

## Context and Design Philosophy

A source diff of a Markdown file is hard to read: paragraphs reflow, markers add noise, and a one-word change marks a whole line. `md-diff` shows the change the way a document editor shows suggestions. The document reads in one flow, deleted words are struck through on a red background, and added words sit on a green background.

The plugin is a Claude Code mod: one hooks module, no skills, no dependencies. It needs a Claude Code version that loads hooks modules, and a Git repository.

- **The change is the content.** Markdown markers are hidden and formatting is applied, so what stands out on screen is what differs.
- **The person and the agent have the same view.** A slash command and a model-callable tool open the same pane.
- **The diff stays out of the conversation.** The tool answers with a one-line summary; the document is drawn for the person and is not added to the model's context.

## Entry Points

| Entry | Caller | Input | Answer |
|---|---|---|---|
| `/mddiff <file> <from> [to]` | person | `to` defaults to `HEAD`; a path with spaces is double-quoted | summary line, or a usage or error message |
| `md_diff` tool | agent | `file`, `from`, `to?` | summary line; an error denies the call |

The summary names the file, the two revisions, and the number of changed display blocks (a code line or a table row counts as one), and says whether the pane is drawn. A pane opened by the tool is unrequested by the person, so Claude Code draws it only on a wide terminal; otherwise it waits and the summary carries the reason.

The tool's schema is in the prompt's tool list from the start (`isDeferred: false`), so a request such as "show me how the README changed" reaches it without a tool search.

## Reading the Revisions

1. A revision that begins with `-` is rejected before Git runs.
2. Each revision must resolve to a commit (`git rev-parse --verify`).
3. A relative path is read from the session's working directory. An absolute path must be inside the repository. A leading `@`, as typed by file completion, is ignored. A directory is an error, as is running outside a Git repository.
4. Each side is read with `git show <rev>:<path>`. A file present on one side only is a whole-file addition or removal; present on neither side is an error. Only a path that does not exist at that revision counts as absent; any other Git failure is reported.
5. A file over 4 MiB is an error.

Git runs by argument vector, never through a shell.

## Comparing

**Blocks.** Each side is split into display blocks: heading, paragraph, list item, block quote paragraph, code line, table row, rule, raw HTML. A code fence closes on a line of the same fence character, at least as long as the opening one, with nothing after it. Underscores inside a word, and double underscores around a single word, are not emphasis. Soft-wrapped lines of a paragraph, list item or block quote are joined. Control characters are removed and tabs become spaces. Blank lines only set the spacing above a block.

**Alignment.** Identical blocks are matched by longest common subsequence, so a moved block is removed in one place and added in the other. An ordered list item's number is not part of its identity, so renumbering is no change. Within each stretch between matches, two blocks of the same kind that share words amounting to 40% or more of their average length are paired as one edited block, choosing the pairs that share the most in total; the rest are removed or added whole. Matching is quadratic, so it is bounded: a stretch of more than 40,000 block pairs, or an edited block of more than 4,000,000 word pairs, is shown as removed then added, and a file of more than 5,000 blocks on a side is reported as too large.

**Markup.** A block whose marker changes, such as a heading's level or a bullet becoming a number, is changed, with the old marker shown as removed and the new one as added.

**Words.** A change that would otherwise draw nothing (a link target, a code fence's language) is shown as text beside the block it belongs to, so every counted change is visible. A paired block is compared word by word, where a word's formatting is part of its identity, so making a word bold shows as a removal and an addition. Code lines are compared whole, never paired. Table rows are compared cell by cell, by column position.

## Drawing

The pane (`md-diff`) has a title, a button that shows or collapses unchanged blocks, and a scrolling body.

| Markdown | Drawn as |
|---|---|
| heading | bold, coloured, with its `#` marks dim |
| bold, italic, inline code, link | the same styling; marker characters and link targets hidden |
| list, quote | bullet or number; quote bar |
| code fence | its lines, indentation kept |
| table | rows with cells padded into columns |
| image, HTML | source text |

Collapsed, the body shows each changed block with two blocks around it and every heading; each other run is one "N unchanged blocks" line. One drawing holds a limited amount of text and rows, so a longer diff ends with a notice that the rest is cut off; collapsing unchanged blocks is what brings later changes into reach.

The current diff is held in `$.state`, so it survives a reload of the mod. The pane shows one diff at a time; a new one replaces it.

## Layout

```
plugins/md-diff/
  .claude-plugin/plugin.json
  hooks/hooks.json
  hooks/register.tsx     command, tool, Git reads, pane
  hooks/diff.ts          blocks, alignment, word diff (no `$`)
  types/index.d.ts       `$.state` contract
  tests/md-diff.test.tsx
  README.md
```

## Testing

`claude plugin test plugins/md-diff` runs the tests against the engine, covering the comparison and the hooks. The test file is `.test.tsx` and imports `claude-code/testing`, which `bun test` cannot load; the repository's CI collects `*.test.ts` only, so these tests run on a developer machine before each change is pushed.

## Decisions & Alternatives

| Decision | Chosen | Alternatives | Rationale |
|---|---|---|---|
| Rendering | Draw Markdown with `Text` elements | The built-in `Markdown` element per block; a unified source diff | `Markdown` cannot style individual words, so it can only mark whole blocks; a source diff is what the plugin exists to replace. |
| Parser | A small line-based parser in the plugin | A Markdown library | A hooks module imports only its own files and `claude-code`. |
| Layout | One inline column | Side by side | Reads as one document and fits a docked pane. |
| Tool answer | Summary only | Return the diff text | The request is to show the person; the model can run `git diff` when it needs the content. |
| Tests | `claude plugin test`, run locally | Install Claude Code in CI; duplicate the comparison tests for `bun test` | CI stays free of a Claude Code install; one test file has one runner. |

## Open Questions & Future Decisions

- Nested inline formatting inside a link or emphasis beyond one level of the same marker is drawn as typed.
- Reference-style links, setext headings, and multi-line block quotes with nested lists are drawn as plain text.
- A column inserted in the middle of a table marks every cell after it as changed.
