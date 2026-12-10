// Loads src/logic.js (a plain script) and returns everything it defines at top level.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
const here = dirname(fileURLToPath(import.meta.url));
export function loadScript(file, extraNames = []) {
  const src = readFileSync(join(here, '..', 'src', file), 'utf8');
  const names = [...src.matchAll(/^(?:async\s+)?function\s+([A-Za-z0-9_$]+)|^(?:const|let|class)\s+([A-Za-z0-9_$]+)/gm)].map((m) => m[1] || m[2]);
  return new Function(`${src}\nreturn { ${[...new Set([...names, ...extraNames])].join(', ')} };`)();
}
export const L = loadScript('logic.js');
