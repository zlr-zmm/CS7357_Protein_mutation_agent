import { build } from 'esbuild';

const common = { bundle: true, platform: 'node', absWorkingDir: import.meta.dirname };
await build({ ...common, entryPoints: ['engine.ts'], format: 'esm', outfile: 'dist/engine.mjs' });
await build({
  ...common,
  entryPoints: ['../src/main/app/permissions.ts'],
  format: 'cjs',
  outfile: 'dist/permissions.cjs',
});
// Mol* imports an optional encoder that uses dynamic code generation on startup.
// Only the structure viewer is used here. Keep the renderer's script CSP strict.
await build({
  stdin: {
    contents:
      "export { Viewer } from 'molstar/lib/apps/viewer/app.js'; export { lib } from 'molstar/lib/apps/viewer/lib.js';",
    resolveDir: import.meta.dirname,
  },
  absWorkingDir: import.meta.dirname,
  bundle: true,
  format: 'iife',
  globalName: 'molstar',
  platform: 'browser',
  minify: true,
  outfile: 'dist/molstar.js',
  loader: { '.jpg': 'dataurl' },
  legalComments: 'inline',
  plugins: [
    {
      name: 'structure-only',
      setup(b) {
        b.onLoad({ filter: /[\\/]node_modules[\\/]h264-mp4-encoder[\\/]/ }, () => ({
          contents:
            "export function createH264MP4Encoder(){ throw new Error('Video export is not included') }",
        }));
      },
    },
  ],
});
