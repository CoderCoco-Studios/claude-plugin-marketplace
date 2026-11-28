import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { validate } from './validate';

const roots: string[] = [];

afterEach(() => {
  while (roots.length) rmSync(roots.pop()!, { recursive: true, force: true });
});

function write(root: string, rel: string, content: string) {
  const path = join(root, rel);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

const skill = (desc = 'Does a thing.') => `---\nname: s\ndescription: ${desc}\n---\n\n# Body\n`;

/** Builds a valid two-plugin marketplace in a fresh temp dir and returns its root. */
function fixture(): string {
  const root = mkdtempSync(join(tmpdir(), 'validate-'));
  roots.push(root);
  write(root, '.claude-plugin/marketplace.json', JSON.stringify({
    name: 'm',
    owner: { name: 'o' },
    plugins: [
      { name: 'alpha', source: './plugins/alpha', description: 'a' },
      { name: 'beta', source: './plugins/beta', description: 'b' },
    ],
  }));
  for (const name of ['alpha', 'beta']) {
    write(root, `plugins/${name}/.claude-plugin/plugin.json`, JSON.stringify({
      name, description: `${name} plugin`, version: '1.2.3', author: { name: 'o' }, license: 'MIT',
    }));
    write(root, `plugins/${name}/skills/do-it/SKILL.md`, skill());
  }
  write(root, 'plugins/alpha/agents/helper.md', '---\nname: helper\ndescription: >\n  Folded\n  description.\n---\nBody\n');
  write(root, 'plugins/alpha/hooks/hooks.json', JSON.stringify({ hooks: {} }));
  return root;
}

function patchJson(root: string, rel: string, fn: (j: any) => void) {
  const path = join(root, rel);
  const j = JSON.parse(require('node:fs').readFileSync(path, 'utf8'));
  fn(j);
  writeFileSync(path, JSON.stringify(j));
}

const PJ = 'plugins/alpha/.claude-plugin/plugin.json';
const MJ = '.claude-plugin/marketplace.json';

describe('validate', () => {
  test('valid fixture has no errors', () => {
    expect(validate(fixture())).toEqual([]);
  });

  test('missing marketplace.json', () => {
    const root = fixture();
    rmSync(join(root, MJ));
    expect(validate(root).join('\n')).toContain('marketplace.json');
  });

  test('marketplace.json does not parse', () => {
    const root = fixture();
    write(root, MJ, '{ nope');
    expect(validate(root).join('\n')).toMatch(/marketplace\.json.*(parse|JSON)/i);
  });

  test('plugin.json does not parse', () => {
    const root = fixture();
    write(root, PJ, '{ nope');
    expect(validate(root).join('\n')).toMatch(/alpha.*plugin\.json.*(parse|JSON)/i);
  });

  for (const field of ['name', 'description', 'version', 'author', 'license']) {
    test(`plugin.json missing ${field}`, () => {
      const root = fixture();
      patchJson(root, PJ, (j) => { delete j[field]; });
      expect(validate(root).join('\n')).toContain(`"${field}"`);
    });
  }

  test('plugin.json version not semver', () => {
    const root = fixture();
    patchJson(root, PJ, (j) => { j.version = '1.2'; });
    expect(validate(root).join('\n')).toMatch(/semver/i);
  });

  test('plugin.json name differs from dir name', () => {
    const root = fixture();
    patchJson(root, PJ, (j) => { j.name = 'gamma'; });
    expect(validate(root).join('\n')).toMatch(/gamma/);
  });

  test('catalog source path missing', () => {
    const root = fixture();
    patchJson(root, MJ, (j) => { j.plugins.push({ name: 'ghost', source: './plugins/ghost', description: 'x' }); });
    expect(validate(root).join('\n')).toMatch(/ghost.*does not exist/);
  });

  test('catalog name differs from plugin.json name', () => {
    const root = fixture();
    patchJson(root, MJ, (j) => { j.plugins[0].name = 'alpha2'; });
    expect(validate(root).join('\n')).toMatch(/alpha2/);
  });

  test('plugin dir not in catalog', () => {
    const root = fixture();
    patchJson(root, MJ, (j) => { j.plugins = j.plugins.filter((p: any) => p.name !== 'beta'); });
    expect(validate(root).join('\n')).toMatch(/plugins\/beta.*not listed/);
  });

  test('SKILL.md without frontmatter', () => {
    const root = fixture();
    write(root, 'plugins/beta/skills/do-it/SKILL.md', '# No frontmatter\n');
    expect(validate(root).join('\n')).toMatch(/beta\/skills\/do-it\/SKILL\.md.*frontmatter/);
  });

  test('SKILL.md with empty description', () => {
    const root = fixture();
    write(root, 'plugins/beta/skills/do-it/SKILL.md', skill('""'));
    expect(validate(root).join('\n')).toMatch(/beta\/skills\/do-it\/SKILL\.md.*description/);
  });

  test('skill dir without SKILL.md', () => {
    const root = fixture();
    mkdirSync(join(root, 'plugins/beta/skills/empty'), { recursive: true });
    expect(validate(root).join('\n')).toMatch(/beta\/skills\/empty.*SKILL\.md/);
  });

  test('agent without description', () => {
    const root = fixture();
    write(root, 'plugins/alpha/agents/helper.md', '---\nname: helper\n---\nBody\n');
    expect(validate(root).join('\n')).toMatch(/alpha\/agents\/helper\.md.*description/);
  });

  test('hooks.json does not parse', () => {
    const root = fixture();
    write(root, 'plugins/alpha/hooks/hooks.json', '{ nope');
    expect(validate(root).join('\n')).toMatch(/hooks\.json/);
  });

  test('reports every error, not just the first', () => {
    const root = fixture();
    write(root, 'plugins/alpha/hooks/hooks.json', '{ nope');
    write(root, 'plugins/beta/skills/do-it/SKILL.md', '# none\n');
    expect(validate(root).length).toBeGreaterThanOrEqual(2);
  });

  test('CLI exits 1 on errors and 0 when clean', () => {
    const root = fixture();
    const script = join(import.meta.dir, 'validate.ts');
    expect(Bun.spawnSync(['bun', script, root]).exitCode).toBe(0);
    write(root, PJ, '{ nope');
    const bad = Bun.spawnSync(['bun', script, root]);
    expect(bad.exitCode).toBe(1);
    expect(bad.stderr.toString()).toContain('plugin.json');
  });
});
