/**
 * PostToolUse hook for the Bash tool: after a command that usually precedes a CI wait
 * (`gh pr create|merge|checks|ready`, `git push`), reminds Claude to use pr-wait instead
 * of a hand-rolled `gh pr checks` loop.
 *
 * Reads the hook JSON from stdin and, when it fires, prints
 * `{"hookSpecificOutput":{"hookEventName":"PostToolUse","additionalContext":"..."}}`.
 * Always exits 0 and prints nothing on input it cannot use, so it never blocks a tool call.
 */

import { join } from 'node:path';

/** Optional leading `VAR=value` assignments (value bare or quoted). */
const ASSIGNMENTS = String.raw`(?:[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|[^\s;&|()]*)\s+)*`;

/** A command position: start of the command or a line, or after ; && || | ( $( . */
const POSITION = String.raw`(?:^|[;|(\n]|&&)[ \t]*` + ASSIGNMENTS;

/** `git push` or `git -C <path> push` at a command position; group 1 is the `<path>` as written. */
const PUSH = new RegExp(POSITION + String.raw`git(?:\s+-C\s+("[^"]*"|'[^']*'|\S+))?\s+push(?=$|[\s;&|)])`, 'm');

/** `gh pr create|merge|checks|ready` at a command position. */
const GH_PR = new RegExp(POSITION + String.raw`gh\s+pr\s+(?:create|merge|checks|ready)(?=$|[\s;&|)])`, 'm');

/**
 * The reminder for a Bash command, or null when the hook should stay silent. Pure.
 * @spec PRW-WAIT-081, PRW-WAIT-082, PRW-WAIT-083, PRW-WAIT-086
 * @param command The Bash tool's `tool_input.command`.
 * @param scriptPath Absolute path of pr-wait.ts to put in the message.
 */
export function reminderFor(command: string, scriptPath: string): string | null {
  // Don't nag when the command already runs pr-wait.
  if (command.includes('pr-wait')) return null;

  const push = PUSH.exec(command);
  if (!push && !GH_PR.test(command)) return null;

  let msg =
    "Before waiting on this PR's CI (and after merging a PR, for the other open PRs touching the same files): " +
    `use pr-wait. Run \`bun run "${scriptPath}" <pr> [owner/name]\` with the Bash tool's run_in_background: true. ` +
    'It checks the PR merges cleanly (exit 3 = conflict: git merge origin/<base>, resolve, push), ' +
    'confirms checks actually started (exit 4 = no checks started), then waits for them to finish and prints the review state. ' +
    'Do not hand-roll a gh pr checks wait loop.';
  if (push) {
    // rev-parse in the same repo the push ran in (the -C path kept as written, quotes included).
    const git = push[1] ? `git -C ${push[1]}` : 'git';
    msg +=
      ` After this git push, pass --sha $(${git} rev-parse HEAD) so pr-wait waits for the new head instead of reading the previous commit's checks.`;
  }
  return msg;
}

/**
 * Entry point: reads stdin, prints the reminder JSON when it applies, always exits 0.
 * @spec PRW-WAIT-084, PRW-WAIT-085
 */
async function main(): Promise<void> {
  try {
    const input: unknown = JSON.parse(await Bun.stdin.text());
    const command = (input as { tool_input?: { command?: unknown } } | null)?.tool_input?.command;
    if (typeof command !== 'string') return;

    const msg = reminderFor(command, join(import.meta.dir, 'pr-wait.ts'));
    if (msg) {
      console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: msg } }));
    }
  } catch {
    // Malformed input: stay silent.
  }
}

if (import.meta.main) {
  await main();
  process.exit(0);
}
