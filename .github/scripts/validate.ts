#!/usr/bin/env bun
/**
 * Structural validation for the plugin marketplace.
 *
 * Usage: bun .github/scripts/validate.ts [repo-root]   (default: cwd)
 *
 * Prints every problem found and exits 1 if there were any, 0 otherwise.
 * No dependencies: frontmatter is checked with a minimal YAML reader that only
 * needs to find a top-level `description` key.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

export const SEMVER =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$/;

const REQUIRED_PLUGIN_FIELDS = ['name', 'description', 'version', 'author', 'license'] as const;

type Json = Record<string, unknown>;

function isDir(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function listDirs(path: string): string[] {
  if (!isDir(path)) return [];
  return readdirSync(path, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();
}

/** Reads and parses a JSON file, pushing an error and returning undefined on failure. */
function readJson(path: string, label: string, errors: string[]): Json | undefined {
  if (!existsSync(path)) {
    errors.push(`${label}: file not found`);
    return undefined;
  }
  try {
    const value = JSON.parse(readFileSync(path, 'utf8'));
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      errors.push(`${label}: expected a JSON object`);
      return undefined;
    }
    return value as Json;
  } catch (e) {
    errors.push(`${label}: failed to parse JSON (${(e as Error).message})`);
    return undefined;
  }
}

function isPresent(v: unknown): boolean {
  if (v === undefined || v === null) return false;
  if (typeof v === 'string') return v.trim() !== '';
  if (typeof v === 'object') return Object.keys(v as object).length > 0;
  return true;
}

/**
 * Returns the frontmatter's `description` value (possibly empty), or null when
 * the file has no `---` frontmatter block at all.
 */
export function frontmatterDescription(text: string): string | null {
  const lines = text.replace(/^﻿/, '').split(/\r?\n/);
  if (lines[0]?.trim() !== '---') return null;
  const end = lines.findIndex((l, i) => i > 0 && l.trim() === '---');
  if (end === -1) return null;
  const body = lines.slice(1, end);
  const i = body.findIndex((l) => /^description\s*:/.test(l));
  if (i === -1) return '';
  let value = body[i].replace(/^description\s*:/, '').trim();
  if (/^[|>][-+0-9]*$/.test(value) || value === '') {
    // Block scalar or value on following indented lines.
    const cont: string[] = [];
    for (const l of body.slice(i + 1)) {
      if (l.trim() === '' || /^\s/.test(l)) cont.push(l.trim());
      else break;
    }
    value = cont.join(' ').trim();
  }
  if (/^(['"])(.*)\1$/.test(value)) value = value.slice(1, -1);
  return value.trim();
}

function checkMarkdown(path: string, label: string, errors: string[]) {
  const desc = frontmatterDescription(readFileSync(path, 'utf8'));
  if (desc === null) errors.push(`${label}: missing YAML frontmatter (--- block at top of file)`);
  else if (desc === '') errors.push(`${label}: frontmatter has no non-empty "description"`);
}

export function validate(rootArg: string): string[] {
  const root = resolve(rootArg);
  const errors: string[] = [];

  // --- catalog ---------------------------------------------------------------
  const catalogLabel = '.claude-plugin/marketplace.json';
  const catalog = readJson(join(root, catalogLabel), catalogLabel, errors);
  const catalogEntries: Json[] = [];
  if (catalog) {
    if (!Array.isArray(catalog.plugins)) errors.push(`${catalogLabel}: "plugins" must be an array`);
    else catalogEntries.push(...(catalog.plugins as Json[]));
  }

  // --- plugins on disk -------------------------------------------------------
  const pluginsDir = join(root, 'plugins');
  const pluginNames = new Map<string, string | undefined>(); // dir -> plugin.json name
  for (const dir of listDirs(pluginsDir)) {
    const base = join(pluginsDir, dir);
    const pjLabel = `plugins/${dir}/.claude-plugin/plugin.json`;
    const pj = readJson(join(base, '.claude-plugin', 'plugin.json'), pjLabel, errors);
    pluginNames.set(dir, typeof pj?.name === 'string' ? pj.name : undefined);
    if (pj) {
      for (const f of REQUIRED_PLUGIN_FIELDS) {
        if (!isPresent(pj[f])) errors.push(`${pjLabel}: missing required field "${f}"`);
      }
      if (isPresent(pj.version) && !(typeof pj.version === 'string' && SEMVER.test(pj.version))) {
        errors.push(`${pjLabel}: "version" ${JSON.stringify(pj.version)} is not valid semver`);
      }
      if (typeof pj.name === 'string' && pj.name !== dir) {
        errors.push(`${pjLabel}: "name" "${pj.name}" does not match directory name "${dir}"`);
      }
    }

    for (const skill of listDirs(join(base, 'skills'))) {
      const label = `plugins/${dir}/skills/${skill}/SKILL.md`;
      const path = join(base, 'skills', skill, 'SKILL.md');
      if (!existsSync(path)) errors.push(`plugins/${dir}/skills/${skill}: missing SKILL.md`);
      else checkMarkdown(path, label, errors);
    }

    const agentsDir = join(base, 'agents');
    if (isDir(agentsDir)) {
      for (const f of readdirSync(agentsDir).filter((f) => f.endsWith('.md')).sort()) {
        checkMarkdown(join(agentsDir, f), `plugins/${dir}/agents/${f}`, errors);
      }
    }

    const hooks = join(base, 'hooks', 'hooks.json');
    if (existsSync(hooks)) readJson(hooks, `plugins/${dir}/hooks/hooks.json`, errors);
  }

  // --- catalog <-> disk ------------------------------------------------------
  const listed = new Set<string>();
  catalogEntries.forEach((entry, i) => {
    const name = typeof entry?.name === 'string' ? entry.name : undefined;
    const label = `${catalogLabel}: plugins[${i}]${name ? ` ("${name}")` : ''}`;
    if (!name) {
      errors.push(`${label}: missing "name"`);
      return;
    }
    if (listed.has(name)) errors.push(`${label}: duplicate plugin name`);
    listed.add(name);
    const source = entry.source;
    if (typeof source !== 'string' || source === '') {
      errors.push(`${label}: missing "source"`);
      return;
    }
    const sourcePath = resolve(root, source);
    if (!isDir(sourcePath)) {
      errors.push(`${label}: source "${source}" does not exist`);
      return;
    }
    const dir = sourcePath.startsWith(pluginsDir + '/') ? sourcePath.slice(pluginsDir.length + 1) : undefined;
    if (dir !== name) errors.push(`${label}: name does not match source directory "${source}"`);
    const pjName = dir ? pluginNames.get(dir) : undefined;
    if (pjName !== undefined && pjName !== name) {
      errors.push(`${label}: name does not match plugin.json name "${pjName}"`);
    }
  });

  for (const dir of pluginNames.keys()) {
    if (catalog && !catalogEntries.some((e) => typeof e?.source === 'string' && resolve(root, e.source) === join(pluginsDir, dir))) {
      errors.push(`plugins/${dir}: not listed in ${catalogLabel}`);
    }
  }

  return errors;
}

if (import.meta.main) {
  const root = process.argv[2] ?? process.cwd();
  const errors = validate(root);
  if (errors.length) {
    for (const e of errors) console.error(`error: ${e}`);
    console.error(`\n${errors.length} problem(s) found.`);
    process.exit(1);
  }
  console.log('Marketplace validation passed.');
}
