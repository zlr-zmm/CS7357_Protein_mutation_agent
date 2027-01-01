import { randomUUID } from 'node:crypto';
import { readFileSync, rmSync, renameSync } from 'node:fs';
import { join } from 'node:path';

import { privateDirectory, privateWriteSync, checkLocalFile } from './runtime/private-storage.mjs';

export class ProviderIssue extends Error {}

export function normalizeBaseUrl(baseUrl, protocol) {
  const trimmed = String(baseUrl ?? '').trim().replace(/\/+$/, '');
  if (protocol === 'anthropic') {
    return trimmed.replace(/\/v1\/messages$/i, '').replace(/\/v1$/i, '');
  }
  return trimmed.replace(/\/chat\/completions$/i, '');
}

export function maskApiKey(apiKey) {
  if (typeof apiKey !== 'string' || !apiKey) return '';
  if (apiKey.length <= 4) return '****';
  if (apiKey.length <= 8) return '*'.repeat(apiKey.length - 2) + apiKey.slice(-2);
  return apiKey.slice(0, 3) + '***' + apiKey.slice(-4);
}

export function isProviderModel(model) {
  if (!model || typeof model !== 'object') return false;
  const { protocol, baseUrl, name, apiKey } = model;
  if (!['openai', 'anthropic'].includes(protocol)) return false;
  if (typeof name !== 'string' || !name.trim() || name.length > 160) return false;
  if (typeof apiKey !== 'string' || !apiKey || !/^[\x21-\x7e]+$/.test(apiKey) || apiKey.length > 512) {
    return false;
  }
  if (typeof baseUrl !== 'string' || !baseUrl.trim()) return false;
  let url;
  try {
    url = new URL(baseUrl);
  } catch {
    return false;
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return false;
  if (baseUrl.includes('?') || baseUrl.includes('#')) return false;
  return true;
}

export const isCustomModel = isProviderModel;

export function makeProviderModel(input = {}) {
  const protocol = input.protocol === 'anthropic' ? 'anthropic' : input.protocol === 'openai' ? 'openai' : null;
  const baseUrl = typeof input.baseUrl === 'string' ? input.baseUrl.trim() : '';
  const name = typeof (input.model ?? input.name) === 'string' ? String(input.model ?? input.name).trim() : '';
  const apiKey = typeof input.apiKey === 'string' ? input.apiKey.trim() : '';
  const label =
    typeof input.label === 'string' && input.label.trim() ? input.label.trim().slice(0, 64) : name;
  const source = typeof input.source === 'string' ? input.source : undefined;
  const candidate = Object.defineProperty(
    { custom: true, protocol, baseUrl, name, label, ...(source ? { source } : {}) },
    'apiKey',
    { value: apiKey, enumerable: false },
  );
  return isProviderModel(candidate) ? candidate : null;
}

export function publicProviderInfo(model) {
  if (!isProviderModel(model)) {
    return { configured: false, hasApiKey: false, source: 'none' };
  }
  return {
    configured: true,
    protocol: model.protocol,
    baseUrl: model.baseUrl,
    model: model.name,
    label: model.label || model.name,
    hasApiKey: true,
    apiKeyPreview: maskApiKey(model.apiKey),
    source: model.source || 'file',
  };
}

export function apiErrorHint(status, code, kind) {
  if (kind === 'timeout') {
    return '请求超时，请检查网络连接或稍后重试。';
  }
  if (code === 'ECONNREFUSED' || code === 'ENOTFOUND' || kind === 'connection') {
    return '无法连接到配置的 API 地址，请检查 Base URL 和网络连接。';
  }
  if (kind === 'quota_exhausted') {
    return '当前账号额度已用尽，请检查 API 账户余额或更换模型。';
  }
  if (kind === 'context_overflow') {
    return '对话上下文超过该模型上限，请新建对话或精简内容后重试。';
  }
  switch (status) {
    case 401:
    case 403:
      return 'API Key 无效或无权访问该模型，请在设置中核对 API Key。';
    case 404:
      return '未找到该接口或模型 ID，请在设置中检查 Base URL 与模型 ID。';
    case 429:
      return '请求频率或额度超限，请稍后重试。';
    case 500:
    case 502:
    case 503:
    case 504:
      return '上游模型服务暂时不可用，请稍后重试。';
    default:
      if (kind === 'rate_limit') return '请求频率或额度超限，请稍后重试。';
      if (kind === 'overloaded') return '上游模型服务暂时不可用，请稍后重试。';
      return '请在设置中检查 API 地址、密钥和模型 ID 是否正确。';
  }
}

export function createProviderStore(configDir = null, { bindKeyToOrigin = false } = {}) {
  const filePath = configDir ? join(configDir, 'provider-config.json') : null;
  let cached = null;
  let loadedDisk = false;
  let cleared = false;

  function loadFromDisk() {
    if (!filePath) return null;
    try {
      checkLocalFile(filePath);
      const raw = JSON.parse(readFileSync(filePath, 'utf8'));
      return makeProviderModel({ ...raw, source: 'file' });
    } catch {
      return null;
    }
  }

  function loadFromEnv() {
    const apiKey = process.env.PROTEIN_API_KEY?.trim();
    const baseUrl = process.env.PROTEIN_API_BASE_URL?.trim();
    const model = process.env.PROTEIN_API_MODEL?.trim();
    if (!apiKey || !baseUrl || !model) return null;
    const rawProto = process.env.PROTEIN_API_PROTOCOL?.trim().toLowerCase();
    const protocol = rawProto === 'anthropic' ? 'anthropic' : 'openai';
    const label = process.env.PROTEIN_API_LABEL?.trim() || undefined;
    return makeProviderModel({ protocol, baseUrl, model, apiKey, label, source: 'env' });
  }

  function get() {
    if (cached) return cached;
    if (cleared) return null;
    if (!loadedDisk) {
      loadedDisk = true;
      const diskModel = loadFromDisk();
      if (diskModel) {
        cached = diskModel;
        return cached;
      }
    }
    return loadFromEnv();
  }

  function keyFor(input, existing, baseUrl) {
    if (typeof input.apiKey === 'string' && input.apiKey.trim()) return input.apiKey.trim();
    if (bindKeyToOrigin && existing) {
      if (typeof baseUrl !== 'string' || !URL.canParse(baseUrl)) {
        throw new ProviderIssue('请填写有效的 Base URL。');
      }
      if (new URL(baseUrl).origin !== new URL(existing.baseUrl).origin) {
        throw new ProviderIssue('模型服务地址已更换，请重新填写对应的 API Key。');
      }
    }
    return existing?.apiKey ?? '';
  }

  function save(input = {}) {
    if (!input || typeof input !== 'object') {
      throw new ProviderIssue('API 配置无效。');
    }
    const existing = get();
    const protocol = input.protocol ?? existing?.protocol;
    const baseUrl = input.baseUrl ?? existing?.baseUrl;
    const model = input.model ?? input.name ?? existing?.name;
    const apiKey = keyFor(input, existing, baseUrl);
    const label =
      typeof input.label === 'string'
        ? input.label.trim() || undefined
        : input.label === undefined && !input.model && !input.name
        ? existing?.label
        : undefined;

    const next = makeProviderModel({
      protocol,
      baseUrl,
      model,
      apiKey,
      label,
      source: filePath ? 'file' : 'memory',
    });
    if (!next) {
      throw new ProviderIssue(
        'API 配置无效，请检查协议类型（openai / anthropic）、Base URL、模型 ID 与 API Key。',
      );
    }

    if (filePath) {
      privateDirectory(configDir);
      const payload = JSON.stringify(
        {
          protocol: next.protocol,
          baseUrl: next.baseUrl,
          model: next.name,
          label: next.label,
          apiKey: next.apiKey,
        },
        null,
        2,
      );
      const temp = join(configDir, randomUUID() + '.tmp');
      privateWriteSync(temp, payload + '\n');
      renameSync(temp, filePath);
    }

    cached = next;
    loadedDisk = true;
    cleared = false;
    return publicProviderInfo(next);
  }

  function clear() {
    if (filePath) {
      try {
        rmSync(filePath, { force: true });
      } catch {
        throw new ProviderIssue('无法清除本地配置，请检查目录权限。');
      }
    }
    cached = null;
    loadedDisk = true;
    cleared = true;
    return publicProviderInfo(null);
  }

  function resolveCandidate(input = {}) {
    const existing = get();
    const hasSubmitted =
      input &&
      typeof input === 'object' &&
      ['protocol', 'baseUrl', 'model', 'name', 'apiKey'].some(
        (key) => typeof input[key] === 'string' && input[key].trim().length > 0,
      );
    if (!hasSubmitted) return existing;
    const protocol = input.protocol || existing?.protocol || 'openai';
    const baseUrl = (typeof input.baseUrl === 'string' && input.baseUrl.trim()) || existing?.baseUrl || '';
    const model =
      (typeof (input.model ?? input.name) === 'string' && String(input.model ?? input.name).trim()) ||
      existing?.name ||
      '';
    const apiKey = keyFor(input, existing, baseUrl);
    const label = (typeof input.label === 'string' && input.label.trim()) || existing?.label || model;
    return makeProviderModel({ protocol, baseUrl, model, apiKey, label, source: existing?.source || 'memory' });
  }

  return {
    get,
    save,
    clear,
    resolveCandidate,
    publicInfo: () => publicProviderInfo(get()),
    filePath,
  };
}

export async function testProviderConnection(
  candidate,
  { fetchImpl = globalThis.fetch, timeoutMs = 10_000 } = {},
) {
  if (!isProviderModel(candidate)) {
    return {
      ok: false,
      error: '尚未配置有效的模型 API。',
      hint: '请先填写协议、Base URL、模型 ID 和 API Key。',
    };
  }

  const base = normalizeBaseUrl(candidate.baseUrl, candidate.protocol);
  const startedAt = performance.now();

  async function sendProbe(bodyObj) {
    const isAnthropic = candidate.protocol === 'anthropic';
    const url = isAnthropic ? base + '/v1/messages' : base + '/chat/completions';
    const headers = isAnthropic
      ? {
          'Content-Type': 'application/json',
          'x-api-key': candidate.apiKey,
          'anthropic-version': '2023-06-01',
        }
      : {
          'Content-Type': 'application/json',
          Authorization: 'Bearer ' + candidate.apiKey,
        };
    return fetchImpl(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(bodyObj),
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    });
  }

  try {
    const initialBody =
      candidate.protocol === 'anthropic'
        ? {
            model: candidate.name,
            max_tokens: 1,
            messages: [{ role: 'user', content: 'ping' }],
          }
        : {
            model: candidate.name,
            messages: [{ role: 'user', content: 'ping' }],
            max_tokens: 1,
            stream: false,
          };

    let res = await sendProbe(initialBody);
    if (res.status === 400 && candidate.protocol === 'openai') {
      const errText = await res.text().catch(() => '');
      if (/max_completion_tokens/i.test(errText)) {
        res = await sendProbe({
          model: candidate.name,
          messages: [{ role: 'user', content: 'ping' }],
          max_completion_tokens: 16,
          stream: false,
        });
      } else {
        const latencyMs = Math.max(0, Math.round(performance.now() - startedAt));
        return {
          ok: false,
          latencyMs,
          error: '模型 API 返回 HTTP 400。',
          hint: '请检查协议类型、Base URL 和模型 ID 是否匹配。',
        };
      }
    }

    await res.body?.cancel?.();
    const latencyMs = Math.max(0, Math.round(performance.now() - startedAt));

    if (res.ok) {
      return { ok: true, latencyMs };
    }
    return {
      ok: false,
      latencyMs,
      error: `模型 API 返回 HTTP ${res.status}。`,
      hint: apiErrorHint(res.status),
    };
  } catch (err) {
    const latencyMs = Math.max(0, Math.round(performance.now() - startedAt));
    const isTimeout = err?.name === 'TimeoutError' || err?.name === 'AbortError';
    const rawCode = err?.cause?.code || err?.code;
    const code =
      typeof rawCode === 'string'
        ? rawCode
        : /ECONNREFUSED/i.test(err?.message ?? '')
        ? 'ECONNREFUSED'
        : /ENOTFOUND/i.test(err?.message ?? '')
        ? 'ENOTFOUND'
        : undefined;
    return {
      ok: false,
      latencyMs,
      error: isTimeout ? '连接测试超时。' : '无法连接到模型 API。',
      hint: apiErrorHint(undefined, code, isTimeout ? 'timeout' : 'connection'),
    };
  }
}
