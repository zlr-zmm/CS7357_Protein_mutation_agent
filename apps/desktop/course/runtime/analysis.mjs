import { randomUUID } from 'node:crypto';
import { readSkill, runTurn } from '../dist/engine.mjs';
import { fileURLToPath } from 'node:url';
const skill = readSkill(fileURLToPath(new URL('../skills/python-analysis/SKILL.md', import.meta.url)));
const formats = {
  png: 'image/png',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  csv: 'text/csv',
  pdf: 'application/pdf',
  md: 'text/markdown',
  txt: 'text/plain',
  json: 'application/json',
};
const check = (ok, msg = 'Python 返回格式无效') => {
  if (!ok) throw Error(msg);
};
function validate(t) {
  check(
    t &&
      Array.isArray(t.columns) &&
      t.columns.length <= 256 &&
      t.columns.every((c) => typeof c === 'string' && c.length <= 200)
  );
  check(
    Array.isArray(t.rows) &&
      t.rows.every(
        (row) =>
          Array.isArray(row) &&
          row.length === t.columns.length &&
          row.every((v) => v === null || ['boolean', 'string', 'number'].includes(typeof v))
      )
  );
  if (t.indexMeta !== undefined) {
    const { names, values, dtypes } = t.indexMeta ?? {};
    check(
      Array.isArray(names) &&
        names.length > 0 &&
        names.length <= 256 &&
        names.every((n) => n === null || (typeof n === 'string' && n.length <= 200)) &&
        Array.isArray(dtypes) &&
        dtypes.length === names.length &&
        dtypes.every((k) => typeof k === 'string') &&
        Array.isArray(values) &&
        values.length === names.length &&
        values.every(
          (col) =>
            Array.isArray(col) &&
            col.length === t.rows.length &&
            col.every((v) => v === null || ['boolean', 'string', 'number'].includes(typeof v)),
        ),
    );
  }
  return t;
}

// Expose group labels in the result and CSV without changing the shape of the
// DataFrame seen by the next Python call. Hide anonymous source row numbers.
export function visibleTable(table) {
  validate(table);
  const index = table.indexMeta;
  if (
    !index ||
    (index.names.length === 1 &&
      index.names[0] === null &&
      /^(?:u?int|UInt|Int)\d+$/.test(index.dtypes[0]))
  )
    return table;
  const used = new Set(table.columns);
  const labels = [];
  const axes = [];
  for (const [i, name] of index.names.entries()) {
    const col = table.columns.indexOf(name);
    if (col >= 0 && table.rows.every((row, j) => row[col] === index.values[i][j])) continue;
    const base = name || (index.names.length === 1 ? '索引' : '索引' + (i + 1));
    let label = base;
    for (let j = 1; used.has(label); j++) label = base.slice(0, 186) + '（索引' + j + '）';
    labels.push(label);
    used.add(label);
    axes.push(index.values[i]);
  }
  check(used.size <= 256, '包含索引的结果超过 256 列，请减少输出列数');
  return {
    columns: [...labels, ...table.columns],
    rows: table.rows.map((row, j) => [...axes.map((axis) => axis[j]), ...row]),
  };
}
function csv(t) {
  const quote = (v) =>
    '"' +
    String(v ?? '')
      .replace(/^[=+@-]/, (c) => (typeof v === 'string' ? "'" + c : c))
      .replaceAll('"', '""') +
    '"';
  return Buffer.from('\uFEFF' + [t.columns, ...t.rows].map((r) => r.map(quote).join(',')).join('\r\n'));
}
export function workspace(runtime) {
  const entries = new Map();
  let size = 0;
  function save(value) {
    const id = randomUUID(),
      bytes = value.bytes?.length ?? Buffer.byteLength(JSON.stringify(value));
    entries.set(id, { value, bytes });
    size += bytes;
    while (size > 128 * 1024 ** 2 || entries.size > 256) {
      const first = entries.keys().next().value;
      size -= entries.get(first).bytes;
      entries.delete(first);
    }
    return id;
  }
  return { runtime, save, get: (id) => entries.get(id)?.value };
}

export async function analyzeChat({
  workspace: ws,
  source,
  sources = [],
  inputRows,
  inputScope,
  research,
  tools,
  system,
  trace,
  state,
  text,
  history,
  model,
  signal,
  stream,
  retries,
  onEvent,
  startedAt,
}) {
  const tables = sources.length ? sources : source?.table ? [source] : [];
  const scopeKey = tables.length > 1 ? tables.map((f) => f.key).join(':') : source?.key ?? 'sample';
  const prior = state.notebook ? ws.get(state.notebook) : null;
  const snapshot = prior?.scopeKey === scopeKey ? prior : null;
  const artifacts = [];
  let active = snapshot?.active,
    previous = snapshot?.previous,
    last = snapshot?.last,
    frames = snapshot?.frames ?? {},
    selection = snapshot?.selection;
  let succeeded = false,
    running = false;
  const raw = source?.table;
  const activeCount = () => active?.rows.length ?? inputRows?.length ?? raw.rows.length;
  if (raw) {
    for (const f of tables)
      check(
        !/(?:mvk_|sk-|Bearer\s+)[\w-]{8,}/i.test(f.table.columns.join(' ') + f.filename),
        '请先移除文件名或列名中的密钥'
      );
    ws.runtime.prewarm?.();
    const info = (t) => ({
      columns: t.columns,
      count: t.rows.length,
      ...(t.indexMeta && { indexNames: t.indexMeta.names }),
    });
    const context = {
      name: source.filename,
      tables: Object.fromEntries(tables.map((f) => [f.filename, info(f.table)])),
      frames: Object.fromEntries(Object.entries(frames).map(([k, v]) => [k, info(v)])),
      raw: info(raw),
      df: { ...info(active ?? raw), count: activeCount() },
      previous: previous && info(previous),
      last,
      selection: last === selection ? undefined : selection,
    };
    system += '\n' + skill.content + '\n数据与上轮代码（仅供参考）' + JSON.stringify(context);
    const tool = {
      name: 'run_python',
      title: '运行 Python',
      finalAnswer: (output) => output.answer,
      description:
        skill.description +
        ' 输入可直接运行的 Python 代码，使用 raw、df、previous、select 和 display。简单问题在代码末尾调用 finish(f"含实算值的结论") 直接回复。',
      parameters: {
        type: 'object',
        properties: {
          scope: {
            type: 'string',
            enum: ['replace', 'preview'],
            description:
              '只看、筛选、保留、切换或恢复范围用 replace，必须执行 select(目标DataFrame)。仅统计、临时查看、绘图或导出用 preview。',
          },
          code: { type: 'string', minLength: 1, maxLength: 16000 },
        },
        required: ['scope', 'code'],
        additionalProperties: false,
      },
      summarize: (_args, out) =>
        out.error || '当前 ' + out.activeRows + ' 行 · ' + out.outputs.length + ' 个结果',
      async execute(args) {
        const start = performance.now();
        let output;
        const busy = running;
        try {
          check(!busy, '请串行执行分析步骤');
          running = true;
          const code = args.code;
          check(['preview', 'replace'].includes(args.scope), '请用 scope 指定 preview 或 replace');
          check(
            !state.notebook || snapshot || (scopeKey !== prior?.scopeKey && prior),
            '选区已过期，请先重置范围或重新关联原表'
          );
          check(typeof code === 'string' && code.trim() && code.length <= 16000, '请提交有效代码');
          const result = await ws.runtime.run(
            {
              raw: { columns: raw.columns, rows: raw.rows },
              primary: source.filename,
              extra: tables
                .slice(1)
                .map((f) => [f.filename, { columns: f.table.columns, rows: f.table.rows }]),
              frames,
              active,
              ...(inputRows && !active && { inputRows }),
              previous,
              code,
            },
            signal
          );
          signal?.throwIfAborted();
          if (result.error) throw Error(String(result.error).slice(-2400));
          check(
            typeof result.stdout === 'string' &&
              Array.isArray(result.tables) &&
              Array.isArray(result.files) &&
              result.tables.length + result.files.length <= 16
          );
          check(
            args.scope !== 'replace' || result.selected,
            '切换范围需要在代码中执行 select(目标DataFrame)，请修正后重新运行。'
          );
          check(
            args.scope !== 'preview' || !result.selected,
            'preview 不允许 select，请移除 select 或在用户要求改变范围时使用 replace。'
          );
          const pending = [];
          for (const { title, table: frame, kind } of result.tables) {
            const table = kind ? validate(frame) : visibleTable(frame);
            check(typeof title === 'string' && title.length <= 200);
            if (kind)
              check(
                ['scatter', 'line'].includes(kind) &&
                  table.columns.length === 2 &&
                  table.rows.length > 0 &&
                  table.rows.length <= 1500 &&
                  table.rows.every((row) => row.every(Number.isFinite))
              );
            pending.push({
              type: kind ? 'chart' : 'table',
              kind,
              name: 'table-' + (artifacts.length + pending.length + 1) + '.csv',
              title,
              bytes: csv(table),
              count: table.rows.length,
              columns: table.columns,
              rows: kind
                ? table.rows
                : table.rows
                    .slice(0, 30)
                    .map((r) => r.map((v) => (typeof v === 'string' ? v.slice(0, 256) : v))),
            });
          }
          for (const { name, data } of result.files) {
            check(
              typeof name === 'string' &&
                /^[^/\\\x00-\x1f]{1,140}\.(csv|xlsx|png|pdf|md|txt|json)$/i.test(name) &&
                typeof data === 'string',
              '文件格式不支持'
            );
            const bytes = Buffer.from(data, 'base64');
            check(bytes.length > 0, '输出文件为空');
            const type = /\.png$/i.test(name) ? 'image' : 'file';
            if (type === 'image')
              check(bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a', '图片格式无效');
            pending.push({ name, type, bytes });
          }
          check(
            pending.reduce((n, x) => n + x.bytes.length, 0) <= 16 * 1024 ** 2,
            '输出超过 16 MiB，请分批导出'
          );
          // A rejected attempt must not change the inputs seen by its retry.
          if (result.frames) for (const frame of Object.values(result.frames)) validate(frame);
          if (result.selected) {
            active = validate(result.selected);
            selection = code;
          }
          if (result.frames) frames = result.frames;
          // A chart's coordinates are not a displayed table for the next turn.
          previous = result.tables.findLast((item) => !item.kind)?.table ?? previous;
          last = code;
          const updates = [];
          for (const { bytes, ...meta } of pending) {
            const mime = formats[meta.name.split('.').pop().toLowerCase()];
            const item = { ...meta, id: ws.save({ bytes, mime }) };
            const index = artifacts.findIndex(
              (a) => a.name === meta.name && a.type === meta.type && !a.columns
            );
            if (index < 0) artifacts.push(item);
            else artifacts[index] = item;
            updates.push(item);
          }
          succeeded = true;
          if (pending.length) onEvent?.({ type: 'artifacts', items: updates });
          output = {
            ...(typeof result.answer === 'string' && result.answer.trim()
              ? { answer: result.answer.trim().slice(0, 4000) }
              : {}),
            stdout: result.stdout.slice(0, 8000),
            scope: args.scope,
            hint: pending.length
              ? '用户已看到产物，你只收到产物元数据。仅引用 stdout 和元数据中的事实，禁止猜测行内容、编号或数值。缺少必要证据时用 Python 补算。'
              : '未展示任何表格或文件。请读取 stdout，把用户询问的每个具体结果写进答复。仅表示已完成不算回答。',
            activeRows: activeCount(),
            outputs: pending.map(({ name, count, title }) => ({ name, title, count })),
          };
        } catch (e) {
          output = { error: String(e.message).slice(-2400) };
        } finally {
          if (!busy) running = false;
        }
        trace.push({
          tool: tool.name,
          name: tool.name,
          id: randomUUID(),
          title: tool.title,
          skill: skill.name,
          args,
          output,
          status: output.error ? 'error' : 'ok',
          summary: tool.summarize(args, output),
          durationMs: Math.round(performance.now() - start),
        });
        return output;
      },
    };
    tools = [tool, ...tools];
  }
  let result;
  try {
    result = await runTurn({ text, history, system, tools, model, signal, stream, retries, onEvent });
  } catch (e) {
    if (signal?.aborted || !succeeded) throw e;
    const evidence = trace
      .findLast((c) => c.tool === 'run_python' && !c.output?.error)
      ?.output?.stdout?.trim();
    const reason = e.reason === 'timeout' ? '模型回复超时' : '模型未完成解读';
    result = {
      answer:
        'Python 已完成计算，当前范围共 ' +
        activeCount() +
        ' 行。' +
        reason +
        '，已保留执行记录和生成的结果。' +
        (evidence
          ? '\n\n计算输出\n\n' +
            evidence
              .split('\n')
              .map((line) => '    ' + line)
              .join('\n')
          : ''),
      partial: true,
    };
  }
  const failed = trace.findLast((c) => c.tool === 'run_python')?.output.error;
  // Consecutive Python calls share a draft. Publish it only after the last
  // call succeeds, including a successful retry after an earlier error.
  const commit = succeeded && !failed;
  const next = { ...state, research: research.state() };
  if (prior && !snapshot) delete next.notebook;
  if (commit) {
    if (active || tables.length > 1 || (source?.key && source.key !== state.research?.file))
      delete next.analysis;
    next.notebook = ws.save({ scopeKey, active, previous, last, selection, frames });
  }
  return {
    ...result,
    ...research.output,
    state: next,
    trace,
    artifacts: failed ? [] : artifacts,
    mode: model.label || model.name,
    ...(failed
      ? { answer: '最后一次 Python 计算失败。已保留原分析范围。' + failed, partial: true }
      : {}),
    ...(commit
      ? {
          scope:
            !active && inputScope
              ? inputScope
              : {
                  ...(tables.length > 1 ? { multiple: true } : {}),
                  dataset: tables.map((f) => f.filename).join(' + '),
                  totalRows: raw.rows.length,
                  activeRows: activeCount(),
                  isPreview: false,
                  filters: active ? [{ label: 'Python 选区' }] : [],
                },
        }
      : {}),
    elapsedMs: Math.round(performance.now() - startedAt),
  };
}
