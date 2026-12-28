import { fileURLToPath } from 'node:url';
import manifest from './package.json' with { type: 'json' };
import { readSkill, runTurn, TurnIssue } from './dist/engine.mjs';
import { sample, ALL, initial, checked, fields, example, route, reportFor, fail } from './example.mjs';
export { initial, InvalidRequest, route, reportFor } from './example.mjs';
import { analyzeTable } from './analysis.mjs';
import {
  buildScope,
  exampleFile,
  makeTableTurn,
  needsTable,
  preserveScope,
  tableSkills,
  withVirtualSites,
} from './tables.mjs';
import {
  createFiles,
  matvenusReply,
  mentionsMatvenus,
  researchTurn,
  skillList,
  wantsEsmfoldSubmit,
} from './tools/index.mjs';

const localFiles = createFiles();
const description = {
  audit_data: ['gb1-audit', '核对全表'],
  summarize_data: ['gb1-summary', '统计分组'],
  show_reference: ['gb1-viewer', '标记参考结构'],
  make_report: ['gb1-report', '生成报告'],
  ...skillList,
  ...tableSkills,
};
const skills = Object.fromEntries(
  Object.entries(description).map(([name, [id, title]]) => {
    const skill = readSkill(fileURLToPath(new URL(`./skills/${id}/SKILL.md`, import.meta.url)));
    if (skill.name !== id) throw new Error('Skill 名称和目录不一致');
    return [name, { ...skill, title }];
  }),
);
export const catalog = Object.entries(skills).map(([tool, { name, description, title }]) => ({
  tool,
  name,
  description,
  title,
}));
export const overview = () => ({
  state: initial,
  example: example() ? sample : undefined,
  summary: example()?.summarize(),
  audit: example()?.audit,
  catalog: catalog.filter((entry) => example() || !entry.name.startsWith('gb1-')),
});
const fixed = (n) => n.toFixed(3);
const groupLabel = (n) => (n === 0 ? '参考组' : `${n} 点组`);

function partialReply(trace) {
  const usable = trace.filter((c) => c.output && !c.output.error);
  const last = (name) => usable.findLast((c) => c.tool === name)?.output;
  const notes = [];
  const protein = last('lookup_protein');
  if (protein?.accession) {
    notes.push(
      '已查到 ' +
        protein.accession +
        (Number.isInteger(protein.length) ? '，序列长度为 ' + protein.length + ' aa' : '') +
        '。',
    );
  }
  const structure = last('open_structure');
  if (structure?.id) notes.push('已读取已有结构 ' + structure.id + '。');
  const submitted = last('matvenus_submit_esmfold');
  if (submitted?.id) notes.push(`已提交 ESMFold2 任务 ${submitted.id}（${submitted.status}）。`);
  const catalogHit = last('matvenus_tools');
  if (catalogHit?.matched === 1 && typeof catalogHit.tools?.[0]?.name === 'string')
    notes.push('目录中查到“' + catalogHit.tools[0].name.slice(0, 80) + '”。');
  else if (catalogHit?.matched > 0)
    notes.push('目录查询匹配到 ' + catalogHit.matched + ' 项工具。');
  const entries = new Set();
  for (const { tool, output } of usable) {
    if (tool === 'fetch_url' && output.url) entries.add(output.url);
    if (['search_papers', 'web_search'].includes(tool) && Array.isArray(output.results)) {
      for (const item of output.results) if (item?.url) entries.add(item.url);
    }
  }
  if (entries.size) notes.push('检索到 ' + entries.size + ' 个来源，尚未完成核对。');
  if (notes.length) return notes.join('') + '详情见「处理过程」。';
  if (usable.some((c) => c.tool === 'matvenus_auth' || c.tool === 'matvenus_job_status'))
    return reply(
      usable.filter((c) => ['matvenus_auth', 'matvenus_job_status'].includes(c.tool)).slice(-1),
    );
  if (
    usable.length &&
    usable.every((c) =>
      ['audit_data', 'summarize_data', 'show_reference', 'make_report'].includes(c.tool),
    )
  )
    return reply(usable.slice(-1));
  return '本轮没有形成完整结论。可展开「处理过程」核对各项结果。';
}

export function displaySnapshot(snapshot) {
  for (const turn of snapshot.turns) {
    if (
      turn.trace?.length &&
      /以下是(?:本轮已返回|已获得)的工具结果/.test(turn.notice) &&
      turn.trace.some((c) => ['web_search', 'search_papers', 'fetch_url'].includes(c.tool))
    ) {
      turn.answer = partialReply(turn.trace);
      turn.notice = turn.notice.split('以下是')[0].replace(/，$/, '。');
      turn.partial = true;
    }
  }
  return snapshot;
}

function summarizeCaseTool(name, output) {
  if (output?.error) return output.error;
  if (name === 'audit_data')
    return `全表 ${output.rowCount?.toLocaleString('en-US')} 行 · 零值 ${output.zeroCount} · 重复 ${output.duplicateCount}`;
  if (name === 'summarize_data')
    return `${output.count} 条记录 · 均值 ${fixed(output.mean)} · 中位数 ${fixed(output.median)}`;
  if (name === 'show_reference')
    return `${output.source} ${output.chain} 链 · ${output.sites?.length ? '高亮 ' + output.sites.join(',') : '无高亮'}`;
  if (name === 'make_report') return '已生成 GB1 Markdown 报告';
  return '已完成';
}

function offlineKnowledgeReply(text, file) {
  const t = text.trim();
  // Greeting / capability guide
  if (
    /^(?:你好|您好|hi|hello|hey|哈喽|在吗|你能做什么|你可以做什么|有什么功能|帮助|help|怎么用|介绍一下你自己)[！!？?。.,\s]*$/i.test(
      t,
    ) ||
    /(?:你能|你可以|支持)(?:做什么|干什么|哪些功能)|有哪些内置数据/i.test(t)
  ) {
    return [
      `我是 **${manifest.productName}**，面向蛋白质突变分析与结构探索的本地工作台（当前为离线规则模式，所有统计均在本机精确复算）。`,
      '',
      '### 内置与本地能力',
      '- **内置 GB1 突变数据集**：共 **8,733 条**实测适应度记录（Wu et al. 2016 FLIP 子集），包含 `variant`、`fitness`、`n_mutations` 以及按位点拆分的 `site_39`、`site_40`、`site_41`、`site_54`，配套参考结构 **1PGA（A 链）**。',
      '- **自定义表格分析**：拖拽或点击回形针上传 CSV / TSV（自动识别 UTF-8 / UTF-16 / GB18030）、FASTA、PDB / mmCIF 或文本文件。',
      '- **排序与六种图表**：支持 Top-K 变体排名、缺失行检出、柱状图、箱线图、直方图、散点图、折线图、位点热图以及可核验 Markdown 报告导出。',
      '',
      '### 可以直接试试这些问题',
      '- `比较单点和双点突变的适应度分布`',
      '- `双点突变中适应度最高的 Top 10 变体是哪些？`',
      '- `画个散点图看看突变数和适应度关系`',
      '- `按第 39 位和第 40 位画热图`',
      '- `在参考结构上高亮 39、40、41、54 位`',
      '',
      '如需开放式科学问答、UniProt/AlphaFold 检索或文献查询，可点击左下角模型按钮配置 **在线大模型 API** 或切换到 **联网工具**。',
    ].join('\n');
  }
  // Epistasis explanation
  if (/epistasis|上位效应|上位性|非加性/i.test(t)) {
    return [
      '**上位效应（Epistasis）**指蛋白质（或基因）中多个位点同时发生突变时，组合突变体的实际适应度偏离各单点突变独立加性（或乘性）预期的现象：',
      '- **正上位效应（Positive epistasis）**：组合突变表现优于预期（例如单个突变各自破坏结构，但两者互补恢复稳定）。',
      '- **负上位效应 / 符号上位效应（Negative / Sign epistasis）**：组合突变表现劣于预期，甚至两个各自有利的突变叠加后反而有害。',
      '- 在本工作台内置的 **GB1 四位点（39、40、41、54）** 数据中，这四个残基在空间上彼此邻近（可在 `1PGA` 结构上高亮查看），存在显著的组合相互作用。',
      '',
      '你可以继续发：`按第 39 位和第 40 位画热图` 或 `双点突变中适应度最高的 Top 10 变体`，查看真实数据中的组合表现。如需更深入的生物学讨论，可切换到在线大模型模式。',
    ].join('\n');
  }
  // Fitness definition
  if (/(?:什么是|啥是|解释|含义).{0,8}(?:fitness|适应度)/i.test(t)) {
    return [
      '在内置的 **GB1** 课程表中，`fitness` 是来自 Wu 等人 (2016) IgG-Fc 结合筛选实验的**无量纲相对富集指标**：',
      '- 参考变体（野生型）`VDGV` 的 `fitness = 1.0`。',
      '- `fitness > 1` 表示在该结合筛选中的相对富集倍数高于野生型；`fitness = 0` 是有效实测记录（未在筛选后文库检出），统计时默认保留，不等同于缺失值。',
      '- 该指标综合反映结合能力与折叠稳定性，不直接等同于结合自由能（ΔΔG）或解离常数（Kd）。',
    ].join('\n');
  }
  // GB1 dataset info
  if (/(?:什么是|介绍|说明).{0,8}gb1/i.test(t) && !/画|图|统计|筛选|最高|最低|多少行|列/i.test(t)) {
    return [
      '**GB1** 是链球菌蛋白 G 的 B1 免疫球蛋白结合结构域（56 个氨基酸，参考晶体结构 **PDB 1PGA A 链**）。',
      '- 内置课程表 `gb1_course.csv` 收录了第 **39、40、41、54** 四个位点（参考残基 `VDGV`）共 **8,733 条**实测变体：参考组 1 条、单点 27 条、双点 396 条、三点 2,566 条、四点 5,743 条。',
      '- 发送 `GB1 数据集有多少行？有哪些列？` 可查看字段概览，发送 `在参考结构上高亮 39、40、41、54 位` 可查看 3D 结构。',
    ].join('\n');
  }
  if (file?.fasta) {
    const f = file.fasta;
    const lines = f.entries.map((e, idx) => `${idx + 1}. \`${e.id}\` · ${e.length} aa — ${e.header}`);
    return [
      `已载入 FASTA 文件 **${file.filename}**，共 **${f.count}** 条序列（总长 ${f.totalLength.toLocaleString('en-US')} 个残基）：`,
      '',
      ...lines,
      ...(f.truncated ? ['', `（仅列出前 ${f.entries.length} 条）`] : []),
    ].join('\n');
  }
  return null;
}

function reply(trace, web = false) {
  if (!trace.length)
    return web
      ? '请输入 UniProt 或 PDB 编号，也可以说“查询蛋白 human catalase”“搜索 过氧化氢酶”或“查文献 human catalase”。'
      : '离线模式支持分析内置 GB1 数据集（8,733 条变体）、上传 CSV/TSV/FASTA/PDB、排序 Top-K、绘制六种图表和查看 3D 参考结构。你可以发送“你好”查看示例指令，或在设置中配置自己的模型 API 进行开放式对话。';
  return trace
    .map(({ tool, output: o }) => {
      if (o.error) return o.error;
      if (tool.startsWith('matvenus_')) return matvenusReply(tool, o);
      if (tool === 'open_structure') {
        const label = o.url ? `[${o.id}](${o.url})` : o.filename;
        return [
          `已载入 ${label}（${o.source}），共 ${o.chainCount} 条链。可在下方旋转或保存结构文件。`,
          [
            o.title,
            o.method,
            o.resolution && o.resolution + ' Å',
            o.mapping && 'UniProt 覆盖 ' + o.mapping,
          ]
            .filter(Boolean)
            .join(' · '),
        ]
          .filter(Boolean)
          .join('\n\n');
      }
      if (tool === 'fetch_url') return '[查看原文](' + o.url + ')\n\n' + o.text.replaceAll('`', '\\`');
      if (o.results)
        return o.results.length
          ? o.results
              .map(
                (r) =>
                  `- [${r.accession ? r.accession + ' · ' : ''}${r.title ?? r.url}](${r.url}) ${[
                    r.organism,
                    r.year,
                    r.journal,
                    r.snippet,
                  ]
                    .filter(Boolean)
                    .join(' · ')}`,
              )
              .join('\n')
          : '未查到匹配结果，请更换关键词。';
      if (tool === 'lookup_protein' && o.hasSequence)
        return [
          '[UniProt ' + o.accession + '](' + o.url + ')',
          o.title,
          o.organism,
          '参考序列 ' + o.length + ' aa',
        ]
          .filter(Boolean)
          .join(' · ');
      if (tool === 'lookup_protein')
        return [
          `[${o.accession ?? o.id}](${o.url}) · ${o.title ?? o.source}`,
          [o.organism, o.length && o.length + ' aa', o.method, o.resolution && o.resolution + ' Å']
            .filter(Boolean)
            .join(' · '),
          o.function,
          o.entries &&
            `UniProt 关联了 ${o.pdbCount} 个 PDB 条目。` +
              o.entries
                .slice(0, 4)
                .map((e) => `[${e.id}](https://www.rcsb.org/structure/${e.id})`)
                .join('、'),
        ]
          .filter(Boolean)
          .join('\n\n');
      if (tool === 'read_file') return '```text\n' + o.text.replaceAll('```', '` ` `') + '\n```';
      if (tool === 'audit_data')
        return `全表共 ${o.rowCount.toLocaleString('en-US')} 行，${o.uniqueCount} 个不同标识，重复 ${
          o.duplicateCount
        } 行，字段缺失 ${o.missingCount} 行。${
          o.zeroCount
        } 条零值记录均为有效观测，统计时全部保留。课程表未覆盖的组合仍然未知。`;
      if (tool === 'show_reference')
        return `${o.source} · ${o.chain} 链，${
          o.sites.length ? '标记 ' + o.sites.join('、') + ' 位' : '已取消位置标记'
        }${o.resetCamera ? '，已请求重置视角' : ''}。所有分组共用同一份参考坐标。`;
      if (tool === 'make_report') return '已按当前选择生成 Markdown 报告，可在下方保存。';
      const detail =
        o.groups.length > 1
          ? '\n' +
            o.groups
              .map(
                (g) =>
                  `${groupLabel(g.n)}  ·  n = ${g.count}，均值 ${fixed(g.mean)}，中位数 ${fixed(
                    g.median,
                  )}`,
              )
              .join('\n')
          : '';
      return `${o.groups.length === 1 ? groupLabel(o.groups[0].n) : '所选范围'}共 ${
        o.count
      } 条记录，包含 ${o.zeroCount} 个零值。fitness 均值为 ${fixed(o.mean)}，中位数为 ${fixed(
        o.median,
      )}。${detail}`;
    })
    .join('\n\n');
}

function handleScopeAction({ scopeAction, state, file, startedAt }) {
  if (!scopeAction || typeof scopeAction !== 'object') return null;
  const { type } = scopeAction;
  if (!['reset', 'removeFilter'].includes(type)) fail('不支持的范围操作。');

  // Table analysis scope (uploaded CSV/TSV or GB1 in table mode)
  if (file?.table || state.analysis) {
    const isSample = !file;
    const source = file ?? exampleFile();
    const table = isSample ? withVirtualSites(source.table) : source.table;
    const current = state.analysis ?? (isSample ? { column: sample.value, groupBy: sample.group, view: 'bar', filters: [] } : { view: 'table', filters: [] });
    const oldFilters = Array.isArray(current.filters) ? current.filters : [];
    let nextFilters;
    if (type === 'reset') {
      nextFilters = [];
    } else {
      const idx = Number(scopeAction.index);
      if (!Number.isInteger(idx) || idx < 0 || idx >= oldFilters.length) fail('筛选条件索引无效。');
      nextFilters = oldFilters.filter((_, i) => i !== idx);
    }
    const nextArgs = { ...current, filters: nextFilters };
    const result = analyzeTable(table, nextArgs);
    const nextState = {
      ...state,
      analysis: nextArgs,
      ...(!file
        ? {
            groups: (() => {
              const f = nextFilters.find((item) => item.column === sample.group);
              return f?.op === 'in' ? ALL.filter((n) => f.value.includes(String(n))) : ALL;
            })(),
          }
        : {}),
    };
    const elapsedMs = Math.max(0, Math.round(performance.now() - startedAt));
    const trace = [
      {
        id: 'analyze_table-1',
        name: 'analyze_table',
        tool: 'analyze_table',
        skill: skills.analyze_table.name,
        title: skills.analyze_table.title,
        status: 'ok',
        durationMs: elapsedMs,
        summary: `命中 ${result.matched} / ${result.rowCount} 行`,
        args: nextArgs,
        output: result,
      },
    ];
    const actionLabel = type === 'reset' ? '已重置全部筛选条件' : '已移除该筛选条件';
    return {
      answer: `${actionLabel}，当前范围包含 **${result.matched.toLocaleString('en-US')}** / ${result.rowCount.toLocaleString('en-US')} 行。`,
      table: result,
      activeTable: result,
      preview: false,
      sourceName: source.filename,
      trace,
      mode: '本地规则',
      state: nextState,
      scope: buildScope({ table: result, activeTable: result, state: nextState, file, isSample, preview: false }),
      elapsedMs,
    };
  }

  // Legacy GB1 summary scope
  if (example()) {
    const nextState = { ...checked(state), groups: ALL };
    const summary = example().summarize(ALL);
    const elapsedMs = Math.max(0, Math.round(performance.now() - startedAt));
    const trace = [
      {
        id: 'summarize_data-1',
        name: 'summarize_data',
        tool: 'summarize_data',
        skill: skills.summarize_data.name,
        title: skills.summarize_data.title,
        status: 'ok',
        durationMs: elapsedMs,
        summary: summarizeCaseTool('summarize_data', summary),
        args: { groups: ALL, view: nextState.view },
        output: summary,
      },
    ];
    return {
      answer: `已重置范围至全部 5 组（共 ${summary.count.toLocaleString('en-US')} 条记录，均值 ${fixed(summary.mean)}，中位数 ${fixed(summary.median)}）。`,
      summary,
      displaySummary: true,
      preview: false,
      resetCamera: false,
      trace,
      mode: '本地规则',
      state: nextState,
      scope: buildScope({ summary, state: nextState, isSample: true, preview: false }),
      elapsedMs,
    };
  }
  return null;
}

export async function ask(
  {
    text,
    state = initial,
    useModel = false,
    history = [],
    attachment,
    choice,
    requestId,
    allowWebWithFile = false,
    scopeAction,
  },
  model,
  { files = localFiles, read, cli, stream = false, signal, retries, includeThinking = false, onEvent } = {},
) {
  const startedAt = performance.now();
  if (!scopeAction) {
    if (typeof text !== 'string' || !text.trim() || text.length > 8000)
      fail('请输入 1 至 8000 字的消息。');
    if (/(?:mvk_|sk-|Bearer\s+)[\w-]{8,}/i.test(text)) fail('请勿在对话中输入密钥。');
  } else {
    text = typeof text === 'string' && text.trim() ? text : scopeAction.type === 'reset' ? '重置筛选范围' : '移除筛选条件';
  }
  if (
    !Array.isArray(history) ||
    history.length > 24 ||
    history.some(
      (message) =>
        !message ||
        !['user', 'assistant'].includes(message.role) ||
        typeof message.text !== 'string' ||
        !message.text.trim() ||
        message.text.length > 8000 ||
        /(?:mvk_|sk-|Bearer\s+)[\w-]{8,}/i.test(message.text),
    )
  ) {
    fail('无法使用这段聊天历史，请检查内容。');
  }
  if (useModel && !model) fail('当前没有设置语言模型。');
  if (!state || typeof state !== 'object' || Array.isArray(state)) fail('工作区状态无效。');
  const activeFile = attachment ?? state.research?.file;
  const file = activeFile ? files.get(activeFile) : undefined;

  if (scopeAction) {
    const handled = handleScopeAction({ scopeAction, state, file, startedAt });
    if (handled) return handled;
  }

  const changedFile = attachment && attachment !== state.research?.file;
  const explicitCase =
    text.toLowerCase().includes(sample.name.toLowerCase()) ||
    /课程表|课程数据|课程参考|课程原表|课件/.test(text);
  const subject =
    /突变|单点|双点|三点|四点|适应度|fitness|n_mutations|野生型|位点|残基|参考结构|结构上|标记|高亮|课程|当前范围|点组|第.+组|筛选|组的|分组|零值|全部数据|核对全表|数据质量|查表|收录|报告|最高|最低|排名|top|缺失|有哪些列|表头|[0-9]组/i.test(
      text,
    );
  const conceptualPrompt =
    /(?:什么是|啥是|解释一下|原理|含义|定义|概念|你好|您好|你能做什么|你可以做什么|有什么功能|帮助|\b(?:hi|hello|help|what\s+is|epistasis)\b)/i.test(
      text,
    ) &&
    !/(?:画|图|统计|筛选|只看|排除|最高|最低|排名|top|有哪些列|多少行|表头|报告|核[查对验]|查表|高亮|标记|结构上|单点|双点|三点|四点)/i.test(
      text,
    );

  const trace = [];
  const web = choice === 'web' || useModel;
  const research = researchTurn({
    files,
    read,
    cli,
    state: state.research,
    attachment,
    text,
    online: web,
    allowWebWithFile: Boolean(allowWebWithFile && useModel),
    requestId,
    signal,
    skills,
    trace,
  });

  if (!file?.table && !web && wantsEsmfoldSubmit(text)) {
    return {
      mode: '本地规则',
      state,
      trace,
      answer: '当前为离线模式，无法提交 MatVenus ESMFold2 结构预测，请切换到「联网工具」或在线模型后重试。',
      elapsedMs: Math.max(0, Math.round(performance.now() - startedAt)),
    };
  }

  if (!file?.table) {
    const reference = research.reference;
    if (reference?.plan) {
      const { answer } = await runTurn({
        text,
        system: '',
        tools: research.tools.filter((tool) => tool.name === 'lookup_protein'),
        plan: reference.plan,
        respond: () => reply(trace, true),
        signal,
        onEvent,
      });
      const failed = trace.some((call) => call.output.error);
      return {
        answer,
        mode: '联网工具',
        trace,
        partial: failed,
        state: failed ? state : { ...state, research: research.state() },
        ...research.output,
        elapsedMs: Math.max(0, Math.round(performance.now() - startedAt)),
      };
    }
    if (reference?.hint) {
      return {
        mode: '本地规则',
        state,
        trace,
        answer: reference.hint,
        elapsedMs: Math.max(0, Math.round(performance.now() - startedAt)),
      };
    }
  }

  const direct = research.publicPlan();
  const other =
    mentionsMatvenus(text) ||
    wantsEsmfoldSubmit(text) ||
    research.hasId ||
    direct ||
    /uniprot|alphafold|esmfold|联网|搜[索寻]|文献|https?:/i.test(text);
  const prior =
    !!state.analysis ||
    (Array.isArray(state.groups) && state.groups.join() !== ALL.join()) ||
    (Array.isArray(state.sites) && state.sites.join() !== initial.sites.join());

  if (!useModel && !direct && (!file?.table || conceptualPrompt)) {
    const known = offlineKnowledgeReply(text, file);
    if (known && (!file?.table || conceptualPrompt) && !other) {
      return {
        answer: known,
        mode: '本地规则',
        state,
        trace: [],
        elapsedMs: Math.max(0, Math.round(performance.now() - startedAt)),
      };
    }
  }

  const relevant =
    !research.context.attachment &&
    (explicitCase ||
      (!other &&
        !conceptualPrompt &&
        !research.context.lastId &&
        !research.context.structure &&
        !research.context.candidates.length &&
        (subject || prior)));
  const tabular = !!file?.table || (relevant && needsTable(text, state) && example());
  const mode = useModel ? model.label || model.name : direct && !tabular ? '联网工具' : '本地规则';
  let next = relevant && !tabular ? checked(state) : { ...initial };
  const scope = file?.table ? (changedFile ? { ...initial } : state) : state;
  const table = tabular
    ? makeTableTurn({ file, text, state: scope, skills, trace, mode, useModel })
    : undefined;
  let resetCamera = false;
  let displaySummary = false;
  const plan = useModel
    ? []
    : table?.plan ??
      (explicitCase && !file ? null : direct) ??
      (research.context.attachment || (!other && !explicitCase) ? research.offline() : null) ??
      (relevant ? route(text, next) : []);
  if (!table && relevant && state.analysis && plan.some((c) => c.name !== 'show_reference')) {
    fail('请将表格分析和三维标记分两次发送。原范围不变。');
  }
  if (plan.some((item) => fields[item.name]) && !example()) fail('示例数据缺失或格式不正确。');

  const allowShowRefWithTable = useModel && table && !file && example() && !other;
  const gb1Tools = Object.keys(fields)
    .filter((name) => {
      if (allowShowRefWithTable) return name === 'show_reference';
      return !table && relevant && example() && (!state.analysis || name === 'show_reference');
    })
    .map((name) => ({
      name,
      title: skills[name].title,
      description: '仅适用于 ' + sample.name + ' 示例。' + skills[name].description,
      summarize: (_args, out) => summarizeCaseTool(name, out),
      parameters: {
        type: 'object',
        properties: fields[name],
        required: Object.keys(fields[name]),
        additionalProperties: false,
      },
      async execute(args) {
        const t0 = performance.now();
        let output;
        if (name === 'audit_data') output = example().audit;
        if (name === 'summarize_data') {
          const { groups, view } = args;
          const requested = checked({ ...next, groups, view: view === 'text' ? next.view : view });
          if (view !== 'text' && !preserveScope(text)) next = requested;
          displaySummary = useModel
            ? view !== 'text'
            : /画|图|分布|对比|比较|表格|可视化|展示|查看|表中|只看|再加|换成|改成|chart|plot/i.test(
                text,
              );
          output = example().summarize(requested.groups);
        }
        if (name === 'show_reference') {
          next = checked({ ...next, sites: args.sites });
          resetCamera ||= args.resetCamera;
          output = { source: sample.pdb, chain: sample.chain, sites: next.sites, resetCamera };
        }
        if (name === 'make_report') output = { markdown: reportFor(next, mode) };
        const durationMs = Math.max(0, Math.round(performance.now() - t0));
        trace.push({
          id: `${name}-${trace.length + 1}`,
          name,
          tool: name,
          skill: skills[name].name,
          title: skills[name].title,
          status: output?.error ? 'error' : 'ok',
          durationMs,
          summary: summarizeCaseTool(name, output),
          args,
          output,
        });
        return output;
      },
    }));

  const tools = [...gb1Tools];
  if (table) {
    tools.push(...table.tools);
    if (useModel && allowWebWithFile && file) {
      tools.push(...research.tools);
    }
  } else {
    tools.push(...research.tools);
    // In online mode on general/GB1 prompts with no attached file and not a pure external DB lookup,
    // also expose table analysis + ranking tools for the built-in GB1 dataset if not already added!
    if (useModel && !file && example() && !other && !tools.some((t) => t.name === 'query_rows')) {
      const gb1TableHelper = makeTableTurn({ file: undefined, text, state: scope, skills, trace, mode, useModel: true });
      const existingNames = new Set(tools.map((t) => t.name));
      for (const tool of gb1TableHelper.tools) {
        if (!existingNames.has(tool.name)) tools.push(tool);
      }
      var implicitTableHelper = gb1TableHelper;
    }
  }

  const instructions =
    tools.map(({ name }) => '【' + name + '】' + skills[name].content).join('\n\n') +
    (table || implicitTableHelper ? '\n' + skills.chart_table.content : '');

  const gb1SummaryPrompt = example()
    ? `工作台内置 **${sample.name} 蛋白质突变课程数据集**（\`${sample.file}\`，共 8,733 条实测记录，四位点 39/40/41/54，参考变体 \`${sample.reference}\` fitness=1.0，突变数 0–4，派生位点列 \`site_39\`/\`site_40\`/\`site_41\`/\`site_54\`，对应参考结构 PDB \`${sample.pdb}\` A 链）。同时支持用户上传本地 CSV/TSV/FASTA/PDB/mmCIF/文本文件进行统计、排序、六种图表绘制、3D 结构查看与报告生成，以及公开蛋白质数据库（UniProt/RCSB/AlphaFold DB）、文献检索与 MatVenus ESMFold2 预测任务提交。`
    : '';

  const system = `你是 ${manifest.productName}，一个面向蛋白质突变数据分析、结构探索与计算任务提交的科学智能助手。自然、专业、清晰地交流，直接给出有洞察的生物学和统计学解释，不输出内部思维标签。
${gb1SummaryPrompt}
当前上下文 ${JSON.stringify(table?.context ?? research.context)}。${
    table
      ? '请根据用户真实意图自由组合调用本轮已注册的表格工具（analyze_table 统计与绘图、query_rows Top-K 排名与缺失行明细、audit_table 核验质量、lookup_rows 精确编号查询、table_report 生成报告）。suggested 仅作参考，请结合列名、数据类型和上下文补全合理参数。绘制散点图/折线图比较某变量时，不要被无关的旧单值筛选困住。回答要结合真实数值给出清晰解释；工具未返回数据时不得编造。'
      : '询问蛋白质编号或名称时使用 lookup_protein；查看/下载/高亮三维结构时使用 open_structure；用户要求用 MatVenus / ESMFold2 预测蛋白质结构时直接调用 matvenus_submit_esmfold（支持 UniProt 登录号或直接传氨基酸序列），需要查询任务进度时调用 matvenus_job_status；询问内置 GB1 数据集的 Top-K 高适应度变体、位点热图或明细时可直接调用 query_rows / analyze_table。'
  }${
    !table && relevant && example()
      ? '当前教学案例为 ' +
        sample.name +
        '，本次选区为 ' +
        JSON.stringify(next) +
        '。只问数字时用 text，不能改变原来的筛选。'
      : ''
  }
文献与网络结论附来源链接。根据实际工具结果回答，遇到错误说明具体原因，不得虚构测量值、下载结果或任务编号。已有结果足够时立即作答，不要重复相同查询。
${instructions}`;

  let result;
  try {
    result = await runTurn({
      text,
      system,
      history: useModel ? history : [],
      tools,
      plan,
      respond: () => (table ? table.response() : reply(trace, web)),
      model: useModel ? model : undefined,
      stream: Boolean(useModel && stream),
      signal,
      retries,
      includeThinking,
      onEvent,
    });
  } catch (error) {
    const issue = error instanceof TurnIssue;
    if (issue && error.reason === 'aborted') throw error;
    const upstream = error.message?.startsWith('模型 API 请求失败');
    if (!useModel || (!issue && !upstream)) throw error;
    if (!trace.length) {
      if (issue && !['timeout', 'empty'].includes(error.reason)) throw error;
      const local = await ask({ text, state, attachment, choice: 'web', requestId }, undefined, { files, read, cli, signal });
      if (!local.trace.length) throw error;
      return {
        ...local,
        ...(!local.table &&
        local.trace.some((c) => ['web_search', 'fetch_url', 'search_papers'].includes(c.tool))
          ? { answer: partialReply(local.trace), partial: true }
          : {}),
        notice: (issue ? error.message : '在线模型暂不可用。') + '本轮由本地规则调用工具。',
        usage: error.usage,
        modelError: error.message,
        elapsedMs: Math.max(0, Math.round(performance.now() - startedAt)),
      };
    }
    result = {
      partial: true,
      answer: table ? table.response() : partialReply(trace),
      notice: issue ? error.message : '在线模型服务暂不可用，未完成回复。',
      usage: error.usage,
    };
  }

  // Only invoke no-tool fallback when user explicitly requested a direct DB/structure action
  // (NEVER overwrite valid tool-free conceptual or greeting replies!).
  const explicitTableCommand =
    table &&
    !conceptualPrompt &&
    /(?:画|图|统计|筛选|只看|排除|恢复|取消|核[查对验]|查询|查表|报告|最高|最低|排名|top|哪些行|表头|有哪些列)/i.test(
      text,
    );
  if (
    useModel &&
    (direct || explicitTableCommand) &&
    trace.length === 0 &&
    (!explicitCase || explicitTableCommand) &&
    !/不要|禁止|不允许/.test(text)
  ) {
    const fallback = await ask({ text, state, attachment, choice: 'web', requestId }, undefined, { files, read, cli, signal });
    return {
      ...fallback,
      usage: result.usage,
      hasThinking: result.hasThinking,
      ...(includeThinking && result.thinking ? { thinking: result.thinking } : {}),
      notice: '本轮模型没有调用工具，已按请求直接查询。',
      elapsedMs: Math.max(0, Math.round(performance.now() - startedAt)),
    };
  }

  const effectiveTable =
    table ?? (implicitTableHelper && trace.some((c) => tableSkills[c.tool]) ? implicitTableHelper : undefined);

  if (effectiveTable) {
    const { notice, error, ...payload } = effectiveTable.finish();
    const saved = effectiveTable.stateAfter();
    const hasShowRef = trace.some((c) => c.tool === 'show_reference');
    const mergedState = hasShowRef ? { ...saved, sites: next.sites } : saved;
    const snapshot = file ? { ...mergedState, research: research.state() } : mergedState;
    const answer = error ? error : effectiveTable.finalizeAnswer(result.answer);
    const computedScope = buildScope({
      table: payload.table,
      activeTable: payload.activeTable,
      summary: hasShowRef ? example()?.summarize(snapshot.groups ?? ALL) : undefined,
      rowsResult: payload.rowsResult,
      state: snapshot,
      file,
      isSample: effectiveTable.isSample,
      preview: payload.preview,
    });
    return {
      ...payload,
      answer,
      trace,
      mode,
      state: snapshot,
      ...(computedScope ? { scope: computedScope } : {}),
      ...(hasShowRef ? { summary: example()?.summarize(snapshot.groups ?? ALL), resetCamera } : {}),
      notice: [result.notice, notice].filter(Boolean).join(' ') || undefined,
      partial: result.partial,
      hasThinking: result.hasThinking,
      ...(includeThinking && result.thinking ? { thinking: result.thinking } : {}),
      usage: result.usage,
      elapsedMs: Math.max(0, Math.round(performance.now() - startedAt)),
    };
  }

  const platformCall = trace.find((c) => c.tool.startsWith('matvenus_'));
  if (
    !result.notice &&
    platformCall &&
    platformCall.tool !== 'matvenus_submit_esmfold' &&
    ((!useModel && platformCall.output.via === 'cli') ||
      platformCall.output.fallback ||
      (platformCall.output.error && mentionsMatvenus(text)))
  ) {
    result.answer = platformCall.output.error || matvenusReply(platformCall.tool, platformCall.output);
  }
  const submitCall = trace.findLast((c) => c.tool === 'matvenus_submit_esmfold');
  const submitUncertain = Boolean(submitCall?.output?.uncertain);
  const submitNotice = submitCall?.output?.error ? submitCall.output.error : undefined;
  const stats = trace.findLast((c) => c.tool === 'summarize_data');
  const preview = !!stats && (stats.args.view === 'text' || preserveScope(text));
  const caseTurn = trace.some((call) => fields[call.tool]);
  if (!stats && state.analysis && caseTurn) next.analysis = state.analysis;
  const finalState = caseTurn ? next : research.state() ? { ...next, research: research.state() } : state;
  const finalSummary = stats?.output ?? (caseTurn ? example().summarize(next.groups) : undefined);
  const computedScope = caseTurn
    ? buildScope({ summary: finalSummary, state: finalState, isSample: true, preview })
    : undefined;
  return {
    answer: result.answer,
    preview,
    notice: [result.notice, submitNotice].filter(Boolean).join(' ') || undefined,
    partial: Boolean(result.partial || submitUncertain),
    hasThinking: result.hasThinking,
    ...(includeThinking && result.thinking ? { thinking: result.thinking } : {}),
    usage: result.usage,
    state: finalState,
    ...research.output,
    trace,
    mode,
    displaySummary,
    resetCamera,
    summary: finalSummary,
    ...(computedScope ? { scope: computedScope } : {}),
    elapsedMs: Math.max(0, Math.round(performance.now() - startedAt)),
  };
}
