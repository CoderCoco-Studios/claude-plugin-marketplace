# Catalog Specs

Specs for the published marketplace: the catalog file `.claude-plugin/marketplace.json`, the GitHub Pages site (`index.html`, `.nojekyll`), and the user-facing install instructions in `README.md` and `CLAUDE.md`. Design: [catalog-design.md](catalog-design.md).

## Catalog file

- [x] **MKT-CAT-001**: The marketplace shall publish exactly one catalog file, `.claude-plugin/marketplace.json`, as a JSON object with top-level `name` `codercoco-custom-plugin-marketplace`, a `description`, an `owner` object with a `name`, and a `plugins` array.
- [x] **MKT-CAT-002**: The catalog file `.claude-plugin/marketplace.json` shall contain exactly one `plugins` entry for each directory under `plugins/`, and no entry for a plugin that has no directory.
- [x] **MKT-CAT-003**: Each entry in the catalog file's `plugins` array shall carry `name`, `source`, `description`, `author` (an object with `name`), `license`, `repository`, `keywords` (an array of strings), and `category`.
- [x] **MKT-CAT-004**: Each entry in the catalog file's `plugins` array shall list its keys in the order `name`, `source`, `description`, `author`, `license`, `repository`, `keywords`, `category`.
- [x] **MKT-CAT-005**: Each entry in the catalog file's `plugins` array shall have a `name` equal to its plugin's directory name and its plugin's `plugin.json` `name`, and a `source` equal to the relative path string `./plugins/<name>`.
- [x] **MKT-CAT-006**: Each entry in the catalog file's `plugins` array shall have a `description` identical to the `description` in that plugin's `.claude-plugin/plugin.json`.
- [x] **MKT-CAT-007**: Entries in the catalog file's `plugins` array shall not carry a `version`; a plugin's version shall be recorded only in its `.claude-plugin/plugin.json`.

## Pages site

- [x] **MKT-CAT-008**: The repo root shall contain an empty `.nojekyll` file so that GitHub Pages serves the dot-directory `.claude-plugin/` without Jekyll processing.
- [x] **MKT-CAT-009**: When the Pages site page `index.html` loads, it shall fetch the catalog from the page-relative URL `.claude-plugin/marketplace.json` and render it into the plugin list.
- [x] **MKT-CAT-010**: While the Pages site page `index.html` is waiting for the catalog, it shall show a `Loading…` placeholder in the plugin list.
- [x] **MKT-CAT-011**: If the Pages site page `index.html` is served over HTTP(S) and fetching, parsing, or rendering the catalog fails (including a non-2xx response), then the page shall show an error in the plugin list naming `.claude-plugin/marketplace.json` and the failure message.
- [x] **MKT-CAT-012**: If the Pages site page `index.html` is opened from a `file:` URL and loading the catalog fails, then the page shall show a notice explaining that the catalog loads only over HTTP, suggesting a local static server, and linking to `marketplace.json` on GitHub, instead of an error.
- [x] **MKT-CAT-013**: When the catalog loaded by the Pages site page `index.html` has a missing or empty `plugins` array, the page shall show `No plugins yet.` in the plugin list.
- [x] **MKT-CAT-014**: For each entry in the catalog loaded by the Pages site page `index.html`, the page shall render one card showing the entry's `name`, its `description`, the command `/plugin install <name>@<catalog name>`, a tag for its `license` when present, and one tag per `keywords` item.
- [x] **MKT-CAT-015**: If the catalog loaded by the Pages site page `index.html` has no top-level `name`, then the page's per-plugin install commands shall use `codercoco-custom-plugin-marketplace` as the marketplace name.
- [x] **MKT-CAT-018**: The Pages site page `index.html` shall HTML-escape (`&`, `<`, `>`, `"`, `'`) every catalog-derived value and every error message it inserts into the page.
- [x] **MKT-CAT-019**: The Pages site page `index.html` shall show a static install box with the command `/plugin marketplace add CoderCoco/claude-plugin-marketplace` followed by the example command `/plugin install pr-watch@codercoco-custom-plugin-marketplace`.

## Install documentation and repo hygiene

- [x] **MKT-CAT-020**: `README.md` and `CLAUDE.md` shall each document installing from this marketplace as `/plugin marketplace add CoderCoco/claude-plugin-marketplace` followed by `/plugin install <plugin-name>@codercoco-custom-plugin-marketplace`.
- [x] **MKT-CAT-021**: The `README.md` plugin table shall list every plugin in the catalog with a link to its directory, a one-line summary, and a version equal to that plugin's `plugin.json` `version`.
- [x] **MKT-CAT-022**: `README.md` shall state that `bun` must be on the user's `PATH` for each plugin that runs TypeScript with Bun (currently `pr-watch` and `issue-template-gate`).
- [x] **MKT-CAT-023**: The repo's root `.gitignore` shall exclude `node_modules/`, worktree directories (`worktrees/`, `.claude/worktrees/`), local agent state (`.remember/`, `.claude/settings.local.json`), and secret files (`.env*`, `*.pem`).
