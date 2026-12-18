/// <reference types="vite/client" />
import dts from 'vite-plugin-dts';
import { copyFileSync, mkdirSync, existsSync } from 'node:fs';
import { defineConfig, LibraryOptions, LibraryFormats, Plugin } from 'vite';
import { build, Format } from 'esbuild';
import { resolve, dirname } from 'path';
import { umdWrapper } from 'esbuild-plugin-umd-wrapper';
import * as fs from 'node:fs';
import { visualizer } from 'rollup-plugin-visualizer';
import { bundleToWebpackStats } from 'rollup-plugin-webpack-stats/transform';

// don't empty out dir if --watch flag is passed
const emptyOutDir = !process.argv.includes('--watch');
/**
 * Chrome web store does not allow base64 inline workers.
 * For chrome extension, we need to disable worker inlining to pass the review.
 */
const disableWorkerInlining = process.env.DISABLE_WORKER_INLINING === 'true';

function relativeCIStatsPlugin(outDir: string): Plugin {
  type Stats = ReturnType<typeof bundleToWebpackStats>;
  let canonicalStats: Stats | undefined;
  let outputDirectory = resolve(outDir);

  return {
    name: 'relative-ci-stats',
    buildStart() {
      canonicalStats = undefined;
    },
    generateBundle(outputOptions, bundle) {
      outputDirectory = resolve(outputOptions.dir || outDir);
      // Use one module graph: combining equivalent output formats would make
      // RelativeCI report every source module as duplicated.
      if (outputOptions.format === 'es' || !canonicalStats) {
        canonicalStats = bundleToWebpackStats(bundle);
      }
    },
    closeBundle() {
      if (!canonicalStats) return;
      // writeBundle also creates UMD and minified files outside Rollup's bundle.
      const assets = fs
        .readdirSync(outputDirectory, { withFileTypes: true })
        .filter(
          (entry) => entry.isFile() && /\.(js|cjs|mjs|css)$/.test(entry.name),
        )
        .map(({ name }) => ({
          name,
          size: fs.statSync(resolve(outputDirectory, name)).size,
        }));
      const stats: Stats = {
        builtAt: Date.now(),
        assets,
        chunks: canonicalStats.chunks,
        modules: canonicalStats.modules,
      };
      fs.writeFileSync(
        resolve(outputDirectory, 'webpack-stats.json'),
        JSON.stringify(stats),
      );
    },
  };
}

export function minifyAndUMDPlugin({
  name,
  outDir,
  umdExport,
}: {
  name: LibraryOptions['name'];
  outDir: string;
  umdExport?: 'default';
}): Plugin {
  return {
    name: 'minify-plugin',
    async writeBundle(outputOptions, bundle) {
      for (const file of Object.values(bundle)) {
        // Facade chunks can re-export other entries without a source map.
        // Only public entries need UMD builds, not their shared chunks.
        const isEntry =
          outputOptions.format === 'cjs' &&
          file.type === 'chunk' &&
          file.isEntry;
        const isCSS = file.type === 'asset' && file.fileName.endsWith('.css');
        if (isEntry || isCSS) {
          const inputFilePath = resolve(outputOptions.dir!, file.fileName);
          const baseFileName = file.fileName.replace(/\.(cjs|js|mjs|css)$/, '');
          const outputFilePath = resolve(outputOptions.dir!, baseFileName);
          // console.log(outputFilePath, 'minifying', file.fileName);
          if (isCSS) {
            await buildFile({
              input: inputFilePath,
              output: `${outputFilePath}.min.css`,
              minify: true,
              isCss: true,
              outDir,
            });
          } else {
            const umdDir = resolve(dirname(outputOptions.dir!), 'umd');
            if (!existsSync(umdDir)) {
              mkdirSync(umdDir);
            }
            for (const minify of [false, true]) {
              const suffix = minify ? '.min' : '';
              const output = `${outputFilePath}.umd${suffix}.cjs`;
              await buildFile({
                name,
                input: inputFilePath,
                output,
                umdExport,
                minify,
                isCss: false,
                outDir,
              });
              // Workaround because jsDelivr does not use correct MIME types for .umd.cjs.
              // More info: https://github.com/jsdelivr/jsdelivr/issues/18584 https://github.com/rrweb-io/rrweb/pull/1704
              copyFileSync(
                output,
                resolve(umdDir, `${baseFileName}${suffix}.js`),
              );
            }
          }
        }
      }
    },
  };
}

async function buildFile({
  name,
  input,
  output,
  minify,
  isCss,
  outDir,
  umdExport,
}: {
  name?: LibraryOptions['name'];
  input: string;
  output: string;
  outDir: string;
  minify: boolean;
  isCss: boolean;
  umdExport?: 'default';
}) {
  await build({
    entryPoints: [input],
    // UMD entrypoints must also work without a CommonJS loader or sibling files.
    bundle: !isCss,
    outfile: output,
    minify,
    sourcemap: true,
    format: isCss ? undefined : ('umd' as Format),
    target: isCss ? undefined : 'es2017',
    treeShaking: !isCss,
    // Run before the UMD wrapper returns the CommonJS exports.
    footer:
      umdExport === 'default'
        ? { js: 'module.exports = module.exports.default;' }
        : undefined,
    plugins: [
      umdWrapper({
        libraryName: name,
      }),
    ],
  });
  const filename = output.replace(
    new RegExp(`^.+[/\\\\](${outDir}[/\\\\])`),
    '$1',
  );
  console.log(filename);
  console.log(`${filename}.map`);
}

export default function (
  entry: LibraryOptions['entry'],
  name: LibraryOptions['name'],
  options?: {
    outputDir?: string;
    fileName?: string;
    plugins?: Plugin[];
    bundleStats?: boolean;
    umdExport?: 'default';
    standalone?: boolean;
    declarations?: boolean;
  },
) {
  const {
    fileName,
    outputDir: outDir = 'dist',
    plugins = [],
    bundleStats = true,
    umdExport,
    standalone = true,
    declarations = true,
  } = options || {};

  let formats: LibraryFormats[] = ['es', 'cjs'];

  return defineConfig(() => ({
    build: {
      // See https://vitejs.dev/guide/build.html#library-mode
      lib: {
        cssFileName: 'style', // maintain same file output name as Vite 5 after upgrade to 6
        entry,
        name,
        fileName,
        // TODO: turn on `umd` for rrweb when https://github.com/schummar/vite/tree/feature/libMultiEntryUMD gets merged
        // More info: https://github.com/vitejs/vite/pull/7047#issuecomment-1288080855
        // formats: ['es', 'umd', 'cjs'],
        formats,
      },

      outDir,

      emptyOutDir,

      // Leaving this unminified so you can see what exactly gets included in
      // the bundles
      minify: false,

      sourcemap: true,
    },
    plugins: [
      declarations
        ? dts({
            insertTypesEntry: true,
            rollupTypes: true,
            afterBuild: (emittedFiles: Map<string, string>) => {
              // To pass publint (`npm x publint@latest`) and ensure the
              // package is supported by all consumers, we must export types that are
              // read as ESM. To do this, there must be duplicate types with the
              // correct extension supplied in the package.json exports field.
              const files: string[] = Array.from(emittedFiles.keys());
              files.forEach((file) => {
                const ctsFile = file.replace('.d.ts', '.d.cts');
                copyFileSync(file, ctsFile);
              });
            },
          })
        : undefined,
      ...(standalone ? [minifyAndUMDPlugin({ name, outDir, umdExport })] : []),
      visualizer({
        filename: resolve(__dirname, name + '-bundle-analysis.html'), // Path for the HTML report
        open: false, // don't Automatically open the report in the browser
      }),
      {
        name: 'remove-worker-inline',
        enforce: 'pre',
        transform(code, id) {
          if (!disableWorkerInlining) return;
          if (/\.(js|ts|jsx|tsx)$/.test(id)) {
            return {
              code: code.replace(/\?worker&inline/g, '?worker'),
              map: null,
            };
          }
        },
      },
      ...plugins,
      ...(process.env.RELATIVE_CI_STATS === 'true' && bundleStats
        ? [relativeCIStatsPlugin(outDir)]
        : []),
    ],
  }));
}
