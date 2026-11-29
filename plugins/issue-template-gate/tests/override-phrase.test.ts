// The override phrase counts only as a whole line of its own; inline mentions, decorated lines,
// and pasted deny texts record nothing. The deny texts themselves never contain a qualifying line.

import { expect, test } from 'bun:test';
import { deny } from '../src/gate.ts';
import { SessionStore } from '../src/lib/session-store.ts';
import { overrideHint } from '../src/lib/templates.ts';
import { guardReason } from '../src/state-guard.ts';
import { deps, override, parseOverride, prompt } from './hook-harness.ts';
import { fakeRun } from './helpers.ts';

const pending = (d: ReturnType<typeof deps>) => new SessionStore(d.stateDir, 's1', d.now).pendingOverrides();

const gateDenies = () => [
  deny('Issue creation blocked by issue-template-gate: 2 of 2 issue template(s) for cli/cli have not been read this session.', 'cli/cli').reason,
  deny('Issue creation blocked by issue-template-gate: could not determine the target repository.', null).reason,
];
const guardDenies = () => [guardReason('Write', '/home/u/.claude/plugins/data/issue-template-gate-x/sessions/s.jsonl'), guardReason('tool', 'the guard could not check this call: boom')];

// @spec ITG-GATE-027
test('a whole line holding only the phrase records a generic override (whitespace, case, no space after the colon)', () => {
  for (const p of ['issue-gate: override', '  issue-gate: override  ', '\tissue-gate: override\t', 'Issue-Gate: OVERRIDE', 'issue-gate:override', 'issue-gate:   override']) {
    expect({ p, r: parseOverride(p) }).toEqual({ p, r: null });
  }
  const d = deps(fakeRun({}));
  expect(override(prompt('  issue-gate: override  '), d)).toBe(true);
  expect(pending(d)).toHaveLength(1);
});

// @spec ITG-GATE-030
test('a qualifying line ending in owner/repo scopes the override, trailing dots removed', () => {
  expect(parseOverride('issue-gate: override owner/repo.')).toBe('owner/repo');
  expect(parseOverride('issue-gate: override\towner/repo')).toBe('owner/repo');
  expect(parseOverride('issue-gate: override my.org/my-repo_2..')).toBe('my.org/my-repo_2');
  const d = deps(fakeRun({}));
  override(prompt('issue-gate: override owner/repo.'), d);
  expect(pending(d).map((o) => o.repo)).toEqual(['owner/repo']);
});

// @spec ITG-GATE-028
test('the phrase inline in a sentence records nothing', () => {
  for (const p of ['please issue-gate: override', 'ok, issue-gate: override cli/cli', 'You can reply issue-gate: override to skip it.']) {
    expect({ p, r: parseOverride(p) }).toEqual({ p, r: undefined });
  }
  const d = deps(fakeRun({}));
  expect(override(prompt('ok, issue-gate: override'), d)).toBe(false);
  expect(pending(d)).toEqual([]);
});

// @spec ITG-GATE-028
test('a pasted gate or guard deny message records nothing', () => {
  for (const text of [...gateDenies(), ...guardDenies()]) {
    expect({ text, r: parseOverride(text) }).toEqual({ text, r: undefined });
    const d = deps(fakeRun({}));
    expect(override(prompt(`I got this:\n${text}\nwhat now?`), d)).toBe(false);
    expect(pending(d)).toEqual([]);
  }
});

// @spec ITG-GATE-027
test('a decorated line (backticks, quote marker, bullet) or one with extra words does not qualify', () => {
  for (const p of ['`issue-gate: override`', '> issue-gate: override', '- issue-gate: override', '* issue-gate: override', 'issue-gate: override please', 'issue-gate: override owner/repo now', '"issue-gate: override"']) {
    expect({ p, r: parseOverride(p) }).toEqual({ p, r: undefined });
  }
});

// @spec ITG-GATE-027
test('a qualifying line anywhere in a multi-line prompt records the override', () => {
  const text = 'Thanks for checking.\nThe template does not fit this report.\nissue-gate: override acme/widgets\nGo ahead.';
  expect(parseOverride(text)).toBe('acme/widgets');
  const d = deps(fakeRun({}));
  expect(override(prompt(text), d)).toBe(true);
  expect(pending(d).map((o) => o.repo)).toEqual(['acme/widgets']);
});

// @spec ITG-GATE-016
test('two qualifying lines: only the first counts, one event', () => {
  const text = 'issue-gate: override a/b\nissue-gate: override';
  expect(parseOverride(text)).toBe('a/b');
  const d = deps(fakeRun({}));
  expect(override(prompt(text), d)).toBe(true);
  expect(pending(d).map((o) => o.repo)).toEqual(['a/b']);
});

// @spec ITG-GATE-011
test('the override hint is the fixed text', () => {
  expect(overrideHint('o/r')).toBe(
    'Tell the user why issue creation was blocked. If they want to skip this check, they can reply with a line containing only `issue-gate: override` (or `issue-gate: override o/r`). That allows the next issue create once. You cannot do this override yourself.',
  );
  expect(deny('x', 'o/r').reason).toBe(`x\n\n${overrideHint('o/r')}`);
});

// @spec ITG-GATE-031
test('the gate override hint asks for a line holding only the phrase, and no line of it qualifies', () => {
  for (const text of [overrideHint('cli/cli'), overrideHint(null), ...gateDenies()]) {
    expect(text).toMatch(/a line containing only/i);
    expect(text).toContain('issue-gate: override');
    expect(parseOverride(text)).toBeUndefined();
    for (const line of text.split('\n')) expect({ line, r: parseOverride(line.trim()) }).toEqual({ line, r: undefined });
  }
});

// @spec ITG-GUARD-020
test('the state-guard deny text never contains the override phrase and says overrides do not unlock the state', () => {
  for (const text of guardDenies()) {
    expect(parseOverride(text)).toBeUndefined();
    expect(text).not.toContain('issue-gate: override');
    expect(text).toContain("overrides come only from the user's own prompt and do not unlock the gate's state");
  }
});
