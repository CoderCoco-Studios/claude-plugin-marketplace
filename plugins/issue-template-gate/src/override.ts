// UserPromptSubmit: the user (never Claude) can grant a one-use override with `issue-gate: override [owner/repo]`.

import type { Deps, HookInput } from './gate.ts';
import { appendEvents } from './lib/state.ts';

const PHRASE = /issue-gate:\s*override(?:[ \t]+([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+))?/i;

/** Parse the override phrase. Returns undefined when absent, else the named repo or null. */
export function parseOverride(prompt: string): string | null | undefined {
  const m = prompt.match(PHRASE);
  if (!m) return undefined;
  return m[1] ? m[1].replace(/\.+$/, '') : null;
}

export function override(input: HookInput, deps: Deps): boolean {
  const repo = parseOverride(input.prompt ?? '');
  if (repo === undefined) return false;
  const ts = deps.now();
  appendEvents(deps.stateDir, input.session_id, [{ t: 'override', id: `${ts}-${Math.random().toString(36).slice(2, 10)}`, repo, ts }]);
  return true;
}
