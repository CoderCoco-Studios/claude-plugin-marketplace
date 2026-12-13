# Arrow: md-diff

A Claude Code mod that draws the change to a Markdown file between two revisions inline, opened by `/mddiff` or the `md_diff` tool.

## Status

**MAPPED** — not yet audited (git SHA `null`).

## References

### HLD
- docs/high-level-design.md

### LLD
- docs/intent/md-diff/md-diff-design.md

### EARS
- docs/intent/md-diff/md-diff-specs.md (46 specs: 46 `[x]`, 0 `[ ]`, 0 `[D]`)

### Tests
- plugins/md-diff/tests/md-diff.test.tsx (`claude plugin test`; not run by CI)

### Code
- plugins/md-diff/hooks/register.tsx
- plugins/md-diff/hooks/diff.ts
- plugins/md-diff/types/index.d.ts

## Spec Coverage

| Category | Spec IDs | Implemented | Deferred | Gaps |
|----------|----------|-------------|----------|------|
| Entry points | MDD-001 to MDD-008 | 8 | 0 | 0 |
| Reading the revisions | MDD-009 to MDD-020 | 12 | 0 | 0 |
| Blocks | MDD-021 to MDD-025 | 5 | 0 | 0 |
| Comparing | MDD-026 to MDD-034, MDD-044 to MDD-046 | 12 | 0 | 0 |
| Drawing | MDD-035 to MDD-043 | 9 | 0 | 0 |

## Key Findings

None.

## Work Required

### Should Fix
1. Run the tests in CI once Claude Code can be installed there without cost to the other jobs.
