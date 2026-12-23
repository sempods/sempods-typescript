// Keep the published ESM graph JavaScript-only and the browser bundle small.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '../packages/web-mcp');
const { version } = JSON.parse(
  readFileSync(resolve(root, 'package.json'), 'utf8'),
);
const output = resolve(root, 'src/generated-version.ts');
const source = `// Generated from package.json by scripts/generate-web-mcp-version.mjs
export const packageVersion = ${JSON.stringify(version)};
`;
if (!existsSync(output) || readFileSync(output, 'utf8') !== source)
  writeFileSync(output, source);
