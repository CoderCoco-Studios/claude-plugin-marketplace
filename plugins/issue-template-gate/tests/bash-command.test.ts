import { expect, test } from 'bun:test';
import { BashCommand } from '../src/lib/bash-command.ts';
import { effectiveMethod, parseGhApi, repoFlag } from '../src/lib/gh-api-args.ts';
import { tokenize } from '../src/lib/shell-tokenizer.ts';

const findIssueCreates = (cmd: string) => new BashCommand(cmd).issueCreates();
const findReads = (cmd: string, cwd: string) => new BashCommand(cmd).templateReads(cwd);

test('tokenize handles quotes, escapes, operators, comments, redirections', () => {
  expect(tokenize(`echo 'a b' "c \\"d\\"" e\\ f`)).toEqual([['echo', 'a b', 'c "d"', 'e f']]);
  expect(tokenize('a && b || c; d | e & f')).toEqual([['a'], ['b'], ['c'], ['d'], ['e'], ['f']]);
  expect(tokenize('cat x # comment\nhead y')).toEqual([['cat', 'x'], ['head', 'y']]);
  expect(tokenize('cat x > out 2>&1 < in')).toEqual([['cat', 'x']]);
  expect(tokenize('a $(b c) `d`')).toEqual([['a', '$'], ['b', 'c'], ['d']]);
});

test('gh issue create is detected with -R/--repo/GH_REPO precedence', () => {
  expect(findIssueCreates('gh issue create --title x')).toMatchObject([{ via: 'gh-issue-create', repo: null }]);
  expect(findIssueCreates('gh issue create -R cli/cli --web')).toMatchObject([{ via: 'gh-issue-create', repo: 'cli/cli' }]);
  expect(findIssueCreates('gh issue create -Rcli/cli')[0].repo).toBe('cli/cli');
  expect(findIssueCreates('gh issue create --repo=o/r')[0].repo).toBe('o/r');
  expect(findIssueCreates('GH_REPO=o/r gh issue create')[0].repo).toBe('o/r');
  expect(findIssueCreates('export GH_REPO=o/r; gh issue create')[0].repo).toBe('o/r');
  expect(findIssueCreates('GH_REPO=x/y gh issue create -R o/r')[0].repo).toBe('o/r');
  expect(findIssueCreates('gh issue new')[0].via).toBe('gh-issue-create');
  expect(findIssueCreates('/usr/bin/gh issue create')).toHaveLength(1);
  expect(findIssueCreates('cd /x && env FOO=1 gh issue create -t t -b "$(cat <<EOF\nbody\nEOF\n)"')).toHaveLength(1);
});

test('non-creates are not gated', () => {
  expect(findIssueCreates('gh issue list')).toEqual([]);
  expect(findIssueCreates('gh issue view 3')).toEqual([]);
  expect(findIssueCreates('echo "gh issue create"')).toEqual([]);
  expect(findIssueCreates('ls -la')).toEqual([]);
  expect(findIssueCreates('gh api repos/o/r/issues')).toEqual([]);
  expect(findIssueCreates('gh api -X GET repos/o/r/issues -f state=open')).toEqual([]);
  expect(findIssueCreates('gh api repos/o/r/issues/3/comments -f body=x')).toEqual([]);
});

test('gh api POST to issues is gated', () => {
  expect(findIssueCreates('gh api repos/o/r/issues -f title=x')).toMatchObject([{ via: 'gh-api', repo: 'o/r' }]);
  expect(findIssueCreates('gh api -X POST /repos/o/r/issues --input body.json')).toMatchObject([{ via: 'gh-api', repo: 'o/r' }]);
  expect(findIssueCreates('gh api --method=post repos/{owner}/{repo}/issues')).toMatchObject([{ via: 'gh-api', repo: '{owner}/{repo}' }]);
  expect(findIssueCreates('gh api -XPOST https://api.github.com/repos/o/r/issues')[0].repo).toBe('o/r');
});

test('parseGhApi / effectiveMethod / repoFlag / BashCommand.ghRepoEnv', () => {
  expect(parseGhApi(['-H', 'Accept: x', 'repos/o/r/contents/a', '--jq', '.content'])).toEqual({ endpoint: 'repos/o/r/contents/a', method: null, hasFields: false });
  expect(effectiveMethod({ endpoint: 'x', method: null, hasFields: true })).toBe('POST');
  expect(effectiveMethod({ endpoint: 'x', method: 'put', hasFields: false })).toBe('PUT');
  expect(repoFlag(['--title', 'x'])).toBeNull();
  expect(new BashCommand('ls').ghRepoEnv()).toBeNull();
});

test('findReads: read verbs, cd tracking, ls/find ignored', () => {
  const r = findReads('cat .github/ISSUE_TEMPLATE/bug.yml && cd sub && head -n 5 a.md; ls .github/ISSUE_TEMPLATE; find . -name x', '/w');
  // head/tail carry their line limit (checked against the file later); `-n 5` is not a file.
  expect(r.files).toEqual([
    { cwd: '/w', arg: '.github/ISSUE_TEMPLATE/bug.yml' },
    { cwd: '/w/sub', arg: 'a.md', maxLines: 5 },
  ]);
  expect(findReads('sed s/a/b/ x.yml', '/w').files.map((f) => f.arg)).toEqual(['s/a/b/', 'x.yml']);
});

test('findReads: partial or discarded output is not a read', () => {
  const files = (cmd: string) => findReads(cmd, '/w').files;
  expect(files('head x.yml')).toEqual([{ cwd: '/w', arg: 'x.yml', maxLines: 10 }]);
  expect(files('tail -1 x.yml')[0].maxLines).toBe(1);
  expect(files('tail -n +1 x.yml')[0].maxLines).toBe(Infinity);
  expect(files('tail -n +3 x.yml')[0].maxLines).toBe(0);
  expect(files('head -c 20 x.yml')[0].maxLines).toBe(0);
  expect(files("sed -n '1,5p' x.yml")).toEqual([]);
  expect(files('sed 5q x.yml')).toEqual([]);
  expect(files('cat x.yml >/dev/null')).toEqual([]);
  expect(files('cat x.yml &> /dev/null')).toEqual([]);
  expect(files('cat x.yml 2>/dev/null')).toHaveLength(1);
  const remote = (cmd: string) => findReads(cmd, '/w').remote;
  expect(remote('gh api repos/o/r/contents/.github/ISSUE_TEMPLATE/bug.yml --jq .sha')).toEqual([]);
  expect(remote('gh api repos/o/r/contents/.github/ISSUE_TEMPLATE/bug.yml -q .name')).toEqual([]);
  expect(remote('gh api repos/o/r/contents/.github/ISSUE_TEMPLATE/bug.yml --jq .content')).toHaveLength(1);
});

test('issue creates behind shell wrappers, bash -c and eval are found', () => {
  for (const cmd of [
    "bash -c 'gh issue create -R o/r --title t'",
    "sh -lc 'gh issue create -R o/r'",
    'eval "gh issue create -R o/r"',
    'timeout 30 gh issue create -R o/r',
    'timeout -s KILL 30 gh issue create -R o/r',
    'xargs -I {} gh issue create -R o/r --title {}',
    'nice -n 5 gh issue create -R o/r',
    'sudo -u x gh issue create -R o/r',
    'stdbuf -o L gh issue create -R o/r',
  ]) {
    expect(findIssueCreates(cmd)).toMatchObject([{ via: 'gh-issue-create', repo: 'o/r' }]);
  }
  expect(findIssueCreates("bash -c 'echo hi'")).toEqual([]);
  expect(findIssueCreates('bash script.sh -c x')).toEqual([]);
});

test('substitutions see the cd and GH_REPO in effect where they run; cd ~ expands', () => {
  const [c] = new BashCommand('cd ../B && echo "$(gh issue create --title t)"').issueCreates('/w/A');
  expect(c.cwd).toBe('/w/A/../B');
  const [d] = new BashCommand('export GH_REPO=o/r; echo "$(gh issue create)"').issueCreates('/w');
  expect(d.ghRepo).toBe('o/r');
  const home = process.env.HOME ?? '';
  expect(new BashCommand('cd ~/proj && gh issue create').issueCreates('/w')[0].cwd).toBe(`${home}/proj`);
  expect(new BashCommand('cd && gh issue create').issueCreates('/w')[0].cwd).toBe(home);
  expect(new BashCommand('gh issue create').issueCreates('/w', 'o/env')[0].repo).toBe('o/env');
});

test('findReads: gh api contents GET counts; POST/PUT does not', () => {
  expect(findReads('gh api repos/cli/cli/contents/.github/ISSUE_TEMPLATE/bug_report.md --jq .content | base64 -d', '/w').remote).toMatchObject([
    { repo: 'cli/cli', path: '.github/ISSUE_TEMPLATE/bug_report.md' },
  ]);
  expect(findReads('gh api /repos/{owner}/{repo}/contents/.github/ISSUE_TEMPLATE/config.yml?ref=main', '/w').remote).toMatchObject([
    { repo: '{owner}/{repo}', path: '.github/ISSUE_TEMPLATE/config.yml' },
  ]);
  expect(findReads('gh api -X PUT repos/o/r/contents/.github/ISSUE_TEMPLATE/a.md -f content=x', '/w').remote).toEqual([]);
});

test('findReads: curl/wget raw URLs', () => {
  expect(findReads('curl -sL https://raw.githubusercontent.com/o/r/main/.github/ISSUE_TEMPLATE/bug.yml', '/w').remote).toMatchObject([
    { repo: 'o/r', path: '.github/ISSUE_TEMPLATE/bug.yml' },
  ]);
  expect(findReads('wget -qO- https://raw.githubusercontent.com/o/r/refs/heads/main/ISSUE_TEMPLATE.md', '/w').remote).toMatchObject([
    { repo: 'o/r', path: 'ISSUE_TEMPLATE.md' },
  ]);
  expect(findReads('curl https://example.com/x', '/w').remote).toEqual([]);
});
