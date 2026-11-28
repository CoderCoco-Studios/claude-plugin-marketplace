// Shell-ish tokenizer: splits a command line into simple-command segments of words.
// Handles quotes, escapes, comments, control operators, and redirections. Pure.

export interface Segment {
  /** Leading `VAR=value` assignments. */
  env: Record<string, string>;
  /** The command words, with wrappers (env, sudo, time, ...) removed. */
  argv: string[];
}

const WRAPPERS = new Set(['env', 'command', 'exec', 'time', 'sudo', 'nohup', 'builtin', 'nice']);
export const ASSIGN = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/s;

/**
 * Split a command into segments of words. Handles single/double quotes, backslash escapes,
 * comments, the operators ; & | && || newline ( ) and backticks, and drops redirection targets.
 */
export function tokenize(cmd: string): string[][] {
  const segs: string[][] = [];
  let cur: string[] = [];
  let word = '';
  let inWord = false;
  let dropNext = false;

  const pushWord = () => {
    if (!inWord) return;
    if (dropNext) dropNext = false;
    else cur.push(word);
    word = '';
    inWord = false;
  };
  const endSeg = () => {
    pushWord();
    dropNext = false;
    if (cur.length) segs.push(cur);
    cur = [];
  };

  let i = 0;
  while (i < cmd.length) {
    const c = cmd[i];
    if (c === '\\') {
      if (i + 1 < cmd.length && cmd[i + 1] !== '\n') {
        word += cmd[i + 1];
        inWord = true;
      }
      i += 2;
      continue;
    }
    if (c === "'") {
      const j = cmd.indexOf("'", i + 1);
      const end = j < 0 ? cmd.length : j;
      word += cmd.slice(i + 1, end);
      inWord = true;
      i = end + 1;
      continue;
    }
    if (c === '"') {
      i++;
      inWord = true;
      while (i < cmd.length && cmd[i] !== '"') {
        if (cmd[i] === '\\' && i + 1 < cmd.length && '"\\$`\n'.includes(cmd[i + 1])) {
          if (cmd[i + 1] !== '\n') word += cmd[i + 1];
          i += 2;
        } else {
          word += cmd[i];
          i++;
        }
      }
      i++;
      continue;
    }
    if (c === '#' && !inWord) {
      while (i < cmd.length && cmd[i] !== '\n') i++;
      continue;
    }
    if (c === ' ' || c === '\t') {
      pushWord();
      i++;
      continue;
    }
    if (';&|\n()`'.includes(c)) {
      endSeg();
      i++;
      continue;
    }
    if (c === '<' || c === '>') {
      // `2>` style fd prefix belongs to the redirection, not the command.
      if (inWord && /^\d+$/.test(word)) {
        word = '';
        inWord = false;
      } else pushWord();
      while (i < cmd.length && '<>&'.includes(cmd[i])) i++;
      dropNext = true;
      continue;
    }
    word += c;
    inWord = true;
    i++;
  }
  endSeg();
  return segs;
}

/** Strip leading assignments and wrapper commands from a word list. */
export function toSegment(words: string[]): Segment {
  const env: Record<string, string> = {};
  let i = 0;
  for (;;) {
    const w = words[i];
    if (w === undefined) break;
    const m = w.match(ASSIGN);
    if (m) {
      env[m[1]] = m[2];
      i++;
    } else if (WRAPPERS.has(w)) {
      i++;
      // Skip the wrapper's own flags (e.g. `env -i`; `sudo -u x` is not handled precisely).
      while (words[i]?.startsWith('-')) i++;
    } else break;
  }
  return { env, argv: words.slice(i) };
}

/** Tokenize and drop empty segments. */
export function segments(cmd: string): Segment[] {
  return tokenize(cmd).map(toSegment).filter((s) => s.argv.length > 0);
}
