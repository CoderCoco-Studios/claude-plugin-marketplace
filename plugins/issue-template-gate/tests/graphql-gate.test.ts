// gh api graphql createIssue gating, end to end through IssueGate with a fake runner.

import { expect, test } from 'bun:test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { overrideHint } from '../src/lib/templates.ts';
import { fakeRun, ok, tmp } from './helpers.ts';
import { deps, detectCreates, gate, HINT_CORE, listing, pre } from './hook-harness.ts';

const NODE_LOOKUP = 'gh api graphql -f query=query($id: ID!) { node(id: $id) { ... on Repository { nameWithOwner } } }';
const MUTATION = 'mutation($repositoryId: ID!, $title: String!) { createIssue(input: {repositoryId: $repositoryId, title: $title}) { issue { url } } }';

test('gh api graphql createIssue: detected from -f query, --input JSON, -F query=@file, and heredoc stdin', () => {
  const dir = tmp();
  writeFileSync(join(dir, 'q.graphql'), MUTATION);
  writeFileSync(join(dir, 'body.json'), JSON.stringify({ query: MUTATION, variables: { repositoryId: 'R_2' } }));
  const det = (command: string) => detectCreates({ ...pre(command, dir) });
  expect(det(`gh api graphql -f query='${MUTATION}' -f repositoryId=R_1 -f title=t`)).toMatchObject([{ via: 'gh-graphql', repo: null, repositoryId: 'R_1' }]);
  expect(det('gh api graphql --input body.json')).toMatchObject([{ via: 'gh-graphql', repo: null, repositoryId: 'R_2' }]);
  expect(det('gh api graphql -F query=@q.graphql -f owner=o -f name=r')).toMatchObject([{ via: 'gh-graphql', repo: 'o/r' }]);
  expect(det(`gh api graphql --input - <<'EOF'\n{"query":"mutation { createIssue(input:{repositoryId:\\"R_3\\", title:\\"t\\"}) { issue { url } } }"}\nEOF`)).toMatchObject([{ via: 'gh-graphql', repo: null, repositoryId: 'R_3' }]);
  expect(det(`gh api graphql -f query='mutation { createIssue(input:{title:"t"}) { issue { url } } }'`)).toMatchObject([{ via: 'gh-graphql', repo: null }]);
  // Non-createIssue GraphQL is not gated.
  expect(det(`gh api graphql -f query='{ viewer { login } }'`)).toEqual([]);
  expect(det(`gh api graphql -f query='mutation { addComment(input:{}) { clientMutationId } }'`)).toEqual([]);
});

test('gh api graphql createIssue: repositoryId resolves via node(id); owner/name vars; cwd fallback', async () => {
  const run = fakeRun({
    [NODE_LOOKUP + ' -f id=R_1']: ok('cli/cli\n'),
    'gh api repos/cli/cli/contents/.github/ISSUE_TEMPLATE': listing('cli/cli', ['config.yml']),
    'gh api repos/o/r/contents/.github/ISSUE_TEMPLATE': listing('o/r', ['bug.yml']),
    'gh repo view': ok('o/r'),
  });
  const d = deps(run);
  const viaId = await gate(pre(`gh api graphql -f query='${MUTATION}' -f repositoryId=R_1 -f title=t`), d);
  expect(viaId?.decision === 'deny' && viaId.reason).toContain('for cli/cli');
  expect(viaId?.decision === 'deny' && viaId.reason).toContain(HINT_CORE);
  const viaVars = await gate(pre(`gh api graphql -f query='mutation { createIssue(input:{title:"t"}) { issue { url } } }' -f owner=cli -f name=cli`), d);
  expect(viaVars?.decision === 'deny' && viaVars.reason).toContain('for cli/cli');
  const viaCwd = await gate(pre(`gh api graphql -f query='mutation { createIssue(input:{title:"t"}) { issue { url } } }'`), d);
  expect(viaCwd?.decision === 'deny' && viaCwd.reason).toContain('for o/r');
});

test('gh api graphql createIssue: unresolvable repositoryId → deny asking for the repo, with hint', async () => {
  const r = await gate(pre(`gh api graphql -f query='${MUTATION}' -f repositoryId=R_bad -f title=t`), deps(fakeRun({ 'gh repo view': ok('o/r') })));
  expect(r?.decision).toBe('deny');
  if (r?.decision !== 'deny') throw new Error();
  expect(r.reason).toContain('could not determine the target repository');
  expect(r.reason).toContain('R_bad');
  expect(r.reason).toContain(overrideHint(null));
});

test('gh api graphql createIssue: repositoryId under any variable name, in a JSON heredoc, or as a bracketed field', () => {
  const dir = tmp();
  const q = 'mutation($i:CreateIssueInput!){createIssue(input:$i){issue{url}}}';
  writeFileSync(join(dir, 'body.json'), JSON.stringify({ query: q, variables: { i: { repositoryId: 'R_4', title: 't' } } }));
  const det = (command: string) => detectCreates({ ...pre(command, dir) });
  expect(det('gh api graphql --input body.json')).toMatchObject([{ repositoryId: 'R_4' }]);
  const json = JSON.stringify({ query: q, variables: { i: { title: 'x' } } }).replace('"title"', '"repositoryId": "R_5", "title"');
  expect(det(`gh api graphql --input - <<'EOF'\n${json}\nEOF`)).toMatchObject([{ repositoryId: 'R_5' }]);
  expect(det(`gh api graphql -f query='${q}' -F 'input[repositoryId]=R_6'`)).toMatchObject([{ repositoryId: 'R_6' }]);
});
