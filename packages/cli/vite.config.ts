import { defineConfig } from 'vite-plus';

export default defineConfig({
  pack: {
    outExtensions: () => ({
      dts: '.d.ts',
      js: '.js',
    }),
  },
  lint: {
    plugins: ['import', 'typescript'],
    rules: {
      'import/no-cycle': 'error',
      'typescript/consistent-type-imports': [
        'error',
        {
          prefer: 'type-imports',
        },
      ],
      'vite-plus/prefer-vite-plus-imports': 'error',
    },
    options: {
      typeAware: true,
      typeCheck: true,
    },
    jsPlugins: [
      {
        name: 'vite-plus',
        specifier: 'vite-plus/oxlint-plugin',
      },
    ],
  },
});
