import assert from 'node:assert/strict';
import test from 'node:test';
import { matvenusPlan, matvenusReply, matvenusTurn } from '../tools/matvenus.mjs';

const plan = text => matvenusPlan(text, matvenusTurn(text));

test('显式连接和密钥有效性问题走同一只读鉴权接口', () => {
  for (const text of [
    '验证 MatVenus 连接', 'MatVenus API Key 是否有效？', '测试开放平台密钥',
    'MatVenus 认证是否通过？', '检查 MatVenus API', 'Check MatVenus API key',
    '连接 MatVenus', 'MatVenus 已连接吗？', '开放平台登录状态', 'MatVenus connection status',
  ]) {
    assert.deepEqual(plan(text), [{ name: 'matvenus_auth', args: {} }], text);
  }
});

test('说明、否定和断开请求不会触发私有查询，也不被误当成目录检索', () => {
  const job = '12345678-1234-4000-8000-123456789abc';
  for (const text of [
    '怎么连接 MatVenus？', '给我 MatVenus API Key 的配置示例', '断开 MatVenus 连接',
    '连接 MatVenus 需要密钥吗？', '什么是 MatVenus 鉴权？', 'What is MatVenus auth?',
    '别验证 MatVenus 的密钥', 'How to connect to MatVenus?', 'Do not check MatVenus auth',
    '如何查询开放平台任务状态 ' + job, '取消 MatVenus 任务 ' + job + ' 并查看状态',
    '别访问开放平台任务 ' + job + ' 的状态',
  ]) {
    const tools = matvenusTurn(text);
    assert.equal(tools.matvenus_auth, undefined, text);
    assert.equal(tools.matvenus_job_status, undefined, text);
    assert.equal(plan(text), null, text);
  }
});

test('工具目录命令区分列表、工具 ID 和带标点的中英文名称', () => {
  for (const [text, query] of [
    ['开放平台有哪些工具？列出 ID', ''], ['MatVenus tools list', ''], ['检查开放平台 API 工具目录', ''],
    ['开放平台工具：演示查看器？', '演示查看器'], ['搜索 MatVenus 工具 演示', '演示'],
    ['MatVenus Tool ID demo_viewer', 'demo_viewer'], ['MatVenus 工具 Demo Viewer', 'Demo Viewer'],
    ['开放平台上 Demo 怎么计费？', 'Demo'],
  ]) {
    assert.deepEqual(plan(text), [{ name: 'matvenus_tools', args: query ? { query } : {} }], text);
  }
  const answer = matvenusReply('matvenus_tools', {
    total: 1, matched: 1, tools: [{ id: 'demo_viewer', name: '演示查看器', mode: 'production' }],
  });
  assert.match(answer, /demo_viewer/);
});
