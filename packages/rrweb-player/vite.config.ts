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

const baseConfig = config(
  path.resolve(__dirname, 'src/main.ts'),
  'rrwebPlayer',
  {
    plugins: sveltePlugins,
    umdExport: 'default',
  },
);

export default defineConfig((env) =>
  mergeConfig(typeof baseConfig === 'function' ? baseConfig(env) : baseConfig, {
    resolve: {
      conditions: [...defaultClientConditions],
    },
    css: { postcss: { plugins: [plainScopeClasses] } },
  }),
);
