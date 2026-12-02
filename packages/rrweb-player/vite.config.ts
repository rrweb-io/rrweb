import path from 'path';
import glob from 'fast-glob';
import {
  defaultClientConditions,
  defineConfig,
  mergeConfig,
  Plugin,
} from 'vite';
import config from '../../vite.config.default';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { emitDts, EmitDtsConfig } from 'svelte2tsx';
import { createRequire } from 'node:module';
import { copyFileSync } from 'node:fs';

const declarationDir = path.resolve('./types');
const require = createRequire(import.meta.url);
const svelteShimsPath = require.resolve('svelte2tsx/svelte-shims-v4.d.ts');

function viteSvelteDts(): Plugin {
  return {
    name: 'vite-plugin-svelte-dts',
    apply: 'build',
    buildStart: {
      order: 'pre',
      sequential: true,
      async handler() {
        // The declaration bundler needs these files on the first build.
        const config: EmitDtsConfig = {
          declarationDir,
          libRoot: path.resolve('src'),
          svelteShimsPath,
        };
        await emitDts(config);

        const files = await glob('**/*.svelte.d.ts', {
          cwd: declarationDir,
          absolute: true,
        });
        for (const file of files) {
          const dest = path.resolve('src', path.relative(declarationDir, file));
          copyFileSync(file, dest);
        }
      },
    },
  };
}

const sveltePlugins = svelte() as Plugin[];
const baseConfig = config(
  path.resolve(__dirname, 'src/main.ts'),
  'rrwebPlayer',
  {
    plugins: [viteSvelteDts(), ...sveltePlugins],
    umdExport: 'default',
  },
);

export default defineConfig((env) =>
  mergeConfig(typeof baseConfig === 'function' ? baseConfig(env) : baseConfig, {
    resolve: {
      conditions: [...defaultClientConditions],
    },
  }),
);
