import sveltePreprocess from 'svelte-preprocess';

/** @type {import('@sveltejs/vite-plugin-svelte').SvelteConfig} */
const config = {
  preprocess: sveltePreprocess({ typescript: true }),
  compilerOptions: {
    // Player.svelte calls $on on its Controller.
    compatibility: { componentApi: 4 },
    // Build elements without innerHTML, which a page can forbid for strings.
    fragments: 'tree',
  },
};

export default config;
