// Keep the published ESM graph JavaScript-only and the browser bundle small.
import { randomUUID } from 'node:crypto';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '../packages/web-mcp');
const { version } = JSON.parse(
  readFileSync(resolve(root, 'package.json'), 'utf8'),
);
const output = resolve(root, 'src/generated-version.ts');
const source = `// Generated from package.json by scripts/generate-web-mcp-version.mjs
export const packageVersion = ${JSON.stringify(version)};
`;
// Builds and tests can overlap. Replace the module in one step so a reader
// always sees a complete file, even when two generators run at once.
const temporary = `${output}.${randomUUID()}.tmp`;
writeFileSync(temporary, source, { flag: 'wx' });
renameSync(temporary, output);
