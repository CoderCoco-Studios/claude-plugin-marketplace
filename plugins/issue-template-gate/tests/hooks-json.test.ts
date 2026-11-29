// hooks/hooks.json: event wiring. The PreToolUse matcher must reach every tool the state guard
// needs to see (MCP included) while skipping the read-only Read/Grep/Glob.

import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

interface HookCommand {
  type: string;
  command: string;
  args?: string[];
  timeout?: number;
}
interface HookEntry {
  matcher?: string;
  hooks: HookCommand[];
}

const config = JSON.parse(readFileSync(join(import.meta.dir, '../hooks/hooks.json'), 'utf8')) as { hooks: Record<string, HookEntry[]> };

const mainCommand = (event: string) => ({ type: 'command', command: 'bun', args: ['run', '${CLAUDE_PLUGIN_ROOT}/src/main.ts', event] });

// @spec ITG-HOOK-030
test('PreToolUse: one hook whose matcher matches every tool except Read, Grep, and Glob', () => {
  const entries = config.hooks.PreToolUse;
  expect(entries).toHaveLength(1);
  const [entry] = entries;
  expect(entry.hooks).toHaveLength(1);
  expect(entry.hooks[0]).toEqual({ ...mainCommand('PreToolUse'), timeout: 30 });
  expect(typeof entry.matcher).toBe('string');
  const re = new RegExp(entry.matcher as string);
  for (const tool of ['Bash', 'Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'WebFetch', 'Task', 'mcp__filesystem__write_file', 'mcp__github__create_issue']) {
    expect({ tool, matched: re.test(tool) }).toEqual({ tool, matched: true });
  }
  for (const tool of ['Read', 'Grep', 'Glob']) {
    expect({ tool, matched: re.test(tool) }).toEqual({ tool, matched: false });
  }
});

// @spec ITG-HOOK-002
test('PostToolUse: one hook for Read, Bash, WebFetch, and MCP get_file_contents', () => {
  const entries = config.hooks.PostToolUse;
  expect(entries).toHaveLength(1);
  expect(entries[0].matcher).toBe('^(Read|Bash|WebFetch|mcp__.*github.*__get_file_contents)$');
  expect(entries[0].hooks).toEqual([{ ...mainCommand('PostToolUse'), timeout: 30 }]);
});

// @spec ITG-HOOK-003
test('UserPromptSubmit: one hook with no matcher', () => {
  const entries = config.hooks.UserPromptSubmit;
  expect(entries).toHaveLength(1);
  expect(entries[0].matcher).toBeUndefined();
  expect(entries[0].hooks).toEqual([{ ...mainCommand('UserPromptSubmit'), timeout: 10 }]);
});
