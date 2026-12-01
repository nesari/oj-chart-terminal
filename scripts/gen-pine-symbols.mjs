/**
 * Generate the Pine symbol index (ROUND328 / roadmap P6-01)
 *
 * The roadmap asks for "a symbol list extracted from the engine into a JSON file
 * GENERATED AT BUILD". This produces it from a REAL interpreter instance, so the
 * file can never describe a builtin the engine does not have — which is the whole
 * reason to generate it instead of writing the list by hand.
 *
 * WHY A RUNTIME INSTANCE AND NOT THE MODULES. Half the namespaces are built per
 * instance (`line`, `box`, `label`, `table`, `matrix`, `map`, `ticker`,
 * `strategy` …) rather than exported from a module, so importing the stdlib files
 * finds only `ta`, `math`, `color`, `session` — 4 of 19. Building a `PineRuntime`
 * reaches every namespace the interpreter actually registers, including the ones
 * an import-based generator silently misses.
 *
 * Run: node scripts/gen-pine-symbols.mjs
 * Out: src/renderer/js/panels/pine-symbols.json  (checked in: the app needs no
 *      build step at runtime, and a drift gate keeps the file honest)
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'src', 'renderer', 'js', 'panels', 'pine-symbols.json');

const { PineRuntime } = await import('../src/core/pine/interpreter.js');
const { buildIndex } = await import('../src/core/pine/symbols.js');

/* an empty program is enough: the constructor registers every namespace before it
   runs anything, so no market context is needed */
const rt = new PineRuntime({ type: 'Program', body: [] }, {}, {});

const index = buildIndex(rt.nsFns || {});
const payload = {
  generated: 'scripts/gen-pine-symbols.mjs',
  note: 'Generated from a real PineRuntime, so it lists exactly the namespaces the '
    + 'interpreter registers. Regenerate after adding or renaming a builtin: '
    + 'node scripts/gen-pine-symbols.mjs',
  total: index.total,
  namespaces: index.namespaces,
  bare: index.bare,
};

mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, JSON.stringify(payload, null, 1) + '\n', 'utf8');

const names = Object.keys(index.namespaces);
for (const ns of names) console.log('  ' + ns.padEnd(11) + index.namespaces[ns].length + ' functions');
console.log('[pine-symbols] ' + index.total + ' functions across ' + names.length
  + ' namespaces -> ' + OUT);

/* a sanity floor: an unexpectedly small index means the runtime changed shape, and
   a silently-truncated file is worse than a loud failure here */
if (index.total < 300 || names.length < 12) {
  console.error('[pine-symbols] FAILED: index looks incomplete (' + index.total + ' across '
    + names.length + '); has the runtime changed?');
  process.exit(1);
}
