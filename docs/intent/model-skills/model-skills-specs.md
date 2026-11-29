# model-skills Specs

Specs for the `model-skills` plugin: the skills `determine-model` (`plugins/model-skills/skills/determine-model/SKILL.md`) and `determine-effort` (`plugins/model-skills/skills/determine-effort/SKILL.md`) and the reference files under `plugins/model-skills/references/`. The skill files are the implementation; each spec describes what a skill instructs Claude to do. Design: [model-skills-design.md](model-skills-design.md).

## determine-model: choosing

- [x] **MSK-001**: When the user or the repo's instructions (such as CLAUDE.md) name a model for the delegated work, the `determine-model` skill shall use exactly that model and skip classification.
- [x] **MSK-002**: The `determine-model` skill shall read `model-routing.md` and `task-signals.md` from `${CLAUDE_PLUGIN_ROOT}/references/`, falling back for each file to `${CLAUDE_SKILL_DIR}/../../references/`.
- [x] **MSK-003**: The `determine-model` skill shall classify the delegated task against the signal table in `task-signals.md` and choose `haiku` for simple, mechanical, well-specified work, `sonnet` for most work, `opus` for complex work (unclear root cause, many interacting files, review or audit), and `fable` for the most complicated work (architecture, security-critical, long-horizon).
- [x] **MSK-004**: When the `determine-model` skill cannot tell which model tier fits the task, it shall choose `sonnet`.
- [x] **MSK-005**: When the `determine-model` skill is unsure between two model tiers, it shall choose the cheaper one and rely on escalation if the worker fails.
- [x] **MSK-006**: The `determine-model` skill shall return a model alias (`haiku`, `sonnet`, `opus`, or `fable`), never a full model ID.

## determine-model: applying

- [x] **MSK-007**: When the consumer of a `determine-model` choice is the Agent tool, the skill shall set `model: "<alias>"`, and omitting it shall mean inheriting the parent session's model.
- [x] **MSK-008**: When the consumer of a `determine-model` choice is a Workflow `agent()` call, the skill shall set `opts.model`, and shall set it per stage only when that stage's tier differs from the main-loop model.
- [x] **MSK-009**: When the consumer of a `determine-model` choice is wmux `fanout_start`, the skill shall set the model in a per-task `agents` entry `{agent: "claude", model, effort}` index-aligned with `titles`, and shall note that `roles` or `preset` pick the model from operator bindings instead and that only one of `roles`, `preset`, and `agents` may be given.
- [x] **MSK-010**: When the consumer of a `determine-model` choice is wmux `remote_spawn`, the skill shall tell the user the model cannot be set there and suggest `fanout_start` or a `claude` CLI launch when the model matters.
- [x] **MSK-011**: When the consumer of a `determine-model` choice is a `claude` CLI launch, the skill shall apply it as `claude --model <alias> --effort <level>`.
- [x] **MSK-012**: When the consumer of a `determine-model` choice is not one the skill lists, the skill shall use that consumer's own model option, or, if it has none, state the chosen alias in the task prompt.

## determine-model: fallbacks

- [ ] **MSK-013**: If a delegated launch on `fable` fails (a consent or usage-credit error, or the worker never starts), then the `determine-model` skill shall relaunch the task on `opus` at effort `xhigh`, using the consumer's own mechanism, and tell the user.
- [x] **MSK-014**: If a harness rejects the model alias chosen by `determine-model`, then the skill shall drop the model override so the call inherits the session model, and say so.
- [x] **MSK-015**: If the `determine-model` skill cannot read its reference files, then it shall choose `sonnet`.
- [x] **MSK-016**: When the `determine-model` skill finishes, it shall return the alias and a ready-to-paste snippet for the consumer, and then run `determine-effort` for the matching effort level.

## determine-effort: choosing

- [x] **MSK-017**: When the user or the repo's instructions (such as CLAUDE.md) name an effort level for the delegated work, the `determine-effort` skill shall use exactly that level and skip classification.
- [x] **MSK-018**: The `determine-effort` skill shall read `effort-levels.md` and `task-signals.md` from `${CLAUDE_PLUGIN_ROOT}/references/`, falling back for each file to `${CLAUDE_SKILL_DIR}/../../references/`.
- [x] **MSK-019**: The `determine-effort` skill shall determine the worker's model (via `determine-model`) before choosing an effort level, and start from the model × effort matrix in `effort-levels.md`.
- [x] **MSK-020**: The `determine-effort` skill shall choose `medium` by default, for routine implementation, bug fixes, and tests.
- [x] **MSK-021**: The `determine-effort` skill shall choose `high` for multi-file work, debugging, review, and audit, and as the escalation target when a `medium` run fails.
- [x] **MSK-022**: The `determine-effort` skill shall choose `xhigh` for agentic work expected to run longer than 30 minutes and for the hardest tasks.
- [x] **MSK-023**: The `determine-effort` skill shall choose `low` only for trivial mechanical edits, and never when the worker's model is `haiku`.
- [x] **MSK-024**: The `determine-effort` skill shall not choose `max` unless the user asks for it.
- [x] **MSK-025**: When a delegated task needs more capability, the `determine-effort` skill shall raise effort before recommending a bigger model.
- [x] **MSK-026**: The `determine-effort` skill shall choose `ultracode` only for substantive, multi-phase, orchestrated work on an `opus` or `fable` worker.

## determine-effort: applying

- [x] **MSK-027**: Where the consumer of a `determine-effort` choice is the Agent tool or a Workflow `agent()` call, the skill shall translate `ultracode` to `xhigh`; `ultracode` shall be passed only to `claude` CLI launches and wmux `fanout_start` entries with `agent: "claude"`.
- [x] **MSK-028**: If a `claude` CLI or wmux launch fails on `--effort ultracode`, then the `determine-effort` skill shall relaunch it with `--effort xhigh`.
- [x] **MSK-029**: When the consumer of a `determine-effort` choice is the Agent tool, the skill shall set `effort: "<level>"` to one of `low`, `medium`, `high`, `xhigh`, `max`, and shall not set it speculatively for trivial spawns.
- [x] **MSK-030**: When the consumer of a `determine-effort` choice is a Workflow `agent()` call, the skill shall set `opts.effort` to one of `low`, `medium`, `high`, `xhigh`, `max`, reserving the higher levels for the hardest verify or judge stages.
- [x] **MSK-031**: When the consumer of a `determine-effort` choice is wmux `fanout_start`, the skill shall set the effort in the task's `agents` entry with a value matching `^[a-z]{1,16}$`, and shall note that non-Claude agents ignore it with a warning and that `roles` or `preset` pick the level from operator bindings instead.
- [x] **MSK-032**: When the consumer of a `determine-effort` choice is wmux `remote_spawn`, the skill shall tell the user the effort cannot be set there and suggest `fanout_start` or a `claude` CLI launch when effort matters.
- [x] **MSK-033**: When the consumer of a `determine-effort` choice is a `claude` CLI launch, the skill shall apply it as `--effort <level>`.
- [x] **MSK-034**: When the consumer of a `determine-effort` choice has no effort option, the skill shall say that effort cannot be set there rather than invent a flag.

## determine-effort: caveats and fallbacks

- [x] **MSK-035**: When effort routing for a `claude` CLI launch seems ignored, the `determine-effort` skill shall point out that the `CLAUDE_CODE_EFFORT_LEVEL` environment variable overrides `--effort`.
- [x] **MSK-036**: If the `determine-effort` skill cannot read its reference files, then it shall choose `medium`.
- [x] **MSK-037**: When the `determine-effort` skill finishes, it shall return the level and a ready-to-paste snippet for the consumer.

## Reference data

- [x] **MSK-038**: The `task-signals.md` reference shall state that its signal table is the plugin's own judgment and not an Anthropic taxonomy.
- [ ] **MSK-044**: The `references/` files shall name models by alias only (`haiku`, `sonnet`, `opus`, `fable`) and shall not contain model IDs, generation names (such as Haiku 5.5), per-token prices, or price-derived comparisons between models.
- [x] **MSK-049**: The `task-signals.md` reference shall state, next to the signal table, that when a task matches more than one row the cheaper row applies.

## Haiku effort floor

- [ ] **MSK-039**: When `determine-model` routes a mechanical Workflow `agent()` stage to `haiku`, the `determine-effort` skill shall set that stage's effort to `medium` or higher, not `low`.
- [ ] **MSK-042**: Where the `model-routing.md` reference advises running a batch's first pass at `low` effort, it shall state that a batch running on `haiku` starts at `medium` instead.

## Table placement

- [ ] **MSK-040**: The model-tier, effort-level, and task-signal tables shall appear only in the `references/` files, with the skills pointing to them rather than restating them; the per-consumer application tables (Agent tool, Workflow, `claude` CLI, wmux) shall remain in the skills.
- [ ] **MSK-043**: The model-skills README shall describe `references/` as the home of the model-tier, effort-level, and task-signal tables, and shall state that the per-consumer application tables live in the skills.

## determine-effort: inputs

- [ ] **MSK-041**: The `determine-effort` skill shall read `model-routing.md` alongside `effort-levels.md` and `task-signals.md`, from `${CLAUDE_PLUGIN_ROOT}/references/` with the `${CLAUDE_SKILL_DIR}/../../references/` fallback, so it can apply the Fable-fallback effort.

## Explicit effort

- [x] **MSK-045**: When the consumer of a `determine-effort` choice is a `claude` CLI launch, the skill shall always pass `--effort <level>` explicitly and never leave the level to the CLI default.
- [ ] **MSK-046**: The `effort-levels.md` reference shall require an explicit `--effort` on every `claude` CLI launch, and shall state that an Agent tool spawn may omit `effort` for trivial work.

## Escalation

- [ ] **MSK-047**: When a delegated run fails at a given effort level, the `determine-effort` skill shall rerun it one effort step higher (`low` → `medium` → `high` → `xhigh`), not skip a step.
- [ ] **MSK-048**: The `effort-levels.md` reference shall give each level's escalation target as the next level up (`low` → `medium` → `high` → `xhigh`).
- [ ] **MSK-051**: Where the `model-routing.md` reference describes rerunning a batch's failures, it shall rerun them one effort level above the first pass (`medium` after a `low` first pass), not at `high`.

## README

- [ ] **MSK-050**: The model-skills README's Workflow `agent()` consumer row shall state that `ultracode` is not accepted and `xhigh` is used instead, matching the Agent tool row.
