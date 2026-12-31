import { readFileSync } from 'node:fs';
import { basename, dirname } from 'node:path';
import { parseSkillText } from '../../../packages/agent-core-v2/src/features/skill/catalog/parser';
import { createLoop } from '../../../packages/core/src/index';
import { anthropicProtocol } from '../../../packages/core/src/llm/builtin/protocol/anthropic/index';
import { openAIProtocol } from '../../../packages/core/src/llm/builtin/protocol/openai/index';
import {
  createAssistantMessage,
  createUserMessage,
  extractText,
  type ToolCall,
  type ToolDescription,
} from '../../../packages/core/src/llm/message';
import type { Protocol } from '../../../packages/core/src/llm/protocol/protocol';
import { createRequester } from '../../../packages/core/src/llm/requester';
import {
  addUsage,
  inputTotal,
  usageSourceOf,
  type TokenUsage,
} from '../../../packages/core/src/llm/usage';
import { ToolExecutor } from '../../../packages/core/src/tool/tool-executor';
import { apiErrorHint, isProviderModel, normalizeBaseUrl } from './provider.mjs';

const TURN_TIMEOUT_MS = 90_000;

type Data = Record<string, unknown>;
type CourseTool = ToolDescription & {
  title?: string;
  oncePerTurn?: boolean;
  finalAnswer?: (output: Data) => string | undefined;
  summarize?: (args: Data, output: Data) => string;
  execute: (args: Data) => Promise<Data>;
};
type Action = { name: string; args: Data };
type ProviderModel = {
  protocol: 'openai' | 'anthropic';
  baseUrl: string;
  name: string;
  apiKey: string;
  label?: string;
  custom?: boolean;
};

export type EngineEvent =
  | { type: 'status'; stage: 'thinking' | 'tool' | 'writing'; label: string }
  | { type: 'tool_start'; id: string; name: string; title: string; args: Data }
  | {
      type: 'tool_end';
      id: string;
      name: string;
      title: string;
      ok: boolean;
      summary: string;
      durationMs: number;
    }
  | { type: 'thinking_delta'; delta: string }
  | { type: 'text_delta'; delta: string };

type Turn = {
  text: string;
  system: string;
  history?: { role: 'user' | 'assistant'; text: string }[];
  tools: CourseTool[];
  plan?: Action[];
  respond?: (results: Data[]) => string;
  model?: ProviderModel;
  stream?: boolean;
  signal?: AbortSignal;
  retries?: number;
  includeThinking?: boolean;
  onEvent?: (event: EngineEvent) => void;
};

export function readSkill(path: string) {
  const { name, description, content } = parseSkillText({
    source: 'project',
    skillMdPath: path,
    skillDirName: basename(dirname(path)),
    text: readFileSync(path, 'utf8'),
  });
  return { name, description, content };
}

type LocalPart = ToolCall | { type: 'text'; text: string };
function offlineProtocol(
  plan: Action[],
  respond: NonNullable<Turn['respond']>,
  results: Data[],
): Protocol<unknown, number, LocalPart, LocalPart, null> {
  return {
    media: { kinds: {} },
    encode: () => results.length,
    client: () => null,
    async send(_, index) {
      const action = plan[index];
      if (!action) return { body: { type: 'text', text: respond(results) } };
      return {
        body: {
          type: 'function',
          id: `local-${index + 1}`,
          name: action.name,
          arguments: JSON.stringify(action.args),
        },
      };
    },
    sendStream: async () => {
      throw new Error('本地规则不使用流式请求。');
    },
    replay: (part) => [part],
    decoder: (_, sink) => ({
      push(part) {
        sink.onDelta(part);
        if (part.type === 'function') sink.onToolCallEnd();
        sink.onFinish(
          part.type === 'function'
            ? { finishReason: 'tool_calls', rawFinishReason: 'tool_calls' }
            : { finishReason: 'completed', rawFinishReason: 'stop' },
        );
      },
      end() {},
    }),
    decodeError: () => ({ kind: 'unknown', retryable: false, message: '本地规则执行失败。' }),
  };
}

function totals(usage?: TokenUsage) {
  if (!usage || usageSourceOf(usage) !== 'remote') return undefined;
  const input = inputTotal(usage);
  const output = usage.output;
  return { input, output, total: input + output };
}

const reasons = {
  denied: '请求的工具不在允许列表中，本轮无法使用该工具。',
  failed: '工具执行失败，请检查参数和本地资源。',
  repeated: '已停止重复查询，本轮没有获得新信息。',
  timeout: '本轮运行超时，已停止。',
  aborted: '已停止本轮生成。',
  empty: '没有收到可显示的回复。',
};

export class TurnIssue extends Error {
  readonly usage;
  constructor(readonly reason: keyof typeof reasons, usage?: TokenUsage) {
    super(reasons[reason]);
    this.usage = totals(usage);
  }
}

function splitThinking(text: string): { visible: string; hidden: string } {
  const prefix = /^\s*<(think|thinking|reasoning)>/i;
  let rest = text;
  const hidden: string[] = [];
  for (let match; (match = prefix.exec(rest)); ) {
    const close = '</' + match[1]!.toLowerCase() + '>';
    const end = rest.toLowerCase().indexOf(close, match[0].length);
    if (end === -1) {
      hidden.push(rest.slice(match[0].length));
      return { visible: '', hidden: hidden.join('\n').trim() };
    }
    hidden.push(rest.slice(match[0].length, end));
    rest = rest.slice(end + close.length).trimStart();
  }
  return { visible: rest, hidden: hidden.join('\n').trim() };
}

function createThinkSplitter(onThink: (delta: string) => void, onText: (delta: string) => void) {
  let state: 'start' | 'inside' | 'visible' = 'start';
  let buf = '';
  let closeTag = '';

  const openTags = ['<think>', '<thinking>', '<reasoning>'];
  function push(chunk: string) {
    if (!chunk) return;
    if (state === 'visible') {
      onText(chunk);
      return;
    }
    buf += chunk;
    while (buf.length > 0) {
      if (state === 'start') {
        const trimmed = buf.trimStart();
        if (!trimmed) return;
        const lower = trimmed.toLowerCase();
        const exact = openTags.find((tag) => lower.startsWith(tag));
        if (exact) {
          closeTag = '</' + exact.slice(1);
          buf = trimmed.slice(exact.length);
          state = 'inside';
          continue;
        }
        const maybePrefix = openTags.some((tag) => tag.startsWith(lower));
        if (maybePrefix && trimmed.length < 11) return;
        state = 'visible';
        onText(buf);
        buf = '';
        return;
      }
      if (state === 'inside') {
        const lower = buf.toLowerCase();
        const idx = lower.indexOf(closeTag);
        if (idx !== -1) {
          if (idx > 0) onThink(buf.slice(0, idx));
          buf = buf.slice(idx + closeTag.length).replace(/^\s+/, '');
          state = 'start';
          continue;
        }
        const keep = closeTag.length;
        if (buf.length > keep) {
          onThink(buf.slice(0, buf.length - keep));
          buf = buf.slice(buf.length - keep);
        }
        return;
      }
    }
  }
  function flush() {
    if (!buf) return;
    if (state === 'inside') onThink(buf);
    else if (state === 'start') onText(buf);
    buf = '';
  }
  return { push, flush };
}

export async function runTurn({
  text,
  system,
  history = [],
  tools,
  plan = [],
  respond,
  model,
  stream = false,
  signal: externalSignal,
  retries,
  includeThinking = false,
  onEvent,
}: Turn) {
  if (model !== undefined && !isProviderModel(model)) {
    throw new Error('模型 API 配置无效，请在设置中填写有效的协议、Base URL、模型 ID 和 API Key。');
  }
  if (!Array.isArray(history)) throw new Error('对话历史格式无效。');
  const messages = history.map((entry) => {
    if (typeof entry?.text !== 'string' || !entry.text.trim()) throw new Error('对话历史应为非空文本。');
    if (entry.role === 'user') return createUserMessage(entry.text);
    if (entry.role === 'assistant') return createAssistantMessage([{ type: 'text', text: entry.text }]);
    throw new Error('对话历史只能包含用户和助手的消息。');
  });
  const results: Data[] = [];
  const names = new Set(tools.map((tool) => tool.name));
  if (names.size !== tools.length) throw new Error('工具名称重复。');
  if (!model && !respond) throw new Error('本地模式缺少回复规则。');

  const maxAttempts = retries ?? (stream ? 2 : 1);
  const useStream = Boolean(model && stream);

  let requester;
  if (!model) {
    requester = createRequester().with({
      protocol: { base: offlineProtocol(plan, respond!, results), stream: false },
      endpoint: {},
      model: { spec: { provider: 'local', name: 'rules' } },
      policy: { retry: { maxAttemptsPerStep: 1 } },
    });
  } else {
    const baseUrl = normalizeBaseUrl(model.baseUrl, model.protocol);
    const protocolBase = model.protocol === 'openai' ? openAIProtocol : anthropicProtocol;
    const safeFetch: typeof fetch = (input, init) =>
      globalThis.fetch(input, { ...init, redirect: 'manual' });
    requester = createRequester().with({
      protocol: { base: protocolBase as never, stream: useStream },
      endpoint: {
        baseUrl,
        fetch: safeFetch,
        credentials: { resolve: async () => ({ apiKey: model.apiKey }) },
      },
      model: {
        spec: { provider: model.protocol, name: model.name },
        ...(model.protocol === 'anthropic' ? { maxOutputTokens: 8192 } : {}),
      },
      policy: { retry: { maxAttemptsPerStep: maxAttempts } },
    });
  }

  const toolByName = new Map(tools.map((t) => [t.name, t]));
  const descriptions = tools.map(({ name, description, parameters }) => ({
    name,
    description,
    parameters,
  }));
  const reads = new Map<string, Promise<Data>>();
  let progress = true;
  let singleTool = false;
  let computedAnswer: string | undefined;
  const lastToolOutputs = new Map<string, { args: Data; output: Data; durationMs: number }>();
  const executor = new ToolExecutor(
    tools.map(({ execute, oncePerTurn, name }, index) => ({
      ...descriptions[index]!,
      async execute({ args }: { args: Data }) {
        const key = model && oncePerTurn ? JSON.stringify([name, args]) : undefined;
        let pending = key && reads.get(key);
        const start = performance.now();
        if (!pending) {
          progress = true;
          pending = execute(args);
          if (key) reads.set(key, pending);
        }
        const value = await pending;
        if (singleTool && !value.error) computedAnswer = tools[index]?.finalAnswer?.(value);
        const durationMs = Math.round(performance.now() - start);
        lastToolOutputs.set(name + ':' + JSON.stringify(args), { args, output: value, durationMs });
        const output = JSON.stringify(value);
        if (output === undefined) throw new Error('工具未返回 JSON。');
        if (!model) results.push(value);
        return { content: [{ type: 'text' as const, text: output }] };
      },
    })),
  );

  let calls = 0;
  let failure: keyof typeof reasons | undefined;
  const loop = createLoop({
    requester,
    executor,
    input: { messages, profile: { systemPrompt: system, tools: descriptions } },
    hook: {
      'tool.batch-starting': ({ toolCalls }) => {
        singleTool = toolCalls.length === 1;
        computedAnswer = undefined;
        calls += toolCalls.length;
        progress = toolCalls.length === 0;
        if (toolCalls.some((call) => !names.has(call.name))) failure = 'denied';
        if (failure) return { blocked: { reason: 'tool_denied' } };
      },
      'step.continuing': () => {
        if (!failure && computedAnswer) return { type: 'done', cause: { reason: 'computed_answer' } };
        if (!progress) failure ??= 'repeated';
        if (failure) return { type: 'blocked', cause: { reason: 'tool_failed' } };
      },
    },
  });

  let usage: TokenUsage | undefined;
  let streamedThinking = '';
  let writingStarted = false;
  let hasStreamedVisibleText = false;
  let stepStartedVisibleText = false;
  const makeStepSplitter = () =>
    createThinkSplitter(
      (delta) => {
        streamedThinking += delta;
        onEvent?.({ type: 'thinking_delta', delta });
      },
      (delta) => {
        if (!writingStarted) {
          writingStarted = true;
          onEvent?.({ type: 'status', stage: 'writing', label: '正在生成回答…' });
        }
        if (!stepStartedVisibleText) {
          stepStartedVisibleText = true;
          if (hasStreamedVisibleText) onEvent?.({ type: 'text_delta', delta: '\n\n' });
        }
        hasStreamedVisibleText = true;
        onEvent?.({ type: 'text_delta', delta });
      },
    );
  let splitter = makeStepSplitter();
  const startedCalls = new Map<string, { name: string; title: string; args: Data; startedAt: number }>();

  loop.subscribe((event) => {
    if (event.type === 'step.started') {
      writingStarted = false;
      stepStartedVisibleText = false;
      splitter = makeStepSplitter();
      if (model) onEvent?.({ type: 'status', stage: 'thinking', label: '正在思考…' });
    }
    if (model && event.type === 'llm.delta.part') {
      const part = event.part;
      if (part.type === 'think' && part.think) {
        streamedThinking += part.think;
        onEvent?.({ type: 'thinking_delta', delta: part.think });
      } else if (part.type === 'text' && part.text) {
        splitter.push(part.text);
      }
    }
    if (model && event.type === 'llm.ended') {
      splitter.flush();
      if (event.outcome.type === 'done') {
        usage = usage ? addUsage(usage, event.outcome.usage) : event.outcome.usage;
      }
    }
    if (event.type === 'tool.started') {
      const name = event.toolCall.name;
      const toolMeta = toolByName.get(name);
      const title = toolMeta?.title ?? name;
      const args = (event.args && typeof event.args === 'object' ? event.args : {}) as Data;
      startedCalls.set(event.toolCall.id, { name, title, args, startedAt: performance.now() });
      onEvent?.({ type: 'status', stage: 'tool', label: `正在执行 ${title}…` });
      onEvent?.({ type: 'tool_start', id: event.toolCall.id, name, title, args });
    }
    if (event.type === 'tool.ended') {
      if (event.outcome.type !== 'succeeded') failure ??= 'failed';
      const meta = startedCalls.get(event.toolCallId);
      if (meta) {
        startedCalls.delete(event.toolCallId);
        const durationMs = Math.max(0, Math.round(performance.now() - meta.startedAt));
        const toolMeta = toolByName.get(meta.name);
        const recorded = lastToolOutputs.get(meta.name + ':' + JSON.stringify(meta.args));
        const ok = event.outcome.type === 'succeeded' && !recorded?.output?.error;
        const summary =
          recorded && toolMeta?.summarize
            ? toolMeta.summarize(meta.args, recorded.output)
            : ok
            ? '已完成'
            : String(recorded?.output?.error || '未完成');
        onEvent?.({
          type: 'tool_end',
          id: event.toolCallId,
          name: meta.name,
          title: meta.title,
          ok,
          summary,
          durationMs,
        });
      }
    }
  });

  const timeoutSignal = AbortSignal.timeout(TURN_TIMEOUT_MS);
  const combinedSignal = externalSignal
    ? AbortSignal.any([timeoutSignal, externalSignal])
    : timeoutSignal;
  const onExternalAbort = () => loop.abort('user_abort');
  externalSignal?.addEventListener('abort', onExternalAbort, { once: true });

  try {
    const outcome = await loop.runTurn(createUserMessage(text), { signal: combinedSignal });
    if (externalSignal?.aborted) throw new TurnIssue('aborted', usage);
    if (timeoutSignal.aborted) throw new TurnIssue('timeout', usage);
    if (failure) throw new TurnIssue(failure, usage);
    if (outcome.type !== 'done') {
      if (!model) throw new Error('本地规则执行失败。');
      const errObj =
        outcome.type === 'failed'
          ? (outcome.error as { statusCode?: number; code?: string; kind?: string; message?: string })
          : undefined;
      const status = errObj?.statusCode;
      const kind = errObj?.kind;
      const code =
        errObj?.code ||
        (/ECONNREFUSED/i.test(errObj?.message ?? '')
          ? 'ECONNREFUSED'
          : /ENOTFOUND/i.test(errObj?.message ?? '')
          ? 'ENOTFOUND'
          : undefined);
      const detail =
        typeof status === 'number'
          ? `（HTTP ${status}）`
          : code === 'ECONNREFUSED'
          ? '（无法连接地址）'
          : kind === 'timeout'
          ? '（请求超时）'
          : '';
      throw new Error(`模型 API 请求失败${detail}。${apiErrorHint(status, code, kind)}`);
    }

    const turnMessages = loop.state.messages.slice(messages.length);
    const assistantMessages = turnMessages.filter((m) => m.role === 'assistant');
    const rawParts: string[] = [];
    const visibleParts: string[] = [];
    const hiddenParts: string[] = [];
    for (const msg of assistantMessages) {
      const raw = extractText(msg);
      if (!raw) continue;
      rawParts.push(raw);
      if (model) {
        const split = splitThinking(raw);
        if (split.hidden) hiddenParts.push(split.hidden);
        if (split.visible.trim()) visibleParts.push(split.visible.trim());
      } else if (raw.trim()) {
        visibleParts.push(raw);
      }
    }
    const textOnly = rawParts.join('\n\n');
    const answer = computedAnswer || visibleParts.join('\n\n');
    if (!answer.trim()) throw new TurnIssue('empty', usage);
    const reported = totals(usage);
    const structuredThink = model
      ? assistantMessages
          .flatMap((m) => m.content)
          .filter(
            (part): part is { type: 'think'; think: string } =>
              part.type === 'think' && Boolean(part.think),
          )
          .map((part) => part.think)
          .join('\n')
          .trim()
      : '';
    const combinedThinking = (
      structuredThink ||
      hiddenParts.join('\n').trim() ||
      streamedThinking
    ).trim();
    const thought =
      (!computedAnswer && answer !== textOnly) ||
      Boolean(combinedThinking) ||
      Boolean(
        model &&
          assistantMessages.some((m) => m.content.some((part) => part.type === 'think')),
      );
    return {
      answer,
      calls,
      ...(reported && { usage: reported }),
      ...(thought && { hasThinking: true }),
      ...(includeThinking && combinedThinking ? { thinking: combinedThinking } : {}),
    };
  } finally {
    externalSignal?.removeEventListener('abort', onExternalAbort);
    await loop.close();
  }
}
