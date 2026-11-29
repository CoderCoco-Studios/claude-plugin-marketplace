import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { reminderFor } from './pr-wait-hook.ts';

const SCRIPT = '/abs/plugins/pr-watch/scripts/pr-wait.ts';
const HOOK = join(import.meta.dir, 'pr-wait-hook.ts');

/** Runs the hook as a real process with `input` on stdin. */
async function runHook(input: string): Promise<{ code: number; out: string }> {
  const p = Bun.spawn([process.execPath, 'run', HOOK], {
    stdin: new Blob([input]),
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [out, code] = await Promise.all([new Response(p.stdout).text(), p.exited]);
  return { code, out };
}

/** @spec PRW-WAIT-081 */
test('fires on each trigger command with the waiter path, exit-code hints, and no-hand-rolled-loop rule', () => {
  for (const cmd of ['gh pr create --fill', 'gh pr merge 7 --squash', 'gh pr checks 7', 'gh pr ready 7', 'git push', 'git push -u origin feat']) {
    const msg = reminderFor(cmd, SCRIPT);
    expect(msg).not.toBeNull();
    expect(msg).toContain(`bun run "${SCRIPT}" <pr> [owner/name]`);
    expect(msg).toMatch(/run_in_background/);
    expect(msg).toMatch(/exit 3/);
    expect(msg).toMatch(/git merge origin\/<base>/);
    expect(msg).toMatch(/exit 4/);
    expect(msg).toMatch(/other open PRs/);
    expect(msg).toMatch(/hand-roll/);
  }
});

/** @spec PRW-WAIT-081 */
test('fires on git -C <path> push', () => {
  expect(reminderFor('git -C /tmp/wt push origin HEAD', SCRIPT)).not.toBeNull();
  expect(reminderFor('git -C "/tmp/my wt" push', SCRIPT)).not.toBeNull();
});

/** @spec PRW-WAIT-082 */
test('git push adds the --sha hint; gh pr commands do not', () => {
  expect(reminderFor('git push', SCRIPT)).toContain('--sha $(git rev-parse HEAD)');
  expect(reminderFor('git add -A && git push -u origin feat', SCRIPT)).toContain('--sha $(git rev-parse HEAD)');
  expect(reminderFor('gh pr create --fill', SCRIPT)).not.toContain('--sha');
});

/** @spec PRW-WAIT-082 */
test('git -C <path> push: the --sha hint runs rev-parse in the same <path>', () => {
  for (const [cmd, path] of [
    ['git -C wt push', 'wt'],
    ['git -C /tmp/wt push origin HEAD', '/tmp/wt'],
    ['cd x && git -C "/tmp/my wt" push', '"/tmp/my wt"'],
    ["git -C '/tmp/my wt' push", "'/tmp/my wt'"],
  ] as const) {
    const msg = reminderFor(cmd, SCRIPT)!;
    expect(msg).toContain(`--sha $(git -C ${path} rev-parse HEAD)`);
    expect(msg).not.toContain('--sha $(git rev-parse HEAD)');
  }
});

/** @spec PRW-WAIT-086 */
test('fires at every command position', () => {
  for (const cmd of [
    'git add -A && git push',
    'cd wt; gh pr create --fill',
    'false || git push',
    'echo y | gh pr merge 7',
    '(gh pr ready 7)',
    'url=$(gh pr create --fill)',
    'GH_TOKEN=x gh pr checks 7',
    'A=1 B="two words" git push',
    'git commit -m msg\ngit push',
    '  git push',
  ]) {
    expect(reminderFor(cmd, SCRIPT)).not.toBeNull();
  }
});

/** @spec PRW-WAIT-086 */
test('does not fire on trigger phrases that are not at a command position', () => {
  for (const cmd of [
    'git commit -m "run gh pr create later"',
    "echo 'then git push it'",
    'cat <<EOF > notes.md\nRemember: gh pr create after review\nand git push too\nEOF',
    'git pushx',
    'gh pr view 7',
    'gh pr creates',
    'git status',
  ]) {
    expect(reminderFor(cmd, SCRIPT)).toBeNull();
  }
});

/** @spec PRW-WAIT-086 */
test('separators inside quoted text or heredoc bodies are not command positions', () => {
  for (const cmd of [
    'git commit -m "done; git push origin feature"',
    "git commit -m 'wip && gh pr create later'",
    'git commit -m "a \\" ; git push"',
    "cat <<'EOF' > f\ngit push\nEOF",
    'cat <<-EOF > f\n\tx; gh pr create\n\tEOF',
    "cat <<'EOF'\n$(gh pr create --fill)\nEOF",
    'echo if git push',
    'cat <<EOF\n\\$(gh pr create --fill)\nEOF',
    'echo a&&b',
    'echo done # & git push',
    'ls # ; gh pr create',
  ]) {
    expect(reminderFor(cmd, SCRIPT)).toBeNull();
  }
});

/** @spec PRW-WAIT-086 */
test('real separators still fire after quoted text and heredocs', () => {
  for (const cmd of [
    'git status; git push origin feature',
    'git commit -m "done; ok" && git push',
    'cat <<EOF > f\ngit push\nEOF\ngit push',
    'url="$(gh pr create --fill)"',
    'if git push; then :; fi',
    'while true; do gh pr checks 7; done',
    'set -e; ! git push',
    '{ git push; }',
    'cat <<< hello\ngit push',
    'cat <<EOF\n$(gh pr create --fill)\nEOF',
    'git status & git push',
    'echo a#b; git push',
    '# push now\ngit push',
    'cat <<EOF\n$(\ngit push\n)\nEOF',
  ]) {
    expect(reminderFor(cmd, SCRIPT)).not.toBeNull();
  }
  expect(reminderFor('git commit -m "x; y" && git -C "/tmp/my wt" push', SCRIPT)).toContain('--sha $(git -C "/tmp/my wt" rev-parse HEAD)');
});

/** @spec PRW-WAIT-083 */
test('prints nothing when the command already runs pr-wait', () => {
  expect(reminderFor(`git push && bun run "${SCRIPT}" 7 o/r --sha abc1234`, SCRIPT)).toBeNull();
  expect(reminderFor('gh pr create --fill # then pr-wait', SCRIPT)).toBeNull();
});

/** @spec PRW-WAIT-081 @spec PRW-WAIT-085 */
test('process: prints PostToolUse additionalContext JSON with the absolute waiter path', async () => {
  const { code, out } = await runHook(JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'git push' } }));
  expect(code).toBe(0);
  const parsed = JSON.parse(out);
  expect(parsed.hookSpecificOutput.hookEventName).toBe('PostToolUse');
  const ctx: string = parsed.hookSpecificOutput.additionalContext;
  expect(ctx).toContain(`bun run "${join(import.meta.dir, 'pr-wait.ts')}"`);
  expect(ctx).toContain('--sha $(git rev-parse HEAD)');
});

/** @spec PRW-WAIT-084 @spec PRW-WAIT-085 */
test('process: malformed input or no string command prints nothing and exits 0', async () => {
  for (const input of [
    'not json',
    '',
    '{}',
    '{"tool_input":{}}',
    '{"tool_input":{"command":42}}',
    'null',
    '[1,2]',
  ]) {
    expect(await runHook(input)).toEqual({ code: 0, out: '' });
  }
});

/** @spec PRW-WAIT-085 */
test('process: a non-trigger command prints nothing and exits 0', async () => {
  expect(await runHook(JSON.stringify({ tool_input: { command: 'ls -la' } }))).toEqual({ code: 0, out: '' });
});

/** @spec PRW-WAIT-080 */
test('hooks.json registers the hook as a PostToolUse command hook on Bash, run with bun from CLAUDE_PLUGIN_ROOT', async () => {
  const cfg = await Bun.file(join(import.meta.dir, '..', 'hooks', 'hooks.json')).json();
  const entries: Array<{ matcher?: string; hooks?: Array<{ type?: string; command?: string; args?: string[] }> }> =
    cfg.hooks?.PostToolUse ?? [];
  const found = entries.some(
    (e) =>
      new RegExp(e.matcher ?? '').test('Bash') &&
      (e.hooks ?? []).some((h) => {
        const line = [h.command ?? '', ...(h.args ?? [])].join(' ');
        return h.type === 'command' && /\bbun\b.*\brun\b/.test(line) && line.includes('${CLAUDE_PLUGIN_ROOT}/scripts/pr-wait-hook.ts');
      }),
  );
  expect(found).toBe(true);
});
