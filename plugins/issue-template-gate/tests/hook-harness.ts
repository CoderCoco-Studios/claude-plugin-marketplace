// Shared harness for hook-level tests: AppOptions with a fake runner and temp state dir,
// stdin-shaped inputs, and thin adapters that wire fresh objects per call (as a hook process does).

import { type HookInput, IssueGate } from '../src/gate.ts';
import type { Run } from '../src/lib/run.ts';
import { type AppOptions, HookApp } from '../src/main.ts';
import { OverrideListener } from '../src/override.ts';
import { fakeRun, ok, tmp } from './helpers.ts';

export const HINT_CORE = 'You cannot do this override yourself.';

export const listing = (repo: string, names: string[]) =>
  ok(JSON.stringify(names.map((n) => ({ type: 'file', name: n, path: `.github/ISSUE_TEMPLATE/${n}` }))));

export function deps(run: Run, t = { now: 1_000_000 }): AppOptions {
  return { run, now: () => t.now, stateDir: tmp('itg-state-') };
}

export const detectCreates = IssueGate.detect;
export const gate = (input: HookInput, d: AppOptions) => new HookApp(d).wire(input).gate.decide(input);
export const track = (input: HookInput, d: AppOptions) =>
  new HookApp(d).wire(input).tracker.track({ tool_name: input.tool_name ?? '', tool_input: input.tool_input ?? {}, cwd: input.cwd });
export const override = (input: HookInput, d: AppOptions) => new HookApp(d).wire(input).overrides.onPrompt(input.prompt ?? '');
export const parseOverride = OverrideListener.parse;
export const runHook = (raw: string, ev: string, d: AppOptions) => new HookApp(d).handle(raw, ev);
export const preToolUseOutput = HookApp.preToolUseOutput;

export const pre = (command: string, cwd = '/w'): HookInput => ({ session_id: 's1', cwd, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command } });
export const post = (tool_name: string, tool_input: Record<string, unknown>, cwd = '/w'): HookInput => ({ session_id: 's1', cwd, hook_event_name: 'PostToolUse', tool_name, tool_input });
export const prompt = (text: string): HookInput => ({ session_id: 's1', cwd: '/w', hook_event_name: 'UserPromptSubmit', prompt: text });

export const remoteRun = () =>
  fakeRun({ 'gh api repos/cli/cli/contents/.github/ISSUE_TEMPLATE': listing('cli/cli', ['bug_report.md', 'config.yml']) });

