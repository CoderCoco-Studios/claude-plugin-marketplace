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

/** Shell words after which the next word is still a command: `if git push; then …`. */
const KEYWORDS = String.raw`(?:(?:if|then|else|elif|do|while|until|time|!)[ \t]+)*`;

/**
 * A command position: start of the command or a line, or after ; & && || | ( $( { (an `&` that
 * is not part of a `>&`/`<&` redirection), then any keywords.
 */
const POSITION = String.raw`(?:^|[;|({\n]|(?<![<>])&)[ \t]*` + KEYWORDS + ASSIGNMENTS;

/** `git push` or `git -C <path> push` at a command position; group 1 is the `<path>` as written. */
const PUSH = new RegExp(POSITION + String.raw`git(?:\s+-C\s+("[^"]*"|'[^']*'|\S+))?\s+push(?=$|[\s;&|)])`, 'md');

/** `gh pr create|merge|checks|ready` at a command position. */
const GH_PR = new RegExp(POSITION + String.raw`gh\s+pr\s+(?:create|merge|checks|ready)(?=$|[\s;&|)])`, 'm');

const HEREDOC = /^<<-?[ \t]*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\1/;

/**
 * Returns `command` with text that cannot start a command replaced by `_`: comments, the inside of
 * quoted strings (except `$( … )` inside double quotes, which runs), backslash-escaped
 * characters, and heredoc bodies (except `$( … )` in a body whose delimiter is unquoted).
 * Here-strings (`<<<`) have no body. Same length as the input, so match offsets map back. Pure.
 * @spec PRW-WAIT-086
 */
export function maskInert(command: string): string {
  const out = command.split('');
  const n = command.length;
  const heredocs: { delim: string; quoted: boolean }[] = [];
  const mask = (from: number, to: number) => {
    for (let k = from; k < to; k++) if (out[k] !== '\n') out[k] = '_';
  };

  // A heredoc body is literal text, except that an unquoted delimiter lets `$( … )` run
  // (possibly across lines) and backslash escapes still apply, so `\$(` stays literal.
  const maskBody = (from: number, to: number, quoted: boolean) => {
    let k = from;
    while (k < to) {
      if (!quoted && command[k] === '\\') {
        mask(k, k + 2);
        k += 2;
      } else if (!quoted && command[k] === '$' && command[k + 1] === '(') {
        let depth = 0;
        for (; k < to; k++) {
          if (command[k] === '(') depth++;
          else if (command[k] === ')' && --depth === 0) break;
        }
        k++;
      } else {
        mask(k, k + 1);
        k++;
      }
    }
  };

  let i = 0;
  while (i < n) {
    const ch = command[i];
    if (ch === '\\') {
      mask(i + 1, i + 2);
      i += 2;
    } else if (ch === "'") {
      const end = command.indexOf("'", i + 1);
      const stop = end === -1 ? n : end;
      mask(i + 1, stop);
      i = stop + 1;
    } else if (ch === '"') {
      let j = i + 1;
      while (j < n && command[j] !== '"') {
        if (command[j] === '\\') {
          mask(j, j + 2);
          j += 2;
        } else if (command[j] === '$' && command[j + 1] === '(') {
          // Command substitution runs even inside double quotes: leave it visible.
          let depth = 0;
          for (; j < n; j++) {
            if (command[j] === '(') depth++;
            else if (command[j] === ')' && --depth === 0) break;
          }
          j++;
        } else {
          mask(j, j + 1);
          j++;
        }
      }
      i = j + 1;
    } else if (ch === '#' && (i === 0 || /[\s;&|()]/.test(command[i - 1]!))) {
      // A comment runs to the end of the line; the newline stays a command position.
      const nl = command.indexOf('\n', i);
      const stop = nl === -1 ? n : nl;
      mask(i + 1, stop);
      i = stop;
    } else if (ch === '<' && command[i + 1] === '<' && command[i + 2] === '<') {
      // Here-string: one operator, no body.
      i += 3;
    } else if (ch === '<' && command[i + 1] === '<') {
      const m = HEREDOC.exec(command.slice(i));
      if (m) heredocs.push({ delim: m[2]!, quoted: m[1] !== '' });
      i += m ? m[0].length : 2;
    } else if (ch === '\n' && heredocs.length > 0) {
      // Heredoc bodies start on the next line and run to a line holding only the delimiter.
      let j = i + 1;
      for (const { delim, quoted } of heredocs) {
        // Find the delimiter line, then mask the whole body at once so a `$(` can span lines.
        const bodyStart = j;
        let bodyEnd = n;
        while (j < n) {
          const nl = command.indexOf('\n', j);
          const end = nl === -1 ? n : nl;
          if (command.slice(j, end).replace(/^\t+/, '') === delim) {
            bodyEnd = j;
            j = end + 1;
            break;
          }
          j = end + 1;
        }
        maskBody(bodyStart, Math.min(bodyEnd, n), quoted);
      }
      heredocs.length = 0;
      // Resume after the delimiter line; its newline stays in `out`, so the next line is a command position.
      i = j;
    } else {
      i++;
    }
  }
  return out.join('');
}

/**
 * The reminder for a Bash command, or null when the hook should stay silent. Pure.
 * @spec PRW-WAIT-081, PRW-WAIT-082, PRW-WAIT-083, PRW-WAIT-086
 * @param command The Bash tool's `tool_input.command`.
 * @param scriptPath Absolute path of pr-wait.ts to put in the message.
 */
export function reminderFor(command: string, scriptPath: string): string | null {
  // Don't nag when the command already runs pr-wait.
  if (command.includes('pr-wait')) return null;

  // Match on the masked text so separators inside quotes or heredocs don't count.
  const masked = maskInert(command);
  const push = PUSH.exec(masked);
  if (!push && !GH_PR.test(masked)) return null;

  let msg =
    "Before waiting on this PR's CI (and after merging a PR, for the other open PRs touching the same files): " +
    `use pr-wait. Run \`bun run "${scriptPath}" <pr> [owner/name]\` with the Bash tool's run_in_background: true. ` +
    'It checks the PR merges cleanly (exit 3 = conflict: git merge origin/<base>, resolve, push), ' +
    'confirms checks actually started (exit 4 = no checks started), then waits for them to finish and prints the review state. ' +
    'Do not hand-roll a gh pr checks wait loop.';
  if (push) {
    // rev-parse in the same repo the push ran in (the -C path kept as written, quotes included).
    const span = push.indices?.[1];
    const git = span ? `git -C ${command.slice(span[0], span[1])}` : 'git';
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
