// Turn a successful tool call into the list of template reads it represents.

import { dirname, isAbsolute, relative, resolve } from 'node:path';
import { findReads } from './bash-parse.ts';
import { gitToplevel, remoteRepos, repoFromCwd, resolvePlaceholders } from './repo.ts';
import type { Run } from './run.ts';
import { isTemplatePath, parseGithubFileUrl } from './templates.ts';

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

/** Expand a shell glob against `cwd`. Non-globs are returned resolved as-is. */
export function expandArg(cwd: string, arg: string): string[] {
  if (!GLOB_CHARS.test(arg)) return [resolve(cwd, arg)];
  const abs = isAbsolute(arg);
  const base = abs ? '/' : cwd;
  const pattern = abs ? arg.replace(/^\/+/, '') : arg;
  try {
    const glob = new Bun.Glob(pattern);
    return [...glob.scanSync({ cwd: base, dot: true, onlyFiles: true })].map((p) => resolve(base, p));
  } catch {
    return [];
  }
}

/** A local absolute file → reads under every GitHub remote of its checkout, if it is a template. */
export async function localFileReads(file: string, run: Run): Promise<ReadTarget[]> {
  const top = await gitToplevel(dirname(file), run);
  if (!top) return [];
  const rel = relative(top, file);
  if (rel.startsWith('..') || !isTemplatePath(rel)) return [];
  return (await remoteRepos(top, run)).map((repo) => ({ repo, path: rel }));
}

/** All template reads represented by one successful tool call. */
export async function readTargets(call: ToolCall, run: Run): Promise<ReadTarget[]> {
  const input = call.tool_input ?? {};
  const name = call.tool_name;

  if (name === 'Read') {
    const fp = typeof input.file_path === 'string' ? input.file_path : null;
    return fp ? localFileReads(resolve(call.cwd, fp), run) : [];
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

  if (name === 'Bash') {
    const cmd = typeof input.command === 'string' ? input.command : '';
    const { files, remote } = findReads(cmd, call.cwd);
    const out: ReadTarget[] = [];
    // Only touch git for args that could be templates once resolved.
    for (const f of files) {
      for (const abs of expandArg(f.cwd, f.arg)) {
        if (!/issue_template/i.test(abs)) continue;
        out.push(...(await localFileReads(abs, run)));
      }
    }
    let defRepo: Promise<string | null> | null = null;
    const fallback = () => (defRepo ??= repoFromCwd(call.cwd, run));
    for (const r of remote) {
      if (!isTemplatePath(r.path)) continue;
      const repo = await resolvePlaceholders(r.repo, fallback);
      if (repo) out.push({ repo, path: r.path });
    }
    return out;
  }

  return [];
}
