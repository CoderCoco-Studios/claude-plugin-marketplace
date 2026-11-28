// gate / track / override and main.runHook end-to-end through stdin-shaped JSON.

import { expect, test } from 'bun:test';
import { realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { detectCreates, gate, type Deps, type HookInput } from '../src/gate.ts';
import { defaultRun, type Run } from '../src/lib/run.ts';
import { overrideHint } from '../src/lib/templates.ts';
import { preToolUseOutput, runHook } from '../src/main.ts';
import { override, parseOverride } from '../src/override.ts';
import { track } from '../src/track.ts';
import { BUG_YML, CONFIG_YML, fail, fakeRun, fixtureRepo, ok, tmp } from './helpers.ts';

const HINT_CORE = 'You cannot do this override yourself.';

const listing = (repo: string, names: string[]) =>
  ok(JSON.stringify(names.map((n) => ({ type: 'file', name: n, path: `.github/ISSUE_TEMPLATE/${n}` }))));

function deps(run: Run, t = { now: 1_000_000 }): Deps {
  return { run, now: () => t.now, stateDir: tmp('itg-state-') };
}

const pre = (command: string, cwd = '/w'): HookInput => ({ session_id: 's1', cwd, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command } });
const post = (tool_name: string, tool_input: Record<string, unknown>, cwd = '/w'): HookInput => ({ session_id: 's1', cwd, hook_event_name: 'PostToolUse', tool_name, tool_input });
const prompt = (text: string): HookInput => ({ session_id: 's1', cwd: '/w', hook_event_name: 'UserPromptSubmit', prompt: text });

const remoteRun = () =>
  fakeRun({ 'gh api repos/cli/cli/contents/.github/ISSUE_TEMPLATE': listing('cli/cli', ['bug_report.md', 'config.yml']) });

test('detectCreates covers Bash and MCP create_issue / issue_write(create)', () => {
  expect(detectCreates(pre('gh issue create -R o/r'))).toEqual([{ repoHint: 'o/r' }]);
  expect(detectCreates(pre('git status'))).toEqual([]);
  const mcp = (tool_name: string, tool_input: Record<string, unknown>) => detectCreates({ session_id: 's', cwd: '/', tool_name, tool_input });
  expect(mcp('mcp__github__create_issue', { owner: 'o', repo: 'r' })).toEqual([{ repoHint: 'o/r' }]);
  expect(mcp('mcp__plugin_github_github__issue_write', { method: 'create', owner: 'o', repo: 'r' })).toEqual([{ repoHint: 'o/r' }]);
  expect(mcp('mcp__github__issue_write', { method: 'update', owner: 'o', repo: 'r' })).toEqual([]);
});

test('unread templates → deny listing each with a read command and the override hint; reads → allow with context', async () => {
  const d = deps(remoteRun());
  const r1 = await gate(pre('gh issue create -R cli/cli --title x'), d);
  expect(r1?.decision).toBe('deny');
  if (r1?.decision !== 'deny') throw new Error();
  expect(r1.reason).toContain('2 of 2 issue template(s) for cli/cli');
  expect(r1.reason).toContain('gh api -H "Accept: application/vnd.github.raw" repos/cli/cli/contents/.github/ISSUE_TEMPLATE/bug_report.md');
  expect(r1.reason).toContain('file-issue skill');
  expect(r1.reason).toContain(overrideHint('cli/cli'));

  await track(post('Bash', { command: 'gh api -H "Accept: application/vnd.github.raw" repos/cli/cli/contents/.github/ISSUE_TEMPLATE/bug_report.md' }), d);
  const r2 = await gate(pre('gh issue create -R cli/cli'), d);
  expect(r2?.decision === 'deny' && r2.reason).toContain('1 of 2');
  expect(r2?.decision === 'deny' && r2.reason).toContain(HINT_CORE);

  await track(post('WebFetch', { url: 'https://github.com/cli/cli/blob/trunk/.github/ISSUE_TEMPLATE/config.yml' }), d);
  const r3 = await gate(pre('gh issue create -R cli/cli'), d);
  expect(r3?.decision).toBe('context');
  // MCP create for the same repo is also allowed now.
  const r4 = await gate({ session_id: 's1', cwd: '/w', tool_name: 'mcp__github__create_issue', tool_input: { owner: 'CLI', repo: 'cli' } }, d);
  expect(r4?.decision).toBe('context');
});

test('discovery is cached for 10 minutes per session', async () => {
  const run = remoteRun();
  const t = { now: 1_000_000 };
  const d = deps(run, t);
  await gate(pre('gh issue create -R cli/cli'), d);
  const n = run.calls.length;
  await gate(pre('gh issue create -R cli/cli'), d);
  expect(run.calls.length).toBe(n);
  t.now += 11 * 60 * 1000;
  await gate(pre('gh issue create -R cli/cli'), d);
  expect(run.calls.length).toBeGreaterThan(n);
});

test('template-less repo → pass through', async () => {
  expect(await gate(pre('gh issue create -R o/r'), deps(fakeRun({ 'gh api repos/o/r': ok('o/r') })))).toBeNull();
});

test('target repo not found / not accessible → deny with reason and override hint', async () => {
  const r = await gate(pre('gh issue create -R o/typo'), deps(fakeRun({})));
  expect(r?.decision).toBe('deny');
  if (r?.decision !== 'deny') throw new Error();
  expect(r.reason).toContain('repo o/typo not found or not accessible (private, or a typo?)');
  expect(r.reason).toContain(overrideHint('o/typo'));
});

const NODE_LOOKUP = 'gh api graphql -f query=query($id: ID!) { node(id: $id) { ... on Repository { nameWithOwner } } }';
const MUTATION = 'mutation($repositoryId: ID!, $title: String!) { createIssue(input: {repositoryId: $repositoryId, title: $title}) { issue { url } } }';

test('gh api graphql createIssue: detected from -f query, --input JSON, -F query=@file, and heredoc stdin', () => {
  const dir = tmp();
  writeFileSync(join(dir, 'q.graphql'), MUTATION);
  writeFileSync(join(dir, 'body.json'), JSON.stringify({ query: MUTATION, variables: { repositoryId: 'R_2' } }));
  const det = (command: string) => detectCreates({ ...pre(command, dir) });
  expect(det(`gh api graphql -f query='${MUTATION}' -f repositoryId=R_1 -f title=t`)).toEqual([{ repoHint: null, repositoryId: 'R_1' }]);
  expect(det('gh api graphql --input body.json')).toEqual([{ repoHint: null, repositoryId: 'R_2' }]);
  expect(det('gh api graphql -F query=@q.graphql -f owner=o -f name=r')).toEqual([{ repoHint: 'o/r' }]);
  expect(det(`gh api graphql --input - <<'EOF'\n{"query":"mutation { createIssue(input:{repositoryId:\\"R_3\\", title:\\"t\\"}) { issue { url } } }"}\nEOF`)).toEqual([{ repoHint: null, repositoryId: 'R_3' }]);
  expect(det(`gh api graphql -f query='mutation { createIssue(input:{title:"t"}) { issue { url } } }'`)).toEqual([{ repoHint: null }]);
  // Non-createIssue GraphQL is not gated.
  expect(det(`gh api graphql -f query='{ viewer { login } }'`)).toEqual([]);
  expect(det(`gh api graphql -f query='mutation { addComment(input:{}) { clientMutationId } }'`)).toEqual([]);
});

test('gh api graphql createIssue: repositoryId resolves via node(id); owner/name vars; cwd fallback', async () => {
  const run = fakeRun({
    [NODE_LOOKUP + ' -f id=R_1']: ok('cli/cli\n'),
    'gh api repos/cli/cli/contents/.github/ISSUE_TEMPLATE': listing('cli/cli', ['config.yml']),
    'gh api repos/o/r/contents/.github/ISSUE_TEMPLATE': listing('o/r', ['bug.yml']),
    'gh repo view': ok('o/r'),
  });
  const d = deps(run);
  const viaId = await gate(pre(`gh api graphql -f query='${MUTATION}' -f repositoryId=R_1 -f title=t`), d);
  expect(viaId?.decision === 'deny' && viaId.reason).toContain('for cli/cli');
  expect(viaId?.decision === 'deny' && viaId.reason).toContain(HINT_CORE);
  const viaVars = await gate(pre(`gh api graphql -f query='mutation { createIssue(input:{title:"t"}) { issue { url } } }' -f owner=cli -f name=cli`), d);
  expect(viaVars?.decision === 'deny' && viaVars.reason).toContain('for cli/cli');
  const viaCwd = await gate(pre(`gh api graphql -f query='mutation { createIssue(input:{title:"t"}) { issue { url } } }'`), d);
  expect(viaCwd?.decision === 'deny' && viaCwd.reason).toContain('for o/r');
});

test('gh api graphql createIssue: unresolvable repositoryId → deny asking for the repo, with hint', async () => {
  const r = await gate(pre(`gh api graphql -f query='${MUTATION}' -f repositoryId=R_bad -f title=t`), deps(fakeRun({ 'gh repo view': ok('o/r') })));
  expect(r?.decision).toBe('deny');
  if (r?.decision !== 'deny') throw new Error();
  expect(r.reason).toContain('could not determine the target repository');
  expect(r.reason).toContain('R_bad');
  expect(r.reason).toContain(overrideHint(null));
});

test('discovery failure → deny with cause and override hint', async () => {
  const r = await gate(pre('gh issue create -R o/r'), deps(fakeRun({ 'gh api': fail('error connecting to api.github.com') })));
  expect(r?.decision).toBe('deny');
  if (r?.decision !== 'deny') throw new Error();
  expect(r.reason).toContain('could not discover');
  expect(r.reason).toContain('error connecting to api.github.com');
  expect(r.reason).toContain('only the user can override');
  expect(r.reason).toContain(overrideHint('o/r'));
});

test('unresolvable target repo → deny with override hint', async () => {
  const r = await gate(pre('gh issue create', tmp()), deps(fakeRun({ 'gh repo view': fail() }, defaultRun)));
  expect(r?.decision === 'deny' && r.reason).toContain('could not determine the target repository');
  expect(r?.decision === 'deny' && r.reason).toContain(overrideHint(null));
});

test('user override allows the next create once; the one after is denied again', async () => {
  const d = deps(fakeRun({ 'gh api': fail() }));
  expect(parseOverride('please issue-gate: override cli/cli.')).toBe('cli/cli');
  expect(parseOverride('Issue-Gate: override')).toBeNull();
  expect(parseOverride('file an issue')).toBeUndefined();
  expect(override(prompt('ok, issue-gate: override'), d)).toBe(true);
  const r1 = await gate(pre('gh issue create -R o/r'), d);
  expect(r1?.decision === 'context' && r1.context).toContain('overrode');
  const r2 = await gate(pre('gh issue create -R o/r'), d);
  expect(r2?.decision).toBe('deny');
});

test('repo-scoped override only applies to that repo', async () => {
  const d = deps(fakeRun({ 'gh api': fail() }));
  override(prompt('issue-gate: override a/b'), d);
  expect((await gate(pre('gh issue create -R x/y'), d))?.decision).toBe('deny');
  expect((await gate(pre('gh issue create -R a/b'), d))?.decision).toBe('context');
});

test('local fixture repo: Read of each template (via fork checkout) unblocks upstream create', async () => {
  const root = realpathSync(
    fixtureRepo({ '.github/ISSUE_TEMPLATE/bug.yml': BUG_YML, '.github/ISSUE_TEMPLATE/config.yml': CONFIG_YML }, { origin: 'git@github.com:me/widgets.git', upstream: 'https://github.com/acme/widgets' }),
  );
  // Remote discovery fails → local checkout fallback.
  const d = deps(fakeRun({ 'gh api': fail(), 'gh repo view': ok('acme/widgets') }, defaultRun));
  const r1 = await gate(pre('gh issue create', root), d);
  expect(r1?.decision === 'deny' && r1.reason).toContain(`Read ${root}/.github/ISSUE_TEMPLATE/bug.yml`);
  expect(r1?.decision === 'deny' && r1.reason).toContain(HINT_CORE);
  await track(post('Read', { file_path: join(root, '.github/ISSUE_TEMPLATE/bug.yml') }, root), d);
  await track(post('Bash', { command: 'cat .github/ISSUE_TEMPLATE/config.yml' }, root), d);
  expect((await gate(pre('gh issue create', root), d))?.decision).toBe('context');
});

test('main.runHook: output shapes; crash denies with hint; non-creates and other events are silent', async () => {
  const d = deps(remoteRun());
  const out = JSON.parse(await runHook(JSON.stringify(pre('gh issue create -R cli/cli')), 'PreToolUse', d));
  expect(out.hookSpecificOutput.permissionDecision).toBe('deny');
  expect(out.hookSpecificOutput.permissionDecisionReason).toContain(HINT_CORE);

  expect(await runHook(JSON.stringify(pre('ls')), 'PreToolUse', d)).toBe('');
  expect(await runHook(JSON.stringify(prompt('hi')), 'UserPromptSubmit', d)).toBe('');
  expect(await runHook('not json', 'PostToolUse', d)).toBe('');

  // Gate crash (runner throws) → deny with the override hint.
  const boom: Run = async () => {
    throw new Error('kaboom');
  };
  const crash = JSON.parse(await runHook(JSON.stringify(pre('gh issue create -R o/r')), 'PreToolUse', deps(boom)));
  expect(crash.hookSpecificOutput.permissionDecision).toBe('deny');
  expect(crash.hookSpecificOutput.permissionDecisionReason).toContain('kaboom');
  expect(crash.hookSpecificOutput.permissionDecisionReason).toContain(overrideHint(null));

  // Unparseable PreToolUse input that may be an issue create → deny with hint.
  const torn = JSON.parse(await runHook('{"tool_input":{"command":"gh issue create', 'PreToolUse', d));
  expect(torn.hookSpecificOutput.permissionDecisionReason).toContain(HINT_CORE);

  // Allow-with-context never sets permissionDecision (keeps the user's permission prompt).
  const ctx = JSON.parse(preToolUseOutput({ decision: 'context', context: 'x' }));
  expect(ctx.hookSpecificOutput.permissionDecision).toBeUndefined();
  expect(ctx.hookSpecificOutput.additionalContext).toBe('x');
});
