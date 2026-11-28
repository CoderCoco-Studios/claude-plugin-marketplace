import { expect, test } from 'bun:test';
import { GitHubCli } from '../src/lib/github-cli.ts';
import { fail, fakeRun, notFound, ok } from './helpers.ts';

test('isNotFound: only gh HTTP 404 counts; a missing gh binary does not', () => {
  expect(GitHubCli.isNotFound(notFound())).toBe(true);
  expect(GitHubCli.isNotFound({ code: 127, stdout: '', stderr: 'Executable not found in $PATH: "gh" (HTTP 404)' })).toBe(false);
  expect(GitHubCli.isNotFound(fail('HTTP 401: Bad credentials'))).toBe(false);
  expect(GitHubCli.firstLine('  a\nb')).toBe('a');
});

test('GitHubCli issues the expected gh commands', async () => {
  const run = fakeRun({ 'gh repo view': ok('Acme/W\n'), 'gh api graphql': ok('cli/cli\n') });
  const gh = new GitHubCli(run);
  expect(await gh.repoView('/w')).toBe('Acme/W');
  expect(await gh.repoFromNodeId('R_1')).toBe('cli/cli');
  await gh.contents('o/r', 'ISSUE_TEMPLATE.md', '.path');
  await gh.repoInfo('o/r');
  expect(run.calls).toEqual([
    'gh repo view --json nameWithOwner -q .nameWithOwner',
    'gh api graphql -f query=query($id: ID!) { node(id: $id) { ... on Repository { nameWithOwner } } } -f id=R_1 --jq .data.node.nameWithOwner',
    'gh api repos/o/r/contents/ISSUE_TEMPLATE.md --jq .path',
    'gh api repos/o/r --jq .full_name',
  ]);
  expect(await new GitHubCli(fakeRun({ 'gh api graphql': fail() })).repoFromNodeId('R_x')).toBeNull();
});
