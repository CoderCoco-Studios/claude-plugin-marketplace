import { expect, test } from 'bun:test';
import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import { GitHubCli } from '../src/lib/github-cli.ts';
import { defaultRun, type Run } from '../src/lib/run.ts';
import { SessionStore } from '../src/lib/session-store.ts';
import { ReadTracker, type ToolCall } from '../src/track.ts';

const readTargets = (call: ToolCall, run: Run) => new ReadTracker(new SessionStore(tmp(), 's'), new GitHubCli(run), run).targets(call);
const expandArg = ReadTracker.expandArg;
import { BUG_YML, CONFIG_YML, fakeRun, fixtureRepo, ok, tmp } from './helpers.ts';

const fork = () =>
  realpathSync(
    fixtureRepo(
      { '.github/ISSUE_TEMPLATE/bug.yml': BUG_YML, '.github/ISSUE_TEMPLATE/config.yml': CONFIG_YML, 'README.md': 'x' },
      { origin: 'git@github.com:me/widgets.git', upstream: 'https://github.com/acme/widgets.git' },
    ),
  );

test('Read tool: template recorded under every GitHub remote; non-templates ignored', async () => {
  const root = fork();
  const call = (fp: string) => readTargets({ tool_name: 'Read', tool_input: { file_path: fp }, cwd: root }, defaultRun);
  expect(await call(join(root, '.github/ISSUE_TEMPLATE/bug.yml'))).toEqual([
    { repo: 'me/widgets', path: '.github/ISSUE_TEMPLATE/bug.yml' },
    { repo: 'acme/widgets', path: '.github/ISSUE_TEMPLATE/bug.yml' },
  ]);
  expect(await call(join(root, 'README.md'))).toEqual([]);
});

test('Bash: cat glob expands against cwd; ls/find do not count', async () => {
  const root = fork();
  const call = (command: string) => readTargets({ tool_name: 'Bash', tool_input: { command }, cwd: root }, defaultRun);
  const paths = (await call('cat .github/ISSUE_TEMPLATE/*')).filter((t) => t.repo === 'acme/widgets').map((t) => t.path).sort();
  expect(paths).toEqual(['.github/ISSUE_TEMPLATE/bug.yml', '.github/ISSUE_TEMPLATE/config.yml']);
  expect(await call('ls .github/ISSUE_TEMPLATE && find .github -name "*.yml"')).toEqual([]);
  expect(expandArg(root, '.github/ISSUE_TEMPLATE/*.yml')).toHaveLength(2);
});

test('Bash: gh api contents with placeholders resolves from cwd; curl raw URL', async () => {
  const run = fakeRun({ 'gh repo view': ok('acme/widgets\n') });
  const call = (command: string) => readTargets({ tool_name: 'Bash', tool_input: { command }, cwd: '/w' }, run);
  expect(await call('gh api repos/{owner}/{repo}/contents/.github/ISSUE_TEMPLATE/bug.yml')).toEqual([{ repo: 'acme/widgets', path: '.github/ISSUE_TEMPLATE/bug.yml' }]);
  expect(await call('gh api repos/o/r/contents/.github/ISSUE_TEMPLATE')).toEqual([]);
  expect(await call('curl -s https://raw.githubusercontent.com/o/r/main/.github/ISSUE_TEMPLATE/config.yml')).toEqual([{ repo: 'o/r', path: '.github/ISSUE_TEMPLATE/config.yml' }]);
});

test('WebFetch and GitHub MCP get_file_contents', async () => {
  const run = fakeRun({});
  expect(await readTargets({ tool_name: 'WebFetch', tool_input: { url: 'https://github.com/o/r/blob/main/.github/ISSUE_TEMPLATE/bug.yml' }, cwd: '/' }, run)).toEqual([{ repo: 'o/r', path: '.github/ISSUE_TEMPLATE/bug.yml' }]);
  const mcp = (path: string) => readTargets({ tool_name: 'mcp__github__get_file_contents', tool_input: { owner: 'o', repo: 'r', path }, cwd: '/' }, run);
  expect(await mcp('.github/ISSUE_TEMPLATE/config.yml')).toEqual([{ repo: 'o/r', path: '.github/ISSUE_TEMPLATE/config.yml' }]);
  expect(await mcp('.github/ISSUE_TEMPLATE')).toEqual([]); // a directory never matches a file
  expect(await readTargets({ tool_name: 'Grep', tool_input: {}, cwd: '/' }, run)).toEqual([]);
});
