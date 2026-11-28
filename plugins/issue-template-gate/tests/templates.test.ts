import { expect, test } from 'bun:test';
import { isTemplatePath, normalizePath, overrideHint, parseGithubFileUrl, templateKey } from '../src/lib/templates.ts';

test('isTemplatePath covers dir templates, config.yml, legacy files, case-insensitively', () => {
  for (const p of ['.github/ISSUE_TEMPLATE/bug.yml', '.github/issue_template/x.yaml', './.github/ISSUE_TEMPLATE/a.md', '.github/ISSUE_TEMPLATE/config.yml', '.github/ISSUE_TEMPLATE.md', 'ISSUE_TEMPLATE.md', 'docs/issue_template.md']) {
    expect(isTemplatePath(p)).toBe(true);
  }
  for (const p of ['.github/ISSUE_TEMPLATE', '.github/ISSUE_TEMPLATE/sub/a.md', '.github/ISSUE_TEMPLATE/a.txt', 'README.md', '.github/PULL_REQUEST_TEMPLATE.md']) {
    expect(isTemplatePath(p)).toBe(false);
  }
});

test('templateKey normalizes repo and path', () => {
  expect(templateKey('CLI/Cli', './.github/ISSUE_TEMPLATE/Bug.yml')).toBe(templateKey('cli/cli', '.github/issue_template/bug.yml'));
  expect(normalizePath('/a//b')).toBe('a/b');
});

test('parseGithubFileUrl handles blob, raw, and raw.githubusercontent URLs', () => {
  expect(parseGithubFileUrl('https://github.com/o/r/blob/main/.github/ISSUE_TEMPLATE/bug.yml')).toEqual({ repo: 'o/r', path: '.github/ISSUE_TEMPLATE/bug.yml' });
  expect(parseGithubFileUrl('https://github.com/o/r/raw/v1/docs/ISSUE_TEMPLATE.md?x=1')).toEqual({ repo: 'o/r', path: 'docs/ISSUE_TEMPLATE.md' });
  expect(parseGithubFileUrl('https://raw.githubusercontent.com/o/r/refs/heads/main/.github/ISSUE_TEMPLATE/config.yml')).toEqual({ repo: 'o/r', path: '.github/ISSUE_TEMPLATE/config.yml' });
  expect(parseGithubFileUrl('https://github.com/o/r/tree/main/.github/ISSUE_TEMPLATE')).toBeNull();
  expect(parseGithubFileUrl('https://github.com/o/r/blob/main/README.md')).toBeNull();
});

test('overrideHint names the repo when known and says Claude cannot override', () => {
  expect(overrideHint('o/r')).toContain('`issue-gate: override o/r`');
  expect(overrideHint(null)).toContain('`issue-gate: override <owner/repo>`');
  expect(overrideHint(null)).toContain('You cannot do this override yourself.');
});
