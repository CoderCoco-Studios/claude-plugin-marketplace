---
parent: high-level-design
prefix: MSK
---

# model-skills

## Context and Design Philosophy

The `model-skills` plugin (`plugins/model-skills/`, version 0.1.0 at `.claude-plugin/plugin.json:4`) answers two questions Claude faces whenever it delegates work to another Claude worker: which model, and which reasoning-effort level. It has two skills and three reference files, and no code:

- `skills/determine-model/SKILL.md` returns a model alias (`haiku`, `sonnet`, `opus`, `fable`) and the snippet that applies it for the consumer.
- `skills/determine-effort/SKILL.md` returns an effort level (`low`, `medium`, `high`, `xhigh`, `max`, `ultracode`) and its snippet.
- `references/model-routing.md` (tiers, decision procedure, tie-breakers, Fable fallback), `references/effort-levels.md` (levels, model × effort starting matrix, `ultracode`, precedence), and `references/task-signals.md` (signal-to-route table and worked examples).

The skill files are the implementation. Consumers are the Agent tool, Workflow `agent()`, wmux `fanout_start` and `remote_spawn`, and the `claude` CLI (README.md:21-29).

Guiding principles stated in the files:

- **Cheapest model that reliably finishes** (determine-model/SKILL.md:8, model-routing.md:3).
- **The user's explicit choice always wins** (determine-model/SKILL.md:12, determine-effort/SKILL.md:12, model-routing.md:22, README.md:34).
- **Tune effort before switching model** (determine-effort/SKILL.md:34, model-routing.md:30).
- **Aliases, not model IDs**, so routing tracks the current generation (determine-model/SKILL.md:32, model-routing.md:18). The references carry aliases only, with no model IDs or prices (MSK-044); model-routing.md:11-16 still lists both.
- **References are the single source of truth** for the model-tier, effort-level, and task-signal tables (MSK-040). The per-consumer application tables belong in the skills, because how to apply a choice is skill behavior, not routing data. Today the skills still restate the tier table (determine-model/SKILL.md:25-30) and the effort levels (determine-effort/SKILL.md:27-32), and README.md:19 calls the references "the only place the routing tables live" without that distinction (MSK-043).
- **Haiku never runs at `low`** (effort-levels.md:11, determine-effort/SKILL.md:30). The floor holds wherever `low` is suggested, including mechanical Workflow stages and batch first passes (MSK-039, MSK-042).
- **Escalate one step at a time**: a failed run reruns at the next effort level, `low` → `medium` → `high` → `xhigh` (MSK-047, MSK-048).
- **Heuristic, not authority.** task-signals.md:3 labels the signal table as the plugin's own judgment, not an Anthropic taxonomy.

## Skill flow

Both skills share one shape: Step 1 honor an explicit choice and skip to Step 4; Step 2 read references; Step 3 classify; Step 4 apply for the consumer; Step 5 fallbacks and caveats; then return the value and a ready-to-paste snippet.

| Step | determine-model | determine-effort |
|------|-----------------|------------------|
| 1 | SKILL.md:10-12 | SKILL.md:10-12 |
| 2 References | `model-routing.md`, `task-signals.md` from `${CLAUDE_PLUGIN_ROOT}/references/`, else `${CLAUDE_SKILL_DIR}/../../references/` (16-19) | `effort-levels.md`, `task-signals.md`, and `model-routing.md` for the Fable-fallback effort (MSK-041; today only the first two, 16-19), same fallback. Needs the model first (21). |
| 3 Classify | Alias table (25-30); unsure → cheaper; escalate on failure; alias not ID (32) | Default `medium`; `high`, `xhigh`, `low` (never on haiku), `max` (user only), `ultracode` (27-32); escalate one level per failure (MSK-047); effort before model (34) |
| 4 Apply | Consumer table (36-43) | Consumer table (38-45) |
| 5 Fallbacks | Fable fails → `opus` at `xhigh` (MSK-013; today 47 says only `opus`); alias rejected → drop override; unreadable refs → `sonnet` (47-49). Then run determine-effort (51). | `ultracode` caveats (49-51); `CLAUDE_CODE_EFFORT_LEVEL` overrides `--effort` (52); unreadable refs → `medium` (53). |

## Consumer application

| Consumer | Model (determine-model) | Effort (determine-effort) |
|----------|-------------------------|---------------------------|
| wmux `fanout_start` | Per-task `agents: [{agent: "claude", model, effort}]`, index-aligned with `titles`. `roles`/`preset` pick from operator bindings, so the alias is unused; at most one of `roles`/`preset`/`agents` (38) | Same entry; effort must match `^[a-z]{1,16}$`; non-Claude agents ignore it with a warning; `ultracode` valid with `agent: "claude"` (40) |
| wmux `remote_spawn` | Cannot be set; use `fanout_start` or a CLI launch and tell the user (39) | Cannot be set; same advice (41) |
| `claude` CLI | `claude --model <alias> --effort <level>` (40) | Same; `--effort` always passed explicitly (MSK-045); `ultracode` valid (42) |
| Agent tool | `model: "<alias>"`; omit to inherit (41) | `effort: "<level>"`, `low`..`max`, `ultracode` → `xhigh`; may be omitted (inherit) for trivial spawns (43) |
| Workflow `agent()` | `opts.model`; omit to inherit; per stage only when the tier differs, `haiku`/`sonnet` for mechanical stages (42) | `opts.effort`, `low`..`max`, `ultracode` → `xhigh`; `low` for mechanical stages, but `medium`+ when the stage runs on `haiku` (44; carve-out is MSK-039) |
| Anything else | Consumer's own option, else state the alias in the prompt (43) | Consumer's own option, else say effort cannot be set (45) |

README.md:23-29 restates this table in short form. Its Workflow row says "no `ultracode`" without the "use `xhigh`" the Agent tool row has (MSK-050).

Explicit effort differs by consumer. A CLI launch always carries `--effort`, since the CLI default varies by source and an unstated level is unpredictable. The Agent tool may omit `effort` for trivial spawns and inherit the session level. effort-levels.md:3 says "Always pass `--effort` explicitly" without scoping it to the CLI (MSK-046).

## Reference data

### Model tiers (model-routing.md:11-16)

| Alias | Role |
|-------|------|
| `haiku` | Simple, mechanical, well-specified |
| `sonnet` | Most work; default |
| `opus` | Complex: unclear root cause, many interacting files |
| `fable` | Most complicated: architecture, security-critical, long-horizon |

The references name models by alias only (MSK-044): no model IDs, generation names, prices, or price-derived ratios. model-routing.md:11-16 lists IDs, generation names and prices, effort-levels.md:3 and 12 name generations, and model-routing.md:32 compares Fable to Opus as "2.5x"; all are to be removed.

### Effort starting matrix (effort-levels.md:20-25)

| Model | Typical starting effort |
|-------|-------------------------|
| haiku | medium (never low) |
| sonnet | medium; high for multi-file |
| opus | high; xhigh for long-running |
| fable | high; xhigh for long-horizon |

determine-effort/SKILL.md:27 gives `medium` as the default; the matrix starts opus and fable at `high`. SKILL.md:21 ("the starting effort depends on it") is what reconciles the two.

### Precedence (effort-levels.md:33-35)

`CLAUDE_CODE_EFFORT_LEVEL` > `--effort` > settings `effortLevel`.

### Fable fallback (model-routing.md:35-43)

Retry the task on `opus` at `xhigh` using the consumer's mechanism and tell the user (MSK-013). The effort is part of the fallback, so determine-effort reads model-routing.md too (MSK-041). model-routing.md:37-43 states this per consumer; determine-model/SKILL.md:47 says only "relaunch with `opus`".

### Escalation (MSK-047, MSK-048)

A failed run reruns one effort level higher: `low` → `medium` → `high` → `xhigh`. `max` is never an escalation target (MSK-024). Batch reruns follow the same rule, so failures from a `low` first pass rerun at `medium` (MSK-051); model-routing.md:31 says `high`. determine-effort/SKILL.md:28 states only the `medium` → `high` step; effort-levels.md:13 makes `high` the target for both `low` and `medium` failures.

## Decisions & Alternatives

| Decision | Chosen | Alternatives Considered | Rationale |
|----------|--------|------------------------|-----------|
| Two skills | Separate determine-model and determine-effort, chained | One combined routing skill | [inferred] Callers often fix one and route the other; Step 1 of each honors a partial explicit choice. |
| Data placement | Model-tier, effort-level, and task-signal tables in `references/`; per-consumer application tables in the skills | Every table, consumer tables included, in `references/` | One source of truth for routing data (README.md:19, SKILL.md:8 of each skill). How to apply a choice is skill behavior and reads best inside the step that applies it. |
| Reference path | `${CLAUDE_PLUGIN_ROOT}` first, `${CLAUDE_SKILL_DIR}/../../` fallback | Plugin root only | [inferred] Works when the skill is loaded outside the plugin harness. |
| Default when unsure | `sonnet` / `medium` | `opus` / `high` | Stated at model-routing.md:24 and README.md:33. [inferred] Cost. |
| Tie rule | Cheaper of two candidates, escalate on failure | More capable of two | Stated at determine-model/SKILL.md:32 and task-signals.md:17. |
| `ultracode` scope | CLI and `fanout_start` only; `xhigh` elsewhere | Pass through everywhere | Stated at determine-effort/SKILL.md:51: the Agent tool and Workflow do not accept it. |
| Unsettable consumers | Say so and suggest another launch path | Put the choice in prompt text | Stated at determine-model/SKILL.md:39: prompt text does not change the remote worker's model. |
| Model IDs and prices in references | Aliases only | Keep IDs and prices with a refresh note | IDs and prices go stale with each release, and aliases already track the current generation; a refresh note depends on someone acting on it. |
| Unreadable references | `sonnet` / `medium` | Stop and ask | Stated at determine-model/SKILL.md:49, determine-effort/SKILL.md:53. |
| haiku and `low` | Never `low` on haiku, including mechanical Workflow stages and batch first passes | Read "low for mechanical stages" as meant for sonnet stages only | At `low`, Haiku skips verification checks (effort-levels.md:11); a carve-out stated at each `low` suggestion keeps the floor from being lost when the two skills are combined. |
| Fable fallback effort | `opus` at `xhigh` | `opus` at the original effort | Fable work is the hardest tier; dropping a model tier without raising effort under-provisions the retry. |
| Fable-fallback source | determine-effort reads `model-routing.md` | Correct model-routing.md:3 so it no longer claims determine-effort as a consumer | The fallback effort lives in model-routing.md, and determine-effort is the skill that sets effort. |
| Explicit effort | Always explicit on CLI launches; Agent tool may omit for trivial spawns | Always explicit on every consumer | The CLI default varies by source; the Agent tool inherits the session level, and its own guidance discourages setting effort speculatively. |
| Escalation | One effort level per failure, `low` → `medium` → `high` → `xhigh` | Escalate only after a `medium` run fails | Each step is the cheapest retry that adds capability; skipping a level pays for more than the failure showed was needed. |
| Batch reruns | One level above the first pass (`low` → `medium`) | Batch is an exception that reruns at `high` | One escalation rule everywhere; a batch failure is no stronger evidence of difficulty than a single-task failure. |
| Scope of aliases only | Also drop generation names and price-derived comparisons | Keep generation names such as Haiku 5.5 | Generation names and price ratios go stale with each release just as IDs and prices do. |
| Overlapping signal rows | Cheaper row wins, stated next to the table (task-signals.md:17) | Redraw the rows so none overlap | Overlaps (service-wide rename vs multi-file refactor; PR feedback vs code review) are judgment calls the cheaper-wins rule already settles, with escalation as the backstop. |

## Open Questions & Future Decisions

### Deferred

1. **Unverified platform claims in effort-levels.md**, to be verified in the code change that implements these specs: Sonnet's default effort differing between Claude Code and the API (3), `max` rejected as `effortLevel` in settings (15), `ultracode` absent from local `claude --help` (29), and `ultracode` pinned to v2.1.203+ (29, determine-effort/SKILL.md:50).

## References

- Skills: `plugins/model-skills/skills/determine-model/SKILL.md`, `plugins/model-skills/skills/determine-effort/SKILL.md`
- Reference data: `plugins/model-skills/references/model-routing.md`, `plugins/model-skills/references/effort-levels.md`, `plugins/model-skills/references/task-signals.md`
- Docs: `plugins/model-skills/README.md`
- Specs: [model-skills-specs.md](model-skills-specs.md)
- External: Claude Code model-config docs, Claude effort docs, cost/intelligence guidance (links at model-routing.md:7, effort-levels.md:5)
