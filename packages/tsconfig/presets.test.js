import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

const read = (name) => JSON.parse(readFileSync(new URL(name, import.meta.url), 'utf8'));

describe('TypeScript presets', () => {
  it('keep the strictness flags the project relies on', () => {
    const { compilerOptions } = read('./base.json');
    expect(compilerOptions).toMatchObject({
      strict: true,
      noUncheckedIndexedAccess: true,
      noImplicitOverride: true,
      verbatimModuleSyntax: true,
    });
  });

  it('declare types and rootDir explicitly for Node packages (TypeScript 6 defaults)', () => {
    const { compilerOptions } = read('./node.json');
    expect(compilerOptions.types).toEqual(['node']);
    expect(compilerOptions.rootDir).toBe('${configDir}/src');
    expect(compilerOptions.module).toBe('nodenext');
  });

  it('never emit from the Next.js preset (Next compiles)', () => {
    expect(read('./nextjs.json').compilerOptions.noEmit).toBe(true);
  });
});
