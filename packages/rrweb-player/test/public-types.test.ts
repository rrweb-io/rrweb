import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { expect, it } from 'vitest';

const fixtures = ['esm.mts', 'cjs.cts'].map((name) =>
  fileURLToPath(new URL(`./public-types/${name}`, import.meta.url)),
);

function typeErrors({ withSvelte }: { withSvelte: boolean }) {
  const options: ts.CompilerOptions = {
    noEmit: true,
    strict: true,
    skipLibCheck: true,
    types: [],
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
    target: ts.ScriptTarget.ES2022,
  };
  const host = ts.createCompilerHost(options);
  let svelteResolved = false;
  host.resolveModuleNameLiterals = (
    literals,
    containingFile,
    redirectedReference,
    compilerOptions,
    sourceFile,
  ) =>
    literals.map((literal) => {
      const isSvelte = /^svelte(\/|$)/.test(literal.text);
      if (isSvelte && !withSvelte) return { resolvedModule: undefined };
      const resolution = ts.resolveModuleName(
        literal.text,
        containingFile,
        compilerOptions,
        host,
        undefined,
        redirectedReference,
        ts.getModeForUsageLocation(sourceFile, literal, compilerOptions),
      );
      if (isSvelte && resolution.resolvedModule) svelteResolved = true;
      return resolution;
    });
  const program = ts.createProgram(fixtures, options, host);
  const errors = ts
    .getPreEmitDiagnostics(program)
    .map(({ messageText }) =>
      ts.flattenDiagnosticMessageText(messageText, ' '),
    );
  return { errors, svelteResolved };
}

it.each([true, false])(
  'publishes typed player methods to apps (Svelte installed: %s)',
  (withSvelte) => {
    expect(typeErrors({ withSvelte })).toEqual({
      errors: [],
      svelteResolved: withSvelte,
    });
  },
  30_000,
);
