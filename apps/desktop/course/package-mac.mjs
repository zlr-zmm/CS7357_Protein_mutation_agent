import { execFileSync } from 'node:child_process';
import {
  accessSync,
  constants,
  cpSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { basename, join } from 'node:path';
import { build } from 'esbuild';

const root = import.meta.dirname;
const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const product = manifest.productName;
const bundleId = 'local.course.proteincode';
const electron = join(root, 'node_modules/electron/dist');
const template = join(electron, 'Electron.app');
const bundle = join(process.argv[2] || join(root, 'dist'), product + '.app');
const contents = join(bundle, 'Contents');
const resources = join(contents, 'Resources');
const app = join(resources, 'app');
const files = [
  'desktop.cjs',
  'runtime',
  'dist/python',
  'provider.mjs',
  'dist/ui',
  'server.mjs',
  'agent.mjs',
  'learning.mjs',
  'workflows.mjs',
  'corrections.mjs',
  'history.mjs',
  'tables.mjs',
  'analysis.mjs',
  'example.mjs',
  'stats.mjs',
  'dist/engine.mjs',
  'dist/permissions.cjs',
  'public',
  'data',
  'skills',
  'node_modules/molstar/LICENSE',
  'dist/molstar.js',
  'node_modules/molstar/build/viewer/molstar.css',
];
const copies = [
  ...files.map((name) => [join(root, name), join(app, name)]),
  [join(root, '../../../LICENSE'), join(resources, 'LICENSE.kimi-code')],
  [join(root, '../node_modules/shiki/LICENSE'), join(resources, 'LICENSE.shiki')],
  [join(root, '../node_modules/katex/LICENSE'), join(resources, 'LICENSE.katex')],
  [join(root, '../node_modules/vue/LICENSE'), join(resources, 'LICENSE.vue')],
  [join(root, '../node_modules/linkedom/LICENSE'), join(resources, 'LICENSE.linkedom')],
  // The parser declares Simon He's MIT license but ships no license file.
  // Use the original license from its parent project, markstream-vue.
  [join(root, '../node_modules/markstream-vue/license'), join(resources, 'LICENSE.stream-markdown-parser')],
  [join(electron, 'LICENSE'), join(resources, 'LICENSE.electron')],
  [join(electron, 'LICENSES.chromium.html'), join(resources, 'LICENSES.chromium.html')],
  [join(root, 'public/icon.icns'), join(resources, 'icon.icns')],
];

if (process.platform !== 'darwin' || process.arch !== 'arm64') {
  throw new Error('请用 Apple Silicon Mac 上的 arm64 Node.js 打包');
}
execFileSync('/usr/bin/lipo', [join(template, 'Contents/MacOS/Electron'), '-verify_arch', 'arm64']);
for (const [src] of copies) accessSync(src, constants.R_OK);
if (!lstatSync(join(root, 'dist')).isDirectory()) throw new Error('dist 必须是本地目录');
// Exclusively reserve the new folder. Never merge with an existing or running installation.
mkdirSync(bundle);
cpSync(template, bundle, {
  recursive: true,
  verbatimSymlinks: true,
  mode: constants.COPYFILE_FICLONE,
  filter: (src) => !['default_app.asar', 'electron.icns'].includes(basename(src)),
});

function renameExecutable(dir, oldName, name, identifier) {
  const plist = join(dir, 'Info.plist');
  const info = JSON.parse(execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', plist]));
  renameSync(join(dir, 'MacOS', oldName), join(dir, 'MacOS', name));
  Object.assign(info, {
    CFBundleExecutable: name,
    CFBundleName: name,
    CFBundleDisplayName: name,
    CFBundleIdentifier: identifier,
    CFBundleShortVersionString: manifest.version,
    CFBundleVersion: manifest.version,
  });
  if (dir === contents) {
    delete info.ElectronAsarIntegrity; // The template's default_app.asar is not shipped.
    info.CFBundleIconFile = 'icon.icns';
    info.LSApplicationCategoryType = 'public.app-category.education';
  }
  execFileSync('/usr/bin/plutil', ['-convert', 'xml1', '-o', plist, '-'], {
    input: JSON.stringify(info),
  });
}

renameExecutable(contents, 'Electron', product, bundleId);
const frameworks = join(contents, 'Frameworks');
for (const helper of readdirSync(frameworks)) {
  if (!helper.startsWith('Electron Helper') || !helper.endsWith('.app')) continue;
  const oldName = basename(helper, '.app');
  const newName = oldName.replace('Electron', product);
  const oldPath = join(frameworks, helper);
  const suffix = oldName.match(/\((\w+)\)/)?.[1].toLowerCase();
  const id = bundleId + '.helper' + (suffix ? '.' + suffix : '');
  renameExecutable(join(oldPath, 'Contents'), oldName, newName, id);
  renameSync(oldPath, join(frameworks, newName + '.app'));
}

for (const [src, dest] of copies) {
  cpSync(src, dest, {
    recursive: true,
    filter: (path) => !basename(path).startsWith('.') && !lstatSync(path).isSymbolicLink(),
  });
}
await build({
  absWorkingDir: root, entryPoints: ['tools/index.mjs'], outfile: join(app, 'tools/index.mjs'),
  bundle: true, platform: 'node', format: 'esm', legalComments: 'inline',
});
writeFileSync(join(app, 'package.json'), JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx' });
execFileSync('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', bundle], {
  stdio: 'inherit',
});
execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', bundle], { stdio: 'inherit' });
console.log(`已生成本机签名应用 ${bundle}`);
