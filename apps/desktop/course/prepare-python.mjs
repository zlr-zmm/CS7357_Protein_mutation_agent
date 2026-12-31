import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
const curl = promisify(execFile);
const dir = new URL('./dist/python/', import.meta.url);
mkdirSync(dir, { recursive: true });
const cdn = 'https://cdn.jsdelivr.net/pyodide/v0.27.7/full/';
const digest = (b) => createHash('sha256').update(b).digest('hex');
async function fetchFile(name, hash, url = cdn + name) {
  const dest = new URL(name, dir);
  try {
    if (hash && digest(readFileSync(dest)) === hash) return;
  } catch {}
  const { stdout } = await curl('curl', ['--retry', '3', '-fsSL', url], {
    encoding: 'buffer',
    maxBuffer: 64 * 1024 ** 2,
  });
  if (hash && digest(stdout) !== hash) throw Error(name + ' 校验失败');
  writeFileSync(dest, stdout);
  console.log(name, digest(stdout));
}
await fetchFile('pyodide-lock.json', '9c45b916001a750f4102fc287494f3eab215909c7535c626a20db80fd6333e2c');
const { packages } = JSON.parse(readFileSync(new URL('pyodide-lock.json', dir)));
const wanted = new Set(['pandas', 'scipy', 'matplotlib']);
for (const name of wanted) for (const dep of packages[name].depends) wanted.add(dep);
const queue = [
  ...Object.entries({
    'pyodide.js': 'b4cb23a53aba19c221659b9fb40a2f18281d685691dc06647fb0afd0681baf98',
    'python_stdlib.zip': '16611534726e5d8ac2bd8f926410b2dcb8d6f49aa24913463533b457a2115c16',
    'pyodide.asm.js': '6b4c90de5b7172873f04f21884d0e9d2274e305fe32116558fe3e4fbe3618d51',
    'pyodide.asm.wasm': 'a50dd1843f805a0b7c45b61037ee0d7b26dfe85efe0e18ef95a34ad24e401f5f',
  }),
  ...Array.from(wanted, (n) => [packages[n].file_name, packages[n].sha256]),
];
await Promise.all(
  Array.from({ length: 5 }, async () => {
    while (queue.length) await fetchFile(...queue.shift());
  })
);
const excel = 'xlsxwriter-3.2.5-py3-none-any.whl';
await fetchFile(
  excel,
  '4f4824234e1eaf9d95df9a8fe974585ff91d0f5e3d3f12ace5b71e443c1c6abd',
  'https://files.pythonhosted.org/packages/fa/34/a22e6664211f0c8879521328000bdcae9bf6dbafa94a923e531f6d5b3f73/' +
    excel
);
await fetchFile(
  'openpyxl-3.1.5-py2.py3-none-any.whl',
  '5282c12b107bffeef825f4617dc029afaf41d0ea60823bbb665ef3079dc79de2',
  'https://files.pythonhosted.org/packages/c0/da/977ded879c29cbd04de313843e76868e6e13408a94ed6b987245dc7c8506/openpyxl-3.1.5-py2.py3-none-any.whl'
);
await fetchFile(
  'et_xmlfile-2.0.0-py3-none-any.whl',
  '7a91720bc756843502c3b7504c77b8fe44217c85c537d85037f0f536151b2caa',
  'https://files.pythonhosted.org/packages/c1/8b/5fe2cc11fee489817272089c4203e679c63b570a5aaeb18d852ae3cbba6a/et_xmlfile-2.0.0-py3-none-any.whl'
);
