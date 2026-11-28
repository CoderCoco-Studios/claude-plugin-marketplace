// PreToolUse gate: block issue creation until every template of the target repo was read this session.

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { findIssueCreates, ghRepoEnv, type GraphqlCall } from './lib/bash-parse.ts';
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
export interface Create {
  repoHint: string | null;
  /** GraphQL node id of the target repo (`gh api graphql` createIssue). */
  repositoryId?: string;
}

function readText(cwd: string, file: string | null): string | null {
  if (!file || file === '-') return null;
  try {
    return readFileSync(resolve(cwd, file), 'utf8');
  } catch {
    return null;
  }
}

const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);

/**
 * Inspect a `gh api graphql` call: is it a createIssue mutation, and what repo hints does it carry?
 * Query text comes from -f/-F query=..., -F query=@file, or --input JSON; when none of those is
 * readable (e.g. a heredoc on stdin) the whole command text is searched instead.
 */
export function graphqlCreate(g: GraphqlCall, cwd: string): Create | null {
  const texts: string[] = [];
  let vars: Record<string, unknown> = { ...g.vars };
  if (g.query) texts.push(g.query);
  const qf = readText(cwd, g.queryFile);
  if (qf) texts.push(qf);
  const input = readText(cwd, g.inputFile);
  if (input) {
    try {
      const body = JSON.parse(input) as { query?: unknown; variables?: Record<string, unknown> };
      if (typeof body.query === 'string') texts.push(body.query);
      if (body.variables && typeof body.variables === 'object') vars = { ...body.variables, ...vars };
    } catch {
      texts.push(input);
    }
  }
  const text = texts.length ? texts.join('\n') : g.commandText;
  if (!/\bcreateIssue\b/.test(text)) return null;

  const nested = vars.input && typeof vars.input === 'object' ? (vars.input as Record<string, unknown>) : {};
  const repositoryId =
    str(vars.repositoryId) ?? str(nested.repositoryId) ?? str(vars.repoId) ?? text.match(/repositoryId\s*:\s*\\?"([^"\\]+)\\?"/)?.[1];
  if (repositoryId) return { repoHint: null, repositoryId };
  const owner = str(vars.owner);
  const name = str(vars.name) ?? str(vars.repo) ?? str(vars.repository);
  return { repoHint: owner && name ? `${owner}/${name}` : null };
}

/** Detect gated issue creates in a PreToolUse call. */
export function detectCreates(input: HookInput): Create[] {
  const name = input.tool_name ?? '';
  const ti = input.tool_input ?? {};
  if (name === 'Bash') {
    const cmd = typeof ti.command === 'string' ? ti.command : '';
    const out: Create[] = [];
    for (const c of findIssueCreates(cmd)) {
      if (c.via !== 'gh-graphql') out.push({ repoHint: c.repo });
      else if (c.graphql) {
        const g = graphqlCreate(c.graphql, input.cwd);
        if (g) out.push(g);
      }
    }
    return out;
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
  // A repositoryId names the repo exactly; if it cannot be resolved, do not guess from cwd.
  if (c.repositoryId) return repoFromNodeId(c.repositoryId, run);
  const fromCwd = () => repoFromCwd(input.cwd, run);
  if (c.repoHint) return resolvePlaceholders(c.repoHint, async () => {
    const cmd = typeof input.tool_input?.command === 'string' ? input.tool_input.command : '';
    return normalizeRepo(ghRepoEnv(cmd)) ?? (await fromCwd());
  });
  return fromCwd();
}

/** Resolve a GraphQL repository node id to `owner/repo` via `gh api graphql`. */
export async function repoFromNodeId(id: string, run: Run): Promise<string | null> {
  const r = await run([
    'gh', 'api', 'graphql',
    '-f', 'query=query($id: ID!) { node(id: $id) { ... on Repository { nameWithOwner } } }',
    '-f', `id=${id}`,
    '--jq', '.data.node.nameWithOwner',
  ]);
  return r.code === 0 ? normalizeRepo(r.stdout.trim()) : null;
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
  if (!d.ok && d.repoMissing) {
    return deny(
      `Issue creation blocked by issue-template-gate: ${d.error}\nCheck the repo name, and that gh is authenticated with access to it. The gate fails closed; only the user can override it.`,
      repo,
    );
  }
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
        'Issue creation blocked by issue-template-gate: could not determine the target repository. ' +
          (c.repositoryId
            ? `The repositoryId \`${c.repositoryId}\` could not be resolved to a repository; check it, or pass \`owner\`/\`name\` variables instead.`
            : 'Pass it explicitly: `-R owner/repo` for gh issue create, or `owner`/`name` variables (or a resolvable `repositoryId`) for a gh api graphql createIssue mutation.'),
        null,
      );
    }
    const d = await decideOne(repo, input, deps, events);
    if (d?.decision === 'deny') return d;
    if (d?.decision === 'context') contexts.push(d.context);
  }
  return contexts.length ? { decision: 'context', context: contexts.join('\n') } : null;
}
