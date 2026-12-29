import { requireValue, ToolIssue } from './web.mjs';

const origin = 'https://open.matvenus.com';
const invalid = 'MatVenus 返回的数据格式不符合接口约定。';
const jobStatuses = new Set(['SUBMITTING', 'QUEUED', 'RUNNING', 'SUCCEEDED', 'FAILED', 'CANCELLED', 'STOPPED']);
const jobPattern = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const credential = /mvk_|sk-[\w-]{8,}|bearer\s/i;
export const mentionsMatvenus = (text) => /mat(?:wings)?venus|开放平台/i.test(text);

async function getPublic(path, signal) {
  try {
    const res = await fetch(origin + path, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal,
      redirect: 'manual',
      credentials: 'omit',
    });
    if (res.status !== 200) {
      await res.body?.cancel();
      const hint = {
        429: '请求过于频繁，请稍后再试。',
      }[res.status];
      throw new ToolIssue('MatVenus HTTP ' + res.status + '。' + (hint ?? '请稍后再试。'));
    }
    const limit = 6 * 1024 * 1024;
    const chunks = [];
    let length = 0;
    for await (const chunk of res.body) {
      length += chunk.byteLength;
      requireValue(length <= limit, 'MatVenus 响应过大。');
      chunks.push(chunk);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch (error) {
    if (error instanceof ToolIssue) throw error;
    if (signal.aborted || error?.name === 'TimeoutError') throw new ToolIssue('MatVenus 查询超时。');
    throw new ToolIssue(error instanceof SyntaxError ? invalid : '无法连接 MatVenus 开放平台。');
  }
}

function amount(value) {
  requireValue(typeof value === 'string' && /^\d{1,16}(?:\.\d{1,18})?$/.test(value), invalid);
  return value;
}

function pricing(price) {
  requireValue(price?.currency === 'CNY', invalid);
  const terms = { currency: 'CNY', initial_hold_amount: amount(price.initial_hold_amount) };
  if (price.billing_mode === 'per_job') {
    return { ...terms, billing_mode: 'per_job', price_per_job: amount(price.price_per_job) };
  }
  requireValue(price.billing_mode === 'time', invalid);
  terms.billing_mode = 'time';
  if (!price.resource_prices) {
    requireValue(price.rate_unit === 'CNY/allocated_resource_second', invalid);
    return {
      ...terms,
      allocated_resource_rate_per_second: amount(price.allocated_resource_rate_per_second),
    };
  }
  const resource = (item) => {
    requireValue(Number.isSafeInteger(item?.quantity) && item.quantity > 0, invalid);
    return {
      quantity: item.quantity,
      hourly_price: amount(item.hourly_price),
      weight: amount(item.weight),
    };
  };
  const { cpu, gpu } = price.resource_prices;
  return { ...terms, resource_prices: { cpu: resource(cpu), gpu: gpu ? resource(gpu) : null } };
}

function summary(row) {
  const id = row?.contract?.tool_id;
  const name = row?.display?.name_zh || row?.contract?.display_name;
  const english = row?.display?.name_en || row?.contract?.display_name || '';
  requireValue(
    typeof id === 'string' &&
      /^[a-z0-9_-]{1,128}$/i.test(id) &&
      typeof name === 'string' &&
      name.length > 0 &&
      name.length <= 180 &&
      typeof english === 'string' &&
      !credential.test([id, name, english].join(' ')) &&
      ['production', 'local_preview'].includes(row.execution_mode),
    invalid,
  );
  const compute = ['CPU', 'GPU'].includes(row.compute_type) ? row.compute_type : null;
  return { id, name, english, mode: row.execution_mode, compute, price: pricing(row.price) };
}

async function catalog() {
  const signal = AbortSignal.timeout(12000);
  const items = [];
  for (let offset = 0; offset < 1000; offset += 100) {
    const page = await getPublic('/v1/tools?limit=100&offset=' + offset, signal);
    requireValue(Array.isArray(page) && page.length <= 100, invalid);
    items.push(...page.map(summary));
    if (page.length < 100) return items;
  }
  throw new ToolIssue('MatVenus 目录超过本次查询上限，无法确认总数。');
}

const task = /任务|作业|\bjobs?\b/i;
const declined =
  /不要|不许|禁止|无需|不用|不必|不允许|别(?:用|查|连|验|访问|调|提交|预测)|\b(?:do not|don't|never)\b/i;
const destructive = /删除|取消|断开|退出|\b(?:delete|cancel|disconnect|logout)\b/i;
const guidance = /怎么|如何|怎样|教程|示例|说明|文档|解释|需要什么|\b(?:how|example|guide)\b/i;
const connection = /连接|登录|鉴权|认证|接通|密钥|\b(?:auth|connect(?:ion|ed)?|login|api\s*key)\b/i;
const check =
  /验证|检查|核实|测试|检测|校验|有效|可用|通过|正常|状态|成功|(?:已|是否|能否|有没有)连|\b(?:check|test|verify|valid|status|connected)\b/i;
const cliMention =
  /\bcli\b|命令行|mat(?:wings)?venuscli|matvenus\s+(?:--json\s+)?(?:--version|auth\s+status|tools\s+(?:list|show)|jobs\s+(?:show|submit))/i;
export const requestsCli = (text) => mentionsMatvenus(text) && cliMention.test(text);
export const platformTask = (text) =>
  mentionsMatvenus(text) && (task.test(text) || /\b[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}\b/i.test(text));
const aboutVersion = (text) => /版本|安装|version/i.test(text) && !connection.test(text);
const directory = /工具|目录|清单|价格|计费|收费|费用|多少钱|\b(?:tools?|catalog|pricing|price)\b/i;
const installHint =
  '请先安装官方 MatVenus CLI（`npm install -g @matwings/matvenus-cli`），并在终端执行 `matvenus login` 完成登录。';
const cliStatusText = {
  installed: '已安装。仅检查了本机版本，未验证登录状态。',
  ready: '已登录，可查询任务状态与提交计算任务。',
  login_required: '未登录。请在终端运行 `matvenus login`，完成浏览器授权后回到应用刷新。',
  unavailable: '未检测到兼容的官方 CLI。' + installHint,
  wrong_site: '站点与正式站不匹配，请检查 CLI 配置。',
  error: '状态检查失败，请检查连接和权限。',
};
const subject = (text) =>
  text
    .replace(/(?:open\.)?mat(?:wings)?venus(?:\.com)?|开放平台/gi, '')
    .replace(/[。！？?.!\s]+$/, '')
    .trim();

function requestsIdentity(text) {
  const request = subject(text);
  if (requestsCli(text) && !directory.test(text))
    return (
      aboutVersion(text) ||
      check.test(text) ||
      /登录了吗|已登录|是否登录|可以用|能用|接入/i.test(text)
    );
  return (
    (connection.test(text) && check.test(text)) ||
    /^(?:请|请帮我|帮我|麻烦)?\s*(?:连接|接通|鉴权|auth|connect)(?:一下)?$/i.test(request) ||
    /^(?:检查|验证|测试|test|check|verify)\s*api$/i.test(request)
  );
}

export function matvenusTurn(text, cli) {
  const tools = {};
  const wantsCli = requestsCli(text);
  if (mentionsMatvenus(text) && (declined.test(text) || destructive.test(text))) return tools;
  const wantsDirectory =
    wantsCli &&
    directory.test(text) &&
    !platformTask(text) &&
    (!guidance.test(text) || /价格|计费|收费|费用|多少钱/i.test(text));

  let list;
  async function loadCatalog() {
    if (wantsDirectory && cli) {
      try {
        const items = await cli.catalog(summary);
        return { items, via: 'cli' };
      } catch {}
    }
    return { items: await catalog(), via: 'public_api' };
  }

  async function searchCatalog({ query = '' }) {
    requireValue(
      typeof query === 'string' && query.length <= 100 && !credential.test(query),
      '请提供公开工具名称或 ID。',
    );
    const clean = (value) => value.toLowerCase().replace(/[\s_-]+/g, '');
    const term = clean(query);
    const { items: all, via } = await (list ??= loadCatalog());
    const matches = all.filter((item) =>
      [item.id, item.name, item.english].some((v) => clean(v).includes(term)),
    );
    return {
      source: origin + '/v1/tools',
      via,
      total: all.length,
      matched: matches.length,
      ...(wantsDirectory && via !== 'cli' ? { fallback: true } : {}),
      tools: matches.map(({ id, name, mode, compute, price }) =>
        matches.length <= 10 ? { id, name, mode, compute, price } : { id, name, mode },
      ),
    };
  }

  if (!wantsCli || wantsDirectory) tools.matvenus_tools = searchCatalog;

  if (mentionsMatvenus(text) && !guidance.test(text) && !platformTask(text) && requestsIdentity(text)) {
    tools.matvenus_auth = async () => {
      if (!cli) return { source: origin, via: 'cli', status: 'unavailable', authenticated: false };
      if (wantsCli && aboutVersion(text)) return { via: 'cli', ...(await cli.version()) };
      const result = await cli.status();
      return { source: origin, via: 'cli', ...result, authenticated: result.status === 'ready' };
    };
  }

  const ids = text.match(/\b[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}\b/gi) ?? [];
  const wantsJobStatus =
    ids.length === 1 &&
    task.test(text) &&
    /查询|查看|状态|进度|完成|结果|status|\bjobs\s+show\b/i.test(text);
  if (mentionsMatvenus(text) && !guidance.test(text) && wantsJobStatus) {
    const fallbackJob = ids[0].toLowerCase();
    tools.matvenus_job_status = async (args = {}) => {
      const targetId =
        typeof args.jobId === 'string' && args.jobId.trim()
          ? args.jobId.trim().toLowerCase()
          : fallbackJob;
      requireValue(jobPattern.test(targetId), '请提供有效的任务 UUID。');
      requireValue(targetId === fallbackJob, '查询目标与本轮指定的任务编号不一致。');
      requireValue(cli, '未检测到兼容的 MatVenus CLI。' + installHint);
      const data = await cli.job(targetId);
      requireValue(
        data?.id === targetId &&
          jobStatuses.has(data.status) &&
          typeof data.result_available === 'boolean',
        invalid,
      );
      return {
        source: origin,
        via: 'cli',
        status: data.status,
        result_available: data.result_available,
      };
    };
  }
  return tools;
}

export function matvenusPlan(text, tools) {
  if (tools.matvenus_job_status) return [{ name: 'matvenus_job_status', args: {} }];
  if (tools.matvenus_auth) return [{ name: 'matvenus_auth', args: {} }];
  if (
    declined.test(text) ||
    destructive.test(text) ||
    platformTask(text) ||
    /运行|提交/.test(text) ||
    connection.test(text)
  )
    return null;
  if (!tools.matvenus_tools) return null;
  const target = subject(text)
    .replace(/\bcli\b|命令行|--json\b/gi, '')
    .replace(/\btools\s+show\s+/i, 'tools ')
    .trim();
  const named = target.match(
    /^(?:(?:查询|检索|查找|搜索)\s*)?(?:工具|tools?\b)(?:\s*id\b)?[：:\s]+(.{1,100})$/i,
  )?.[1];
  const other = target.replace(/\b(?:api|tools?|list|catalog|ids?|show|search|for)\b/gi, ' ');
  const term =
    named && !/^(?:list|catalog|ids?|清单|列表|目录)$/i.test(named)
      ? named.trim()
      : other.match(/[a-z][a-z0-9_.-]{1,99}/i)?.[0];
  if (!term && !/工具|目录|清单|\b(?:tools?|catalog)\b/i.test(text)) return null;
  return [{ name: 'matvenus_tools', args: term ? { query: term } : {} }];
}

export function matvenusReply(tool, result) {
  if (tool === 'matvenus_submit_esmfold') {
    const target = result.accession || result.label || '自定义序列';
    return (
      `已通过 MatVenus CLI 提交 **ESMFold2** 结构预测任务（${target} · ${result.length} aa）。` +
      `\n\n任务编号：\`${result.id}\` · 当前状态：**${result.status}**`
    );
  }
  if (tool === 'matvenus_auth') {
    return (
      'MatVenus CLI' +
      (result.version ? ' ' + result.version : '') +
      ' ' +
      (cliStatusText[result.status] ?? cliStatusText.error)
    );
  }
  if (tool === 'matvenus_job_status') {
    return (
      'MatVenus CLI 任务状态为 ' +
      result.status +
      '，结果' +
      (result.result_available ? '可用。' : '暂不可用。')
    );
  }
  const head =
    '[MatVenus 开放平台](' +
    origin +
    '/tools) 共 ' +
    result.total +
    ' 项工具，本次匹配 ' +
    result.matched +
    ' 项。';
  const rows = result.tools.map(({ id, name, mode, compute, price }) => {
    const label = name.replace(/[\r\n]/g, ' ').replace(/[\\[\]<>*_]/g, '\\$&');
    const fields = [label, '`' + id + '`', mode === 'production' ? '已上架' : '仅预览', compute];
    if (price) {
      if (price.billing_mode === 'per_job') fields.push(price.price_per_job + ' 元/次');
      else if (price.resource_prices) {
        for (const [type, spec] of Object.entries(price.resource_prices)) {
          if (spec)
            fields.push(
              type.toUpperCase() +
                ' ' +
                spec.hourly_price +
                ' 元/小时 × ' +
                spec.quantity +
                '（权重 ' +
                spec.weight +
                '）',
            );
        }
      } else fields.push(price.allocated_resource_rate_per_second + ' 元/资源秒');
      fields.push('预冻结 ' + price.initial_hold_amount + ' 元');
    }
    return '- ' + fields.filter(Boolean).join(' · ');
  });
  const via =
    result.via === 'cli'
      ? '通过 MatVenus CLI 读取。'
      : result.fallback
      ? 'CLI 未能读取目录，本次使用公开 API，未验证账号。'
      : '';
  return [head, via, rows.join('\n')].filter(Boolean).join('\n\n');
}
