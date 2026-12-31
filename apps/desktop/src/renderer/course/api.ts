import type {
  Artifact,
  AskRequestPayload,
  Chat,
  EsmfoldSubmitRequest,
  EsmfoldSubmitResponse,
  LiveStatus,
  ModelOption,
  ProviderInfo,
  Reply,
  Saved,
} from './types';

export type StreamCallbacks = {
  onArtifacts?: (items: Artifact[]) => void;
  onMeta?: (data: { requestId?: string; mode?: string }) => void;
  onStatus?: (data: LiveStatus) => void;
  onToolStart?: (data: { id?: string; name?: string; title?: string; args?: unknown }) => void;
  onToolEnd?: (data: {
    id?: string;
    name?: string;
    title?: string;
    ok?: boolean;
    summary?: string;
    durationMs?: number;
  }) => void;
  onThinkingDelta?: (delta: string) => void;
  onTextDelta?: (delta: string) => void;
  onDone?: (payload: Reply) => void;
  onError?: (payload: { error: string; code?: string; hint?: string; aborted?: boolean }) => void;
};

export class ApiError extends Error {
  code?: string;
  hint?: string;
  aborted?: boolean;
  constructor(message: string, opts?: { code?: string; hint?: string; aborted?: boolean }) {
    super(message);
    this.code = opts?.code;
    this.hint = opts?.hint;
    this.aborted = opts?.aborted;
  }
}

export async function postJson<T>(path: string, data: unknown, signal?: AbortSignal): Promise<T> {
  const response = await fetch('/api/' + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
    signal,
  });
  let body: Record<string, unknown> = {};
  try {
    body = (await response.json()) as Record<string, unknown>;
  } catch {}
  if (!response.ok) {
    throw new ApiError(
      typeof body.error === 'string' && body.error ? body.error : '操作未完成。',
      {
        code: typeof body.code === 'string' ? body.code : undefined,
        hint: typeof body.hint === 'string' ? body.hint : undefined,
        aborted: Boolean(body.aborted),
      },
    );
  }
  return body as T;
}

export async function askJson(payload: AskRequestPayload, signal?: AbortSignal): Promise<Reply> {
  return postJson<Reply>('ask', payload, signal);
}

export async function askStream(
  payload: AskRequestPayload,
  callbacks: StreamCallbacks,
  signal?: AbortSignal,
): Promise<Reply> {
  let response: Response;
  try {
    response = await fetch('/api/ask/stream', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream, application/json',
      },
      body: JSON.stringify(payload),
      signal,
    });
  } catch (err) {
    if (signal?.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
      throw new ApiError('已停止生成。', { aborted: true });
    }
    return askJson(payload, signal);
  }

  if (response.status === 404 || response.status === 405) {
    return askJson(payload, signal);
  }

  const contentType = response.headers.get('content-type') || '';
  if (!response.ok) {
    let body: Record<string, unknown> = {};
    try {
      body = (await response.json()) as Record<string, unknown>;
    } catch {}
    throw new ApiError(
      typeof body.error === 'string' && body.error ? body.error : '未收到有效回复。',
      {
        code: typeof body.code === 'string' ? body.code : undefined,
        hint: typeof body.hint === 'string' ? body.hint : undefined,
        aborted: Boolean(body.aborted),
      },
    );
  }

  if (!contentType.includes('text/event-stream') || !response.body) {
    const data = (await response.json()) as Reply;
    callbacks.onDone?.(data);
    return data;
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let finalReply: Reply | undefined;
  let streamError: ApiError | undefined;

  const dispatchBlock = (rawBlock: string) => {
    const lines = rawBlock.split(/\r?\n/);
    let eventName = 'message';
    const dataLines: string[] = [];
    for (const line of lines) {
      if (!line || line.startsWith(':')) continue;
      if (line.startsWith('event:')) {
        eventName = line.slice(6).trim();
      } else if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).trimStart());
      }
    }
    if (!dataLines.length) return;
    const rawData = dataLines.join('\n');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(rawData) as Record<string, unknown>;
    } catch {
      return;
    }
    switch (eventName) {
      case 'meta':
        callbacks.onMeta?.(parsed as { requestId?: string; mode?: string });
        break;
      case 'status':
        callbacks.onStatus?.(parsed as LiveStatus);
        break;
      case 'artifacts':
        if (Array.isArray(parsed.items)) callbacks.onArtifacts?.(parsed.items as Artifact[]);
        break;
      case 'tool_start':
        callbacks.onToolStart?.(
          parsed as { id?: string; name?: string; title?: string; args?: unknown },
        );
        break;
      case 'tool_end':
        callbacks.onToolEnd?.(
          parsed as {
            id?: string;
            name?: string;
            title?: string;
            ok?: boolean;
            summary?: string;
            durationMs?: number;
          },
        );
        break;
      case 'thinking_delta':
        if (typeof parsed.delta === 'string') callbacks.onThinkingDelta?.(parsed.delta);
        break;
      case 'text_delta':
        if (typeof parsed.delta === 'string') callbacks.onTextDelta?.(parsed.delta);
        break;
      case 'done':
        finalReply = parsed as unknown as Reply;
        callbacks.onDone?.(finalReply);
        break;
      case 'error':
        streamError = new ApiError(
          typeof parsed.error === 'string' && parsed.error ? parsed.error : '未完成本轮请求。',
          {
            code: typeof parsed.code === 'string' ? parsed.code : undefined,
            hint: typeof parsed.hint === 'string' ? parsed.hint : undefined,
            aborted: Boolean(parsed.aborted),
          },
        );
        callbacks.onError?.({
          error: streamError.message,
          code: streamError.code,
          hint: streamError.hint,
          aborted: streamError.aborted,
        });
        break;
    }
  };

  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (value) {
        buffer += decoder.decode(value, { stream: true });
        const parts = buffer.split(/\r?\n\r?\n/);
        buffer = parts.pop() ?? '';
        for (const block of parts) dispatchBlock(block);
      }
      if (done) {
        buffer += decoder.decode();
        if (buffer.trim()) dispatchBlock(buffer);
        break;
      }
    }
  } catch (err) {
    if (signal?.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
      throw new ApiError('已停止生成。', { aborted: true });
    }
    throw err;
  } finally {
    reader.releaseLock();
  }

  if (streamError) throw streamError;
  if (!finalReply) throw new ApiError('连接中断，未收到完整回复。');
  return finalReply;
}

export async function abortAsk(requestId?: string): Promise<void> {
  try {
    await fetch('/api/abort', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(requestId ? { requestId } : {}),
    });
  } catch {}
}

export async function submitEsmfold(
  payload: EsmfoldSubmitRequest,
  signal?: AbortSignal,
): Promise<EsmfoldSubmitResponse> {
  return postJson<EsmfoldSubmitResponse>('platform/submit-esmfold', payload, signal);
}

export function normalizeSaved(item: Partial<Saved> & { id: string }): Saved {
  const name = item.title || item.name || '未命名对话';
  const time = item.updatedAt || item.time || new Date().toISOString();
  return {
    id: item.id,
    name,
    title: name,
    time,
    updatedAt: time,
    hasWorkspace: item.hasWorkspace,
    messageCount: item.messageCount,
    dataset: item.dataset,
    model: item.model,
  };
}

export async function listHistory(): Promise<Saved[]> {
  try {
    const res = await fetch('/api/history');
    if (res.ok) {
      const items = (await res.json()) as (Partial<Saved> & { id: string })[];
      if (Array.isArray(items)) return items.map(normalizeSaved);
    }
  } catch {}
  const items = await postJson<(Partial<Saved> & { id: string })[]>('history/list', {});
  return Array.isArray(items) ? items.map(normalizeSaved) : [];
}

export async function saveHistory(payload: {
  id?: string;
  name: string;
  title?: string;
  state: unknown;
  turns: unknown[];
  summary?: unknown;
  table?: unknown;
  scope?: unknown;
  dataset?: string;
  model?: string;
  workspaceKeys?: string[];
  requiresAttachment: boolean;
}): Promise<Saved> {
  try {
    const item = await postJson<Partial<Saved> & { id: string }>('history', payload);
    return normalizeSaved(item);
  } catch (err) {
    if (err instanceof ApiError && /未找到/.test(err.message)) {
      const item = await postJson<Partial<Saved> & { id: string }>('history/save', payload);
      return normalizeSaved(item);
    }
    throw err;
  }
}

export async function openHistory(id: string): Promise<Chat> {
  try {
    const res = await fetch('/api/history/' + encodeURIComponent(id));
    if (res.ok) return (await res.json()) as Chat;
  } catch {}
  return postJson<Chat>('history/open', { id });
}

export async function renameHistory(id: string, title: string): Promise<Saved> {
  const res = await fetch('/api/history/' + encodeURIComponent(id), {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title, name: title }),
  });
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) throw new ApiError((body.error as string) || '重命名失败。');
  return normalizeSaved(body as Partial<Saved> & { id: string });
}

export async function deleteHistory(id: string): Promise<void> {
  const res = await fetch('/api/history/' + encodeURIComponent(id), {
    method: 'DELETE',
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    throw new ApiError((body.error as string) || '删除失败。');
  }
}

export async function configureProvider(
  payload:
    | {
        protocol: 'openai' | 'anthropic';
        baseUrl: string;
        apiKey?: string;
        model: string;
        label?: string;
      }
    | { clear: true },
): Promise<{ provider: ProviderInfo; models?: ModelOption[] }> {
  return postJson('provider', payload);
}

export async function testProvider(payload?: {
  protocol?: 'openai' | 'anthropic';
  baseUrl?: string;
  apiKey?: string;
  model?: string;
}): Promise<{
  ok: boolean;
  latencyMs?: number;
  error?: string;
  hint?: string;
  provider?: ProviderInfo;
  models?: ModelOption[];
}> {
  return postJson('provider/test', payload ?? {});
}
