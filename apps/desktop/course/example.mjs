import { loadData } from './stats.mjs';
import sample from './data/example.json' with { type: 'json' };
export { sample };

let data;
export function example() {
  if (data === undefined) {
    try {
      data = loadData();
    } catch {
      data = null;
    }
  }
  return data;
}
export const ALL = sample.counts.map((_, i) => i);
const SITES = sample.positions;
const VIEWS = ['histogram', 'comparison', 'table'];
export const initial = { groups: ALL, sites: SITES, view: 'histogram' };
export class InvalidRequest extends Error {}
export const fail = (reason) => {
  throw new InvalidRequest(reason);
};

function selection(ids, allowed, min = 0) {
  if (
    !Array.isArray(ids) ||
    ids.length < min ||
    ids.length > allowed.length ||
    ids.some((x) => !allowed.includes(x))
  ) {
    fail('选区无效，请检查分组或位点编号。');
  }
  return allowed.filter((x) => ids.includes(x));
}
export function checked(state) {
  if (!state || !VIEWS.includes(state.view)) fail('请选择分布图、分组对比或表格。');
  return {
    groups: selection(state.groups, ALL, 1),
    sites: selection(state.sites, SITES),
    view: state.view,
  };
}
const fixed = (n) => n.toFixed(3);
const groupLabel = (n) => (n === 0 ? '参考组' : `${n} 点组`);
export function reportFor(state, mode) {
  const s = example().summarize(state.groups);
  return [
    '# ' + sample.name + ' 课程数据摘要',
    '',
    `本次使用「${mode}」，统计范围为${s.groups.map((g) => groupLabel(g.n)).join('、')}。`,
    `共 ${s.count} 条已收录记录，fitness 均值 ${fixed(s.mean)}，中位数 ${fixed(s.median)}，其中 ${
      s.zeroCount
    } 条为零。`,
    '',
    '| 相对参考的差异数 | 记录数 | 均值 | 中位数 | 零值数 |',
    '|---:|---:|---:|---:|---:|',
    ...s.groups.map(
      (g) => `| ${g.n} | ${g.count} | ${fixed(g.mean)} | ${fixed(g.median)} | ${g.zeroCount} |`,
    ),
    '',
    'fitness 为无量纲的相对富集指标，参考值为 1。零值计入统计，未收录记录保持未知。各组样本量不同，组间差异不能证明因果关系。',
    '',
    `结构视图使用 [${sample.pdb}](https://www.rcsb.org/structure/${sample.pdb}) ${
      sample.chain
    } 链作者编号，标记位置为 ${state.sites.join('、') || '无'}。所有筛选共用同一份参考坐标。`,
    '数据来自 ' + sample.file + '，' + sample.source + '。本次仅汇总公开记录。',
    '',
  ].join('\n');
}

function revise(previous, values, text) {
  if (/去掉|去除|取消|移除|排除|隐藏|清除|不要|不看/.test(text))
    return previous.filter((n) => !values.includes(n));
  const keep = /再加|加上|加入|追加|同时|也标|也看|也显示|保留原|增加|补上/.test(text);
  return [...new Set(keep ? [...previous, ...values] : values)].sort((a, b) => a - b);
}

function normalizeCommand(text) {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\n/g, '。')
    .replace(/(?<=\d)\s+(?=\d)/g, '、')
    .replace(/\s+/g, '')
    .replace(/gb1/g, '')
    .replace(/1pga|3d|三维/g, '结构')
    .replace(/参考组|野生型(?:组)?|\bwt\b/g, '0组')
    .replace(/(?:全部|所有)?[四4]个(?:突变)?位点/g, '全部位点')
    .replace(/(?:全部|所有)[五5]个?(?:分)?组/g, '全部分组')
    .replace(/单双点/g, '单点和双点')
    .replace(/单(?=点|重|突变)/g, '1')
    .replace(/[两双](?=点|重|突变)/g, '2')
    .replace(
      /[零一二三四五六七八九十]+(?=个?[点重突处组号位、,和与及至到])|(?<=高亮|标记|位点|残基|突变数为|差异数为)[零一二三四五六七八九十]+/g,
      (token) => {
        const digits = '零一二三四五六七八九';
        const [tens, ones] = token.split('十');
        if (ones === undefined) return [...token].map((c) => digits.indexOf(c)).join('');
        return String((tens ? digits.indexOf(tens) : 1) * 10 + (ones ? digits.indexOf(ones) : 0));
      },
    )
    .replace(/第(?=\d)/g, '')
    .replace(/(?<=\d)(?:位点?|号|点组?|组)?[至到~—–-](?=\d)/g, '~');
}

function parseSelection(text, allowed) {
  const invalid = () =>
    fail(
      allowed === ALL
        ? `示例分组只覆盖 0 到 ${ALL.at(-1)}。当前选择已保留。`
        : `示例视图仅标记 ${sample.pdb} ${sample.chain} 链的 ${SITES.join('、')} 位，已保留原视图。`,
    );
  const values = [];
  for (const [token] of text.matchAll(/\d+(?:~\d+)?/g)) {
    const [from, to = from] = token.split('~').map(Number);
    if (!allowed.includes(from) || !allowed.includes(to) || to < from) invalid();
    const range = allowed.filter((n) => n >= from && n <= to);
    if (range.length !== to - from + 1) invalid();
    values.push(...range);
  }
  return values;
}

export function wantsReport(text) {
  const prompt = text.replace(/\s+/g, '');
  if (
    /(?:不要|不用|不需(?:要)?|无需|(?<![分类型性])别|不必|不)(?:再|另外|另行)?(?:生成|导出|写|撰写|下载|输出|出|整理|保存)?(?:任何|一个|一份)?(?:分析|统计|数据|本次)?(?:报告|摘要|小结|report)/i.test(
      prompt,
    )
  )
    return false;
  // “报告均值” asks for a number. “生成报告” asks for a document.
  return /(?:生成|导出|下载|撰写|写|保存|输出|整理).{0,12}(?:报告|摘要|小结|report)|分析报告|统计报告|报告(?:文件|文档|[，。？！,.?!]|$)|摘要|小结|\breport\b/i.test(prompt);
}

export function route(text, state) {
  const prompt = normalizeCommand(text);
  const audit = /质量|核[查对验]|缺失|重复|检查|来源|数据集|完整性|审计|多少行|audit/.test(prompt);
  const report = wantsReport(prompt) || /^导出$/.test(prompt);
  let { groups, view, sites } = state;
  let summary = false,
    structure = false,
    resetCamera = false;

  // Keep verbs local to their target. An audit of the full table must not
  // reset the active groups, and resetting groups must not move the camera.
  const clauses = prompt.split(
    /[。;!?]|[,、](?![vdg]?\d)|然后|接着|随后|并且|(?<!合)并|(?<!^|结构上)同时|[和与及后](?=高亮|标记|清除|恢复|重置|取消|去掉|只看|再加|显示|生成)/,
  );
  for (const part of clauses) {
    if (!part) continue;
    if (/\d+\.\d+|(?<!\d)[负-]\d+/.test(part)) fail('分组和位点编号必须是非负整数。已保留当前选择。');
    const ids = [];
    const collectGroup = (_, numbers) => {
      ids.push(...parseSelection(numbers, ALL));
      return '';
    };
    const rest = part
      .replace(
        /(\d+(?:[、,和与及或/~]\d+)*)个?(?:点(?:突变)?组?|重(?:突变)?|处(?:差异|突变)|分?组(?!分)|突变(?!位))/g,
        collectGroup,
      )
      .replace(
        /(?:突变数(?:量)?|差异数|分?组|n_mutations)(?:为|是|等于|=|:)?(\d+(?:[、,和与及或/~]\d+)*)/g,
        collectGroup,
      );
    const followUp =
      !ids.length &&
      /(?:再加上?|加上|加入|去掉|取消|移除|追加|换成|只看|只显示|也看|查看|比较|对比)\d/.test(rest);
    const hasSites =
      /结构|高亮|标[注记]|视角|镜头|残基|位点|位置|mol\*|[vdg]\d+|\d+[位号]|居中/.test(rest) ||
      (followUp && /\d{2,}/.test(rest));
    if (followUp && !hasSites) ids.push(...parseSelection(rest, ALL));
    const allGroups =
      /所有(?:分)?组|全部(?:分)?组|全部数据|所有数据|全部记录|(?:取消|清空|重置)筛选|恢复全部$/.test(
        part,
      ) ||
      (/全表/.test(part) && !/核[查对验]|检查|质量|缺失|重复|审计/.test(part));
    if (/(?:取消|去掉|移除|清空)(?:所有|全部)(?:分)?组/.test(part))
      fail('至少保留一个分组，请重新选择。');
    if (ids.length) groups = revise(groups, ids, part);
    else if (allGroups) groups = ALL;
    if (!groups.length) fail('至少保留一个分组，请重新选择。');
    const zeros = /零值|0值|有多少个?0/.test(part) && !/全表|核[查对验]|检查|质量|缺失/.test(part);
    if (
      ids.length ||
      allGroups ||
      zeros ||
      /分布|直方|表格|数据表|比较|对比|统计|均值|平均|中位|fitness|适应度|分组|图表|多少条|样本量/.test(
        part,
      )
    ) {
      summary = true;
      if (/表格|数据表/.test(part)) view = 'table';
      else if (/直方|分布/.test(part)) view = 'histogram';
      else if (/比较|对比|均值|中位|平均/.test(part)) view = 'comparison';
    }
    if (hasSites) {
      structure = true;
      resetCamera ||=
        /(?:重置|恢复|复位).{0,4}(?:视角|镜头)|(?:视角|镜头).{0,4}(?:重置|恢复|复位)|居中/.test(rest);
      const positions = parseSelection(rest, SITES);
      if (positions.length) sites = revise(sites, positions, rest);
      else if (/清除|清空|取消|隐藏|移除/.test(rest)) sites = [];
      else if (/所有|全部|恢复高亮|高亮|标[注记]/.test(rest)) sites = SITES;
    }
  }
  const plan = [];
  if (audit) plan.push({ name: 'audit_data', args: {} });
  if (summary) {
    const numbersOnly =
      /多少|几条|几个|样本量|均值|中位数|平均值/.test(prompt) &&
      !report && !/比较|对比|分布|画|图表|表格|显示|只看|再加|去掉|恢复|切换|换成|筛选/.test(prompt);
    plan.push({ name: 'summarize_data', args: { groups, view: numbersOnly ? 'text' : view } });
  }
  if (structure) plan.push({ name: 'show_reference', args: { sites, resetCamera } });
  if (report) plan.push({ name: 'make_report', args: {} });
  return plan;
}

const arrayOf = (values, minItems) => ({
  type: 'array',
  items: { type: 'integer', enum: values },
  minItems,
  maxItems: values.length,
  uniqueItems: true,
});
export const fields = {
  audit_data: {},
  make_report: {},
  summarize_data: { groups: arrayOf(ALL, 1), view: { type: 'string', enum: [...VIEWS, 'text'] } },
  show_reference: { sites: arrayOf(SITES, 0), resetCamera: { type: 'boolean' } },
};
