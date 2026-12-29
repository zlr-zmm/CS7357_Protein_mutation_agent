// Optional live exercise. Only the fixed public GB1 questions and the corresponding
// model requests go to agy. No private configuration, uploads or platform tools.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import manifest from '../package.json' with { type: 'json' };
import { startServer } from '../server.mjs';

const run = promisify(execFile);
const questions = [
  '比较单点和双点突变的适应度分布，说明各有几条记录。',
  '只看双点突变且排除零值，画箱线图，报告样本量和均值。',
  '恢复零值，换成表格。现在有多少条、几个零值，均值是多少？',
  '查询课程原表是否收录 VDGV、IDHV、ADGV，不改变当前筛选。',
];
const prefix = [
  '你是下面 Chat Completions 请求的推理端。请按 messages 和 tools 决定下一步。',
  '不要使用你自己的工具或访问文件和网络。只输出一个 JSON 对象，不要代码块或推理过程。',
  '若需工具，返回 {"tool":"工具名","args":{}}，args 填写参数。我会执行并回传结果。',
  '有足够证据时返回 {"answer":"简洁的中文回答"}。不虚构数据或工具结果。',
].join('\n');
const allowed = new Set(['audit_data', 'summarize_data', 'analyze_table', 'lookup_rows', 'query_rows']);
const model = {
  protocol: 'openai', baseUrl: 'https://adapter.invalid/v1', apiKey: 'local-adapter',
  name: 'gemini-4-neon-low', label: 'Gemini Neon (Low) · agy',
};

async function translate(body, cwd, steps, signal, recorded) {
  assert.ok(steps.length < 4, '已到单轮协议请求上限');
  let step;
  if (recorded) {
    step = recorded.steps[steps.length];
    assert.deepEqual(body, step.request);
  } else {
    const { stdout } = await run('agy', [
      '--no-server', '--mode', 'plan', '--model', model.name, '--output-format', 'json',
      '--print-timeout', '75s', '--disable-slash-commands', '-p', prefix + '\n' + JSON.stringify(body),
    ], { cwd, signal, timeout: 80000 });
    const { response, duration_seconds, usage } = JSON.parse(stdout);
    step = { request: body, response, duration_seconds, usage };
  }
  steps.push(step);
  const decision = JSON.parse(step.response.replace(/^\s*```(?:json)?\s*|\s*```\s*$/gi, ''));
  let message;
  if (decision.tool) {
    assert.ok(allowed.has(decision.tool) && body.tools.some(t => t.function.name === decision.tool));
    message = {
      role: 'assistant', content: null,
      tool_calls: [{
        id: 'call_' + steps.length, type: 'function',
        function: { name: decision.tool, arguments: JSON.stringify(decision.args) },
      }],
    };
  } else {
    assert.ok(typeof decision.answer === 'string' && decision.answer.trim());
    message = { role: 'assistant', content: decision.answer };
  }
  return Response.json({
    id: 'step-' + steps.length, model: model.name,
    choices: [{ index: 0, message, finish_reason: decision.tool ? 'tool_calls' : 'stop' }],
  });
}

async function main() {
  const replay = process.argv[2] === '--replay';
  if ((!replay && process.argv[2] !== '--live') || !process.argv[3]) {
    throw new Error('用法：node tests/gemini-demo.mjs --replay 记录目录 或 --live 新目录（需已登录 agy，将使用在线模型额度）');
  }
  const destination = resolve(process.argv[3]);
  if (!replay) await mkdir(destination);
  const cwd = replay ? null : await mkdtemp(join(tmpdir(), 'protein-code-agy-'));
  const server = await startServer({
    cli: null, providerStore: { get: () => null }, resolveModel: () => model,
  });
  const originalFetch = globalThis.fetch;
  const history = [];
  let state;
  try {
    for (const [index, text] of questions.entries()) {
      const path = join(destination, 'turn-' + (index + 1) + '.json');
      const recorded = replay ? JSON.parse(await readFile(path, 'utf8')) : undefined;
      if (replay) assert.ok(Array.isArray(recorded?.steps) && recorded.steps.length > 0);
      const steps = [];
      const startedAt = new Date().toISOString();
      let adapterError;
      // Only intercept this isolated process's outbound model transport.
      globalThis.fetch = async (url, init) => {
        try {
          assert.equal(url, model.baseUrl + '/chat/completions');
          return await translate(JSON.parse(init.body), cwd, steps, init.signal, recorded);
        } catch (error) {
          adapterError = error;
          throw new Error('Gemini 协议适配失败', { cause: error });
        }
      };
      const request = { text, state, history, choice: 'llm', useModel: true };
      const res = await originalFetch(server.origin + '/api/ask', {
        method: 'POST', headers: { origin: server.origin, 'content-type': 'application/json' },
        body: JSON.stringify(request),
      });
      const result = await res.json();
      if (adapterError) {
        if (replay) throw adapterError;
        throw new Error('Gemini 适配器异常，请检查 agy 版本、登录状态与服务可用性。');
      }
      if (replay) {
        assert.equal(steps.length, recorded.steps.length);
        assert.deepEqual(result.state, recorded.result.state);
        assert.equal(result.answer, recorded.result.answer);
        const actions = turn => turn.trace.map(({ tool, args, output }) => ({ tool, args, output }));
        assert.deepEqual(actions(result), actions(recorded.result));
      } else {
        const log = { version: manifest.version, startedAt, prefix, request, steps, result };
        await writeFile(path, JSON.stringify(log, null, 2) + '\n', { flag: 'wx' });
      }
      assert.ok(res.ok && result.mode === model.label && !result.partial && !result.modelError,
        '模型未完整执行本轮，请核对保存的记录。');
      assert.ok(result.trace.length && result.trace.every(t => t.status === 'ok'));
      assert.ok(steps.length > 1 && steps.at(-1).request.messages.at(-1).role === 'tool');
      if (index < 3) {
        assert.equal(result.scope.activeRows, [423, 393, 396][index]);
      } else {
        assert.ok(result.preview);
        assert.deepEqual(result.state, state);
        assert.deepEqual(result.trace.at(-1).output.missing, ['ADGV']);
      }
      console.log(replay ? '回放' : '在线', index + 1, result.trace.map(t => t.tool), result.answer);
      state = result.state;
      history.push({ role: 'user', text }, { role: 'assistant', text: result.answer });
    }
  } finally {
    globalThis.fetch = originalFetch;
    server.close();
  }
}
await main();
