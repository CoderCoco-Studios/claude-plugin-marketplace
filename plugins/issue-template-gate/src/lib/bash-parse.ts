// Shell-ish parsing of Bash tool commands: split into simple-command segments,
// find gated issue creates, and find template reads. Pure: no fs, no processes.

import { parseGithubFileUrl, safeDecode } from './templates.ts';

export interface Segment {
  /** Leading `VAR=value` assignments. */
  env: Record<string, string>;
  /** The command words, with wrappers (env, sudo, time, ...) removed. */
  argv: string[];
}

/** A gated issue create found in a command. `repo` may hold `{owner}/{repo}` placeholders, or be null. */
export interface IssueCreate {
  via: 'gh-issue-create' | 'gh-api' | 'gh-graphql';
  repo: string | null;
  /** For `gh api graphql`: where the query and variables come from (resolved by the gate). */
  graphql?: GraphqlCall;
}

/** A `gh api graphql` call. Files are not read here (this module stays pure). */
export interface GraphqlCall {
  /** Inline query text (from -f/-F query=...), if any. */
  query: string | null;
  /** `-F query=@file`. */
  queryFile: string | null;
  /** `--input file` (JSON body with query and variables), `-` for stdin. */
  inputFile: string | null;
  /** -f/-F key=value fields other than `query`. */
  vars: Record<string, string>;
  /** The whole command text, for heredoc bodies the tokenizer splits off. */
  commandText: string;
}

/** A local file argument to a read verb, with the effective cwd at that point (tracks `cd`). */
export interface FileArg {
  cwd: string;
  arg: string;
}

export interface BashReads {
  files: FileArg[];
  remote: { repo: string; path: string }[];
}

const WRAPPERS = new Set(['env', 'command', 'exec', 'time', 'sudo', 'nohup', 'builtin', 'nice']);
const READ_VERBS = new Set(['cat', 'head', 'tail', 'less', 'more', 'bat', 'batcat', 'sed', 'awk', 'gawk', 'jq', 'yq', 'base64']);
const ASSIGN = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/s;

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
      // Skip the wrapper's own flags (e.g. `env -i`, `sudo -u x` is not handled precisely).
      while (words[i]?.startsWith('-')) i++;
    } else break;
  }
  return { env, argv: words.slice(i) };
}

export function segments(cmd: string): Segment[] {
  return tokenize(cmd).map(toSegment).filter((s) => s.argv.length > 0);
}

const basename = (p: string) => p.slice(p.lastIndexOf('/') + 1);

/** gh api flags that take a value (short and long). */
const GH_API_VALUE_FLAGS = new Set([
  '-X', '--method', '-f', '--raw-field', '-F', '--field', '-H', '--header', '--input',
  '-q', '--jq', '-t', '--template', '--hostname', '-p', '--preview', '--cache',
]);
const GH_API_FIELD_FLAGS = new Set(['-f', '--raw-field', '-F', '--field', '--input']);

interface GhApiCall {
  endpoint: string | null;
  method: string | null;
  hasFields: boolean;
}

/** Parse `gh api` arguments (argv after `api`). */
export function parseGhApi(args: string[]): GhApiCall {
  let endpoint: string | null = null;
  let method: string | null = null;
  let hasFields = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a.startsWith('--') && a.includes('=')) {
      const name = a.slice(0, a.indexOf('='));
      const val = a.slice(a.indexOf('=') + 1);
      if (name === '--method') method = val;
      if (GH_API_FIELD_FLAGS.has(name)) hasFields = true;
      continue;
    }
    // Attached short value, e.g. -XPOST or -fkey=v
    if (/^-[XfFHqtp]./.test(a)) {
      if (a[1] === 'X') method = a.slice(2);
      if ('fF'.includes(a[1])) hasFields = true;
      continue;
    }
    if (GH_API_VALUE_FLAGS.has(a)) {
      if (a === '-X' || a === '--method') method = args[i + 1] ?? null;
      if (GH_API_FIELD_FLAGS.has(a)) hasFields = true;
      i++;
      continue;
    }
    if (a.startsWith('-')) continue;
    if (endpoint === null) endpoint = a;
  }
  return { endpoint, method, hasFields };
}

/** Effective HTTP method of a gh api call: explicit, else POST when fields are sent, else GET. */
export function effectiveMethod(call: GhApiCall): string {
  if (call.method) return call.method.toUpperCase();
  return call.hasFields ? 'POST' : 'GET';
}

/** Strip an api.github.com URL prefix, leading slash, and query string from a gh api endpoint. */
export function cleanEndpoint(ep: string): string {
  return ep.replace(/^https?:\/\/api\.github\.com\//i, '').replace(/^\/+/, '').replace(/[?#].*$/, '');
}

/** Value of -R/--repo in an argv list, or null. */
export function repoFlag(args: string[]): string | null {
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '-R' || a === '--repo') return args[i + 1] ?? null;
    if (a.startsWith('--repo=')) return a.slice('--repo='.length);
    if (a.startsWith('-R') && a.length > 2) return a.slice(2);
  }
  return null;
}

/** GH_REPO set anywhere in the command: as a prefix, a bare assignment, or `export GH_REPO=`. */
export function ghRepoEnv(cmd: string): string | null {
  let found: string | null = null;
  for (const words of tokenize(cmd)) {
    for (const w of words) {
      const m = w.match(ASSIGN);
      if (m && m[1] === 'GH_REPO') found = m[2];
    }
  }
  return found || null;
}

/** Find every gated issue create in a Bash command. */
export function findIssueCreates(cmd: string): IssueCreate[] {
  if (!/\bgh\b/.test(cmd)) return [];
  const out: IssueCreate[] = [];
  const envRepo = ghRepoEnv(cmd);
  for (const seg of segments(cmd)) {
    if (basename(seg.argv[0]) !== 'gh') continue;
    const args = seg.argv.slice(1);
    const positional = args.filter((a) => !a.startsWith('-'));
    if (positional[0] === 'issue' && (positional[1] === 'create' || positional[1] === 'new')) {
      out.push({ via: 'gh-issue-create', repo: repoFlag(args) ?? seg.env.GH_REPO ?? envRepo });
      continue;
    }
    if (args[0] === 'api' && parseGhApi(args.slice(1)).endpoint === 'graphql') {
      out.push({ via: 'gh-graphql', repo: null, graphql: parseGraphql(args.slice(1), cmd) });
      continue;
    }
    if (args[0] === 'api') {
      const call = parseGhApi(args.slice(1));
      if (!call.endpoint || effectiveMethod(call) !== 'POST') continue;
      const m = cleanEndpoint(call.endpoint).match(/^repos\/([^/]+)\/([^/]+)\/issues\/?$/);
      if (m) out.push({ via: 'gh-api', repo: `${m[1]}/${m[2]}` });
    }
  }
  return out;
}

/** Collect query, query file, input file, and variables from `gh api graphql` args. */
export function parseGraphql(args: string[], commandText: string): GraphqlCall {
  const call: GraphqlCall = { query: null, queryFile: null, inputFile: null, vars: {}, commandText };
  const field = (flag: string, kv: string) => {
    const eq = kv.indexOf('=');
    if (eq < 0) return;
    const key = kv.slice(0, eq);
    const val = kv.slice(eq + 1);
    const typed = flag === '-F' || flag === '--field';
    if (key === 'query') {
      if (typed && val.startsWith('@')) call.queryFile = val.slice(1);
      else call.query = val;
    } else call.vars[key] = val;
  };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a.startsWith('--') && a.includes('=')) {
      const name = a.slice(0, a.indexOf('='));
      const val = a.slice(a.indexOf('=') + 1);
      if (name === '--input') call.inputFile = val;
      else if (name === '--field' || name === '--raw-field') field(name, val);
      continue;
    }
    if (/^-[fF]./.test(a)) {
      field(a.slice(0, 2), a.slice(2));
      continue;
    }
    if (a === '-f' || a === '-F' || a === '--field' || a === '--raw-field') {
      field(a, args[++i] ?? '');
      continue;
    }
    if (a === '--input') {
      call.inputFile = args[++i] ?? null;
      continue;
    }
    if (GH_API_VALUE_FLAGS.has(a)) i++;
  }
  return call;
}

/** Find template reads in a Bash command: local file args of read verbs, gh api contents, curl/wget raw URLs. */
export function findReads(cmd: string, cwd: string): BashReads {
  const files: FileArg[] = [];
  const remote: { repo: string; path: string }[] = [];
  let dir = cwd;
  for (const seg of segments(cmd)) {
    const verb = basename(seg.argv[0]);
    const args = seg.argv.slice(1);
    if (verb === 'cd') {
      const target = args.find((a) => !a.startsWith('-'));
      if (target) dir = target.startsWith('/') ? target : `${dir.replace(/\/+$/, '')}/${target}`;
      continue;
    }
    if (READ_VERBS.has(verb)) {
      for (const a of args) if (!a.startsWith('-') && a.length > 0) files.push({ cwd: dir, arg: a });
      continue;
    }
    if (verb === 'gh' && args[0] === 'api') {
      const call = parseGhApi(args.slice(1));
      if (!call.endpoint || effectiveMethod(call) !== 'GET') continue;
      const m = cleanEndpoint(call.endpoint).match(/^repos\/([^/]+)\/([^/]+)\/contents\/(.+)$/);
      if (m) remote.push({ repo: `${m[1]}/${m[2]}`, path: safeDecode(m[3]) });
      continue;
    }
    if (verb === 'curl' || verb === 'wget') {
      for (const a of args) {
        const hit = parseGithubFileUrl(a);
        if (hit) remote.push(hit);
      }
    }
  }
  return { files, remote };
}
