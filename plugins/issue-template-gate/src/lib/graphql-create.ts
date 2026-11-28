// Decide whether a `gh api graphql` call is a createIssue mutation and extract its repo hints
// (repositoryId, owner/name). Reads -F query=@file and --input files relative to the command's cwd.

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { IssueCreate } from './bash-command.ts';
import type { GraphqlCall } from './gh-api-args.ts';

const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);

function readText(cwd: string, file: string | null): string | null {
  if (!file || file === '-') return null;
  try {
    return readFileSync(resolve(cwd, file), 'utf8');
  } catch {
    return null;
  }
}

/**
 * Is a `gh api graphql` call a createIssue mutation, and what repo hints does it carry?
 * Query text comes from -f/-F query=..., -F query=@file, or --input JSON; when none of those is
 * readable (e.g. a heredoc on stdin) the whole command text is searched instead.
 */
export function graphqlCreate(g: GraphqlCall, cwd: string): IssueCreate | null {
  const texts: string[] = [];
  let vars: Record<string, unknown> = { ...g.vars };
  if (g.query) texts.push(g.query);
  const qf = readText(cwd, g.queryFile);
  if (qf) texts.push(qf);
  const input = readText(cwd, g.inputFile);
  if (input) {
    try {
      const body = JSON.parse(input) as { query?: unknown; variables?: Record<string, unknown> };
      if (typeof body.query === 'string') texts.push(body.query);
      if (body.variables && typeof body.variables === 'object') vars = { ...body.variables, ...vars };
    } catch {
      texts.push(input);
    }
  }
  const text = texts.length ? texts.join('\n') : g.commandText;
  if (!/\bcreateIssue\b/.test(text)) return null;

  const nested = vars.input && typeof vars.input === 'object' ? (vars.input as Record<string, unknown>) : {};
  const repositoryId =
    str(vars.repositoryId) ?? str(nested.repositoryId) ?? str(vars.repoId) ?? text.match(/repositoryId\s*:\s*\\?"([^"\\]+)\\?"/)?.[1];
  if (repositoryId) return { via: 'gh-graphql', repo: null, repositoryId };
  const owner = str(vars.owner);
  const name = str(vars.name) ?? str(vars.repo) ?? str(vars.repository);
  return { via: 'gh-graphql', repo: owner && name ? `${owner}/${name}` : null };
}
