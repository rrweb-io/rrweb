import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { it } from 'vitest';

const require = createRequire(import.meta.url);

it('publishes the player instance API in ESM and CommonJS declarations', () => {
  execFileSync(process.execPath, [
    require.resolve('typescript/bin/tsc'),
    '--noEmit',
    '--strict',
    '--skipLibCheck',
    '--module',
    'nodenext',
    '--target',
    'es2022',
    fileURLToPath(new URL('./public-types.fixture.mts', import.meta.url)),
    fileURLToPath(new URL('./public-types.fixture.cts', import.meta.url)),
  ]);
});
