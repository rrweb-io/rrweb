import path from 'path';
import {
  defaultClientConditions,
  defineConfig,
  mergeConfig,
  Plugin,
} from 'vite';
import config from '../../vite.config.default';
import { svelte } from '@sveltejs/vite-plugin-svelte';

const sveltePlugins = svelte() as Plugin[];
// Svelte 5 wraps some scope classes in :where(), which lets page styles that the
// player used to win against override it.
const plainScopeClasses = {
  postcssPlugin: 'plain-scope-classes',
  Rule(rule: { selector: string }) {
    rule.selector = rule.selector.replace(/:where\((\.svelte-[\w-]+)\)/g, '$1');
  },
};

export default defineConfig((env) => {
  const core = env.mode === 'core';
  const source = (name: string) => path.resolve(__dirname, 'src', name);
  const entry = core
    ? {
        'rrweb-player-core': source('main.ts'),
        toolbar: source('toolbar.ts'),
        markers: source('markers.ts'),
        'marker-editing': source('marker-editing.ts'),
      }
    : source('browser.ts');
  const baseConfig = config(entry, core ? 'rrwebPlayerCore' : 'rrwebPlayer', {
    plugins: sveltePlugins,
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
      css: { postcss: { plugins: [plainScopeClasses] } },
    },
  );
});
