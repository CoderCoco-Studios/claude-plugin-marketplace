// Shell-ish tokenizer: splits a command line into simple-command segments of words.
// Handles quotes, escapes, comments, control operators, and redirections. Pure.

export interface Segment {
  /** Leading `VAR=value` assignments. */
  env: Record<string, string>;
  /** The command words, with wrappers (env, sudo, time, ...) removed. */
  argv: string[];
}

/**
 * Wrapper commands that run their arguments as a command: each maps to its flags that take a
 * separate value, and how many positional words come before the wrapped command.
 */
const WRAPPERS: Record<string, { valueFlags: string[]; positional?: number }> = {
  env: { valueFlags: ['-u', '--unset', '-C', '--chdir', '-S', '--split-string'] },
  command: { valueFlags: [] },
  exec: { valueFlags: ['-a'] },
  time: { valueFlags: ['-f', '--format', '-o', '--output'] },
  sudo: { valueFlags: ['-u', '--user', '-g', '--group', '-h', '--host', '-p', '--prompt', '-C', '--close-from', '-D', '--chdir', '-r', '--role', '-t', '--type', '-U', '--other-user', '-T', '--command-timeout'] },
  doas: { valueFlags: ['-u', '-C'] },
  nohup: { valueFlags: [] },
  builtin: { valueFlags: [] },
  nice: { valueFlags: ['-n', '--adjustment'] },
  ionice: { valueFlags: ['-c', '--class', '-n', '--classdata', '-p', '--pid', '-P', '--pgid', '-u', '--uid'] },
  stdbuf: { valueFlags: ['-i', '--input', '-o', '--output', '-e', '--error'] },
  timeout: { valueFlags: ['-s', '--signal', '-k', '--kill-after'], positional: 1 },
  xargs: { valueFlags: ['-a', '--arg-file', '-d', '--delimiter', '-E', '-e', '-I', '-i', '-L', '-l', '-n', '--max-args', '-P', '--max-procs', '-s', '--max-chars'] },
};
export const ASSIGN = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/s;

/**
 * Split a command into segments of words. Handles single/double quotes, backslash escapes,
 * comments, the operators ; & | && || newline ( ) and backticks, and drops redirection targets.
 */
export function tokenize(cmd: string, ranges?: [number, number][]): string[][] {
  const segs: string[][] = [];
  let cur: string[] = [];
  let word = '';
  let inWord = false;
  let dropNext = false;
  let segStart = 0;

  const pushWord = () => {
    if (!inWord) return;
    if (dropNext) dropNext = false;
    else cur.push(word);
    word = '';
    inWord = false;
  };
  // `at` is the index of the operator ending the segment (cmd.length at the end).
  const endSeg = (at: number) => {
    pushWord();
    dropNext = false;
    if (cur.length) {
      segs.push(cur);
      ranges?.push([segStart, at]);
    }
    cur = [];
    segStart = at + 1;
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
      endSeg(i);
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
  endSeg(cmd.length);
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
    } else if (Object.hasOwn(WRAPPERS, w.slice(w.lastIndexOf('/') + 1))) {
      const spec = WRAPPERS[w.slice(w.lastIndexOf('/') + 1)];
      i++;
      // Skip the wrapper's own flags, with the separate value of those that take one (`sudo -u x`).
      while (words[i]?.startsWith('-') && words[i] !== '--') {
        if (spec.valueFlags.includes(words[i])) i++;
        i++;
      }
      if (words[i] === '--') i++;
      i += spec.positional ?? 0;
    } else break;
  }
  return { env, argv: words.slice(i) };
}

/** Tokenize and drop empty segments. */
export function segments(cmd: string): Segment[] {
  return tokenize(cmd).map(toSegment).filter((s) => s.argv.length > 0);
}

/** Remove heredoc bodies (`<<EOF ... EOF`, `<<-'EOF'`, ...) so their text is not parsed as commands. */
export function stripHeredocs(cmd: string): string {
  return cmd.replace(/<<-?\s*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\1[^\n]*\n[\s\S]*?(?:\n[ \t]*\2[ \t]*(?=\n|$)|$)/g, '');
}

/**
 * Bodies of command substitutions inside double quotes (`"$(...)"` and "`...`"). Bash runs them,
 * but the tokenizer keeps double-quoted text as one literal word. Unquoted substitutions are
 * already split into segments by the tokenizer; single-quoted text is never executed.
 */
export function quotedSubstitutions(cmd: string): string[] {
  const out: string[] = [];
  let i = 0;
  let inDouble = false;
  while (i < cmd.length) {
    const c = cmd[i];
    if (c === '\\') {
      i += 2;
      continue;
    }
    if (!inDouble && c === "'") {
      const j = cmd.indexOf("'", i + 1);
      i = j < 0 ? cmd.length : j + 1;
      continue;
    }
    if (c === '"') {
      inDouble = !inDouble;
      i++;
      continue;
    }
    if (inDouble && c === '$' && cmd[i + 1] === '(') {
      const end = matchingParen(cmd, i + 1);
      out.push(cmd.slice(i + 2, end));
      i = end + 1;
      continue;
    }
    if (inDouble && c === '`') {
      const j = cmd.indexOf('`', i + 1);
      const end = j < 0 ? cmd.length : j;
      out.push(cmd.slice(i + 1, end));
      i = end + 1;
      continue;
    }
    i++;
  }
  return out;
}

/** Index of the `)` closing the `(` at `open`, skipping quoted text; cmd.length if unbalanced. */
function matchingParen(cmd: string, open: number): number {
  let depth = 0;
  for (let i = open; i < cmd.length; i++) {
    const c = cmd[i];
    if (c === '\\') i++;
    else if (c === "'") {
      const j = cmd.indexOf("'", i + 1);
      i = j < 0 ? cmd.length : j;
    } else if (c === '(') depth++;
    else if (c === ')' && --depth === 0) return i;
  }
  return cmd.length;
}
