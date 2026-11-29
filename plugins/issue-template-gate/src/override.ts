// OverrideListener: the UserPromptSubmit side. The user (never Claude) grants a one-use override
// by sending `issue-gate: override [owner/repo]` on a line of its own; this records it in the
// session store.

import type { SessionStore } from './lib/session-store.ts';

// A whole trimmed line: the phrase, optionally one owner/repo word, nothing else. Anything else on
// the line (a sentence, backticks, `>` or a bullet) disqualifies it, so a pasted deny never counts.
const LINE = /^issue-gate:\s*override(?:[ \t]+([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+))?$/i;

export class OverrideListener {
  constructor(private readonly store: SessionStore) {}

  // @spec ITG-GATE-027, ITG-GATE-028, ITG-GATE-030
  /** Parse the first qualifying line. Returns undefined when none, else the named repo or null. */
  static parse(prompt: string): string | null | undefined {
    for (const line of prompt.split('\n')) {
      const m = line.trim().match(LINE);
      if (m) return m[1] ? m[1].replace(/\.+$/, '') : null;
    }
    return undefined;
  }

  // @spec ITG-GATE-016
  /** Record an override if the prompt has a qualifying line; returns whether it did. */
  onPrompt(prompt: string): boolean {
    const repo = OverrideListener.parse(prompt);
    if (repo === undefined) return false;
    this.store.addOverride(repo);
    return true;
  }
}
