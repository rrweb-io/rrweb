import sveltePreprocess from 'svelte-preprocess';

/** @type {import('@sveltejs/vite-plugin-svelte').SvelteConfig} */
const config = {
  preprocess: sveltePreprocess({ typescript: true }),
  compilerOptions: {
    // Preserve the constructor and imperative API exposed by rrweb-player.
    compatibility: { componentApi: 4 },
  },
};

export default config;
