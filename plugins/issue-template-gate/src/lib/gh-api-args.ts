// Pure parsing of `gh` argument lists: `gh api` flags, method, endpoint, -R/--repo, and the
// query/variables of a `gh api graphql` call.

/** gh api flags that take a value (short and long). */
const GH_API_VALUE_FLAGS = new Set([
  '-X', '--method', '-f', '--raw-field', '-F', '--field', '-H', '--header', '--input',
  '-q', '--jq', '-t', '--template', '--hostname', '-p', '--preview', '--cache',
]);
const GH_API_FIELD_FLAGS = new Set(['-f', '--raw-field', '-F', '--field', '--input']);

export interface GhApiCall {
  endpoint: string | null;
  method: string | null;
  hasFields: boolean;
}

/** Parse `gh api` arguments (argv after `api`). */
export function parseGhApi(args: string[]): GhApiCall {
  let endpoint: string | null = null;
  let method: string | null = null;
  let hasFields = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a.startsWith('--') && a.includes('=')) {
      const name = a.slice(0, a.indexOf('='));
      const val = a.slice(a.indexOf('=') + 1);
      if (name === '--method') method = val;
      if (GH_API_FIELD_FLAGS.has(name)) hasFields = true;
      continue;
    }
    // Attached short value, e.g. -XPOST or -fkey=v
    if (/^-[XfFHqtp]./.test(a)) {
      if (a[1] === 'X') method = a.slice(2);
      if ('fF'.includes(a[1])) hasFields = true;
      continue;
    }
    if (GH_API_VALUE_FLAGS.has(a)) {
      if (a === '-X' || a === '--method') method = args[i + 1] ?? null;
      if (GH_API_FIELD_FLAGS.has(a)) hasFields = true;
      i++;
      continue;
    }
    if (a.startsWith('-')) continue;
    if (endpoint === null) endpoint = a;
  }
  return { endpoint, method, hasFields };
}

/** Effective HTTP method of a gh api call: explicit, else POST when fields are sent, else GET. */
export function effectiveMethod(call: GhApiCall): string {
  if (call.method) return call.method.toUpperCase();
  return call.hasFields ? 'POST' : 'GET';
}

/** Strip an api.github.com URL prefix, leading slash, and query string from a gh api endpoint. */
export function cleanEndpoint(ep: string): string {
  return ep.replace(/^https?:\/\/api\.github\.com\//i, '').replace(/^\/+/, '').replace(/[?#].*$/, '');
}

/** Value of -R/--repo in an argv list, or null. */
export function repoFlag(args: string[]): string | null {
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '-R' || a === '--repo') return args[i + 1] ?? null;
    if (a.startsWith('--repo=')) return a.slice('--repo='.length);
    if (a.startsWith('-R') && a.length > 2) return a.slice(2);
  }
  return null;
}

/** A `gh api graphql` call. Files are not read here (this module stays pure). */
export interface GraphqlCall {
  /** Inline query text (from -f/-F query=...), if any. */
  query: string | null;
  /** `-F query=@file`. */
  queryFile: string | null;
  /** `--input file` (JSON body with query and variables), `-` for stdin. */
  inputFile: string | null;
  /** -f/-F key=value fields other than `query`. */
  vars: Record<string, string>;
  /** The whole command text, for heredoc bodies the tokenizer splits off. */
  commandText: string;
}

/** Collect query, query file, input file, and variables from `gh api graphql` args. */
export function parseGraphql(args: string[], commandText: string): GraphqlCall {
  const call: GraphqlCall = { query: null, queryFile: null, inputFile: null, vars: {}, commandText };
  const field = (flag: string, kv: string) => {
    const eq = kv.indexOf('=');
    if (eq < 0) return;
    const key = kv.slice(0, eq);
    const val = kv.slice(eq + 1);
    const typed = flag === '-F' || flag === '--field';
    if (key === 'query') {
      if (typed && val.startsWith('@')) call.queryFile = val.slice(1);
      else call.query = val;
    } else call.vars[key] = val;
  };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a.startsWith('--') && a.includes('=')) {
      const name = a.slice(0, a.indexOf('='));
      const val = a.slice(a.indexOf('=') + 1);
      if (name === '--input') call.inputFile = val;
      else if (name === '--field' || name === '--raw-field') field(name, val);
      continue;
    }
    if (/^-[fF]./.test(a)) {
      field(a.slice(0, 2), a.slice(2));
      continue;
    }
    if (a === '-f' || a === '-F' || a === '--field' || a === '--raw-field') {
      field(a, args[++i] ?? '');
      continue;
    }
    if (a === '--input') {
      call.inputFile = args[++i] ?? null;
      continue;
    }
    if (GH_API_VALUE_FLAGS.has(a)) i++;
  }
  return call;
}
