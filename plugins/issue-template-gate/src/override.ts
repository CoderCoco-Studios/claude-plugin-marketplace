// OverrideListener: the UserPromptSubmit side. The user (never Claude) grants a one-use override
// with `issue-gate: override [owner/repo]`; this records it in the session store.

import type { SessionStore } from './lib/session-store.ts';

// `override` must be a whole word: `overrides` or `override-ish` do not count.
const PHRASE = /issue-gate:\s*override(?![\w-])(?:[ \t]+([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+))?/i;

export class OverrideListener {
  constructor(private readonly store: SessionStore) {}

  /** Parse the override phrase. Returns undefined when absent, else the named repo or null. */
  static parse(prompt: string): string | null | undefined {
    const m = prompt.match(PHRASE);
    if (!m) return undefined;
    return m[1] ? m[1].replace(/\.+$/, '') : null;
  }

  /** Record an override if the prompt contains the phrase; returns whether it did. */
  onPrompt(prompt: string): boolean {
    const repo = OverrideListener.parse(prompt);
    if (repo === undefined) return false;
    this.store.addOverride(repo);
    return true;
  }
}
