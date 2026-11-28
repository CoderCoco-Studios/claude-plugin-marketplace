// ReadTracker: the PostToolUse side. Turns a successful tool call (Read, Bash, WebFetch, GitHub
// MCP get_file_contents) into template reads and records them. PostToolUse fires only on success.

import { readFileSync } from 'node:fs';
import { dirname, isAbsolute, resolve } from 'node:path';
import { BashCommand } from './lib/bash-command.ts';
import { GitCheckout } from './lib/git-checkout.ts';
import type { GitHubCli } from './lib/github-cli.ts';
import { normalizeRepo, resolvePlaceholders } from './lib/repo-name.ts';
import type { Run } from './lib/run.ts';
import type { SessionStore } from './lib/session-store.ts';
import { isTemplatePath, parseGithubFileUrl } from './lib/templates.ts';

export interface ReadTarget {
  repo: string;
  path: string;
}

export interface ToolCall {
  tool_name: string;
  tool_input: Record<string, unknown>;
  cwd: string;
}

const GLOB_CHARS = /[*?[]/;

export class ReadTracker {
  constructor(
    private readonly store: SessionStore,
    private readonly gh: GitHubCli,
    private readonly run: Run,
  ) {}

  /** Record the template reads of one successful tool call; returns how many. */
  async track(call: ToolCall): Promise<number> {
    const targets = await this.targets(call);
    this.store.addReads(targets);
    return targets.length;
  }

  /** All template reads represented by one successful tool call. */
  async targets(call: ToolCall): Promise<ReadTarget[]> {
    const input = call.tool_input ?? {};
    const name = call.tool_name;

    if (name === 'Read') {
      const fp = typeof input.file_path === 'string' ? input.file_path : null;
      if (!fp) return [];
      const abs = resolve(call.cwd, fp);
      return ReadTracker.coversWholeFile(abs, input.offset, input.limit) ? this.localFileReads(abs) : [];
    }
    if (name === 'WebFetch') {
      const hit = typeof input.url === 'string' ? parseGithubFileUrl(input.url) : null;
      return hit ? [hit] : [];
    }
    if (/^mcp__.*github.*__get_file_contents$/.test(name)) {
      const { owner, repo, path } = input as Record<string, unknown>;
      if (typeof owner !== 'string' || typeof repo !== 'string' || typeof path !== 'string') return [];
      return isTemplatePath(path) ? [{ repo: `${owner}/${repo}`, path }] : [];
    }
    if (name === 'Bash') return this.bashReads(typeof input.command === 'string' ? input.command : '', call.cwd);
    return [];
  }

  private async bashReads(command: string, cwd: string): Promise<ReadTarget[]> {
    const { files, remote } = new BashCommand(command).templateReads(cwd);
    const out: ReadTarget[] = [];
    // Only touch git for args that could be templates once resolved.
    for (const f of files) {
      for (const abs of ReadTracker.expandArg(f.cwd, f.arg)) {
        if (!/issue_template/i.test(abs)) continue;
        // head/tail show only their first/last N lines: a read only if the file fits.
        if (f.maxLines !== undefined && !ReadTracker.coversWholeFile(abs, undefined, f.maxLines)) continue;
        out.push(...(await this.localFileReads(abs)));
      }
    }
    // Placeholders resolve like gh does: the command's GH_REPO, else the repo of its directory.
    const defaults = new Map<string, Promise<string | null>>();
    const defaultRepo = (dir: string) => {
      if (!defaults.has(dir)) defaults.set(dir, new GitCheckout(this.run, dir).defaultRepo(this.gh));
      return defaults.get(dir)!;
    };
    for (const r of remote) {
      if (!isTemplatePath(r.path)) continue;
      const repo = await resolvePlaceholders(r.repo, async () => normalizeRepo(r.ghRepo) ?? (await defaultRepo(r.cwd)));
      if (repo) out.push({ repo, path: r.path });
    }
    return out;
  }

  /** A local absolute file → reads under every GitHub remote of its checkout, if it is a template. */
  async localFileReads(file: string): Promise<ReadTarget[]> {
    const checkout = new GitCheckout(this.run, dirname(file));
    const loc = await checkout.relativePath(file);
    if (!loc || !isTemplatePath(loc.rel)) return [];
    return (await checkout.githubRepos()).map((repo) => ({ repo, path: loc.rel }));
  }

  /**
   * True when a Read call with these offset/limit values returns the whole file. A paged read that
   * skips lines or stops early is not a complete template read.
   */
  static coversWholeFile(file: string, offset: unknown, limit: unknown): boolean {
    if (typeof offset === 'number' && offset > 1) return false;
    if (typeof limit !== 'number') return true;
    try {
      const text = readFileSync(file, 'utf8');
      const lines = text.split('\n').length - (text.endsWith('\n') ? 1 : 0);
      return limit >= lines;
    } catch {
      return false;
    }
  }

  /** Expand a shell glob against `cwd`. Non-globs are returned resolved as-is. */
  static expandArg(cwd: string, arg: string): string[] {
    if (!GLOB_CHARS.test(arg)) return [resolve(cwd, arg)];
    const abs = isAbsolute(arg);
    const base = abs ? '/' : cwd;
    const pattern = abs ? arg.replace(/^\/+/, '') : arg;
    try {
      return [...new Bun.Glob(pattern).scanSync({ cwd: base, dot: true, onlyFiles: true })].map((p) => resolve(base, p));
    } catch {
      return [];
    }
  }
}
