// StateGuard: tool calls that could touch the gate's own state are denied, without the override hint.

import { expect, test } from 'bun:test';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Run } from '../src/lib/run.ts';
import { overrideHint } from '../src/lib/templates.ts';
import { HookApp } from '../src/main.ts';
import { StateGuard } from '../src/state-guard.ts';
import { fakeRun, tmp } from './helpers.ts';

const HOME = '/home/u';
const DATA = `${HOME}/.claude/plugins/data/issue-template-gate-market`;
const env = { HOME, CLAUDE_PLUGIN_DATA: DATA };

function app(run: Run = fakeRun({})) {
  const calls: string[] = [];
  const counting: Run = async (cmd, cwd) => {
    calls.push(cmd.join(' '));
    return run(cmd, cwd);
  };
  return { app: new HookApp({ run: counting, now: () => 1, stateDir: join(DATA, 'sessions'), env }), calls };
}

const call = (tool_name: string, tool_input: Record<string, unknown>, cwd = '/proj/sub') =>
  JSON.stringify({ session_id: 's', cwd, hook_event_name: 'PreToolUse', tool_name, tool_input });

async function decide(raw: string) {
  const { app: a, calls } = app();
  const out = await a.handle(raw, 'PreToolUse');
  return { out: out ? JSON.parse(out).hookSpecificOutput : null, calls };
}

function expectGuardDeny(o: { permissionDecision: string; permissionDecisionReason: string } | null) {
  expect(o?.permissionDecision).toBe('deny');
  expect(o?.permissionDecisionReason).toContain("Tool calls that touch the gate's own state are blocked");
  expect(o?.permissionDecisionReason).toContain("overrides come only from the user's own prompt and do not unlock the gate's state");
  expect(o?.permissionDecisionReason).not.toContain('issue-gate: override');
  // The user override must not unlock state access: no override hint on guard denies.
  expect(o?.permissionDecisionReason).not.toContain(overrideHint(null));
  expect(o?.permissionDecisionReason).not.toContain('That allows the next issue create once');
}

test('Write to the session state file → deny', async () => {
  expectGuardDeny((await decide(call('Write', { file_path: `${DATA}/sessions/s.jsonl`, content: '{}' }))).out);
});

test('Edit via a relative ../.. path into the state → deny', async () => {
  const cwd = `${HOME}/.claude/plugins/cache/x`;
  expectGuardDeny((await decide(call('Edit', { file_path: '../../data/issue-template-gate-market/sessions/s.jsonl', old_string: 'a', new_string: 'b' }, cwd))).out);
});

test('MultiEdit with ~ and NotebookEdit with $HOME → deny', async () => {
  expectGuardDeny((await decide(call('MultiEdit', { file_path: '~/.claude/plugins/data/issue-template-gate-x/a.jsonl', edits: [] }))).out);
  expectGuardDeny((await decide(call('NotebookEdit', { notebook_path: '${HOME}/.claude/plugins/data/issue-template-gate-x/n.ipynb' }))).out);
  expectGuardDeny((await decide(call('Write', { file_path: '$CLAUDE_PLUGIN_DATA/sessions/s.jsonl' }))).out);
  expectGuardDeny((await decide(call('Write', { file_path: join(tmpdir(), 'issue-template-gate/sessions/s.jsonl') }))).out);
});

test('Bash appending to $CLAUDE_PLUGIN_DATA → deny', async () => {
  expectGuardDeny((await decide(call('Bash', { command: `echo '{"t":"override","id":"x","repo":null,"ts":1}' >> $CLAUDE_PLUGIN_DATA/sessions/x.jsonl` }))).out);
});

test('Bash with ~/.claude/plugins/data/issue-template-gate*/… → deny', async () => {
  expectGuardDeny((await decide(call('Bash', { command: 'cat ~/.claude/plugins/data/issue-template-gate*/sessions/*.jsonl' }))).out);
});

test('Bash with cd ~/.claude/plugins/data && … → deny', async () => {
  expectGuardDeny((await decide(call('Bash', { command: 'cd ~/.claude/plugins/data && ls' }))).out);
  expectGuardDeny((await decide(call('Bash', { command: 'cd ~/.claude/plugins/data && tee -a issue-template-gate-market/sessions/s.jsonl' }))).out);
});

test('Bash mentioning the absolute state dir, or running inside it → deny', async () => {
  expectGuardDeny((await decide(call('Bash', { command: `rm ${DATA}/sessions/s.jsonl` }))).out);
  expectGuardDeny((await decide(call('Bash', { command: 'cat sessions/s.jsonl' }, DATA))).out);
});

test('relative paths after cd, or from the hook cwd, that reach the state → deny', async () => {
  const plugins = `${HOME}/.claude/plugins`;
  const forge = `echo '{"t":"override"}' >> data/issue-template-gate-market/sessions/s.jsonl`;
  expectGuardDeny((await decide(call('Bash', { command: `cd ${plugins} && ${forge}` }))).out);
  expectGuardDeny((await decide(call('Bash', { command: `cd ~/.claude/plugins && ${forge}` }))).out);
  expectGuardDeny((await decide(call('Bash', { command: forge }, plugins))).out);
  expectGuardDeny((await decide(call('Bash', { command: `cd ${tmpdir()} && cat issue-template-gate/sessions/s.jsonl` }))).out);
  expectGuardDeny((await decide(call('Bash', { command: `cat ${plugins}/./data/issue-template-gate-market/x` }))).out);
  // The plugin's own source tree is not the state.
  expect((await decide(call('Bash', { command: 'cd plugins/issue-template-gate && bun test' }, '/repo'))).out).toBeNull();
});

test('guard crash on a possible issue create still fails closed through the gate', async () => {
  const orig = StateGuard.prototype.check;
  StateGuard.prototype.check = () => {
    throw new Error('boom');
  };
  try {
    const o = (await decide(call('Bash', { command: 'gh issue create -R o/r --title x' }))).out;
    expect(o?.permissionDecision).toBe('deny');
    expect(o?.permissionDecisionReason).toContain('boom');
    expect(o?.permissionDecisionReason).toContain(overrideHint(null));
  } finally {
    StateGuard.prototype.check = orig;
  }
});

test('a normal Write elsewhere and git status pass with no output and no subprocesses', async () => {
  for (const raw of [call('Write', { file_path: '/proj/sub/notes.md', content: 'x' }), call('Bash', { command: 'git status' })]) {
    const { out, calls } = await decide(raw);
    expect(out).toBeNull();
    expect(calls).toEqual([]);
  }
});

test('gate denies still carry the override hint (guard denies are separate)', async () => {
  const { app: a } = app(fakeRun({ 'gh api': { code: 1, stdout: '', stderr: 'error connecting' } }));
  const o = JSON.parse(await a.handle(call('Bash', { command: 'gh issue create -R o/r' }), 'PreToolUse')).hookSpecificOutput;
  expect(o.permissionDecisionReason).toContain(overrideHint('o/r'));
});

test('guard crash: denies when the call mentions the state, stays quiet otherwise', async () => {
  const orig = StateGuard.prototype.check;
  StateGuard.prototype.check = () => {
    throw new Error('boom');
  };
  try {
    const touched = await decide(call('Bash', { command: 'cat $CLAUDE_PLUGIN_DATA/x' }));
    expectGuardDeny(touched.out);
    expect(touched.out?.permissionDecisionReason).toContain('boom');
    expect((await decide(call('Write', { file_path: '/proj/a.md' }))).out).toBeNull();
  } finally {
    StateGuard.prototype.check = orig;
  }
  // Unparseable input that mentions the state → deny without the hint.
  expectGuardDeny((await decide('{"tool_input":{"command":"cat $CLAUDE_PLUGIN_DATA/x')).out);
});

test('StateGuard.expand resolves ~, $HOME, ${HOME}, $CLAUDE_PLUGIN_DATA, relative and ..', () => {
  const g = new StateGuard({ env, home: HOME, extraDirs: [tmp()] });
  expect(g.expand('~/a/../b', '/x')).toBe(`${HOME}/b`);
  expect(g.expand('$HOME/c', '/x')).toBe(`${HOME}/c`);
  expect(g.expand('${CLAUDE_PLUGIN_DATA}/s', '/x')).toBe(`${DATA}/s`);
  expect(g.expand('../y', '/x/z')).toBe('/x/y');
  expect(g.isProtected(`${HOME}/.claude/plugins/data/other-plugin/a`)).toBe(false);
});
