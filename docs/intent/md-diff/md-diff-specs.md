# md-diff Specs

Specs for the `md-diff` plugin (`plugins/md-diff/`), a Claude Code mod. Design: [md-diff-design.md](md-diff-design.md).

## Entry points

- [x] **MDD-001**: When a session starts, the `md-diff` mod shall register the slash command `/mddiff` and the tool `md_diff`, the tool with `isDeferred: false`.
- [x] **MDD-002**: When the person runs `/mddiff <file> <from> [to]` or the agent calls `md_diff` with `file`, `from` and an optional `to`, the `md-diff` mod shall compare the file at the two revisions and open the `md-diff` pane, taking `to` as `HEAD` when it is not given.
- [x] **MDD-003**: When a `/mddiff` argument is enclosed in double quotes, the `md-diff` mod shall take it as one argument with the quotes removed.
- [x] **MDD-004**: If `/mddiff` is run without both a file and a `from` revision, then the `md-diff` mod shall answer with the usage line.
- [x] **MDD-005**: If the `md_diff` tool is called without a string `file` and a string `from`, then the `md-diff` mod shall deny the call with a reason.
- [x] **MDD-006**: If a comparison fails, then the `md-diff` mod shall answer `/mddiff` with the reason as text, and shall deny an `md_diff` call with the reason.
- [x] **MDD-007**: When a comparison succeeds, the `md-diff` mod shall answer with the file, the two revisions, and the number of changed display blocks, and no document content.
- [x] **MDD-008**: When a comparison succeeds and Claude Code does not draw the pane, the `md-diff` mod shall include Claude Code's reason in the answer.

## Reading the revisions

- [x] **MDD-009**: If a revision begins with `-`, then the `md-diff` mod shall reject it without running Git.
- [x] **MDD-010**: If a revision does not resolve to a commit, then the `md-diff` mod shall report it as unknown.
- [x] **MDD-011**: If the working directory is not inside a Git repository, then the `md-diff` mod shall report that, not an unknown revision.
- [x] **MDD-012**: The `md-diff` mod shall run Git by argument vector, never through a shell.
- [x] **MDD-013**: When the file path is relative, the `md-diff` mod shall read it from the session's working directory.
- [x] **MDD-014**: When the file path begins with `@`, the `md-diff` mod shall ignore that character.
- [x] **MDD-015**: If an absolute file path is outside the repository, then the `md-diff` mod shall report it.
- [x] **MDD-016**: If the path is a directory at either revision, then the `md-diff` mod shall report it.
- [x] **MDD-017**: When the path does not exist at exactly one of the two revisions, the `md-diff` mod shall show the whole file as added or removed.
- [x] **MDD-018**: If the path exists at neither revision, then the `md-diff` mod shall report it.
- [x] **MDD-019**: If reading an existing path fails, then the `md-diff` mod shall report the failure, never treat the path as absent.
- [x] **MDD-020**: If the file is over 4 MiB at either revision, then the `md-diff` mod shall report it as too large.

## Blocks

- [x] **MDD-021**: The `md-diff` mod shall split each side into display blocks: heading, paragraph, list item, block quote paragraph, code line, table row, rule, and raw HTML line.
- [x] **MDD-022**: The `md-diff` mod shall treat soft-wrapped lines of one paragraph, list item or block quote paragraph as one block, so that rewrapping alone is no change.
- [x] **MDD-023**: The `md-diff` mod shall close a code fence only on a line of the same fence character, at least as long as the opening fence, with nothing after it.
- [x] **MDD-024**: The `md-diff` mod shall remove control characters and turn tabs into spaces before comparing.
- [x] **MDD-025**: The `md-diff` mod shall treat neither underscores inside a word nor double underscores around a single word, such as `__init__`, as emphasis.

## Comparing

- [x] **MDD-026**: The `md-diff` mod shall match identical blocks across the two sides by their longest common sequence, so that a moved block shows as removed in one place and added in the other.
- [x] **MDD-027**: When two unmatched blocks of the same kind between the same matches share words amounting to 40% or more of their average length, the `md-diff` mod shall show them as one edited block, choosing the pairs that together share the most.
- [x] **MDD-028**: When two unmatched blocks are not paired, the `md-diff` mod shall show the old one as removed and the new one as added.
- [x] **MDD-029**: The `md-diff` mod shall compare an edited block word by word.
- [x] **MDD-030**: When only the formatting of a word changes, the `md-diff` mod shall show the old word as removed and the new word as added.
- [x] **MDD-031**: The `md-diff` mod shall compare code lines whole, never word by word.
- [x] **MDD-032**: The `md-diff` mod shall compare the cells of an edited table row by column position.
- [x] **MDD-033**: When a change would draw nothing by itself, such as a new link target or code fence language, the `md-diff` mod shall show the changed value as text beside the block it belongs to.
- [x] **MDD-034**: If a block or a run of changed blocks is too large to match, then the `md-diff` mod shall show the blocks concerned as removed then added.
- [x] **MDD-044**: If a file has too many blocks to match, then the `md-diff` mod shall report it as too large.
- [x] **MDD-045**: When only a block's markup changes, such as a heading's level or a bullet becoming a number, the `md-diff` mod shall count the block as changed and show the old marker as removed and the new marker as added.
- [x] **MDD-046**: When only the number of an ordered list item changes, the `md-diff` mod shall not count it as a change.

## Drawing

- [x] **MDD-035**: The `md-diff` pane shall draw removed text struck through on the removed-text background and added text on the added-text background, inline in one column.
- [x] **MDD-036**: The `md-diff` pane shall apply heading, bold, italic, inline code, link, list, quote, code and table formatting, hiding inline marker characters and link targets that did not change.
- [x] **MDD-037**: The `md-diff` pane shall pad table cells so that the columns of one table line up.
- [x] **MDD-038**: While unchanged blocks are collapsed, the `md-diff` pane shall show each changed block with the two blocks before it, the two blocks after it, and every heading, and one "N unchanged blocks" line for each other run.
- [x] **MDD-039**: When the person presses the pane's expand button, the `md-diff` pane shall switch between showing all blocks and collapsing unchanged ones.
- [x] **MDD-040**: When nothing differs, the `md-diff` pane shall say there are no changes, and the expand button shall still show all blocks.
- [x] **MDD-041**: If a diff is longer than one drawing holds, then the `md-diff` pane shall end with a notice that the rest is cut off.
- [x] **MDD-042**: When a new comparison succeeds, the `md-diff` pane shall replace the previous one, collapsed.
- [x] **MDD-043**: When the mod reloads, the `md-diff` pane shall keep the current diff and whether it is expanded.
