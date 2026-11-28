// PreToolUse gate: block issue creation until every template of the target repo was read this session.

import { findIssueCreates, ghRepoEnv } from './lib/bash-parse.ts';
import { discover, type DiscoverOk, type DiscoverResult, type Template } from './lib/discover.ts';
import { normalizeRepo, repoFromCwd, resolvePlaceholders } from './lib/repo.ts';
import type { Run } from './lib/run.ts';
import { appendEvents, loadEvents, matchOverride, type StateEvent } from './lib/state.ts';
import { overrideHint, templateKey } from './lib/templates.ts';

export const DISCOVER_TTL_MS = 10 * 60 * 1000;

export interface HookInput {
  session_id: string;
  cwd: string;
  hook_event_name?: string;
  tool_name?: string;
  tool_input?: Record<string, unknown>;
  prompt?: string;
}

export interface Deps {
  run: Run;
  now: () => number;
  stateDir: string;
}

export type GateDecision = { decision: 'deny'; reason: string } | { decision: 'context'; context: string } | null;

/** Build a deny; every deny goes through here so the override hint is always present. */
export function deny(body: string, repo: string | null): GateDecision {
  return { decision: 'deny', reason: `${body}\n\n${overrideHint(repo)}` };
}

/** A gated create found in the tool call, with its unresolved repo hint. */
interface Create {
  repoHint: string | null;
}

/** Detect gated issue creates in a PreToolUse call. */
export function detectCreates(input: HookInput): Create[] {
  const name = input.tool_name ?? '';
  const ti = input.tool_input ?? {};
  if (name === 'Bash') {
    const cmd = typeof ti.command === 'string' ? ti.command : '';
    return findIssueCreates(cmd).map((c) => ({ repoHint: c.repo }));
  }
  const mcp = name.match(/^mcp__.*github.*__(create_issue|issue_write)$/);
  if (!mcp) return [];
  if (mcp[1] === 'issue_write' && String(ti.method ?? '').toLowerCase() !== 'create') return [];
  const owner = typeof ti.owner === 'string' ? ti.owner : null;
  const repo = typeof ti.repo === 'string' ? ti.repo : null;
  return [{ repoHint: owner && repo ? `${owner}/${repo}` : null }];
}

/** Resolve a create's target repo: explicit/-R, then GH_REPO, then gh repo view / git remote in cwd. */
async function resolveTarget(c: Create, input: HookInput, run: Run): Promise<string | null> {
  const fromCwd = () => repoFromCwd(input.cwd, run);
  if (c.repoHint) return resolvePlaceholders(c.repoHint, async () => {
    const cmd = typeof input.tool_input?.command === 'string' ? input.tool_input.command : '';
    return normalizeRepo(ghRepoEnv(cmd)) ?? (await fromCwd());
  });
  return fromCwd();
}

/** Discovery with a 10-minute per-session cache (successful results only). */
async function cachedDiscover(repo: string, input: HookInput, deps: Deps, events: StateEvent[]): Promise<DiscoverResult> {
  const now = deps.now();
  const lower = repo.toLowerCase();
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i];
    if (e.t === 'discover' && e.repo.toLowerCase() === lower && now - e.ts < DISCOVER_TTL_MS) return e.result;
  }
  const result = await discover(repo, input.cwd, deps.run);
  if (result.ok) appendEvents(deps.stateDir, input.session_id, [{ t: 'discover', repo, ts: now, result }]);
  return result;
}

/** Ready-to-run read instruction for a template. */
export function readCommand(t: Template, d: DiscoverOk): string {
  if (d.source === 'local' && d.localRoot) return `Read ${d.localRoot}/${t.path}`;
  return `gh api -H "Accept: application/vnd.github.raw" repos/${t.repo}/contents/${t.path}`;
}

/** Consume a matching user override, if any, and return the allow note. */
function useOverride(repo: string | null, input: HookInput, deps: Deps, events: StateEvent[]): GateDecision {
  const ov = matchOverride(events, repo);
  if (!ov) return null;
  const ev: StateEvent = { t: 'consume', id: ov.id, ts: deps.now() };
  appendEvents(deps.stateDir, input.session_id, [ev]);
  events.push(ev);
  return {
    decision: 'context',
    context: `issue-template-gate: the user overrode the template check for this issue create${repo ? ` on ${repo}` : ''} (one use). Still follow a template if one fits.`,
  };
}

/** Decide for one resolved target repo. */
async function decideOne(repo: string, input: HookInput, deps: Deps, events: StateEvent[]): Promise<GateDecision> {
  const ov = useOverride(repo, input, deps, events);
  if (ov) return ov;

  const d = await cachedDiscover(repo, input, deps, events);
  if (!d.ok) {
    return deny(
      `Issue creation blocked by issue-template-gate: could not discover the issue templates for ${repo}.\nCause: ${d.error}\nThe gate fails closed; only the user can override it.`,
      repo,
    );
  }
  if (d.templates.length === 0) return null;

  const read = new Set(events.filter((e) => e.t === 'read').map((e) => templateKey((e as { repo: string }).repo, (e as { path: string }).path)));
  const missing = d.templates.filter((t) => !read.has(templateKey(t.repo, t.path)));
  const from = d.source === 'org' ? ` (inherited from ${d.templates[0].repo})` : '';

  if (missing.length === 0) {
    return {
      decision: 'context',
      context:
        `issue-template-gate: all ${d.templates.length} issue template(s) for ${repo}${from} were read. ` +
        'Use the best-fitting template: keep its headings/sections (YAML forms: one `### <label>` per field, fill every required field), ' +
        "and apply its labels, assignees, and title prefix. If none fits and config.yml sets blank_issues_enabled: false, ask the user.",
    };
  }

  const lines = missing.map((t) => `  - ${t.path}: ${readCommand(t, d)}`).join('\n');
  return deny(
    `Issue creation blocked by issue-template-gate: ${missing.length} of ${d.templates.length} issue template(s) for ${repo}${from} have not been read this session.\n` +
      `Read each one (including config.yml), pick the best fit (see the file-issue skill), then retry:\n${lines}`,
    repo,
  );
}

/** Gate a PreToolUse call. Returns null to pass through silently. */
export async function gate(input: HookInput, deps: Deps): Promise<GateDecision> {
  const creates = detectCreates(input);
  if (creates.length === 0) return null;

  const events = loadEvents(deps.stateDir, input.session_id);
  const contexts: string[] = [];
  for (const c of creates) {
    const repo = await resolveTarget(c, input, deps.run);
    if (!repo) {
      const ov = useOverride(null, input, deps, events);
      if (ov?.decision === 'context') {
        contexts.push(ov.context);
        continue;
      }
      return deny(
        'Issue creation blocked by issue-template-gate: could not determine the target repository. Pass it explicitly with `-R owner/repo`.',
        null,
      );
    }
    const d = await decideOne(repo, input, deps, events);
    if (d?.decision === 'deny') return d;
    if (d?.decision === 'context') contexts.push(d.context);
  }
  return contexts.length ? { decision: 'context', context: contexts.join('\n') } : null;
}
