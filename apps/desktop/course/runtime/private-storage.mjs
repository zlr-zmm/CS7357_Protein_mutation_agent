import { spawnSync } from 'node:child_process';
import {
  lstatSync,
  mkdirSync,
  openSync,
  closeSync,
  fstatSync,
  writeFileSync,
  fsyncSync,
  existsSync,
} from 'node:fs';
import { lstat, open, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const windows = process.platform === 'win32';
const helper = fileURLToPath(new URL('../dist/windows-private.exe', import.meta.url));
const source = fileURLToPath(new URL('./windows-private.cs', import.meta.url));
const options = { windowsHide: true, shell: false, stdio: 'ignore', timeout: 10000 };

export function prepareWindowsStorage() {
  if (!windows || (existsSync(helper) && lstatSync(helper).mtimeMs >= lstatSync(source).mtimeMs))
    return;
  const compiler = join(
    process.env.SystemRoot,
    'Microsoft.NET',
    'Framework64',
    'v4.0.30319',
    'csc.exe',
  );
  const compiled = spawnSync(
    compiler,
    ['/nologo', '/target:exe', '/optimize+', '/out:' + helper, source],
    options,
  );
  if (compiled.status !== 0)
    throw Error('无法编译本机 Windows 文件权限组件，请检查 .NET Framework 及 dist 目录。');
}

function acl(action, path) {
  prepareWindowsStorage();
  const result = spawnSync(helper, [action, resolve(path)], options);
  if (result.status !== 0) throw Error('无法确认当前 Windows 用户的私有存储权限。');
}

// Existing parent directories belong to the caller. Never change their ACL.
export function privateDirectory(dir, recursive = true) {
  if (!windows) return mkdirSync(dir, { recursive, mode: 0o700 });
  const existing = lstatSync(dir, { throwIfNoEntry: false });
  if (existing) {
    if (!recursive || !existing.isDirectory() || existing.isSymbolicLink())
      throw Error('本地存储目录无效。');
    return;
  }
  acl('directory', dir);
}

function regular(info) {
  if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1)
    throw Error('仅允许独立的普通文件。');
}

function sameFile(before, actual) {
  regular(actual);
  if (before.dev !== actual.dev || before.ino !== actual.ino) throw Error('本地文件发生变化。');
}

export function checkLocalFile(path, opened) {
  if (!windows) return;
  const before = lstatSync(path);
  regular(before);
  if (opened) sameFile(before, opened);
  acl('verify', path);
  sameFile(before, lstatSync(path));
}

export function privateWriteSync(path, data) {
  if (!windows) return writeFileSync(path, data, { flag: 'wx', mode: 0o600 });
  acl('create', path);
  const before = lstatSync(path);
  regular(before);
  const fd = openSync(path, 'r+');
  try {
    sameFile(before, fstatSync(fd));
    writeFileSync(fd, data);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

export async function privateWrite(path, data) {
  if (!windows) return writeFile(path, data, { flag: 'wx', mode: 0o600, flush: true });
  acl('create', path);
  const before = await lstat(path);
  regular(before);
  const handle = await open(path, 'r+');
  try {
    sameFile(before, await handle.stat());
    await handle.writeFile(data);
    await handle.sync();
  } finally {
    await handle.close();
  }
}
