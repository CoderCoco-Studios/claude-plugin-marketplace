// Regression tests for PR #21 review findings. Each deny asserts the override hint.

import { expect, test } from 'bun:test';
import { chmodSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { BashCommand } from '../src/lib/bash-command.ts';
import { GitHubCli } from '../src/lib/github-cli.ts';
import { defaultRun, type Run } from '../src/lib/run.ts';
import { SessionStore } from '../src/lib/session-store.ts';
import { TemplateDiscovery } from '../src/lib/template-discovery.ts';
import { overrideHint } from '../src/lib/templates.ts';
import { HookApp } from '../src/main.ts';
import { ReadTracker } from '../src/track.ts';
import { BUG_YML, CONFIG_YML, fail, fakeRun, fixtureRepo, ok, tmp } from './helpers.ts';
import { deps, gate, HINT_CORE, listing, override, parseOverride, pre, prompt } from './hook-harness.ts';

// --- Bash parsing -----------------------------------------------------------

test('creates inside double-quoted command substitutions are gated; quoted text and heredoc bodies are not', () => {
  const creates = (c: string) => new BashCommand(c).issueCreates();
  expect(creates('url="$(gh issue create -R o/r -t x -b y)"')).toEqual([{ via: 'gh-issue-create', repo: 'o/r', cwd: '.', ghRepo: null }]);
  expect(creates('echo "`gh issue create -R o/r`"')).toHaveLength(1);
  expect(creates('echo "gh issue create"')).toEqual([]);
  expect(creates("echo '$(gh issue create -R o/r)'")).toEqual([]);
  expect(creates(`gh issue create -R o/r --body "$(cat <<'EOF'\ngh issue create -R x/y\nEOF\n)"`)).toEqual([
    { via: 'gh-issue-create', repo: 'o/r', cwd: '.', ghRepo: null },
  ]);
});

test('GH_REPO applies from its point of execution; prefix assignments stay local', () => {
  const repo = (c: string) => new BashCommand(c).issueCreates().map((x) => x.repo);
  expect(repo('gh issue create -t x; export GH_REPO=b/empty')).toEqual([null]);
  expect(repo('export GH_REPO=a/b; gh issue create')).toEqual(['a/b']);
  expect(repo('GH_REPO=a/b gh issue list; gh issue create')).toEqual([null]);
  expect(repo('GH_REPO=a/b gh issue create')).toEqual(['a/b']);
});

test('`gh issue --repo o/r create` (option before the subcommand) is gated', () => {
  expect(new BashCommand('gh issue --repo o/r create -t x -b y').issueCreates().map((c) => c.repo)).toEqual(['o/r']);
  expect(new BashCommand('gh issue -R o/r create').issueCreates().map((c) => c.repo)).toEqual(['o/r']);
  expect(new BashCommand('gh issue -R o/r list').issueCreates()).toEqual([]);
});

test('each create carries the directory it runs in (cd before gh issue create)', () => {
  expect(new BashCommand('cd /b && gh issue create').issueCreates('/a')[0].cwd).toBe('/b');
});

test('gh api --silent does not count as reading a template', () => {
  expect(new BashCommand('gh api --silent repos/o/r/contents/.github/ISSUE_TEMPLATE/bug.md').templateReads('/w').remote).toEqual([]);
  expect(new BashCommand('gh api repos/o/r/contents/.github/ISSUE_TEMPLATE/bug.md').templateReads('/w').remote).toHaveLength(1);
});

// --- Gate ---------------------------------------------------------------------

test('create after `cd` resolves the target repo in that directory', async () => {
  const a = realpathSync(fixtureRepo({}, { origin: 'https://github.com/a/local' }));
  const b = realpathSync(fixtureRepo({}, { origin: 'https://github.com/b/target' }));
  const run = fakeRun(
    { 'gh repo view': fail(), 'gh api repos/b/target/contents/.github/ISSUE_TEMPLATE': listing('b/target', ['bug.yml']) },
    defaultRun,
  );
  const r = await gate(pre(`cd ${b} && gh issue create -t x`, a), deps(run));
  expect(r?.decision === 'deny' && r.reason).toContain('for b/target');
  expect(r?.decision === 'deny' && r.reason).toContain(overrideHint('b/target'));
});

test('an override is not consumed when another create in the same call is denied', async () => {
  const run = fakeRun({ 'gh api repos/b/r/contents/.github/ISSUE_TEMPLATE': listing('b/r', ['bug.yml']) });
  const d = deps(run);
  override(prompt('issue-gate: override a/r'), d);
  const r1 = await gate(pre('gh issue create -R a/r; gh issue create -R b/r'), d);
  expect(r1?.decision === 'deny' && r1.reason).toContain('for b/r');
  expect(r1?.decision === 'deny' && r1.reason).toContain(HINT_CORE);
  // The a/r override is still available.
  expect((await gate(pre('gh issue create -R a/r'), d))?.decision).toBe('context');
});

test('one override cannot clear two concurrent hook runs (atomic claim)', async () => {
  const d = deps(fakeRun({ 'gh api': fail() }));
  override(prompt('issue-gate: override'), d);
  const [r1, r2] = await Promise.all([gate(pre('gh issue create -R o/r'), d), gate(pre('gh issue create -R o/r'), d)]);
  const decisions = [r1?.decision, r2?.decision].sort();
  expect(decisions).toEqual(['context', 'deny']);
  const denied = [r1, r2].find((r) => r?.decision === 'deny');
  expect(denied?.decision === 'deny' && denied.reason).toContain(HINT_CORE);
});

test('a hung gh call is cut off by the gate deadline and denied (fail closed, before the hook timeout)', async () => {
  const hang: Run = () => new Promise(() => {});
  const app = new HookApp({ ...deps(hang), deadlineMs: 50 });
  const out = JSON.parse(await app.handle(JSON.stringify(pre('gh issue create -R o/r')), 'PreToolUse'));
  expect(out.hookSpecificOutput.permissionDecision).toBe('deny');
  expect(out.hookSpecificOutput.permissionDecisionReason).toContain('timed out');
  expect(out.hookSpecificOutput.permissionDecisionReason).toContain(overrideHint(null));
});

test('defaultRun kills a subprocess that exceeds its timeout', async () => {
  const { runWithTimeout } = await import('../src/lib/run.ts');
  const r = await runWithTimeout(100)(['sleep', '5']);
  expect(r.code).toBe(124);
  expect(r.stderr).toContain('timed out');
});

// --- Override phrase ----------------------------------------------------------

// @spec ITG-GATE-027
test('override phrase needs a whole word: "overrides" does not count', () => {
  expect(parseOverride('Please explain issue-gate: overrides.')).toBeUndefined();
  expect(parseOverride('issue-gate: override-ish')).toBeUndefined();
  expect(parseOverride('issue-gate: override.')).toBeUndefined();
  expect(parseOverride('issue-gate: override o/r')).toBe('o/r');
});

// --- Read tracking ------------------------------------------------------------

test('a partial Read (offset/limit not covering the file) does not count; a full one does', async () => {
  const root = realpathSync(fixtureRepo({ '.github/ISSUE_TEMPLATE/bug.yml': 'a\nb\nc\n' }));
  const tracker = new ReadTracker(new SessionStore(tmp(), 's'), new GitHubCli(defaultRun), defaultRun);
  const read = (extra: Record<string, unknown>) =>
    tracker.targets({ tool_name: 'Read', tool_input: { file_path: join(root, '.github/ISSUE_TEMPLATE/bug.yml'), ...extra }, cwd: root });
  expect(await read({ offset: 2, limit: 1 })).toEqual([]);
  expect(await read({ limit: 1 })).toEqual([]);
  expect(await read({ offset: 1, limit: 2000 })).toHaveLength(1);
  expect(await read({})).toHaveLength(1);
});

test('gh api {owner}/{repo} placeholders resolve with the command GH_REPO', async () => {
  const run = fakeRun({ 'gh repo view': ok('a/local') });
  const tracker = new ReadTracker(new SessionStore(tmp(), 's'), new GitHubCli(run), run);
  const t = await tracker.targets({
    tool_name: 'Bash',
    tool_input: { command: 'GH_REPO=b/target gh api repos/{owner}/{repo}/contents/.github/ISSUE_TEMPLATE/bug.md' },
    cwd: '/w',
  });
  expect(t).toEqual([{ repo: 'b/target', path: '.github/ISSUE_TEMPLATE/bug.md' }]);
});

// --- State & discovery --------------------------------------------------------

test('malformed state events are skipped instead of crashing every later create', async () => {
  const d = deps(fakeRun({ 'gh api': fail() }));
  const store = new SessionStore(d.stateDir, 's1');
  mkdirSync(d.stateDir, { recursive: true });
  writeFileSync(store.file, '{"t":"override","id":"bad","repo":42,"ts":0}\n{"t":"read","repo":null}\n{"t":"discover","repo":"o/r","ts":1,"result":{"ok":true}}\n');
  expect(new SessionStore(d.stateDir, 's1').events()).toEqual([]);
  override(prompt('issue-gate: override'), d);
  expect((await gate(pre('gh issue create -R o/r'), d))?.decision).toBe('context');
});

test('an unreadable local .github directory fails discovery instead of returning a partial list', async () => {
  const root = realpathSync(fixtureRepo({ '.github/ISSUE_TEMPLATE/bug.yml': BUG_YML, '.github/ISSUE_TEMPLATE/config.yml': CONFIG_YML, 'ISSUE_TEMPLATE.md': 'x' }, { origin: 'https://github.com/acme/widgets' }));
  chmodSync(join(root, '.github'), 0o000);
  try {
    const run = fakeRun({ 'gh api': fail() }, defaultRun);
    const res = await new TemplateDiscovery(new GitHubCli(run), run, root).discover('acme/widgets');
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toContain('could not scan');
  } finally {
    chmodSync(join(root, '.github'), 0o755);
  }
});
