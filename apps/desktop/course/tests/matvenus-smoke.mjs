// Run manually. Pass --cli to verify local MatVenus CLI login status alongside the public catalog.
import assert from 'node:assert/strict';
import { createMatvenusCli } from '../tools/matvenus-cli.mjs';
import { matvenusPlan, matvenusTurn } from '../tools/matvenus.mjs';

async function read(text, expected, cli) {
  const tools = matvenusTurn(text, cli);
  const plan = matvenusPlan(text, tools);
  assert.equal(plan?.length, 1);
  assert.equal(plan[0].name, expected);
  return tools[expected](plan[0].args);
}

const args = process.argv.slice(2);
if (args.length > 1 || (args.length && args[0] !== '--cli')) {
  throw Error('用法为 node tests/matvenus-smoke.mjs [--cli]。');
}
const catalog = await read('开放平台有哪些工具？', 'matvenus_tools', null);
assert.ok(catalog.total > 0 && catalog.matched === catalog.total);
assert.equal(new Set(catalog.tools.map((tool) => tool.id)).size, catalog.total);
console.log('MatVenus 公开目录读取通过，共 %d 项。', catalog.total);

if (args[0] === '--cli') {
  const identity = await read('检查 MatVenus CLI 登录状态', 'matvenus_auth', createMatvenusCli());
  assert.equal(identity.via, 'cli');
  assert.equal(identity.authenticated, true);
  console.log('MatVenus CLI 登录状态通过', identity.version);
}
