// StateGuard: blocks tool calls that could read or write the gate's own state (session JSONL,
// override claims). Overrides must come only from the user's prompt, so Claude must not be able to
// forge one by editing the state. Pure string/path checks: no subprocesses.

import { homedir, tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { tokenize } from './lib/shell-tokenizer.ts';

export const PLUGIN_NAME = 'issue-template-gate';

const WRITE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);
/** Unguarded by design (ITG-GUARD-016 [D]): reading the state cannot forge an override or a read. */
const READ_TOOLS = new Set(['Read', 'Grep', 'Glob']);

/** Every string value in a tool input, at any depth of objects and arrays. */
function* strings(v: unknown): Generator<string> {
  if (typeof v === 'string') yield v;
  else if (Array.isArray(v)) for (const x of v) yield* strings(x);
  else if (v && typeof v === 'object') for (const x of Object.values(v)) yield* strings(x);
}

// @spec ITG-GUARD-013, ITG-GUARD-014, ITG-GUARD-020
/**
 * The guard's deny text. Deliberately has no override hint and no override phrase: the user override
 * never unlocks state access, and a pasted deny must not read as an override.
 */
export function guardReason(tool: string, detail: string): string {
  return (
    `Blocked by ${PLUGIN_NAME}: this ${tool} call touches the gate's own state (${detail}). ` +
    "Tool calls that touch the gate's own state are blocked; " +
    "overrides come only from the user's own prompt and do not unlock the gate's state. Do not look for another way to reach the state."
  );
}

export interface GuardContext {
  env: Record<string, string | undefined>;
  home: string;
  /** Extra protected directories (e.g. the parent of the configured sessions dir). */
  extraDirs?: string[];
}

export class StateGuard {
  private readonly dirs: string[];
  private readonly pluginsData: string;

  constructor(private readonly ctx: GuardContext) {
    const data = ctx.env.CLAUDE_PLUGIN_DATA;
    const dirs = [data, join(tmpdir(), PLUGIN_NAME), ...(ctx.extraDirs ?? [])].filter((d): d is string => !!d);
    this.dirs = [...new Set(dirs.map((d) => resolve(d)))];
    this.pluginsData = resolve(ctx.home, '.claude/plugins/data');
  }

  /** Guard for the real process: env, home directory, and the configured sessions dir's parent. */
  static fromEnv(stateDir?: string, env: Record<string, string | undefined> = process.env): StateGuard {
    return new StateGuard({ env, home: env.HOME || homedir(), extraDirs: stateDir ? [resolve(stateDir, '..')] : [] });
  }

  /** Cheap prefilter on raw hook input: could this call concern the state at all? */
  static suspicious(raw: string): boolean {
    return raw.includes('CLAUDE_PLUGIN_DATA') || raw.includes(PLUGIN_NAME) || raw.includes('plugins/data');
  }

  /** Expand `~`, `$HOME`, `${HOME}`, `$CLAUDE_PLUGIN_DATA` and resolve against `cwd` (normalizes `..`). */
  expand(p: string, cwd: string): string {
    const data = this.ctx.env.CLAUDE_PLUGIN_DATA || join(this.pluginsData, PLUGIN_NAME);
    const e = p
      .replace(/^~(?=\/|$)/, this.ctx.home)
      .replace(/\$\{HOME\}|\$HOME\b/g, this.ctx.home)
      .replace(/\$\{CLAUDE_PLUGIN_DATA\}|\$CLAUDE_PLUGIN_DATA\b/g, data);
    return resolve(cwd || '/', e);
  }

  /** Is an absolute path inside the protected state? */
  isProtected(abs: string): boolean {
    const under = (dir: string) => abs === dir || abs.startsWith(dir + sep);
    if (this.dirs.some(under)) return true;
    return under(this.pluginsData) && abs.slice(this.pluginsData.length).includes(PLUGIN_NAME);
  }

  /** Spellings of a protected directory as it may appear in a command. */
  private spellings(dir: string): string[] {
    const out = [dir];
    const home = this.ctx.home.replace(/\/+$/, '');
    if (home && dir.startsWith(home + '/')) {
      const rest = dir.slice(home.length);
      out.push(`~${rest}`, `$HOME${rest}`, `\${HOME}${rest}`);
    }
    return out;
  }

  /** Text rules shared by Bash and other tools: a detail when the text names the state, else null. */
  private mentions(text: string): string | null {
    if (text.includes('CLAUDE_PLUGIN_DATA')) return 'mentions CLAUDE_PLUGIN_DATA';
    if (text.includes('plugins/data') && text.includes(PLUGIN_NAME)) return `mentions plugins/data and ${PLUGIN_NAME}`;
    for (const dir of [...this.dirs, join(this.pluginsData, PLUGIN_NAME)]) {
      for (const s of this.spellings(dir)) if (text.includes(s)) return `mentions ${s}`;
    }
    return null;
  }

  // @spec ITG-GUARD-004, ITG-GUARD-005, ITG-GUARD-006, ITG-GUARD-007, ITG-GUARD-008, ITG-GUARD-009, ITG-GUARD-010, ITG-GUARD-011, ITG-GUARD-012, ITG-GUARD-019
  /** Deny reason when a PreToolUse call could touch the state, else null. */
  check(toolName: string, input: Record<string, unknown>, cwd: string): string | null {
    if (READ_TOOLS.has(toolName)) return null;
    if (WRITE_TOOLS.has(toolName)) {
      const p = typeof input.file_path === 'string' ? input.file_path : typeof input.notebook_path === 'string' ? input.notebook_path : null;
      if (!p) return null;
      const abs = this.expand(p, cwd);
      return this.isProtected(abs) ? guardReason(toolName, abs) : null;
    }
    if (toolName !== 'Bash') return this.checkOther(toolName, input, cwd);
    const cmd = typeof input.command === 'string' ? input.command : '';
    if (cwd && this.isProtected(resolve(cwd))) return guardReason('Bash', `runs inside ${resolve(cwd)}`);
    // Simple rule, regardless of verb: reads of the state aren't needed either.
    const named = this.mentions(cmd);
    if (named) return guardReason('Bash', named);
    if (cmd.includes('plugins/data') && /(^|[\s;&|(])cd\s/.test(cmd)) return guardReason('Bash', 'changes into the plugins data directory');
    return this.relativeReach(cmd, cwd);
  }

  /**
   * Any other tool (MCP included): input keys are unknown, so every string value at any depth is
   * checked, both as a path resolved against `cwd` and as text naming the state.
   */
  private checkOther(toolName: string, input: Record<string, unknown>, cwd: string): string | null {
    for (const s of strings(input)) {
      const abs = this.expand(s, cwd);
      if (this.isProtected(abs)) return guardReason(toolName, abs);
      const named = this.mentions(s);
      if (named) return guardReason(toolName, named);
    }
    return null;
  }

  /**
   * Relative paths that reach the state from the hook's cwd or from a directory the command `cd`s
   * into (`cd ~/.claude/plugins && echo … >> data/issue-template-gate-x/…`). Every word, redirection
   * targets included, is resolved against each directory the command can be in.
   */
  private relativeReach(cmd: string, cwd: string): string | null {
    let dir = resolve(cwd || '/');
    const dirs = [dir];
    for (const words of tokenize(cmd)) {
      if (words[0] !== 'cd') continue;
      dir = this.expand(words.slice(1).find((a) => !a.startsWith('-')) ?? '~', dir);
      if (this.isProtected(dir)) return guardReason('Bash', `changes into ${dir}`);
      dirs.push(dir);
    }
    const words = cmd.split(/[\s;&|<>()'"`=]+/).filter((w) => w && !w.startsWith('-'));
    for (const d of new Set(dirs)) {
      for (const w of words) {
        const abs = this.expand(w, d);
        if (this.isProtected(abs)) return guardReason('Bash', `reaches ${abs}`);
      }
    }
    return null;
  }
}
