/**
 * GENERATED FILE — do not edit.
 *
 * Source: .claude/skills/pairs/SKILL.md
 * Regenerate: npm run sync-skill
 *
 * Edit the markdown, not this file. See scripts/sync-skill.mjs for why the
 * skill has a generated twin rather than one hand-written copy.
 */

export const SKILL_MD = `---
name: pairs
description: Code-graph queries (definitions, callers, impact, outlines) via the \`pairs\` CLI or Copilot tools. Prefer over grep/Read for navigation and safe refactors.
---

# PAiRS

\`pairs <tool> ...\` answers from a prebuilt code graph in a few hundred tokens, as prose. Copilot gets the agent tools (find_symbol, outline, grep_symbols, who_calls, impact, class_info, file_deps, module_map, rename_symbol, context_pack) as language model tools.

- Works from any subdirectory or git worktree: root = nearest dir with \`.pairs/index.db\` or \`.git\` (\`--root <dir>\` / \`PAIRS_ROOT\` override).
- First use auto-indexes (a worktree seeds from the main worktree's index); queries refresh changed files first (\`--no-refresh\` skips).
- Lists are capped; the last line \`… +N more (pass limit=M)\` means add \`--limit M\` (or \`--offset\`). \`[fuzzy]\` = name-matched, unverified.
- Every tool input is a \`--flag\` (\`--kind function\`, \`--include-tests false\`, \`--no-preview\`, \`--direction callees\`); \`pairs <tool> --help\` lists them, unknown flags error.

## Cheapest call for the job

| Need | Command |
|---|---|
| Orientation, first call of a session | \`pairs brief\` (\`--write\` also saves \`.pairs/BRIEF.md\`) |
| Where is X defined | \`pairs find_symbol X\` (doc + first body lines; \`--no-preview\` for one line per hit) |
| Signature, doc, members | \`pairs find_symbol X --full\` |
| Shape of a file | \`pairs outline path\` (not Read) |
| Name unknown | \`pairs grep_symbols "regex"\` (an invalid regex matches literally) |
| Callers / callees | \`pairs who_calls X [callers\\|callees]\` |
| Call chain / path | \`pairs who_calls X --depth 3\` (callers tree), \`--from Entry\` / \`--to Y\` (call paths) |
| Before editing or deleting X | \`pairs impact X [--depth N] [--kinds CALLS]\` |
| Reviewing a change | \`pairs impact --changes working\\|staged\\|main...HEAD\` |
| Class in one call | \`pairs class_info T\` (bases, subtypes, members, users) |
| Class diagram (Mermaid) | \`pairs class_diagram [Type] [--path dir]\` |
| Importers of a file | \`pairs file_deps path [importers\\|imports]\` |
| Broad context, one call | \`pairs context_pack X\` or \`--path file\` |
| Architecture | \`pairs module_map [src/a -> src/b]\`, \`pairs analyze dead_code\\|fan_out\\|cycles\\|test_gap\\|anti_patterns\\|risk\` |
| Rename everywhere | \`pairs rename_symbol Old New\` (all-or-nothing; fuzzy sites need \`--include-fuzzy\`) |
| Slice of a file | \`pairs read path [start] [end]\` |

Old names still run: \`get_symbol\` = \`find_symbol --full\`, \`call_path\` = \`who_calls --depth 3\`, \`diff_impact\` = \`impact --changes\`, \`hierarchy\` = \`class_info\`.

Also: \`pairs query '<sql>'\`, \`pairs stats\`, \`pairs coverage\`, \`pairs index\` (\`--json\` / \`--pretty\` apply to these). "index is empty" means run \`pairs index\`.

\`pairs setup claude\` wires an optional PreToolUse hook into \`.claude/settings.json\` that adds the graph's definition sites to a Grep of an indexed symbol. It fails open and never blocks the search.
`;
