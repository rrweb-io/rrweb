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
import sveltePreprocess from 'svelte-preprocess';
import { emitDts, EmitDtsConfig } from 'svelte2tsx';
import { createRequire } from 'node:module';
import { copyFileSync } from 'node:fs';

const declarationDir = path.resolve('./types');
const require = createRequire(import.meta.url);
const svelteShimsPath = require.resolve('svelte2tsx/svelte-shims-v4.d.ts');

// Helper function to emit TypeScript definitions
async function generateDts(inputPath: string) {
  const config: EmitDtsConfig = {
    declarationDir: declarationDir,
    libRoot: path.dirname(inputPath),
    svelteShimsPath: svelteShimsPath,
  };

  await emitDts(config);
}

function viteSvelteDts(): Plugin {
  return {
    name: 'vite-plugin-svelte-dts',
    apply: 'build',
    // Declaration bundling must see the generated Svelte types on a clean build.
    // buildStart hooks run in parallel unless explicitly ordered and sequential.
    buildStart: {
      order: 'pre',
      sequential: true,
      async handler(options) {
        console.log('Generating .d.ts files for Svelte components...');

        const { input } = options;
        if (typeof input === 'string') {
          await generateDts(input);
        } else if (Array.isArray(input)) {
          for (const file of input) {
            await generateDts(file);
          }
        } else {
          for (const file of Object.values(input)) {
            await generateDts(file);
          }
        }

        const files = await glob('**/*.svelte.d.ts', {
          cwd: declarationDir,
          absolute: true,
        });
        for (const file of files) {
          // resolve the path relative to the src directory
          const dest = path.resolve('src', path.relative(declarationDir, file));
          copyFileSync(file, dest);
        }
      },
    },
  };
}

const sveltePlugins = svelte({
  preprocess: [sveltePreprocess({ typescript: true })],
}) as Plugin[];
export default defineConfig((env) => {
  const core = env.mode === 'core';
  const source = (name: string) => path.resolve(__dirname, 'src', name);
  const entry = core
    ? {
        'rrweb-player-core': source('main.ts'),
        toolbar: source('toolbar.ts'),
        'activity-graph': source('activity-graph.ts'),
      }
    : source('main.ts');
  const baseConfig = config(entry, core ? 'rrwebPlayerCore' : 'rrwebPlayer', {
    plugins: core ? sveltePlugins : [viteSvelteDts(), ...sveltePlugins],
    umdExport: 'default',
    fileName: core
      ? (format, name) => `${name}.${format === 'es' ? 'js' : 'cjs'}`
      : undefined,
    standalone: !core,
    declarations: !core || !process.argv.includes('--watch'),
    bundleStats: !core,
  });
  return mergeConfig(
    typeof baseConfig === 'function' ? baseConfig(env) : baseConfig,
    {
      build: core
        ? { emptyOutDir: false, lib: { entry, cssFileName: 'style-core' } }
        : {},
      resolve: {
        conditions: [...defaultClientConditions],
        alias: core
          ? {
              './advanced-features': path.resolve(
                __dirname,
                'src/core-features.ts',
              ),
            }
          : {},
      },
    },
  );
});
