# md-diff

A Claude Code mod that shows how a Markdown file changed between two commits, the way a document editor shows suggestions: the document reads in one flow, deleted words are struck through on a red background, and added words are highlighted on a green background.

## Install

```shell
/plugin marketplace add CoderCoco-Studios/claude-plugin-marketplace
/plugin install md-diff@codercoco-plugins
```

It needs a Claude Code version that loads mods (plugin hooks modules), and `git`.

## Use

```
/mddiff <file> <from> [to]
```

`to` defaults to `HEAD`. Put a path with spaces in double quotes.

```
/mddiff README.md HEAD~5
/mddiff "docs/my notes.md" 3bacb2b 8631f64
```

Claude can open the same pane with the `md_diff` tool, for example when you ask "show me how the README changed since 3bacb2b". Claude gets a one-line summary back, not the document.

A pane that Claude opens draws only on a wide terminal: 144 columns, or 110 once you have opened it yourself. On a narrower one it waits until you run `/mddiff` or widen the window.

## The pane

- Unchanged stretches collapse; **Show all** expands them.
- Headings, emphasis, lists, quotes, code and tables are formatted. Link targets show only when they change.
- Very long diffs end with a "cut off" notice.

## Limits

- A moved block shows as removed in one place and added in the other.
- A column inserted in the middle of a table marks every cell after it.
- Reference-style links and setext headings are drawn as plain text.
- Files over 4 MiB or 5,000 blocks are refused.

## Development

```shell
claude plugin test plugins/md-diff
claude plugin validate plugins/md-diff
```

The tests run on the Claude Code test engine, so CI does not run them: run them before pushing a change.
