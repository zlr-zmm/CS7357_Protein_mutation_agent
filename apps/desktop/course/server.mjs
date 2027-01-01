import { archiveChat, restoreChat } from './runtime/archive.mjs';
import {workspace as createWorkspace} from './runtime/analysis.mjs';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ask, catalog, overview, InvalidRequest, displaySnapshot } from './agent.mjs';
import { createLearning } from './learning.mjs';
import { TurnIssue } from './dist/engine.mjs';
import { createHistory, HistoryIssue } from './history.mjs';
import sample from './data/example.json' with { type: 'json' };
import manifest from './package.json' with { type: 'json' };
import {
  createProviderStore,
  isProviderModel,
  ProviderIssue,
  publicProviderInfo,
  testProviderConnection,
} from './provider.mjs';
import {
  createFiles,
  fileLimit,
  isAccession,
  lookupProtein,
  matvenusReply,
  readPublic,
  ToolIssue,
  createMatvenusCli,
} from './tools/index.mjs';

const assets = new Map([
  ['/index.html', './dist/ui/course/index.html'],
  ['/structure/' + sample.pdb + '.pdb', './public/structure/' + sample.pdb + '.pdb'],
]);
assets.set('/molstar.js', './dist/molstar.js');
assets.set('/molstar.css', './node_modules/molstar/build/viewer/molstar.css');
const mime = {
  html: 'text/html',
  js: 'text/javascript',
  css: 'text/css',
  pdb: 'text/plain',
  svg: 'image/svg+xml',
  woff2: 'font/woff2',
};
const faviconSvg =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="#1f6feb"/><circle cx="11" cy="12" r="3.5" fill="#fff"/><circle cx="21" cy="20" r="3.5" fill="#fff"/><path d="M13.5 14.5L18.5 17.5" stroke="#fff" stroke-width="2.5" stroke-linecap="round"/></svg>';
const policy = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');

const CLI_CACHE_TTL_MS = 30_000;

// Both shipped entry points bind saved credentials to their service origin.
// Keep startServer's injectable store contract for existing embedders.
export function startLocalServer({ configDir, ...options } = {}) {
  return startServer({
    ...options,
    configDir,
    providerStore: createProviderStore(configDir, { bindKeyToOrigin: true }),
  });
}

export async function startServer({
  port = 0,
  runtime,
  flash,
  resolveModel,
  history,
  cli = createMatvenusCli(),
  configDir = null,
  providerStore,
  testProvider = testProviderConnection,
} = {}) {
  const files = createFiles();
  const workspace = runtime && createWorkspace(runtime);
  const reopen = id => history.load(id, (chat, archive) => restoreChat(chat,archive,files,workspace));
  const store = providerStore ?? createProviderStore(configDir);
  const learning = createLearning(configDir, catalog);
  let origin;
  let askBusy = false;
  const activeTurns = new Map();
  let cliCache = null;

  function activeModel(choice = 'llm') {
    if (choice === 'flash' && flash) return flash();
    if (choice === 'llm' || choice === 'custom') {
      const saved = store.get();
      if (saved) return saved;
    }
    if (typeof resolveModel === 'function') {
      return resolveModel(choice) || null;
    }
    return null;
  }

  function currentProviderInfo() {
    const saved = store.get();
    if (saved) return store.publicInfo();
    if (typeof resolveModel === 'function') {
      const injected = resolveModel('llm') || resolveModel('pro') || resolveModel('flash');
      if (isProviderModel(injected)) return publicProviderInfo(injected);
    }
    return { configured: false, hasApiKey: false, source: 'none' };
  }

  function buildModelsList() {
    const provider = currentProviderInfo();
    return [
      {
        id: 'llm',
        label: provider.configured ? provider.label || provider.model : '在线大模型（未配置）',
        description: provider.configured
          ? `${provider.protocol === 'anthropic' ? 'Anthropic' : 'OpenAI 兼容'} · ${provider.model}`
          : '填写自己的 OpenAI / Anthropic 兼容 API 地址与密钥后即可使用',
        kind: 'llm',
        available: provider.configured,
        reachable: provider.configured,
        ...(!provider.configured ? { hint: '请在下方填写 API 地址、模型 ID 和 API Key' } : {}),
      },
      ...(flash ? [{ id:'flash',label:'DeepSeek Flash · Qoder CN',kind:'llm',available:true,
        description:'使用 CC Switch 中的 Qoder CN 本地代理，执行 Python 分析' }] : []),
      {
        id: 'web',
        label: '联网工具',
        description: '直连 UniProt / RCSB / AlphaFold / 文献 / MatVenus CLI，不消耗大模型额度',
        kind: 'web',
        available: true,
        reachable: true,
      },
      {
        id: 'offline',
        label: '离线工具',
        description: '100% 本机确定性计算与可视化，零外网传输，适合私有数据与离线复核',
        kind: 'offline',
        available: true,
        reachable: true,
      },
    ];
  }

  async function readJsonBody(req, maxBytes) {
    let size = 0;
    const chunks = [];
    for await (const chunk of req) {
      size += chunk.length;
      if (size > maxBytes) throw Object.assign(new Error('请求过长。'), { statusCode: 413 });
      chunks.push(chunk);
    }
    if (!chunks.length) return {};
    try {
      return JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
      return null;
    }
  }

  function errorStatus(error) {
    if (
      error instanceof InvalidRequest ||
      error instanceof ToolIssue ||
      error instanceof HistoryIssue ||
      error instanceof ProviderIssue
    )
      return { status: 400, code: 'invalid_request', error: error.message };
    if (error instanceof TurnIssue) {
      if (error.reason === 'aborted') return { status: 499, code: 'aborted', error: error.message, aborted: true };
      const status = error.reason === 'timeout' ? 504 : error.reason === 'empty' ? 502 : 422;
      return { status, code: error.reason, error: error.message };
    }
    if (error.message?.startsWith('模型 API 请求失败')) {
      const hintMatch = error.message.match(/。(.+)$/);
      return {
        status: 502,
        code: 'upstream_error',
        error: error.message,
        ...(hintMatch ? { hint: hintMatch[1] } : {}),
      };
    }
    return { status: 500, code: 'internal_error', error: '应用处理本轮请求时出错，已保留原视图。' };
  }

  const server = createServer(async (req, res) => {
    const send = (status, value, type = 'application/json') => {
      if (res.writableEnded) return;
      res.writeHead(status, {
        'Content-Type': type + '; charset=utf-8',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': policy,
        'Cross-Origin-Resource-Policy': 'same-origin',
        'Cache-Control': type === 'application/json' ? 'no-store' : 'private, max-age=0',
      });
      res.end(type === 'application/json' ? JSON.stringify(value) : value);
    };

    try {
      if (
        req.headers.host !== new URL(origin).host ||
        (req.headers.origin && req.headers.origin !== origin)
      )
        return send(403, { error: '仅允许本地工作区访问。' });

      const rawUrl = req.url || '/';
      const pathname = rawUrl.split('?')[0];
      const path = pathname === '/' ? '/index.html' : pathname;

      if (req.method === 'GET' && /^\/api\/artifacts\/[0-9a-f-]{36}$/.test(path)) {
        const item = workspace?.get(path.split('/').at(-1));
        if (!item?.bytes) return send(404, {error:'临时文件已过期，请重新运行。'});
        res.setHeader('Cache-Control','no-store');
        if (item.mime !== 'image/png') res.setHeader('Content-Disposition','attachment');
        return send(200,item.bytes,item.mime);
      }

      if (req.method === 'GET' && path === '/favicon.ico') {
        return send(200, faviconSvg, 'image/svg+xml');
      }

      const resource =
        assets.get(path) ??
        (/^\/assets\/[A-Za-z0-9_.-]+\.(js|css|svg|woff2)$/.test(path) ? './dist/ui' + path : null);
      if (req.method === 'GET' && resource) {
        const bytes = await readFile(new URL(resource, import.meta.url));
        return send(200, bytes, mime[path.split('.').at(-1)]);
      }

      if (req.method === 'GET' && path === '/api/workspace') {
        return send(200, {
          ...overview(),
          learning: learning.status(),
          provider: currentProviderInfo(),
          models: buildModelsList(),
          hasHistory: Boolean(history),
          credentialSource: 'cli',
        });
      }

      if (req.method === 'GET' && /^\/api\/files\/[a-f0-9-]{36}$/.test(path)) {
        const file = files.get(path.split('/').at(-1));
        if (!file.chains) return send(404, { error: '这里只提供结构坐标。' });
        return send(200, file.bytes, 'text/plain');
      }

      const historyIdMatch = history && path.match(/^\/api\/history\/([a-f0-9-]{36})$/);
      if (history && req.method === 'GET' && path === '/api/history') {
        const items = history.listRich ? await history.listRich() : await history.list();
        return send(200, items);
      }
      if (historyIdMatch && req.method === 'GET') {
        return send(200, displaySnapshot(await reopen(historyIdMatch[1])));
      }
      if (historyIdMatch && req.method === 'DELETE') {
        if (req.headers.origin && req.headers.origin !== origin)
          return send(403, { error: '请求来源无效。' });
        if (!history.remove) return send(400, { error: '当前版本不支持删除历史记录。' });
        return send(200, await history.remove(historyIdMatch[1]));
      }
      if (historyIdMatch && req.method === 'PATCH') {
        if (req.headers.origin !== origin || req.headers['content-type'] !== 'application/json')
          return send(403, { error: '请求来源或类型无效。' });
        if (!history.rename) return send(400, { error: '当前版本不支持重命名历史记录。' });
        const input = await readJsonBody(req, 8192);
        if (!input || typeof input !== 'object') return send(400, { error: '无效请求。' });
        return send(200, await history.rename(historyIdMatch[1], input.title ?? input.name));
      }

      const upload = path === '/api/files';
      const historyLegacy =
        history && ['/api/history/save', '/api/history/open', '/api/history/list'].includes(path);
      const historyCreate = history && path === '/api/history';
      const cliStatus = path === '/api/platform/cli' || path === '/api/matvenus/cli';
      const submitEsmfoldRoute = path === '/api/platform/submit-esmfold';
      const providerRoute = path === '/api/provider';
      const providerTestRoute = path === '/api/provider/test' || path === '/api/models/check';
      const abortRoute = path === '/api/abort';
      const askRoute = path === '/api/ask';
      const askStreamRoute = path === '/api/ask/stream';

      if (
        req.method !== 'POST' ||
        (!upload &&
          !cliStatus &&
          !submitEsmfoldRoute &&
          !historyLegacy &&
          !historyCreate &&
          !providerRoute &&
          !providerTestRoute &&
          !abortRoute &&
          !askRoute &&
          !askStreamRoute)
      )
        return send(404, { error: '未找到资源。' });

      if (
        req.headers.origin !== origin ||
        req.headers['content-type'] !== (upload ? 'application/octet-stream' : 'application/json')
      )
        return send(403, { error: '请求来源或类型无效。' });

      if (upload) {
        let size = 0;
        const body = [];
        for await (const chunk of req) {
          size += chunk.length;
          if (size > fileLimit) return send(413, { error: '请求过长。' });
          body.push(chunk);
        }
        let filename;
        try {
          filename = decodeURIComponent(req.headers['x-file-name'] || '');
        } catch {
          return send(400, { error: '文件名无效。' });
        }
        const { key, format, encoding, fasta, table } = await files.put(
          filename,
          Buffer.concat(body),
        );
        return send(200, {
          key,
          format,
          filename,
          ...(table ? { rowCount: table.rows.length } : {}),
          ...(encoding ? { encoding } : {}),
          ...(fasta ? { fasta } : {}),
        });
      }

      const maxBytes =
        historyLegacy || historyCreate
          ? 8 * 1024 * 1024
          : cliStatus || abortRoute
          ? 1024
          : providerRoute || providerTestRoute
          ? 4096
          : submitEsmfoldRoute
          ? 64 * 1024
          : 512 * 1024;
      let input;
      try {
        input = await readJsonBody(req, maxBytes);
      } catch (err) {
        if (err.statusCode === 413) return send(413, { error: '请求过长。' });
        return send(400, { error: '无效请求。' });
      }
      if (
        !input ||
        typeof input !== 'object' ||
        ('useModel' in input && typeof input.useModel !== 'boolean')
      )
        return send(400, { error: '无效请求。' });

      if (abortRoute) {
        const targetId = typeof input.requestId === 'string' ? input.requestId : null;
        let aborted = false;
        if (targetId) {
          const ctrl = activeTurns.get(targetId);
          if (ctrl) {
            ctrl.abort();
            aborted = true;
          }
        } else {
          for (const ctrl of activeTurns.values()) {
            ctrl.abort();
            aborted = true;
          }
        }
        return send(200, { aborted });
      }

      if (providerRoute) {
        const provider = input.clear === true ? store.clear() : store.save(input);
        return send(200, { provider, models: buildModelsList() });
      }

      if (providerTestRoute) {
        const candidate = Object.keys(input).length ? store.resolveCandidate(input) : activeModel('llm');
        const result = await testProvider(candidate);
        return send(200, {
          ...result,
          provider: currentProviderInfo(),
          models: buildModelsList(),
        });
      }

      if (cliStatus) {
        if (Array.isArray(input)) return send(400, { error: '检查 CLI 状态不接受额外参数。' });
        const keys = Object.keys(input);
        if (keys.some((k) => k !== 'force') || ('force' in input && typeof input.force !== 'boolean'))
          return send(400, { error: '检查 CLI 状态不接受额外参数。' });
        const force = Boolean(input.force);
        const now = Date.now();
        if (!force && cliCache && now - cliCache.at < CLI_CACHE_TTL_MS) {
          return send(200, cliCache.value);
        }
        const statusResult = await cli.status();
        cliCache = { value: statusResult, at: Date.now() };
        return send(200, statusResult);
      }

      if (submitEsmfoldRoute) {
        if (!cli?.submitEsmfold && !cli?.submitReference) {
          return send(400, {
            error:
              '未检测到兼容的 MatVenus CLI。请先运行 `npm install -g @matwings/matvenus-cli` 安装，再执行 `matvenus login` 完成登录。',
          });
        }
        const rawAcc = typeof input.accession === 'string' ? input.accession.trim().toUpperCase() : '';
        const rawSeq =
          typeof input.sequence === 'string' ? input.sequence.trim().toUpperCase().replace(/\s+/g, '') : '';
        const label =
          typeof input.label === 'string' && input.label.trim()
            ? input.label.trim().slice(0, 120)
            : rawAcc || 'Custom';
        const reqId =
          typeof input.requestId === 'string' && input.requestId.trim()
            ? input.requestId.trim()
            : randomUUID();
        const trace = [];
        let sequence = rawSeq;
        let referenceSequence;
        let record = null;
        if (!sequence) {
          if (!rawAcc || !isAccession(rawAcc)) {
            return send(400, { error: '请提供有效的 UniProt 主登录号或氨基酸序列。' });
          }
          const t0 = performance.now();
          record = await lookupProtein(readPublic, rawAcc, (val) => {
            sequence = val;
            referenceSequence = val;
          });
          trace.push({
            id: 'lookup_protein-1',
            name: 'lookup_protein',
            tool: 'lookup_protein',
            skill: 'protein-lookup',
            title: '查询蛋白质',
            status: 'ok',
            durationMs: Math.max(0, Math.round(performance.now() - t0)),
            summary: `${record.accession} · ${record.length} aa`,
            args: { query: rawAcc },
            output: record,
          });
        }
        const t1 = performance.now();
        const job = cli.submitEsmfold
          ? await cli.submitEsmfold({ accession: rawAcc || undefined, sequence, label, requestId: reqId })
          : await cli.submitReference(
              record ?? { accession: rawAcc, hasSequence: true, source: 'UniProt', length: sequence.length },
              sequence,
              reqId,
            );
        const submitOut = {
          id: job.id,
          status: job.status,
          ...(rawAcc ? { accession: rawAcc } : {}),
          label,
          length: sequence.length,
          tool: 'esmfold2_protein_folding',
          via: 'cli',
        };
        trace.push({
          id: `matvenus_submit_esmfold-${trace.length + 1}`,
          name: 'matvenus_submit_esmfold',
          tool: 'matvenus_submit_esmfold',
          skill: 'matvenus-submit',
          title: '提交 ESMFold2 预测',
          status: 'ok',
          durationMs: Math.max(0, Math.round(performance.now() - t1)),
          summary: `已提交 ${job.status} · ${job.id.slice(0, 8)}`,
          args: rawAcc ? { accession: rawAcc } : { label, sequence: `[${sequence.length} aa]` },
          output: submitOut,
        });
        return send(200, {
          jobId: job.id,
          status: job.status,
          ...(rawAcc ? { accession: rawAcc } : {}),
          length: sequence.length,
          ...(referenceSequence ? { referenceSequence } : {}),
          answer: matvenusReply('matvenus_submit_esmfold', submitOut),
          trace,
        });
      }

      if (historyLegacy || historyCreate) {
        if (path.endsWith('/list')) {
          const items = history.listRich ? await history.listRich() : await history.list();
          return send(200, items);
        }
        if (path.endsWith('/open')) {
          return send(200, displaySnapshot(await reopen(input.id)));
        }
        const archive = input.workspaceKeys ? archiveChat(input,files,workspace) : undefined;
        const saved = history.saveOrUpdate ? await history.saveOrUpdate(input,{archive}) : await history.save(input);
        return send(200, saved);
      }

      if (askBusy) return send(409, { error: '正在执行上一条请求，请先等待完成或点击停止。' });

      const choice = input.choice ?? (input.useModel ? 'llm' : 'offline');
      const allowedChoices = ['llm', 'custom', 'web', 'offline', ...(resolveModel ? ['pro', 'flash'] : flash ? ['flash'] : [])];
      if (!allowedChoices.includes(choice) || ((choice === 'web' || choice === 'offline') && input.useModel)) {
        throw new InvalidRequest('不支持该模型。');
      }
      const model = input.useModel ? activeModel(choice) : null;
      if (input.useModel && !model) {
        if (choice==='flash' && flash) throw new InvalidRequest('请核对 CC Switch 的 Qoder CN 本地代理配置。');
        throw new InvalidRequest('请先在设置中填写模型 API 配置。');
      }

      const requestId =
        typeof input.requestId === 'string' && input.requestId.trim() ? input.requestId.trim() : randomUUID();
      const controller = new AbortController();
      activeTurns.set(requestId, controller);
      askBusy = true;

      if (askStreamRoute) {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-store',
          Connection: 'keep-alive',
          'X-Content-Type-Options': 'nosniff',
          'Content-Security-Policy': policy,
          'Cross-Origin-Resource-Policy': 'same-origin',
        });
        const emit = (event, data) => {
          if (res.writableEnded || res.destroyed) return;
          res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
        };
        const onClose = () => {
          if (!res.writableEnded) controller.abort();
        };
        req.on('close', onClose);
        const modeLabel = input.useModel
          ? model.label || model.name
          : choice === 'web'
          ? '联网工具'
          : '本地规则';
        emit('meta', { requestId, mode: modeLabel });
        emit('status', {
          stage: input.useModel ? 'thinking' : 'tool',
          label: input.useModel ? '正在思考…' : '正在处理…',
        });
        try {
          const payload = await ask(input, model, {
            workspace,
            learning,
            files,
            cli,
            stream: true,
            signal: controller.signal,
            retries: 2,
            includeThinking: true,
            onEvent: (ev) => {
              if (ev.type === 'artifacts') emit('artifacts', {items:ev.items});
              else if (ev.type === 'status') emit('status', { stage: ev.stage, label: ev.label });
              else if (ev.type === 'tool_start')
                emit('tool_start', { id: ev.id, name: ev.name, title: ev.title, args: ev.args });
              else if (ev.type === 'tool_end')
                emit('tool_end', {
                  id: ev.id,
                  name: ev.name,
                  title: ev.title,
                  ok: ev.ok,
                  summary: ev.summary,
                  durationMs: ev.durationMs,
                });
              else if (ev.type === 'thinking_delta') emit('thinking_delta', { delta: ev.delta });
              else if (ev.type === 'text_delta') emit('text_delta', { delta: ev.delta });
            },
          });
          emit('done', payload);
        } catch (err) {
          const mapped = errorStatus(err);
          emit('error', {
            error: mapped.error,
            code: mapped.code,
            ...(mapped.hint ? { hint: mapped.hint } : {}),
            aborted: Boolean(mapped.aborted || controller.signal.aborted),
          });
        } finally {
          req.off('close', onClose);
          activeTurns.delete(requestId);
          askBusy = false;
          if (!res.writableEnded) res.end();
        }
        return;
      }

      const onClose = () => {
        if (!res.writableEnded) controller.abort();
      };
      req.on('close', onClose);
      try {
        const result = await ask(input, model, {
            workspace,
          learning,
          files,
          cli,
          signal: controller.signal,
        });
        return send(200, result);
      } finally {
        req.off('close', onClose);
        activeTurns.delete(requestId);
        askBusy = false;
      }
    } catch (error) {
      const mapped = errorStatus(error);
      return send(mapped.status, {
        error: mapped.error,
        ...(mapped.hint ? { hint: mapped.hint } : {}),
      });
    }
  });

  await new Promise((resolve, reject) =>
    server.once('error', reject).listen(port, '127.0.0.1', resolve),
  );
  origin = 'http://127.0.0.1:' + server.address().port;
  return {
    origin,
    close: () => {
      for (const ctrl of activeTurns.values()) ctrl.abort();
      activeTurns.clear();
      server.close();
      server.closeAllConnections();
    },
  };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const historyDir =
    process.env.COURSE_HISTORY_DIR ||
    process.env.HISTORY_DIR ||
    join(import.meta.dirname, '.tmp', 'history');
  const configDir =
    process.env.COURSE_CONFIG_DIR ||
    join(import.meta.dirname, '.tmp', 'config');
  const server = await startLocalServer({
    runtime: await import('./runtime/headless.mjs'),
    history: createHistory(historyDir),
    configDir,
  });
  console.log(manifest.productName + '  ' + server.origin);
}
