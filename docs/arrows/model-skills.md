# Arrow: model-skills

The `determine-model` and `determine-effort` skills and their three reference files: pick a model alias and an effort level for delegated Claude work, and emit the snippet that applies each for the consumer.

## Status

**MAPPED** — not yet audited (git SHA `null`). Specs describe the intended routing rules; `[x]` marks what the skills and references already say. Twelve `[ ]` specs record where the plugin files have not caught up. The LLD's one Open Question is the unverified platform claims in effort-levels.md. The plugin is Markdown only: no code, no tests.

## References

### HLD
- docs/high-level-design.md

### LLD
- docs/intent/model-skills/model-skills-design.md

### EARS
- docs/intent/model-skills/model-skills-specs.md (51 specs: 39 `[x]`, 12 `[ ]`, 0 `[D]`)

### Tests
- none (skill instructions and reference data only)

### Code
- plugins/model-skills/skills/determine-model/SKILL.md
- plugins/model-skills/skills/determine-effort/SKILL.md
- plugins/model-skills/references/model-routing.md
- plugins/model-skills/references/effort-levels.md
- plugins/model-skills/references/task-signals.md

## Architecture

**Purpose:** Make delegation cheap by default and escalate only when needed, while respecting any model or effort the user named.

**Key Components:**
1. `determine-model` (SKILL.md:10-51): explicit choice, read references, alias tier table, per-consumer application, Fable/alias/unreadable fallbacks, chain to determine-effort.
2. `determine-effort` (SKILL.md:10-55): explicit choice, read references, level rules, per-consumer application, `ultracode` caveats, env-var precedence.
3. References: tiers with IDs and prices (model-routing.md:11-16), model × effort matrix (effort-levels.md:20-25), signal table and worked examples (task-signals.md:7-32).

## Spec Coverage

| Category | Spec IDs | Implemented | Deferred | Gaps |
|----------|----------|-------------|----------|------|
| determine-model | MSK-001 to MSK-016 | 15 | 0 | 1 (MSK-013) |
| determine-effort | MSK-017 to MSK-037 | 21 | 0 | 0 |
| Reference data | MSK-038, MSK-044, MSK-049 | 2 | 0 | 1 (MSK-044) |
| Haiku effort floor | MSK-039, MSK-042 | 0 | 0 | 2 |
| Table placement | MSK-040, MSK-043 | 0 | 0 | 2 |
| determine-effort inputs | MSK-041 | 0 | 0 | 1 |
| Explicit effort | MSK-045, MSK-046 | 1 | 0 | 1 (MSK-046) |
| Escalation | MSK-047, MSK-048, MSK-051 | 0 | 0 | 3 |
| README | MSK-050 | 0 | 0 | 1 |

**Summary:** 39 of 51 active specs implemented; 12 gaps; 0 deferred.

## Key Findings

1. **haiku + low reachable for Workflow stages and batches.** determine-model/SKILL.md:42 (haiku for mechanical stages) plus determine-effort/SKILL.md:44 (low for mechanical stages) break the haiku floor in effort-levels.md:11 and determine-effort/SKILL.md:30; model-routing.md:31's batch rule has no carve-out (MSK-039, MSK-042).
2. **Skills restate routing tables.** determine-model/SKILL.md:25-30 (tiers) and determine-effort/SKILL.md:27-32 (levels) duplicate the references; README.md:19 says "the only place the routing tables live" without separating the consumer tables, which belong in the skills (MSK-040, MSK-043).
3. **Fable fallback omits the effort.** determine-model/SKILL.md:47 says `opus`; model-routing.md:37-43 says `opus` / `xhigh` (MSK-013). determine-effort does not read model-routing.md, where that effort lives (MSK-041).
4. **Model IDs, generation names and prices** at model-routing.md:13-16, the "2.5x Opus" ratio at model-routing.md:32, and generation names at effort-levels.md:3,12 (MSK-044).
5. **"Always pass `--effort`"** (effort-levels.md:3) is unscoped; it holds for CLI launches only (MSK-046).
6. **Escalation steps disagree.** effort-levels.md:13 sends `low` failures to `high`; determine-effort/SKILL.md:28 states only `medium` → `high`; model-routing.md:31 reruns `low` batch failures at `high` (MSK-047, MSK-048, MSK-051).
7. **README Workflow row** lacks the `xhigh` translation (MSK-050).

## Work Required

### Must Fix
1. Add the haiku carve-out to the Workflow effort row and the batch rule (MSK-039, MSK-042).
2. Make determine-model's Fable fallback `opus` / `xhigh` and have determine-effort read model-routing.md (MSK-013, MSK-041).

### Should Fix
3. Remove the tier table and effort list from the skills; reword README.md:19 (MSK-040, MSK-043).
4. Escalate one level per failure in determine-effort, effort-levels.md and the batch rule (MSK-047, MSK-048, MSK-051).
5. Remove model IDs, generation names, prices and price ratios from the references (MSK-044).

### Nice to Have
6. Scope effort-levels.md:3 to CLI launches (MSK-046); add "use `xhigh`" to README.md:26 (MSK-050).
7. Verify the platform claims in effort-levels.md (LLD Open Question 1).
