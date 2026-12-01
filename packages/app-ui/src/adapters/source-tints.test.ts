/** SourceBadge's tints reach apps through Tailwind and styles.css (#425). */
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it('writes out each tint class and defines each tint property', () => {
  const code = readFileSync(
    new URL('./source-badge.tsx', import.meta.url),
    'utf8',
  );
  const css = readFileSync(
    new URL('../../styles.css', import.meta.url),
    'utf8',
  );
  for (let tint = 0; tint < 8; tint++) {
    // Tailwind finds only classes written out in the built JavaScript.
    expect(code).toContain(`'bg-(--source-tint-${tint})'`);
    expect(css).toContain(`--source-tint-${tint}:`);
  }
});
