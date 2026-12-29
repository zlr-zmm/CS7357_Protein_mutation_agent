import { documentExcerpt, fileLimit } from './files.mjs';
import { matvenusTurn, matvenusPlan, mentionsMatvenus } from './matvenus.mjs';
export { createMatvenusCli } from './matvenus-cli.mjs';
export { matvenusReply, mentionsMatvenus } from './matvenus.mjs';
import { isAccession, isPdb, lookupProtein, remoteStructure, selectStructure } from './proteins.mjs';
import { checkedUrl, fetchPage, papers, readPublic, requireValue, searchWeb, ToolIssue } from './web.mjs';
export { createFiles, fileLimit, parseTable } from './files.mjs';
export { lookupProtein, isAccession, isPdb } from './proteins.mjs';
export { readPublic, ToolIssue } from './web.mjs';

const string = (maxLength = 160) => ({ type: 'string', minLength: 1, maxLength });
const query = { query: string(220) };
const definitions = {
  matvenus_tools: ['matvenus-tools', '查询开放平台工具', { query: string(100) }, []],
  matvenus_auth: ['matvenus-auth', '验证开放平台连接', {}, []],
  matvenus_job_status: ['matvenus-job-status', '查询开放平台任务状态', { jobId: string(64) }, []],
  matvenus_submit_esmfold: [
    'matvenus-submit',
    '提交 ESMFold2 预测',
    {
      accession: string(24),
      sequence: string(4096),
      label: string(120),
    },
    [],
  ],
  lookup_protein: ['protein-lookup', '查询蛋白质', query, ['query']],
  open_structure: [
    'structure-viewer',
    '获取并显示结构',
    {
      id: string(24),
      source: { type: 'string', enum: ['auto', 'rcsb', 'alphafold'] },
      chain: string(12),
      sites: { type: 'array', items: { type: 'integer' }, maxItems: 100, uniqueItems: true },
    },
    [],
  ],
  web_search: ['web-search', '联网搜索', query, ['query']],
  fetch_url: ['web-read', '读取网页', { url: string(2048) }, ['url']],
  search_papers: ['paper-search', '检索文献', query, ['query']],
  read_file: ['file-reader', '读取文档', { offset: { type: 'integer', minimum: 0 } }, []],
};
export const skillList = Object.fromEntries(
  Object.entries(definitions).map(([key, [id, title]]) => [key, [id, title]]),
);

function identifiers(text) {
  return [
    ...new Set(
      (text.toUpperCase().match(/[A-Z0-9]+/g) ?? []).filter(
        (x) => isAccession(x) || (isPdb(x) && /[A-Z]/.test(x)),
      ),
    ),
  ];
}

const noLookup =
  /不要|不用|别查|无需|不必|不下载|禁止|不允许|不许|别联网|不联网|离线|不查|\b(?:do not|don't|never|offline)\b/i;
const noSubmit =
  /别(?:提交|预测|运行|用)|不(?:再|要|用)?(?:提交|预测|运行|调用)|取消|停止|暂缓|模拟|假设|如果|示例|举例|\b(?:cancel|stop|simulate|example|dry[- ]?run|if)\b/i;
const infoOnly =
  /多少钱|费用|计费|收费|价格|原理|教程|怎么|如何|怎样|为什么|为何|文档|说明|已有|已发布|结果|介绍|进度|状态|记录|历史|是否|能否|失败|[？?]|吗[。！]?$|\b(?:how|what|why|can|could|cost|price|status|results?)\b/i;
const indirectRequest =
  /翻译|转述|复述|文献|论文|解释|搜索|检查|查询|查看|评估|命令|脚本|示范|代码|https?:\/\/|[“”"「」]|\b(?:explain|check|show|search|review|translate|describe)\b/i;
const submitCommand =
  /(?:^|[，,。；;])\s*(?:(?:请|请帮我|帮我|麻烦你)?(?:再|直接)?(?:使用|用|通过|运行|调用|提交|预测|折叠|在|将|把|对|给|为|esmfold2?)|(?:please\s+)?(?:fold|predict|submit|run|use)\b)/i;
const submitFollowUp =
  /^(?:请|帮我|请帮我)?(?:再)?(?:使用|用|通过)?(?:matvenus的?)?esmfold2?(?:预测|折叠|运行|提交)(?:一下)?(?:它|这个蛋白质?|该蛋白质?)?(?:的)?(?:三维结构|结构|任务)?[。！!]?$/i;
const sequenceTerm = /序列|氨基酸顺序|\b(?:sequence|fasta)\b/i;
const lengthOnly = /序列(?:的)?(?:长度|有多长|多长|有多少)|多少(?:个)?氨基酸|sequence length/i;
const followUp =
  /^(?:请|帮我|请帮我)?(?:显示|查一下|查看|查询|列出|给我|展示|下载|提供)?(?:它|这个|该|上述|刚才的|上一个)?(?:蛋白质?|条目)?(?:的)?(?:完整|全长|氨基酸|参考)*(?:序列|FASTA)/i;

export function wantsEsmfoldSubmit(text) {
  if (!/esmfold2?|matvenus.{0,24}(?:折叠|结构预测)|提交.{0,24}(?:折叠|预测)/i.test(text)) return false;
  if (noLookup.test(text) || noSubmit.test(text) || infoOnly.test(text) || indirectRequest.test(text)) {
    return false;
  }
  return submitCommand.test(text) && /预测|折叠|提交|运行|调用|\b(?:fold|predict|submit|run)\b/i.test(text);
}

function requestedSubmission(text, fallbackId) {
  if (!wantsEsmfoldSubmit(text)) return undefined;
  const ids = identifiers(text);
  const sequences = text.match(/\b[ACDEFGHIKLMNPQRSTVWXY]{20,4096}\b/g) ?? [];
  if (ids.length + sequences.length > 1 || /\b[a-z0-9]{6,10}-\d+\b/i.test(text)) return;
  if (sequences.length) return { sequence: sequences[0] };
  if (ids.length) return isAccession(ids[0]) ? { accession: ids[0] } : undefined;
  // An unrecognised target must never silently turn into a job for the previous protein.
  if (isAccession(fallbackId) && submitFollowUp.test(text.replace(/\s+/g, ''))) {
    return { accession: fallbackId.toUpperCase() };
  }
}

export function requestedReferenceJob(text, fallbackId) {
  return requestedSubmission(text, fallbackId)?.accession;
}

function requestedView(text, current) {
  const chain = text.match(/([A-Za-z0-9]+)\s*链|chain\s+([\w]+)/i);
  const args = chain ? { chain: chain[1] || chain[2] } : {};
  if (/全部链|所有链|整个结构/.test(text)) args.chain = '*';
  if (/清空|清除|取消全部/.test(text)) args.sites = [];
  else if (/高亮|标记|位点|残基|加上|去掉|移除|highlight/i.test(text)) {
    const numbers = text
      .replace(/[A-Za-z0-9]+/g, (s) => (identifiers(s).length ? '' : s))
      .replace(/[A-Za-z0-9]+\s*链|chain\s+\w+/gi, '');
    const sites = (numbers.match(/-?\d+/g) ?? []).map(Number);
    if (/去掉|移除/.test(text)) args.sites = current.filter((s) => !sites.includes(s));
    else if (sites.length)
      args.sites = /加上|追加/.test(text) ? [...new Set([...current, ...sites])] : sites;
  }
  return args;
}

function summarizeResearchTool(name, output) {
  if (output?.error) return output.error;
  if (name === 'lookup_protein') {
    if (output.accession)
      return `${output.accession}${output.length ? ' · ' + output.length + ' aa' : ''}`;
    if (output.id) return `${output.id}${output.resolution ? ' · ' + output.resolution + ' Å' : ''}`;
    if (Array.isArray(output.results)) return `${output.results.length} 条蛋白记录`;
  }
  if (name === 'open_structure') {
    return `${output.id || output.filename || '结构'}${output.chain ? ' · ' + output.chain + ' 链' : ''}${output.sites?.length ? ' · 高亮 ' + output.sites.join(',') : ''}`;
  }
  if (name === 'web_search' || name === 'search_papers')
    return `${output.results?.length ?? 0} 条结果`;
  if (name === 'fetch_url')
    return `读取 ${output.text?.length ?? 0} 字${output.truncated ? '（已截断）' : ''}`;
  if (name === 'read_file')
    return `读取 ${output.text?.length ?? 0} 字${output.truncated ? '（可翻页）' : ''}`;
  if (name === 'matvenus_tools')
    return `匹配 ${output.matched ?? 0} / ${output.total ?? 0} 项工具`;
  if (name === 'matvenus_auth')
    return output.authenticated ? '连接正常' : output.status || '已完成';
  if (name === 'matvenus_job_status') return `状态 ${output.status || '未知'}`;
  if (name === 'matvenus_submit_esmfold')
    return `已提交 ${output.status || 'QUEUED'} · ${output.id?.slice(0, 8) ?? ''}`;
  return '已完成';
}

export function researchTurn({
  files,
  read = readPublic,
  cli,
  state,
  attachment,
  text,
  online,
  allowWebWithFile = false,
  requestId,
  signal,
  skills,
  trace,
}) {
  const allowed = new Set();
  const found = new Map();
  const output = {};
  const ids = identifiers(text);
  const active = attachment ?? state?.file;
  const file = active ? files.get(active) : undefined;
  const changed = attachment && attachment !== state?.file;
  let lastId = isAccession(state?.id) || isPdb(state?.id) ? state.id : undefined;
  if (changed) lastId = undefined;
  let selected;
  if (!changed && state?.selected) {
    try {
      selected = files.get(state.selected);
    } catch (e) {
      if (!(e instanceof ToolIssue)) throw e;
    }
  }
  let chain =
    selected && typeof state?.chain === 'string' && selected.chains?.has(state.chain)
      ? state.chain
      : '';
  let sites =
    selected && Array.isArray(state?.sites) && state.sites.length <= 100
      ? state.sites.filter((n) => selected.chains?.get(chain)?.has(n))
      : [];
  const local = (file && !file.meta.url) || (selected && !selected.meta.url);
  const net = online && (!local || allowWebWithFile);
  let candidates =
    net && !changed && Array.isArray(state?.candidates)
      ? state.candidates.filter((id) => typeof id === 'string' && isAccession(id)).slice(0, 6)
      : [];
  const ordinal = text.match(/第\s*([1-6一二三四五六])\s*(?:个|条|项)/)?.[1];
  const target =
    ids[0] ??
    (ordinal
      ? candidates[(Number(ordinal) || '一二三四五六'.indexOf(ordinal) + 1) - 1]
      : undefined);
  const platform = net ? matvenusTurn(text, cli) : {};
  // Bind the single permitted target before any model-selected lookup can change lastId.
  const submission = net
    ? requestedSubmission(text, candidates.length > 1 ? undefined : lastId)
    : undefined;
  const canSubmit = Boolean(submission && (cli?.submitEsmfold || cli?.submitReference));
  let submissionStarted = false;
  const platformPlan = net && mentionsMatvenus(text) ? matvenusPlan(text, platform) : null;

  for (const [link] of text.matchAll(/https:\/\/[^\s"'<>）），。！？、]+/gi)) {
    try {
      allowed.add(checkedUrl(link.replace(/[).,]+$/, '')).href);
    } catch {}
  }

  const reference = planReference();
  const find = (id, withSequence = false) => {
    const cacheKey = withSequence ? `${id}:seq` : id;
    if (!found.has(cacheKey)) {
      const display = withSequence
        ? (value) => {
            output.referenceSequence = value;
          }
        : id === reference?.sequenceId
        ? (value) => {
            output.referenceSequence = value;
          }
        : undefined;
      found.set(cacheKey, lookupProtein(read, id, display));
    }
    return found.get(cacheKey);
  };

  const context = {
    lastId,
    structure: selected?.meta.id,
    chain,
    sites,
    candidates,
    canSubmitEsmfold: canSubmit,
    attachment: file && {
      format: file.format,
      encoding: file.encoding,
      columns: file.table?.columns,
      rows: file.table?.rows.length,
      ...(file.fasta ? { fasta: file.fasta } : {}),
    },
  };

  const tools = [];
  async function run(name, args) {
    if (name === 'read_file') return documentExcerpt(file, args.offset);
    if (name === 'open_structure') {
      let id = args.id?.trim().toUpperCase();
      if (!id || id === 'CURRENT' || id === 'FILE') id = undefined;
      if (!id && !local && ids.length <= 1) id = target;
      if (id && target && ids.length === 1 && isPdb(id) && isPdb(target) && id !== target)
        throw new ToolIssue('结构编号与用户指定的 PDB ID 不一致，请按原编号重新查询。');
      let item = id ? undefined : selected ?? file;
      if (
        id &&
        selected &&
        (selected.meta.id === id || selected.meta.accession === id) &&
        (!args.source ||
          args.source === 'auto' ||
          (args.source === 'alphafold') === !!selected.meta.predicted)
      )
        item = selected;
      if (
        !id &&
        args.source &&
        args.source !== 'auto' &&
        item?.meta.accession &&
        (args.source === 'alphafold') !== !!item.meta.predicted
      ) {
        id = item.meta.accession;
        item = undefined;
      }
      if (!item) {
        id ??= lastId;
        if (candidates.length > 1 && !id)
          throw new ToolIssue('有多个蛋白质匹配。请提供登录号或指定第几个结果。');
        requireValue(id, '请提供 UniProt 登录号、PDB ID 或添加结构附件。');
        requireValue(net, '当前为离线模式或本地附件上下文，请先切换到联网模式。');
        const meta = await remoteStructure(read, id, args.source ?? 'auto', (x) => find(x));
        const contents = await read(meta.download, fileLimit);
        item = await files.put(meta.filename, Buffer.from(contents), meta);
      }
      requireValue(item?.chains, '当前附件不是结构文件。');
      const same = selected === item;
      const choice = args.chain ?? (same ? chain : '');
      const { info, view } = selectStructure(item, {
        chain: choice === '*' ? '' : choice,
        sites: args.sites ?? (same && chain === choice ? sites : []),
      });
      selected = item;
      candidates = [];
      chain = info.chain;
      sites = info.sites;
      lastId = item.meta.accession ?? (isPdb(item.meta.id) ? item.meta.id : undefined);
      output.structure = view;
      return info;
    }

    requireValue(net, '当前为离线模式，无法访问网络或外部平台。');

    if (name === 'matvenus_submit_esmfold') {
      requireValue(
        cli?.submitEsmfold || cli?.submitReference,
        '未检测到兼容的 MatVenus CLI。请先运行 `npm install -g @matwings/matvenus-cli` 安装官方 CLI，再运行 `matvenus login` 完成登录。',
      );
      const acc = args.accession?.trim().toUpperCase() || submission?.accession;
      let seq = args.sequence?.trim().toUpperCase().replace(/\s+/g, '');
      requireValue(
        canSubmit && acc === submission.accession && seq === submission.sequence,
        '提交目标与本轮指定的唯一目标不一致，未提交。',
      );
      requireValue(!submissionStarted, '本轮已尝试提交，请先核对任务记录，避免重复提交。');
      requireValue(!signal?.aborted, '已停止本轮操作。');
      submissionStarted = true;
      let record = null;
      if (!seq) {
        requireValue(
          acc && isAccession(acc),
          '请提供 UniProt 主登录号或直接提供氨基酸序列以提交 ESMFold2 预测。',
        );
        let fetchedSeq = '';
        record = await lookupProtein(read, acc, (v) => {
          fetchedSeq = v;
          output.referenceSequence = v;
        });
        seq = fetchedSeq;
        lastId = record.accession;
      }
      requireValue(!signal?.aborted, '已停止本轮操作。');
      const requestedLabel = args.label?.trim();
      const label = requestedLabel && text.includes(requestedLabel) ? requestedLabel : acc || 'Custom';
      const job = cli.submitEsmfold
        ? await cli.submitEsmfold({ accession: acc, sequence: seq, label, requestId, signal })
        : await cli.submitReference(
            record ?? { accession: acc, hasSequence: true, source: 'UniProt', length: seq.length },
            seq,
            requestId,
            signal,
          );
      output.jobId = job.id;
      output.jobStatus = job.status;
      return {
        id: job.id,
        status: job.status,
        ...(acc ? { accession: acc } : {}),
        label,
        length: seq.length,
        tool: 'esmfold2_protein_folding',
        via: 'cli',
      };
    }

    if (platform[name]) return platform[name](args);
    if (name === 'fetch_url') return fetchPage(read, args.url, allowed);
    const q = args.query.trim();
    requireValue(q && !/(?:mvk_|sk-|Bearer\s+)[\w-]{8,}/i.test(q), '请提供不含凭据的公开检索词。');
    let result;
    if (name === 'lookup_protein') {
      result = await find(isAccession(q) || isPdb(q) ? q.toUpperCase() : q);
      candidates = (result.results ?? []).map((x) => x.accession).filter(isAccession);
      const id =
        result.accession ?? result.id ?? (candidates.length === 1 ? candidates[0] : undefined);
      if (!id || (id !== selected?.meta.id && id !== selected?.meta.accession)) {
        selected = undefined;
        chain = '';
        sites = [];
      }
      lastId = id;
    } else result = name === 'search_papers' ? await papers(read, q) : await searchWeb(read, q);
    for (const entry of result.results ?? [result]) {
      if (entry.url) {
        try {
          allowed.add(checkedUrl(entry.url).href);
        } catch {}
      }
    }
    return result;
  }

  for (const [name, [id, title, properties, required]] of Object.entries(definitions)) {
    if (name === 'matvenus_submit_esmfold') {
      if (!canSubmit) continue;
    } else if (name.startsWith('matvenus_') && !platform[name]) {
      continue;
    }
    if (name === 'read_file' && !file?.text) continue;
    if (name === 'open_structure' && !net && !file?.chains && !selected) continue;
    if (!net && !['read_file', 'open_structure'].includes(name)) continue;
    tools.push({
      name,
      title,
      description: skills[name].description,
      summarize: (_args, out) => summarizeResearchTool(name, out),
      oncePerTurn: ['web_search', 'search_papers', 'read_file', 'matvenus_tools'].includes(name),
      parameters: { type: 'object', properties, required, additionalProperties: false },
      async execute(args) {
        const start = performance.now();
        let value;
        try {
          value = await run(name, args);
        } catch (error) {
          value = {
            error:
              error instanceof ToolIssue
                ? error.message
                : '工具未能解析数据，请核对来源或文件格式。',
            ...(error?.uncertain ? { uncertain: true } : {}),
          };
        }
        const durationMs = Math.max(0, Math.round(performance.now() - start));
        const recorded =
          name === 'matvenus_submit_esmfold' && args.sequence
            ? { ...args, sequence: `[${args.sequence.length} aa]` }
            : platform[name] && value.error
            ? {}
            : args;
        trace.push({
          id: `${name}-${trace.length + 1}`,
          name,
          tool: name,
          skill: id,
          title,
          status: value?.error ? 'error' : 'ok',
          durationMs,
          summary: summarizeResearchTool(name, value),
          args: recorded,
          output: value,
        });
        return value;
      },
    });
  }

  function planReference() {
    if (net && wantsEsmfoldSubmit(text) && !canSubmit) {
      return {
        hint: submission
          ? '未提交。请检查 MatVenus CLI 安装与登录状态。'
          : '未提交。请明确指定一个 UniProt 主登录号或一条完整序列。',
      };
    }
    const wantsSeq = sequenceTerm.test(text) && !lengthOnly.test(text);
    if (!wantsSeq) return;
    if (wantsEsmfoldSubmit(text)) return;
    const follow = followUp.test(text.replace(/\s+/g, ''));
    if (/文献|论文|教程|原理|比对|搜索网页|https?:|如何|怎么用|设计|优化|突变/i.test(text)) return;
    if (mentionsMatvenus(text)) return;
    if (!ids.length && !ordinal && !follow && !/序列是什么/.test(text)) return;
    if (local || !net) return { hint: '当前为离线或本地附件模式，未联网查询 UniProt 序列。' };
    if (noLookup.test(text)) return { hint: '按要求未联网查库。' };
    if (ids.length > 1 || (!target && candidates.length > 1))
      return { hint: '有多个候选条目，请指定一个 UniProt 登录号或候选序号。' };
    if (/[a-z0-9]{6,10}-\d+\b/i.test(text))
      return { hint: '请提供 UniProt 主登录号。' };
    const id = target ?? (!ordinal && follow ? lastId : undefined);
    if (!isAccession(id)) return { hint: '请指定一个 UniProt 主登录号以查询参考序列。' };
    const q = id.toUpperCase();
    return { plan: [{ name: 'lookup_protein', args: { query: q } }], sequenceId: q };
  }

  const publicPlan = () => {
    if (!net || noLookup.test(text)) return null;
    if (canSubmit) return [{ name: 'matvenus_submit_esmfold', args: { ...submission } }];
    if (mentionsMatvenus(text)) return platformPlan;
    const searchMatch = text.match(
      /^(?:请|帮我|请帮我)?(?:联网搜索|搜索网页|查文献|检索文献|搜索文献|查论文|检索论文|搜索|搜一下|search)\s*[:：]?\s*(.{1,220})$/i,
    );
    if (allowed.size === 1 && /读取|打开|访问|总结|网页|^https:/i.test(text))
      return [{ name: 'fetch_url', args: { url: [...allowed][0] } }];
    if (searchMatch)
      return [
        {
          name: /文献|论文/.test(text) ? 'search_papers' : 'web_search',
          args: { query: searchMatch[1].trim() },
        },
      ];
    if (ids.length > 1) return null;
    const id = target;
    if (
      (id || lastId || selected || candidates.length) &&
      /下载|打开|高亮|标记|载入|显示|渲染|结构|可视化|位点|残基|[A-Za-z0-9]\s*链|alphafold|download|show|highlight/i.test(
        text,
      )
    ) {
      const source = /alphafold|预测模型/i.test(text)
        ? 'alphafold'
        : /实验结构|rcsb/i.test(text)
        ? 'rcsb'
        : 'auto';
      return [
        {
          name: 'open_structure',
          args: { ...(id ? { id } : {}), source, ...requestedView(text, sites) },
        },
      ];
    }
    if (id) return [{ name: 'lookup_protein', args: { query: id } }];
    const nameMatch = text.match(/^(?:查询蛋白质?|查蛋白质?|UniProt|lookup)\s*[:：]?\s*(.{1,160})$/i);
    return nameMatch ? [{ name: 'lookup_protein', args: { query: nameMatch[1].trim() } }] : null;
  };

  return {
    tools,
    context,
    output,
    publicPlan,
    reference,
    hasId: ids.length > 0,
    state: () =>
      lastId || file || selected || candidates.length
        ? { id: lastId, file: file?.key, selected: selected?.key, chain, sites, candidates }
        : undefined,
    offline: () => {
      if (file?.text) return [{ name: 'read_file', args: {} }];
      if (file?.chains || selected) {
        if (file && ids.length && !ids.some((id) => file.filename.toUpperCase().includes(id)))
          throw new ToolIssue('当前使用本地附件。请移除附件后查询另一个编号。');
        return [{ name: 'open_structure', args: requestedView(text, sites) }];
      }
      return null;
    },
  };
}

