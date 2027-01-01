<script setup lang="ts">
import { v4 as uuid } from 'uuid';
import { computed, nextTick, onMounted, onUnmounted, ref, toRaw, watch } from 'vue';

import exampleData from '../../../course/data/example.json';
import Icon from '../ui/components/ui/Icon.vue';
import IconButton from '../ui/components/ui/IconButton.vue';
import Spinner from '../ui/components/ui/Spinner.vue';
import { isImeKeyEvent } from '../ui/composables/imeComposition';
import AnalysisResults from './AnalysisResults.vue';
import {
  abortAsk,
  ApiError,
  askJson,
  askStream,
  configureProvider,
  deleteHistory,
  listHistory,
  openHistory,
  postJson,
  renameHistory,
  saveHistory,
  submitEsmfold,
  testProvider,
} from './api';
import {
  attachmentOrder,
  expiredFiles,
  reconcileLearning,
  restoreWorkspace,
} from './chat-recovery';
import CopyButton from './CopyButton.vue';
import CourseResults from './CourseResults.vue';
import { figureCsv, filterText } from './data-figure';
import DataFigure from './DataFigure.vue';
import {
  correctionAction,
  inferCorrection,
  recallCorrection,
  replayScopeAction,
} from './filter-memory';
import mark from './mark.svg?url';
import ProcessTrace from './ProcessTrace.vue';
import ResearchResults from './ResearchResults.vue';
import { reportsForTurn, sessionJson } from './result-export';
import RichText from './RichText';
import RowsTable from './RowsTable.vue';
import ScopeBar from './ScopeBar.vue';
import SkillLearning from './SkillLearning.vue';
import { useTheme } from './theme';
import type {
  Attachment,
  Call,
  Chat,
  LearningStatus,
  ModelChoice,
  ModelOption,
  Reply,
  Saved,
  ScopeAction,
  ScopeInfo,
  Turn,
  Workspace,
} from './types';

type Menu = 'model' | 'export' | null;

const { themeMode, cycleTheme } = useTheme();
const themeLabel = computed(() =>
  themeMode.value === 'light'
    ? '浅色主题（点击切换）'
    : themeMode.value === 'dark'
      ? '深色主题（点击切换）'
      : '跟随系统主题（点击切换）',
);
const themeIcon = computed(() =>
  themeMode.value === 'light'
    ? 'light-mode'
    : themeMode.value === 'dark'
      ? 'dark-mode'
      : 'follow-system',
);

const isElectronMac =
  typeof navigator !== 'undefined' &&
  (/Electron/i.test(navigator.userAgent) ||
    Boolean((window as unknown as { proteinDesktop?: unknown }).proteinDesktop)) &&
  /Mac/i.test(navigator.platform || navigator.userAgent);

const viewportWidth = ref(typeof window !== 'undefined' ? window.innerWidth : 1200);
const isFullscreen = ref(false);
const isNarrow = computed(() => viewportWidth.value < 900);
const collapsed = ref(typeof window !== 'undefined' ? window.innerWidth < 1280 : true);

function syncViewport() {
  const prevWidth = viewportWidth.value;
  const nextWidth = window.innerWidth;
  viewportWidth.value = nextWidth;
  if (nextWidth < 1180 && prevWidth >= 1180 && !collapsed.value) {
    collapsed.value = true;
  } else if (nextWidth < 900 && prevWidth >= 900 && !collapsed.value) {
    collapsed.value = true;
  }
  isFullscreen.value = Boolean(
    document.fullscreenElement ||
      (typeof window.matchMedia === 'function' &&
        window.matchMedia('(display-mode: fullscreen)').matches) ||
      (isElectronMac &&
        window.outerHeight >= window.screen.height &&
        window.outerWidth >= window.screen.width),
  );
}

const workspace = ref<Workspace>();
const learningPanel = ref<InstanceType<typeof SkillLearning>>();
const chats = ref<Chat[]>([]);
const index = ref(0);
const current = computed(() => chats.value[index.value]);

const activeController = ref<AbortController | null>(null);
const activeRequestId = ref<string>('');
const runningChat = ref<Chat | null>(null);
const uploading = ref(false);
const busy = computed(() => Boolean(activeController.value) || uploading.value || working.value);
const isCurrentRunning = computed(() => Boolean(runningChat.value && runningChat.value === current.value));

const liveElapsedMs = ref(0);
let elapsedTimer: ReturnType<typeof setInterval> | undefined;

function startElapsedTimer(startTime: number) {
  stopElapsedTimer();
  liveElapsedMs.value = 0;
  elapsedTimer = setInterval(() => {
    liveElapsedMs.value = performance.now() - startTime;
  }, 100);
}
function stopElapsedTimer() {
  if (elapsedTimer) {
    clearInterval(elapsedTimer);
    elapsedTimer = undefined;
  }
}

const menu = ref<Menu>(null);
const dialog = ref<HTMLDialogElement>();
const toast = ref('');
let toastTimer: ReturnType<typeof setTimeout> | undefined;

function showToast(msg: string) {
  toast.value = msg;
  clearTimeout(toastTimer);
  if (msg) {
    toastTimer = setTimeout(() => {
      toast.value = '';
    }, 6500);
  }
}
function clearToast() {
  clearTimeout(toastTimer);
  toast.value = '';
}

const thread = ref<HTMLElement>();
const composerRef = ref<HTMLTextAreaElement>();
const picker = ref<HTMLInputElement>();

const isNearBottom = ref(true);
const showJumpBottom = computed(() => !first.value && !isNearBottom.value);

const dragging = ref(false);
let dragDepth = 0;

const allowWebWithFile = ref(false);

const choice = ref<ModelChoice>('offline');
const defaultModelLabels: Record<ModelChoice, string> = {
  llm: '在线大模型',
  web: '联网工具',
  offline: '离线工具',
  custom: '在线大模型',
  pro: '在线大模型',
  flash: '在线大模型',
};

const apiPresets = [
  {
    name: 'DeepSeek',
    protocol: 'openai' as const,
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
    label: 'DeepSeek',
  },
  {
    name: 'Kimi (Moonshot)',
    protocol: 'openai' as const,
    baseUrl: 'https://api.moonshot.cn/v1',
    model: 'kimi-k2-0905-preview',
    label: 'Kimi',
  },
  {
    name: 'OpenAI',
    protocol: 'openai' as const,
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4.1-mini',
    label: 'OpenAI',
  },
  {
    name: 'Anthropic',
    protocol: 'anthropic' as const,
    baseUrl: 'https://api.anthropic.com',
    model: 'claude-sonnet-4-5',
    label: 'Claude',
  },
  {
    name: 'Ollama 本地',
    protocol: 'openai' as const,
    baseUrl: 'http://127.0.0.1:11434/v1',
    model: 'qwen2.5:14b',
    label: 'Ollama',
  },
];

const modelOptions = computed<ModelOption[]>(() => {
  if (workspace.value?.models?.length) return workspace.value.models;
  const p = workspace.value?.provider;
  const configured = Boolean(p?.configured);
  return [
    {
      id: 'llm',
      label: configured ? p?.label || p?.model || '在线大模型' : '在线大模型（未配置）',
      description: configured
        ? `${p?.protocol === 'anthropic' ? 'Anthropic' : 'OpenAI 兼容'} · ${p?.model || ''}`
        : '填写自己的 OpenAI / Anthropic 兼容 API 地址与密钥后即可使用',
      kind: 'llm',
      available: configured,
      reachable: configured,
      hint: configured ? undefined : '请在下方填写 API 地址、模型 ID 和 API Key',
    },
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
});

const activeModelOption = computed(
  () => modelOptions.value.find((m) => m.id === choice.value) ?? modelOptions.value.at(-1),
);
const activeModelLabel = computed(
  () => activeModelOption.value?.label || defaultModelLabels[choice.value],
);
const activeModelKind = computed(() => activeModelOption.value?.kind || 'offline');

const messages = computed(() => current.value?.turns ?? []);
const first = computed(() => !messages.value.length);
const filterMemory = ref<ReturnType<typeof inferCorrection>>();
const canLearn = computed(
  () =>
    workspace.value?.learning?.enabled &&
    choice.value === 'offline' &&
    !busy.value &&
    !current.value?.attachment &&
    !current.value?.requiresAttachment,
);
const correction = computed(() =>
  canLearn.value && !filterMemory.value && !messages.value.at(-1)?.learned
    ? inferCorrection(messages.value.at(-2), messages.value.at(-1))
    : undefined,
);
const suggestion = computed(() =>
  canLearn.value && current.value
    ? recallCorrection(filterMemory.value, current.value.state, current.value.draft)
    : undefined,
);

const saved = ref<Saved[]>([]);
const editingSavedId = ref<string | null>(null);
const editingTitle = ref('');

const cliLabels = {
  ready: 'CLI 已登录',
  login_required: 'CLI 未登录',
  unavailable: '未检测到 MatVenus CLI',
  wrong_site: 'CLI 当前站点与开放平台不匹配',
  error: '无法读取 CLI 状态',
};
type CliState = { status: keyof typeof cliLabels; version?: string };
const cli = ref<CliState>();
const checkingCli = ref(false);
const needsCliCheck = computed(() => choice.value === 'offline' && !checkingCli.value && !cli.value);

const baseUrlInputRef = ref<HTMLInputElement>();
const apiFormHighlight = ref(false);
const apiProtocol = ref<'openai' | 'anthropic'>('openai');
const apiBaseUrl = ref('');
const apiKeyInput = ref('');
const apiModel = ref('');
const apiLabel = ref('');
const showApiKey = ref(false);
const apiInfo = ref('');
const apiInfoKind = ref<'ok' | 'error' | 'info'>('info');
const apiSaving = ref(false);
const apiTesting = ref(false);

const saving = ref('');
const working = ref(false);

const courseActive = computed(
  () =>
    !current.value?.table &&
    current.value?.summary &&
    !current.value.attachment &&
    messages.value.some((t) =>
      t.trace?.some((c) =>
        ['summarize_data', 'make_report', 'show_reference', 'audit_data'].includes(c.tool),
      ),
    ),
);

const tokens = computed(() => messages.value.reduce((s, t) => s + (t.usage?.total ?? 0), 0));
const smartTitle = computed(() => current.value?.name || 'Protein code');

const gb1TotalRows = exampleData.counts.reduce((sum, n) => sum + n, 0);

const activeScope = computed<ScopeInfo | undefined>(() => {
  const chat = current.value;
  if (!chat || chat.expiredAttachments?.length || (!chat.turns.length && !chat.attachment))
    return undefined;
  if (chat.scope) return chat.scope;
  if (chat.table) {
    return {
      dataset: chat.attachment?.filename || `${exampleData.name} 内置数据`,
      totalRows: chat.table.rowCount,
      activeRows: chat.table.matched,
      isPreview: false,
      filters: (chat.table.filters || []).map((f) => ({
        label: filterText(f),
        column: f.column,
        op: f.op,
        value: f.value,
      })),
      groupBy: chat.table.groupBy,
      valueCol: chat.table.column,
      sites: !chat.attachment ? chat.state.sites : undefined,
    };
  }
  if (courseActive.value && chat.summary) {
    const allGroups = chat.state.groups.length === exampleData.counts.length;
    return {
      dataset: `${exampleData.name} 内置数据`,
      totalRows: gb1TotalRows,
      activeRows: chat.summary.count,
      isPreview: false,
      filters: allGroups
        ? []
        : [{ label: `突变组: ${chat.state.groups.join('、')} 点组`, column: 'n_mutations', op: 'in', value: chat.state.groups }],
      sites: chat.state.sites,
    };
  }
  if (chat.attachment?.rowCount !== undefined) {
    const count = chat.attachments?.length ?? 1;
    return {
      dataset: chat.attachment.filename,
      totalRows: chat.attachment.rowCount,
      activeRows: chat.attachment.rowCount,
      ...(count > 1 ? { sourceCount: count } : {}),
      isPreview: false,
      filters: [],
    };
  }
  return undefined;
});

const isGb1Context = computed(() => !current.value?.attachment);

function adjustTextareaHeight() {
  const el = composerRef.value;
  if (!el) return;
  el.style.height = 'auto';
  const maxH = Math.min(190, Math.max(96, Math.round(window.innerHeight * 0.24)));
  const minH = first.value ? 56 : 28;
  const next = Math.max(minH, Math.min(el.scrollHeight, maxH));
  el.style.height = next + 'px';
  el.style.overflowY = el.scrollHeight > maxH ? 'auto' : 'hidden';
}

watch(
  () => [current.value?.draft, first.value],
  () => nextTick(adjustTextareaHeight),
);

function formatRelativeTime(iso?: string) {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return '刚刚';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`;
  const d = new Date(ts);
  return `${d.getMonth() + 1}月${d.getDate()}日`;
}

function formatElapsed(ms?: number) {
  if (ms == null || !Number.isFinite(ms)) return '';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function newChat() {
  filterMemory.value = undefined;
  if (!workspace.value) return;
  clearToast();
  if (!first.value || !chats.value.length || current.value?.draft || current.value?.attachment) {
    const { state, summary } = workspace.value;
    chats.value.unshift({
      state: structuredClone(toRaw(state)),
      summary,
      draft: '',
      turns: [],
      name: '',
      dirty: false,
    });
    index.value = 0;
  }
  if (isNarrow.value) collapsed.value = true;
  nextTick(() => {
    adjustTextareaHeight();
    composerRef.value?.focus();
  });
}

function selectChat(i: number) {
  filterMemory.value = undefined;
  clearToast();
  index.value = i;
  if (isNarrow.value) collapsed.value = true;
  scrollToBottom(true);
}

function onThreadScroll() {
  const pane = thread.value;
  if (!pane) return;
  isNearBottom.value = pane.scrollHeight - pane.scrollTop - pane.clientHeight < 96;
}

function scrollToBottom(force = false) {
  nextTick(() => {
    const pane = thread.value;
    if (!pane) return;
    if (!force && !isNearBottom.value) return;
    pane.scrollTop = pane.scrollHeight;
    isNearBottom.value = true;
  });
}

function openMenu(key: Menu, focusApi = false) {
  menu.value = key;
  if (key === 'model') {
    const p = workspace.value?.provider;
    apiProtocol.value = p?.protocol || 'openai';
    apiBaseUrl.value = p?.baseUrl || '';
    apiModel.value = p?.model || '';
    apiLabel.value = p?.label || '';
    apiKeyInput.value = '';
    apiInfo.value = '';
    showApiKey.value = false;
  }
  dialog.value?.showModal();
  if (focusApi) {
    nextTick(() => focusApiForm());
  }
}

function focusApiForm() {
  apiFormHighlight.value = true;
  baseUrlInputRef.value?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  baseUrlInputRef.value?.focus();
  setTimeout(() => {
    apiFormHighlight.value = false;
  }, 1200);
}

function closeMenu() {
  saving.value = '';
  apiInfo.value = '';
  apiKeyInput.value = '';
  showApiKey.value = false;
  dialog.value?.close();
  menu.value = null;
}

function selectModel(opt: ModelOption) {
  if (!opt.available) {
    focusApiForm();
    return;
  }
  choice.value = opt.id;
  closeMenu();
}

function applyPreset(preset: (typeof apiPresets)[number]) {
  if (apiBaseUrl.value !== preset.baseUrl) apiKeyInput.value = '';
  apiProtocol.value = preset.protocol;
  apiBaseUrl.value = preset.baseUrl;
  apiModel.value = preset.model;
  apiLabel.value = preset.label;
  apiInfo.value = '';
}

async function saveProviderConfig(clear = false) {
  if (apiSaving.value) return;
  apiInfo.value = '';
  const hasSavedKey = Boolean(workspace.value?.provider?.hasApiKey);
  if (
    !clear &&
    (!apiBaseUrl.value.trim() || !apiModel.value.trim() || (!apiKeyInput.value.trim() && !hasSavedKey))
  ) {
    apiInfoKind.value = 'error';
    apiInfo.value = hasSavedKey
      ? '请填写 Base URL 和模型 ID。'
      : '请填写 Base URL、模型 ID 和 API Key。';
    return;
  }
  apiSaving.value = true;
  try {
    const res = await configureProvider(
      clear
        ? { clear: true }
        : {
            protocol: apiProtocol.value,
            baseUrl: apiBaseUrl.value.trim(),
            model: apiModel.value.trim(),
            label: apiLabel.value.trim() || undefined,
            ...(apiKeyInput.value.trim() ? { apiKey: apiKeyInput.value.trim() } : {}),
          },
    );
    if (workspace.value) {
      workspace.value.provider = res.provider;
      if (res.models) workspace.value.models = res.models;
    }
    apiKeyInput.value = '';
    apiInfoKind.value = 'ok';
    if (clear) {
      apiBaseUrl.value = '';
      apiModel.value = '';
      apiLabel.value = '';
      apiInfo.value = '已清除本地模型 API 配置。';
      if (choice.value === 'llm' || choice.value === 'custom') choice.value = 'offline';
    } else {
      apiInfo.value = '已启用在线大模型。配置以明文保存在本机，仅当前用户可读写。';
      choice.value = 'llm';
    }
  } catch (err) {
    apiInfoKind.value = 'error';
    apiInfo.value = err instanceof Error ? err.message : '保存 API 配置失败。';
  } finally {
    apiSaving.value = false;
  }
}

async function runProviderTest() {
  if (apiTesting.value) return;
  apiInfo.value = '';
  const hasSavedKey = Boolean(workspace.value?.provider?.hasApiKey);
  if (!apiBaseUrl.value.trim() || !apiModel.value.trim() || (!apiKeyInput.value.trim() && !hasSavedKey)) {
    apiInfoKind.value = 'error';
    apiInfo.value = '请先填写 Base URL、模型 ID 和 API Key 再测试连接。';
    return;
  }
  apiTesting.value = true;
  try {
    const res = await testProvider({
      protocol: apiProtocol.value,
      baseUrl: apiBaseUrl.value.trim(),
      model: apiModel.value.trim(),
      ...(apiKeyInput.value.trim() ? { apiKey: apiKeyInput.value.trim() } : {}),
    });
    if (workspace.value) {
      if (res.provider) workspace.value.provider = res.provider;
      if (res.models) workspace.value.models = res.models;
    }
    if (res.ok) {
      apiInfoKind.value = 'ok';
      apiInfo.value =
        res.latencyMs != null ? `连接成功 · 延迟 ${res.latencyMs} ms` : '连接成功，API 可用。';
    } else {
      apiInfoKind.value = 'error';
      apiInfo.value = [res.error || '连接失败。', res.hint].filter(Boolean).join(' ');
    }
  } catch (err) {
    apiInfoKind.value = 'error';
    apiInfo.value = err instanceof Error ? err.message : '连接测试失败。';
  } finally {
    apiTesting.value = false;
  }
}

function togglePlatform(event: Event) {
  if (!(event.currentTarget as HTMLDetailsElement).open) return;
  if (choice.value === 'offline') cli.value = undefined;
  else void refreshCli(false);
}

async function refreshCli(force = false) {
  if (checkingCli.value) return;
  const offline = choice.value === 'offline';
  checkingCli.value = true;
  cli.value = undefined;
  try {
    let response: Response;
    if (force) {
      try {
        response = await fetch('/api/matvenus/cli', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ force: true }),
        });
      } catch {
        response = await fetch('/api/platform/cli', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: '{}',
        });
      }
    } else {
      response = await fetch('/api/platform/cli', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
    }
    const data = (await response.json()) as CliState & { error?: string };
    if (!response.ok) throw new Error(data.error || '无法读取 CLI 状态');
    const { status, version } = data;
    cli.value = {
      status: Object.hasOwn(cliLabels, status) ? status : 'error',
      version: version && /^v?\d{1,4}(?:\.\d{1,4}){1,3}$/.test(version) ? version : undefined,
    };
  } catch {
    cli.value = { status: 'error' };
  } finally {
    if (!offline && choice.value === 'offline') cli.value = undefined;
    checkingCli.value = false;
  }
}

// The first file may stay the same while a lookup table is replaced. Use
// the same ordered identity as the Python workspace, including every file.
function turnFileKey(chat: Chat) {
  return chat.attachments?.map((f) => f.key).join(':') || chat.attachment?.key;
}

function workspaceKeys(chat: Chat) {
  if (chat.attachment && !['csv','tsv'].includes(chat.attachment.format)) return undefined;
  if (chat.attachment || chat.state.notebook || chat.turns.some(t => t.artifacts?.length))
    return (chat.attachments ?? []).map(f => f.key);
}

async function storeChat(silent = false, chat = current.value) {
  if (!chat || (!chat.turns.length && !workspaceKeys(chat)) || working.value) return;
  if (chat.expiredAttachments?.length)
    return showToast('请先恢复已失效的附件。已保存的工作区未被覆盖。');
  working.value = true;
  try {
    const { savedId, name, state, turns, summary, table, scope, attachment, requiresAttachment } = chat;
    const item = await saveHistory({
      id: savedId,
      workspaceKeys: workspaceKeys(chat),
      name: name || attachment?.filename || '未命名对话',
      title: name || attachment?.filename || '未命名对话',
      state,
      turns: turns.map(({liveSteps,liveStatus,thinking,...turn}) => ({...turn,streaming:false})),
      summary,
      table,
      scope,
      dataset: attachment?.filename || (courseActive.value ? 'GB1' : undefined),
      model: activeModelLabel.value,
      requiresAttachment: Boolean(attachment || requiresAttachment),
    });
    chat.savedId = item.id;
    chat.dirty = false;
    const existingIdx = saved.value.findIndex((s) => s.id === item.id);
    if (existingIdx >= 0) saved.value.splice(existingIdx, 1);
    saved.value.unshift(item);
    if (!silent) saving.value = '已保存，可从侧栏重新打开';
  } catch (e) {
    const msg = e instanceof Error ? e.message : '保存失败。';
    if (!silent) saving.value = msg;
    else showToast(msg);
  } finally {
    working.value = false;
  }
}

async function readSavedChat(id: string, draft = '') {
  const chat = restoreWorkspace(await openHistory(id), id, draft);
  if (chat.turns.some((t) => t.learned)) {
    const status = await postJson<{
      rules: { id: string; version: number; automatic?: boolean }[];
    }>('ask', { choice: 'offline', skillAction: { op: 'list' } }).catch(() => undefined);
    reconcileLearning(chat, status?.rules ?? []);
  }
  return chat;
}

async function loadChat(id: string) {
  if (working.value) return;
  const openIdx = chats.value.findIndex((c) => c.savedId === id);
  const opened = chats.value[openIdx];
  if (opened && (busy.value || opened.dirty || !opened.attachments?.length))
    return selectChat(openIdx);
  working.value = true;
  try {
    if (
      opened &&
      !opened.expiredAttachments?.length &&
      !(await expiredFiles(opened.attachments!)).length
    ) {
      selectChat(openIdx);
      return;
    }
    const restored = await readSavedChat(id, opened?.draft);
    if (opened) chats.value.splice(chats.value.indexOf(opened), 1, restored);
    else chats.value.unshift(restored);
    selectChat(chats.value.indexOf(restored));
  } catch {
    showToast('未能恢复这份本地对话。');
  } finally {
    working.value = false;
  }
}

function startRenameSaved(item: Saved) {
  editingSavedId.value = item.id;
  editingTitle.value = item.name;
}

async function commitRenameSaved(item: Saved) {
  const nextTitle = editingTitle.value.trim();
  editingSavedId.value = null;
  if (!nextTitle || nextTitle === item.name) return;
  try {
    const updated = await renameHistory(item.id, nextTitle);
    const idx = saved.value.findIndex((s) => s.id === item.id);
    if (idx >= 0) saved.value[idx] = updated;
    const open = chats.value.find((c) => c.savedId === item.id);
    if (open) open.name = updated.name;
  } catch (err) {
    showToast(err instanceof Error ? err.message : '重命名失败。');
  }
}

async function removeSaved(item: Saved) {
  try {
    await deleteHistory(item.id);
    saved.value = saved.value.filter((s) => s.id !== item.id);
    const open = chats.value.find((c) => c.savedId === item.id);
    if (open) open.savedId = undefined;
  } catch (err) {
    showToast(err instanceof Error ? err.message : '删除失败。');
  }
}

function handleKey(e: KeyboardEvent) {
  if (isImeKeyEvent(e)) return;
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    void ask(current.value?.draft ?? '');
  }
}

function hotkey(e: KeyboardEvent) {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'n' && !dialog.value?.open) {
    e.preventDefault();
    newChat();
  }
}

function reuseWorkspace() {
  const from = current.value;
  if (!from || busy.value) return;
  const {state, scope, table, summary, attachment, attachments} = structuredClone(toRaw(from));
  chats.value.unshift({state,scope,table,summary,attachment,attachments,turns:[],draft:'',name:'',dirty:true});
  index.value = 0;
  if (isNarrow.value) collapsed.value = true;
  nextTick(() => composerRef.value?.focus());
}

async function setFiles(chat: Chat, items: Attachment[]) {
  if (chat.expiredAttachments?.length) {
    // A newly selected file can share a name but have different data.
    // Leave the original saved workspace untouched.
    chat.savedId = undefined;
    chat.expiredAttachments = chat.expiredAttachments.filter((n) =>
      items.some((f) => f.filename === n && chat.attachments?.some((old) => old.key === f.key)),
    );
  }
  chat.attachments = items;
  chat.attachment = items[0];
  chat.state = structuredClone(toRaw(workspace.value!.state));
  chat.table = undefined;
  chat.summary = undefined;
  chat.scope = undefined;
  chat.requiresAttachment = false;
  chat.dirty = true;
  clearToast();
  if (
    !chat.expiredAttachments?.length &&
    workspace.value?.hasHistory &&
    (workspaceKeys(chat) || chat.savedId)
  ) {
    if (!items.length && !chat.turns.length && chat.savedId) {
      const item = saved.value.find(s => s.id === chat.savedId);
      if (item) await removeSaved(item);
    } else await storeChat(true,chat);
  }
}

async function attach(files?: FileList | File[] | null) {
  const chat = current.value;
  const list = Array.from(files ?? []);
  if (!chat || busy.value || !list.length) return;
  if (picker.value) picker.value.value = '';
  const previous = chat.attachments ?? [];
  const allTables = list.every(f => /\.(csv|tsv)$/i.test(f.name));
  if (!allTables && list.length > 1) return showToast('多选仅支持 CSV 和 TSV 表格。');
  const items = allTables ? previous.filter((f) => ['csv', 'tsv'].includes(f.format)) : [];
  uploading.value = true;
  try {
    const names = list.map((f) => f.name);
    if (
      items.length &&
      (chat.expiredAttachments?.length || items.some((f) => names.includes(f.filename)))
    ) {
      chat.expiredAttachments = await expiredFiles(items);
      if (
        chat.expiredAttachments.length &&
        chat.savedId &&
        !chat.dirty &&
        workspace.value?.hasHistory
      ) {
        const restored = await readSavedChat(chat.savedId, chat.draft).catch(() => undefined);
        if (restored?.attachments?.length) {
          chats.value.splice(chats.value.indexOf(chat), 1, restored);
          return showToast('已恢复本机保存的原附件和筛选。要分析新文件，请新建对话。');
        }
      }
    }
    const order = attachmentOrder(items, names, allTables ? (chat.expiredAttachments ?? []) : []);
    const byName = new Map(items.map((f) => [f.filename, f]));
    for (const file of list) {
      const response = await fetch('/api/files', {
        method: 'POST',
        headers: {'Content-Type':'application/octet-stream','X-File-Name':encodeURIComponent(file.name)},
        body: file,
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error);
      byName.set(file.name, { ...data, size: file.size });
    }
    await setFiles(
      chat,
      order.map((n) => byName.get(n)!),
    );
    nextTick(() => composerRef.value?.focus());
  } catch (e) {
    showToast(e instanceof Error ? e.message : '文件读取失败。');
  } finally {
    uploading.value = false;
  }
}

function onPaste(event: ClipboardEvent) {
  const files = event.clipboardData?.files;
  if (files && files.length > 0) {
    event.preventDefault();
    void attach(files);
  }
}

function onLabDragEnter(event: DragEvent) {
  if (!event.dataTransfer?.types?.includes('Files')) return;
  dragDepth++;
  dragging.value = true;
}
function onLabDragLeave() {
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) dragging.value = false;
}
function onLabDrop(event: DragEvent) {
  dragDepth = 0;
  dragging.value = false;
  if (event.dataTransfer?.files?.length) {
    void attach(event.dataTransfer.files);
  }
}

function stopActiveTurn() {
  const controller = activeController.value;
  const reqId = activeRequestId.value;
  if (!controller) return;
  controller.abort();
  void abortAsk(reqId || undefined);
}

function handleScopeRemove(filterIndex: number) {
  const filter = activeScope.value?.filters[filterIndex];
  const label = filter?.label ? `移除筛选条件「${filter.label}」` : '移除该筛选条件';
  void ask(label, false, { type: 'removeFilter', index: filterIndex });
}

function handleScopeReset() {
  void ask('取消筛选，恢复全部记录', false, { type: 'reset' });
}

function applyCorrection() {
  const match = suggestion.value;
  if (!match || !current.value) return;
  const text = current.value.draft;
  void ask(text, false, correctionAction(match.index, text), match.label);
}

const undoing = ref(false);
async function undoLearning(row: Turn) {
  const chat = current.value;
  if (!chat || !row.learned || undoing.value || !workspace.value) return;
  const { id, version } = row.learned;
  undoing.value = true;
  try {
    workspace.value.learning = await postJson<LearningStatus>('ask', {
      choice: 'offline', skillAction: { op: 'undo', id, version },
    });
    delete row.learned;
    const updateSaved = chat.savedId && !chat.dirty;
    chat.dirty = true;
    showToast('已撤销这条自动学习的经验。');
    if (updateSaved) await storeChat(true, chat);
  } catch (error) {
    showToast(error instanceof Error ? error.message : '撤销失败，请查看经验库。');
  } finally {
    undoing.value = false;
  }
}

function editAndResend(text: string) {
  const chat = current.value;
  if (!chat) return;
  chat.draft = text;
  nextTick(() => {
    adjustTextareaHeight();
    composerRef.value?.focus();
  });
}

function correctTurn(row: Turn) {
  const chat = current.value;
  if (!chat || row.localFile !== turnFileKey(chat)) {
    showToast('这条回答使用的附件与当前不同。请在原对话纠正，或在当前数据上重新提问。');
    return;
  }
  void learningPanel.value?.open(row);
}

function retryTurn(row: Turn, forceOffline = false) {
  const chat = current.value;
  if (!chat) return;
  if (row.scopeAction) {
    const action = replayScopeAction(row, chat.state);
    if (!action || row.localFile !== turnFileKey(chat)) {
      showToast('原筛选条件已移除或数据已更换，当前范围未改变。');
      return;
    }
    void ask(row.text, true, action);
    return;
  }
  // Older saved turns have the label but no structured action. Never parse its
  // comparison sign as a new condition.
  if (/^移除筛选条件「.*」$/.test(row.text)) {
    showToast('旧记录没有保存移除操作，请在当前范围栏选择要移除的条件。');
    return;
  }
  if (forceOffline) choice.value = 'offline';
  void ask(row.text, forceOffline);
}

function canSubmitEsmfold(row: Turn) {
  return (
    !row.jobId &&
    !row.streaming &&
    choice.value !== 'offline' &&
    Boolean(row.referenceSequence || row.state?.research?.id)
  );
}

async function submitEsmfoldForTurn(row: Turn) {
  if (row.submittingJob || row.jobId || busy.value) return;
  const accession = row.state?.research?.id;
  const sequence = row.referenceSequence;
  if (!accession && !sequence) return;
  row.submittingJob = true;
  clearToast();
  try {
    const requestId = uuid();
    const res = await submitEsmfold({
      accession,
      sequence,
      label: accession || undefined,
      requestId,
    });
    row.jobId = res.jobId;
    row.jobStatus = res.status ? `任务已提交（${res.status}）` : '任务已提交';
    if (res.referenceSequence && !row.referenceSequence) {
      row.referenceSequence = res.referenceSequence;
    }
    if (res.trace?.length) {
      row.trace = [...(row.trace || []), ...res.trace];
    }
    const chat = current.value;
    if (chat) {
      chat.dirty = true;
      if (chat.savedId && workspace.value?.hasHistory) void storeChat(true);
    }
  } catch (e) {
    showToast(e instanceof Error ? e.message : 'ESMFold2 任务提交失败。');
  } finally {
    row.submittingJob = false;
  }
}

async function checkJob(row: Turn) {
  if (!row.jobId || row.checkingJob || busy.value) return;
  row.checkingJob = true;
  try {
    const result = await postJson<Reply>('ask', {
      text: 'MatVenus CLI 查询任务状态 ' + row.jobId,
      choice: 'web',
      useModel: false,
    });
    row.jobStatus = result.answer;
  } catch (e) {
    showToast(e instanceof Error ? e.message : '任务状态暂不可用。');
  } finally {
    row.checkingJob = false;
  }
}

async function ask(text: string, local = false, scopeAction?: ScopeAction, recalledFilter?: string) {
  const chat = current.value;
  if (!chat || !text.trim() || busy.value) return;
  if (/(?:mvk_|sk-|Bearer\s+)[\w-]{8,}/i.test(text)) {
    showToast('请勿在对话中输入密钥。');
    return;
  }
  closeMenu();
  clearToast();
  const trimmed = text.trim();
  if (chat.expiredAttachments?.length)
    return showToast('请先重新添加失效附件，或从“已保存在本机”恢复原会话。');
  const effectiveChoice: ModelChoice = local ? 'offline' : choice.value;
  const useModel = !local && ['llm', 'custom', 'pro', 'flash'].includes(effectiveChoice);
  if (!useModel && !scopeAction && (chat.attachments?.length ?? 0) > 1 && !chat.state.notebook) {
    showToast('联合分析需要使用在线模型，请在左下角选择模型后发送。');
    return;
  }
  if (!local && (!scopeAction || recalledFilter) && chat.draft.trim() === trimmed) chat.draft = '';
  nextTick(() => {
    adjustTextareaHeight();
    composerRef.value?.focus();
  });

  if (!chat.name) {
    const firstLine = trimmed.split('\n')[0]!.trim();
    const clause = firstLine.match(/^(.{8,32}?)[，。？！]/u);
    chat.name = clause?.[1] || firstLine.slice(0, 48);
  }

  const localFile = turnFileKey(chat);
  const history = chat.turns
    .filter(
      (t) =>
        t.answer &&
        !t.error &&
        !t.partial &&
        t.localFile === localFile &&
        !t.trace?.some((call) => call.tool === 'lookup_rows'),
    )
    .slice(-8)
    .flatMap((t) => {
      const notes = [
        t.referenceSequence ? `[已获取参考序列，共 ${t.referenceSequence.length} aa]` : '',
        t.jobId ? `[已提交 ESMFold2 任务 ${t.jobId}${t.jobStatus ? '：' + t.jobStatus : ''}]` : '',
      ]
        .filter(Boolean)
        .join(' ');
      const assistantText = [t.answer!.slice(0, 1800), notes].filter(Boolean).join('\n');
      return [
        { role: 'user' as const, text: t.text },
        { role: 'assistant' as const, text: assistantText.slice(0, 2000), offlineTable: !!(t.offline && t.table) },
      ];
    });

  const requestId = uuid();

  const turn: Turn = {
    id: requestId,
    text: trimmed,
    time: new Date().toISOString(),
    before: structuredClone(toRaw(chat.state)),
    scopeAction,
    localFile,
    offline: !useModel,
    streaming: true,
    liveStatus: {
      stage: 'thinking',
      label: useModel ? '正在连接模型思考…' : effectiveChoice === 'web' ? '正在查询公开数据库…' : '正在本地计算…',
    },
    liveSteps: [],
    mode: local ? '本地规则' : activeModelLabel.value,
  };
  chat.turns.push(turn);
  const row = chat.turns.at(-1)!;
  const start = performance.now();

  const controller = new AbortController();
  activeController.value = controller;
  activeRequestId.value = requestId;
  runningChat.value = chat;
  startElapsedTimer(start);
  scrollToBottom(true);

  const payload = {
    text: trimmed,
    previousRequestId:
      chat.turns.at(-2)?.localFile === localFile ? chat.turns.at(-2)?.id : undefined,
    state: chat.state,
    attachment: chat.attachment?.key,
    attachments: chat.attachments?.map(f => f.key),
    history: useModel ? history : [],
    useModel,
    choice: local ? ('offline' as ModelChoice) : effectiveChoice,
    requestId,
    allowWebWithFile: allowWebWithFile.value || undefined,
    scopeAction,
  };

  try {
    let result: Reply;
    if (useModel) {
      result = await askStream(
        payload,
        {
          onMeta(meta) {
            if (meta.mode) row.mode = meta.mode;
          },
          onStatus(status) {
            row.liveStatus = status;
          },
          onArtifacts(items) {
            const results = [...(row.artifacts ?? [])];
            for (const item of items) {
              const index = results.findIndex(
                (a) => a.name === item.name && a.type === item.type && (a.type === 'file' || a.type === 'image')
              );
              if (index < 0) results.push(item);
              else results[index] = item;
            }
            row.artifacts = results;
            scrollToBottom();
          },
          onToolStart(ev) {
            row.liveStatus = {
              stage: 'tool',
              label: `正在调用 ${ev.title || ev.name || '工具'}…`,
            };
            const steps = row.liveSteps ?? (row.liveSteps = []);
            steps.push({
              id: ev.id,
              tool: ev.name || 'tool',
              name: ev.name,
              title: ev.title || ev.name || '工具调用',
              status: 'running',
              args: ev.args,
            });
            scrollToBottom();
          },
          onToolEnd(ev) {
            const steps = row.liveSteps ?? [];
            const match =
              (ev.id && steps.find((s) => s.id === ev.id)) ||
              steps.findLast((s) => s.status === 'running' && (s.name === ev.name || s.tool === ev.name));
            if (match) {
              match.status = ev.ok === false ? 'error' : 'ok';
              match.summary = ev.summary;
              match.durationMs = ev.durationMs;
            }
          },
          onThinkingDelta(delta) {
            row.liveStatus = { stage: 'thinking', label: '深度思考中…' };
            row.thinking = (row.thinking || '') + delta;
            scrollToBottom();
          },
          onTextDelta(delta) {
            row.liveStatus = { stage: 'writing', label: '正在生成回答…' };
            row.answer = (row.answer || '') + delta;
            scrollToBottom();
          },
        },
        controller.signal,
      );
    } else {
      result = await askJson(payload, controller.signal);
    }

    const streamedThinking = row.thinking;
    Object.assign(row, result);
    if (result.learning && workspace.value) workspace.value.learning = result.learning;
    if (recalledFilter) row.notice = `已采用上次纠正，移除筛选条件「${recalledFilter}」。`;
    if (!row.thinking && streamedThinking) row.thinking = streamedThinking;
    chat.state = result.state;
    if (result.state.notebook || (!result.preview && result.scope?.activeRows === 0)) {
      chat.table = undefined;
      chat.summary = undefined;
    }
    if (result.scope && !result.preview) {
      chat.scope = result.scope;
    }
    if (!result.preview && result.summary && result.trace?.some((c) => c.tool === 'summarize_data')) {
      chat.summary = result.summary;
      chat.table = undefined;
    }
    if (result.activeTable) {
      chat.table = result.activeTable;
      chat.summary = undefined;
    }
    if (result.preview && !chat.table && result.trace?.some((c) => c.tool === 'audit_table')) {
      chat.table = result.table;
    }
    delete row.activeTable;
    chat.dirty = true;

  } catch (err) {
    const apiErr = err instanceof ApiError ? err : undefined;
    const isAborted =
      Boolean(apiErr?.aborted) ||
      controller.signal.aborted ||
      (err instanceof DOMException && err.name === 'AbortError');
    if (isAborted) {
      row.aborted = true;
      if (!row.answer) {
        row.error = '已手动停止本轮生成。';
      } else {
        row.notice = '已手动停止，以上为已生成内容。';
      }
    } else {
      row.error = err instanceof Error ? err.message : '未完成本轮请求。';
      row.errorHint = apiErr?.hint;
      row.errorCode = apiErr?.code;
      if (chat.attachments?.length && row.error.includes('附件已失效')) {
        const files = chat.attachments;
        chat.expiredAttachments = await expiredFiles(files).catch(() =>
          files.map((f) => f.filename),
        );
        row.errorHint = chat.savedId
          ? '从“已保存在本机”重开原会话，或重新选择失效的附件。'
          : '请重新选择失效的同名附件。重新添加后再设置筛选。';
      }
    }
    row.state = chat.state;
    row.trace = row.trace?.length ? row.trace : row.liveSteps?.length ? row.liveSteps : [];
  } finally {
    row.streaming = false;
    row.liveStatus = undefined;
    row.elapsedMs = row.elapsedMs ?? Math.round(performance.now() - start);
    stopElapsedTimer();
    activeController.value = null;
    activeRequestId.value = '';
    if (
      !chat.expiredAttachments?.length &&
      workspace.value?.hasHistory &&
      (chat.savedId || workspaceKeys(chat))
    ) {
      chat.dirty = true;
      await storeChat(true,chat);
    }
    runningChat.value = null;
    scrollToBottom();
  }
}

function saveBlob(name: string, value: string, type: string) {
  const link = document.createElement('a');
  link.download = name;
  link.href = URL.createObjectURL(new Blob([value], { type }));
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
  closeMenu();
}

function json() {
  const example = messages.value.some((t) =>
    t.trace?.some((c) =>
      ['summarize_data', 'make_report', 'show_reference', 'audit_data'].includes(c.tool),
    ),
  );
  const last = messages.value.findLast(
    (t) => t.structure || t.trace?.some((c) => c.tool === 'show_reference'),
  );
  saveBlob(
    'Protein-code-session.json',
    sessionJson({
      dataset:
        current.value?.attachment?.filename ??
        (example ? exampleData.file : messages.value.findLast((t) => t.sourceName)?.sourceName),
      structure:
        last?.structure?.id ?? (last ? exampleData.pdb + ' ' + exampleData.chain : undefined),
      state: current.value?.state,
      turns: messages.value,
    }),
    'application/json',
  );
}

function replyText(t: Turn) {
  return [
    t.partial ? t.notice : undefined,
    t.answer || t.error,
    t.jobStatus,
    t.referenceSequence ? '```text\n' + t.referenceSequence.match(/.{1,60}/g)?.join('\n') + '\n```' : '',
  ].filter(Boolean).join('\n\n');
}

function markdown() {
  const text = messages.value.map((t) =>
    [
      '## ' + t.text,
      replyText(t),
      t.structure?.url ? '[' + t.structure.id + '](' + t.structure.url + ')' : '',
    ]
      .filter(Boolean)
      .join('\n\n'),
  );
  saveBlob('Protein-code.md', text.join('\n\n'), 'text/markdown');
}

function csv() {
  if (current.value?.table) {
    saveBlob('Protein-code-statistics.csv', figureCsv(current.value.table), 'text/csv;charset=utf-8');
    return;
  }
  const rows =
    current.value?.summary?.groups.map((g) =>
      [g.n, g.count, g.mean, g.median, g.zeroCount].join(','),
    ) ?? [];
  saveBlob(
    'Protein-code-groups.csv',
    ['n_mutations,count,mean,median,zeroCount', ...rows].join('\r\n'),
    'text/csv',
  );
}

function displayModeName(mode?: string) {
  if (!mode) return '正在处理';
  return mode.replaceAll('-', ' ');
}

function modeBadgeText(kind: ModelOption['kind']) {
  if (kind === 'offline') return '本机离线';
  if (kind === 'web') return '联网检索';
  return '在线大模型';
}

onMounted(async () => {
  syncViewport();
  window.addEventListener('resize', syncViewport);
  document.addEventListener('fullscreenchange', syncViewport);
  window.addEventListener('keydown', hotkey);
  try {
    const res = await fetch('/api/workspace');
    if (!res.ok) throw new Error();
    workspace.value = await res.json();
    const configuredLlm = workspace.value?.models?.find((m) => m.kind === 'llm' && m.id !== 'flash' && m.available);
    choice.value = workspace.value?.provider?.configured || configuredLlm ? (configuredLlm?.id || 'llm') : 'offline';
    newChat();
    if (workspace.value?.hasHistory) {
      saved.value = await listHistory().catch(() => [] as Saved[]);
      const latest = saved.value.find(item => item.hasWorkspace);
      if (latest) await loadChat(latest.id);
    }
  } catch {
    showToast('未能载入本地数据，请检查安装包。');
  }
});

onUnmounted(() => {
  stopElapsedTimer();
  clearTimeout(toastTimer);
  window.removeEventListener('resize', syncViewport);
  document.removeEventListener('fullscreenchange', syncViewport);
  window.removeEventListener('keydown', hotkey);
});
</script>

<template>
  <div
    id="lab"
    :class="{
      collapsed,
      'is-narrow': isNarrow,
      'is-electron-mac': isElectronMac && !isFullscreen,
      'is-dragging': dragging,
    }"
    @dragenter.prevent="onLabDragEnter"
    @dragover.prevent
    @dragleave="onLabDragLeave"
    @drop.prevent="onLabDrop"
  >
    <div v-if="isNarrow && !collapsed" class="drawer-scrim" @click="collapsed = true" />

    <aside v-show="!collapsed" class="navigation">
      <div class="nativebar">
        <div class="brand-mini">
          <img :src="mark" width="20" height="20" alt="" />
          <span>Protein code</span>
        </div>
        <IconButton label="收起侧栏" tooltip="收起侧栏" @click="collapsed = true">
          <Icon name="panel-collapse" size="lg" />
        </IconButton>
      </div>

      <button class="newchat" @click="newChat">
        <Icon name="chat-new" size="lg" />新对话<kbd>⌘ N</kbd>
      </button>

      <div class="navlabel">本次会话</div>
      <div class="sessions">
        <div
          v-for="(chat, i) of chats"
          :key="i"
          class="session-row"
          :class="{ selected: i === index }"
        >
          <button class="session-main" :class="{ selected: i === index }" @click="selectChat(i)">
            <Icon name="message" size="sm" />
            <div class="session-info">
              <span class="session-name">{{ chat.name || '新对话' }}</span>
              <span v-if="chat.turns.length || chat.attachment" class="session-sub">
                <template v-if="chat.attachment">{{ chat.attachment.filename }} · </template>{{ chat.turns.length }} 轮
                <template v-if="chat.savedId && !chat.dirty"> · 已保存</template>
              </span>
            </div>
          </button>
        </div>
      </div>

      <template v-if="saved.length">
        <div class="navlabel">已保存在本机</div>
        <div class="sessions saved-sessions">
          <div v-for="item in saved" :key="item.id" class="session-row">
            <template v-if="editingSavedId === item.id">
              <input
                v-model="editingTitle"
                class="session-rename-input"
                aria-label="重命名对话"
                @keydown.enter.prevent="commitRenameSaved(item)"
                @keydown.escape="editingSavedId = null"
                @blur="commitRenameSaved(item)"
              />
            </template>
            <template v-else>
              <button
                class="session-main"
                :class="{ selected: current?.savedId === item.id }"
                :disabled="working"
                :title="new Date(item.time).toLocaleString()"
                @click="loadChat(item.id)"
              >
                <Icon name="file-text" size="sm" />
                <div class="session-info">
                  <span class="session-name">{{ item.name }}</span>
                  <span class="session-sub">
                    {{ formatRelativeTime(item.updatedAt || item.time) }}
                    <template v-if="item.dataset"> · {{ item.dataset }}</template>
                    <template v-if="item.messageCount"> · {{ item.messageCount }} 轮</template>
                  </span>
                </div>
              </button>
              <div class="session-ops">
                <IconButton
                  size="xs"
                  label="重命名"
                  tooltip="重命名"
                  @click.stop="startRenameSaved(item)"
                >
                  <Icon name="pencil" size="sm" />
                </IconButton>
                <IconButton
                  size="xs"
                  tone="danger"
                  label="删除记录"
                  tooltip="删除"
                  @click.stop="removeSaved(item)"
                >
                  <Icon name="trash" size="sm" />
                </IconButton>
              </div>
            </template>
          </div>
        </div>
      </template>
    </aside>

    <main v-if="current" class="conversation" :class="{ home: first }">
      <div class="titlebar">
        <IconButton
          v-if="collapsed"
          label="展开侧栏"
          tooltip="展开侧栏"
          @click="collapsed = false"
        >
          <Icon name="panel-expand" size="lg" />
        </IconButton>
        <h1 v-if="!first" :title="smartTitle">{{ smartTitle }}</h1>
        <div class="title-actions">
          <button v-if="current.attachment || current.state.notebook" type="button" class="title-pill-btn"
            :disabled="busy" @click="reuseWorkspace" title="保留数据和当前选区，开启独立对话">复用工作区</button>
          <button v-if="workspace?.learning" class="title-pill-btn" type="button"
            :disabled="busy" @click="learningPanel?.open()">
            Skill 自适应 · {{ workspace.learning.enabled ? workspace.learning.count + (workspace.learning.skillCount || 0) : '关' }}
          </button>
          <button
            v-if="!first && workspace?.hasHistory"
            type="button"
            class="title-pill-btn"
            :class="{ saved: current.savedId && !current.dirty }"
            :disabled="busy"
            @click="storeChat(false)"
          >
            <Icon :name="current.savedId && !current.dirty ? 'check' : 'bookmark'" size="sm" />
            <span>{{ current.savedId && !current.dirty ? '已保存' : '保存' }}</span>
          </button>
          <IconButton
            :label="themeLabel"
            :tooltip="themeLabel"
            @click="cycleTheme"
          >
            <Icon :name="themeIcon" size="md" />
          </IconButton>
          <IconButton id="new" label="新对话" tooltip="新对话 (⌘N)" @click="newChat">
            <Icon name="chat-new" size="lg" />
          </IconButton>
          <IconButton
            v-if="!first"
            id="export"
            label="导出"
            tooltip="导出与保存"
            @click="openMenu('export')"
          >
            <Icon name="download" size="lg" />
          </IconButton>
        </div>
      </div>

      <section
        v-if="!first"
        :key="current.turns[0]?.time"
        ref="thread"
        id="messages"
        aria-live="polite"
        @scroll.passive="onThreadScroll"
      >
        <article v-for="(row, i) of messages" :key="row.id || i">
          <div class="question-wrap">
            <div class="question">{{ row.text }}</div>
            <div class="question-actions">
              <CopyButton :text="row.text" label="复制问题" />
              <IconButton
                size="sm"
                label="编辑重发"
                tooltip="编辑重发"
                @click="editAndResend(row.text)"
              >
                <Icon name="pencil" size="sm" />
              </IconButton>
            </div>
          </div>

          <div class="author">
            <img :src="mark" width="22" height="22" alt="Protein code" />
            <span class="author-name">{{
              row.error ? '请求未完成' : displayModeName(row.mode)
            }}</span>
            <span v-if="row.preview" class="preview-badge">临时预览 · 未修改当前范围</span>
            <Spinner v-if="row.streaming" size="sm" label="正在处理" />
          </div>

          <div v-if="row.streaming" class="live-status" role="status">
            <div class="live-status-head">
              <span class="live-pulse" />
              <span class="live-label">{{ row.liveStatus?.label || '正在处理…' }}</span>
              <span class="live-clock">{{ (liveElapsedMs / 1000).toFixed(1) }}s</span>
            </div>
            <div v-if="row.liveSteps?.length" class="live-steps">
              <span
                v-for="(st, si) in row.liveSteps"
                :key="st.id || si"
                class="live-step-pill"
                :class="st.status"
              >
                <Spinner v-if="st.status === 'running'" size="xs" label="工具运行中" />
                <Icon v-else :name="st.status === 'error' ? 'alert-circle' : 'check'" size="sm" />
                {{ st.title }}
                <template v-if="st.durationMs != null"> · {{ formatElapsed(st.durationMs) }}</template>
              </span>
            </div>
            <details v-if="row.thinking" class="live-thinking">
              <summary><Icon name="thinking" size="sm" />实时思考过程</summary>
              <p>{{ row.thinking }}</p>
            </details>
          </div>

          <ProcessTrace
            v-if="!row.streaming && (row.trace?.length || row.thinking)"
            :trace="row.trace || []"
            :thinking="row.thinking"
            :elapsed-ms="row.elapsedMs"
          />

          <p v-if="row.notice" class="notice">
            <Icon name="info" size="sm" />{{ row.notice }}
          </p>

          <div v-if="row.error" class="error-card">
            <div class="error">{{ row.error }}</div>
            <p v-if="row.errorHint" class="error-hint">{{ row.errorHint }}</p>
            <div class="error-actions">
              <button type="button" class="err-btn primary" :disabled="busy" @click="retryTurn(row)">
                <Icon name="refresh" size="sm" />重试
              </button>
              <button type="button" class="err-btn" @click="editAndResend(row.text)">
                <Icon name="pencil" size="sm" />编辑重发
              </button>
              <button
                v-if="!row.offline"
                type="button"
                class="err-btn"
                @click="openMenu('model', true)"
              >
                <Icon name="key" size="sm" />打开 API 设置
              </button>
              <button
                v-if="!row.offline"
                type="button"
                class="err-btn"
                :disabled="busy"
                @click="retryTurn(row, true)"
              >
                <Icon name="shield-check" size="sm" />切到离线工具并重试
              </button>
            </div>
          </div>

          <RichText v-if="row.answer" :text="row.answer" :streaming="row.streaming" class="answer" />

          <div v-if="row.jobId" class="job-receipt">
            <div class="job-receipt-head">
              <span class="job-badge">MatVenus ESMFold2</span>
              <code class="job-id" :title="row.jobId">{{ row.jobId }}</code>
              <button
                type="button"
                class="job-check-btn"
                :disabled="busy || row.checkingJob || choice === 'offline'"
                @click="checkJob(row)"
              >
                <Spinner v-if="row.checkingJob" size="xs" label="查询中" />
                <Icon v-else name="refresh" size="sm" />
                <span>{{ row.checkingJob ? '查询中…' : '查询任务状态' }}</span>
              </button>
            </div>
            <p v-if="row.jobStatus" class="job-status" role="status">{{ row.jobStatus }}</p>
          </div>

          <div v-if="row.referenceSequence" class="reference-sequence">
            <div>
              <span>UniProt 参考序列（{{ row.referenceSequence.length }} aa）</span>
              <div class="ref-seq-actions">
                <CopyButton :text="row.referenceSequence" label="复制序列" />
                <button
                  v-if="canSubmitEsmfold(row)"
                  type="button"
                  class="esmfold-btn"
                  :disabled="busy || row.submittingJob"
                  @click="submitEsmfoldForTurn(row)"
                >
                  <Spinner v-if="row.submittingJob" size="xs" label="正在提交" />
                  <Icon v-else name="rocket" size="sm" />
                  <span>{{ row.submittingJob ? '正在提交…' : '提交 ESMFold2 预测' }}</span>
                </button>
              </div>
            </div>
            <pre tabindex="0" aria-label="完整参考序列">{{ row.referenceSequence }}</pre>
          </div>

          <div v-else-if="canSubmitEsmfold(row)" class="esmfold-bar">
            <button
              type="button"
              class="esmfold-btn"
              :disabled="busy || row.submittingJob"
              @click="submitEsmfoldForTurn(row)"
            >
              <Spinner v-if="row.submittingJob" size="xs" label="正在提交" />
              <Icon v-else name="rocket" size="sm" />
              <span>{{ row.submittingJob ? '正在提交…' : `提交 ${row.state?.research?.id} 的 ESMFold2 预测` }}</span>
            </button>
          </div>

          <RowsTable v-if="row.rowsResult" :result="row.rowsResult" class="card-breakout" />
          <ResearchResults v-if="row.structure" :structure="row.structure" class="card-breakout" />
          <DataFigure v-if="row.table" :table="row.table" class="card-breakout" />

          <AnalysisResults v-if="row.artifacts?.length" :items="row.artifacts" />
          <template v-if="row.summary && row.state">
            <CourseResults
              v-if="row.displaySummary"
              tab="analysis"
              :state="row.state"
              :summary="row.summary"
              class="card-breakout"
            />
            <CourseResults
              v-if="row.trace?.some((call) => call.tool === 'show_reference')"
              tab="structure"
              :state="row.state"
              :summary="row.summary"
              class="card-breakout"
            />
          </template>

          <details
            v-for="report in reportsForTurn(row)"
            :key="report.step"
            class="report-preview"
            open
          >
            <summary>
              <Icon name="file-text" size="sm" />
              <span
                >分析报告预览{{ report.suffix
                }}<template v-if="report.suffix"> · 第 {{ report.step }} 步</template></span
              >
              <Icon name="chevron-down" size="sm" class="report-chevron" />
            </summary>
            <RichText :text="report.markdown" />
            <div class="report-actions">
              <CopyButton :text="report.markdown" :label="'复制报告 Markdown' + report.suffix" />
              <button
                type="button"
                class="report"
                @click="saveBlob(report.filename, report.markdown, 'text/markdown')"
              >
                <Icon name="download" size="sm" />保存 Markdown 报告{{ report.suffix }}
              </button>
            </div>
          </details>

          <div v-if="row.createdSkill || row.appliedWorkflow" class="filter-memory" role="status">
            <span>{{ row.createdSkill ? '已创建 Skill' : '已运行 Skill' }}「{{ (row.createdSkill || row.appliedWorkflow)?.name }}」
              · {{ row.trace?.length }} 次工具调用</span>
            <button class="attach-mini-btn" type="button" :disabled="busy" @click="learningPanel?.open()">管理技能</button>
          </div>
          <div v-if="row.learned" class="filter-memory" role="status">
            <span>已自动学会「{{ row.learned.trigger }}」 → {{ row.learned.command || '在线提示' }}
              · {{ row.learned.skill }}{{ row.learned.distilled ? ' · 模型提炼' : '' }}</span>
            <button class="attach-mini-btn" type="button" :disabled="busy || undoing" @click="undoLearning(row)">
              撤销学习
            </button>
          </div>
          <div v-if="row.appliedSkills?.length" class="filter-memory">
            <span>已引用经验</span>
            <span v-for="item in row.appliedSkills" :key="item.id">
              {{ item.skill }} v{{ item.version }}{{ item.command ? ' · ' + item.command : '' }}
            </span>
          </div>
          <div v-if="(row.answer || row.error) && !row.streaming" class="response-actions">
            <CopyButton v-if="row.answer" :text="row.answer" label="复制回复" />
            <IconButton
              v-if="row.answer && !row.jobId"
              size="sm"
              label="重新生成"
              tooltip="重新生成"
              :disabled="busy"
              @click="retryTurn(row)"
            >
              <Icon name="refresh" size="sm" />
            </IconButton>
            <button
              v-if="workspace?.learning?.enabled && !row.aborted"
              type="button"
              class="attach-mini-btn"
              :disabled="busy"
              @click="correctTurn(row)"
            >
              纠正回答
            </button>
            <button v-if="workspace?.learning?.enabled && row.skillCandidate && !row.aborted && !row.error"
              type="button" class="attach-mini-btn" :disabled="busy" @click="learningPanel?.compose(row)">
              创建 Skill
            </button>
            <span v-if="row.elapsedMs != null" class="meta-chip">
              <Icon name="clock" size="sm" />{{ formatElapsed(row.elapsedMs) }}
            </span>
            <span v-if="row.usage" class="usage">
              {{ row.usage.total.toLocaleString() }} tokens
            </span>
          </div>
        </article>
      </section>

      <div class="prompt-block">
        <Transition name="fade-up">
          <button
            v-if="showJumpBottom"
            type="button"
            class="jump-bottom"
            aria-label="回到底部"
            @click="scrollToBottom(true)"
          >
            <Icon name="arrow-down" size="sm" />回到底部
          </button>
        </Transition>

        <div v-if="first" class="hero-block">
          <div class="hero">
            <img :src="mark" width="48" height="48" alt="" />
            <h2>Protein code</h2>
          </div>
          <div class="hero-status">
            <button type="button" class="status-pill" @click="openMenu('model')">
              <span
                class="status-dot"
                :class="
                  activeModelKind === 'offline'
                    ? 'local'
                    : activeModelKind === 'web'
                      ? 'web'
                      : 'online'
                "
              />
              <span>{{ activeModelLabel }}</span>
              <span class="status-tag">{{ modeBadgeText(activeModelKind) }}</span>
            </button>
            <button
              v-if="!workspace?.provider?.configured"
              type="button"
              class="status-pill config-api-pill"
              @click="openMenu('model', true)"
            >
              <Icon name="key" size="sm" />
              <span>配置模型 API</span>
            </button>
          </div>
        </div>

        <p v-if="current.expiredAttachments?.length" class="notice">
          <Icon name="info" size="sm" />附件已失效，请重新添加
          {{ current.expiredAttachments.join('、') }}。
          <template v-if="current.savedId">也可从“已保存在本机”恢复原会话。</template>
        </p>
        <p v-else-if="current.requiresAttachment" class="notice">
          <Icon name="info" size="sm" />已恢复历史结果。重新添加原文件后可继续表格分析，或直接开始新查询。
        </p>

        <ScopeBar
          v-if="activeScope && !first"
          :scope="activeScope"
          :busy="busy"
          :is-gb1="isGb1Context"
          @remove-filter="handleScopeRemove"
          @reset-scope="handleScopeReset"
          @quick-prompt="(t) => ask(t)"
        />

        <div class="inputbox">
          <input
            ref="picker"
            type="file" multiple
            hidden
            accept=".pdb,.cif,.mmcif,.csv,.tsv,.txt,.md,.json,.fasta,.fa"
            @change="attach(picker?.files)"
          />

          <div v-if="current.attachment" class="attachment" style="justify-content: flex-start">
            <span v-for="file in current.attachments" :key="file.key" class="attach-chip">
              <Icon name="file-text" size="sm" />
              <span class="attach-name">{{ file.filename }}</span>
              <IconButton
                size="xs"
                label="移除附件"
                :disabled="busy"
                @click="setFiles(current, current.attachments!.filter(f => f.key !== file.key))"
              >
                <Icon name="close" size="sm" />
              </IconButton>
            </span>

            <div class="attach-privacy" style="margin-left:auto">
              <template v-if="['offline', 'web'].includes(choice)">
                <Icon name="shield-check" size="sm" />
                <small>{{ (current.attachments?.length ?? 0) > 1 ? '联合分析请选择在线模型' : '仅本机处理' }}</small>
              </template>
              <template v-else>
                <small>模型可见列名、代码及运行输出</small>
                <button
                  type="button"
                  class="attach-mini-btn"
                  @click="choice = 'offline'"
                >
                  切到离线
                </button>
                <label class="attach-toggle">
                  <input v-model="allowWebWithFile" type="checkbox" />
                  <span>允许公开库检索</span>
                </label>
              </template>
            </div>
          </div>

          <div v-if="suggestion" class="filter-memory" role="status">
            <span>上次纠正 · 移除「{{ suggestion.label }}」</span>
            <button type="button" class="attach-mini-btn" @click="applyCorrection">采用并发送</button>
          </div>
          <div v-else-if="correction && !current.draft" class="filter-memory">
            <span>下次遇到「{{ correction.text }}」时，建议移除「{{ correction.label }}」？</span>
            <button type="button" class="attach-mini-btn" @click="filterMemory = correction">
              记住纠正
            </button>
          </div>
          <textarea
            ref="composerRef"
            v-model="current.draft"
            class="composer-input"
            :rows="first ? 2 : 1"
            maxlength="8000"
            aria-label="发送消息给 Protein code"
            :placeholder="
              (current.attachments?.length ?? 0) > 1 ? '描述你想如何关联、比较或汇总这些表格…' : current.attachment
                ? `针对 ${current.attachment.filename} 提问，例如“按类别分组统计并画箱线图”…`
                : '输入突变分析、图表绘制、3D 结构标记或 UniProt / PDB 查询…'
            "
            @input="adjustTextareaHeight"
            @keydown="handleKey"
            @paste="onPaste"
          />

          <div class="toolbar">
            <IconButton
              label="添加附件"
              tooltip="添加 CSV / TSV / PDB / CIF / FASTA / TXT"
              :disabled="busy"
              @click="picker?.click()"
            >
              <Icon name="attachment" size="lg" />
            </IconButton>
            <button id="settings" type="button" @click="openMenu('model')">
              <i
                class="mode-dot"
                :class="activeModelKind"
                aria-hidden="true"
              />
              <Icon name="model" size="sm" />{{ activeModelLabel }}<Icon name="chevron-down" size="sm" />
            </button>
            <button
              v-if="canLearn && filterMemory"
              type="button"
              aria-label="忘记纠正"
              :title="`本窗口记住了「${filterMemory.text}」对应移除「${filterMemory.label}」`"
              @click="filterMemory = undefined"
            >
              已记住 1 条 · 忘记纠正
            </button>
            <span v-if="current.draft.length > 6000" class="char-counter">
              {{ current.draft.length }} / 8000
            </span>
            <button
              v-if="isCurrentRunning"
              id="stop"
              type="button"
              class="stop-btn"
              aria-label="停止生成"
              title="停止生成"
              @click="stopActiveTurn"
            >
              <Icon name="stop" size="md" />
            </button>
            <button
              v-else
              id="send"
              type="button"
              aria-label="发送"
              :disabled="!current.draft.trim() || busy"
              @click="ask(current.draft)"
            >
              <Icon name="arrow-up" size="lg" />
            </button>
          </div>
        </div>

        <p v-if="first" class="drop-hint">
          可同时添加多张 CSV / TSV 表格，分析工作区自动保存在本机
        </p>
      </div>
    </main>

    <Transition name="fade">
      <div v-if="dragging" class="drop-overlay" aria-hidden="true">
        <div class="drop-overlay-box">
          <Icon name="attachment" size="lg" />
          <strong>松开以附加文件</strong>
          <span>支持 CSV / TSV / PDB / CIF / FASTA / TXT / MD / JSON（最大 24 MiB）</span>
        </div>
      </div>
    </Transition>

    <Transition name="fade-up">
      <div v-if="toast" role="alert" class="alert">
        <Icon name="alert-circle" size="sm" />
        <span>{{ toast }}</span>
        <button type="button" class="alert-close" aria-label="关闭提示" @click="clearToast">
          <Icon name="close" size="sm" />
        </button>
      </div>
    </Transition>

    <SkillLearning
      v-if="workspace?.learning"
      ref="learningPanel"
      :skills="workspace.catalog"
      :context="{
        attachment: current?.attachment?.key,
        attachments: current?.attachments?.map((f) => f.key),
        state: current?.state,
      }"
      :choice="choice"
      :online="!['offline', 'web'].includes(choice)"
      :has-notebook="!!current?.state.notebook"
      @run="ask($event, choice === 'web')"
      @status="workspace.learning = $event" @reset="filterMemory = undefined" />

    <dialog
      ref="dialog"
      @close="
        menu = null;
        saving = '';
        apiInfo = '';
        apiKeyInput = '';
        showApiKey = false;
      "
      @click.self="closeMenu"
    >
      <div id="modal">
        <div class="modalbar">
          <h2>{{ menu === 'model' ? '运行模式与模型 API 设置' : '导出与保存' }}</h2>
          <IconButton id="close" label="关闭" @click="closeMenu">
            <Icon name="close" size="lg" />
          </IconButton>
        </div>

        <div class="modal-body">
        <template v-if="menu === 'model'">
          <div class="settings-section-title">运行模式</div>
          <div class="model-list">
            <button
              v-for="opt in modelOptions"
              :key="opt.id"
              type="button"
              class="option model-card"
              :class="{ active: choice === opt.id, unconfigured: !opt.available }"
              :aria-label="opt.label"
              @click="selectModel(opt)"
            >
              <div class="model-card-head">
                <span
                  class="status-dot"
                  :class="
                    !opt.available
                      ? 'off'
                      : opt.kind === 'offline'
                        ? 'local'
                        : opt.kind === 'web'
                          ? 'web'
                          : 'online'
                  "
                />
                <span class="model-card-title">{{ opt.label }}</span>
                <span class="model-badge" :class="opt.kind">{{ modeBadgeText(opt.kind) }}</span>
                <Icon v-if="choice === opt.id" name="check" size="sm" class="model-check" />
              </div>
              <span v-if="opt.description" class="model-card-desc">{{ opt.description }}</span>
              <span v-if="!opt.available && opt.hint" class="model-card-hint">{{ opt.hint }}</span>
            </button>
          </div>

          <section class="api-panel" :class="{ highlight: apiFormHighlight }">
            <div class="api-panel-head">
              <div class="settings-section-title">
                <Icon name="key" size="sm" />模型 API 配置
              </div>
              <span v-if="workspace?.provider?.configured" class="mini-ok">已配置</span>
            </div>
            <div class="preset-row" aria-label="快速预设">
              <button
                v-for="p in apiPresets"
                :key="p.name"
                type="button"
                class="preset-chip"
                @click="applyPreset(p)"
              >
                {{ p.name }}
              </button>
            </div>
            <div class="byok-form">
              <div class="byok-row">
                <label class="byok-field">
                  <span>协议</span>
                  <select v-model="apiProtocol">
                    <option value="openai">OpenAI 兼容</option>
                    <option value="anthropic">Anthropic 兼容</option>
                  </select>
                </label>
                <label class="byok-field">
                  <span>显示名称（可选）</span>
                  <input v-model="apiLabel" type="text" placeholder="如 DeepSeek / Kimi / Claude" />
                </label>
              </div>
              <label class="byok-field">
                <span>Base URL</span>
                <input
                  ref="baseUrlInputRef"
                  v-model="apiBaseUrl"
                  type="url"
                  placeholder="https://api.deepseek.com/v1"
                  spellcheck="false"
                />
              </label>
              <label class="byok-field">
                <span>模型 ID</span>
                <input
                  v-model="apiModel"
                  type="text"
                  placeholder="deepseek-chat"
                  spellcheck="false"
                />
              </label>
              <label class="byok-field">
                <span>API Key</span>
                <div class="secret-wrap">
                  <input
                    v-model="apiKeyInput"
                    :type="showApiKey ? 'text' : 'password'"
                    autocomplete="off"
                    spellcheck="false"
                    :placeholder="
                      workspace?.provider?.hasApiKey
                        ? `已保存 (${workspace.provider.apiKeyPreview})，同站点可留空`
                        : 'sk-...'
                    "
                  />
                  <IconButton
                    size="xs"
                    :label="showApiKey ? '隐藏密钥' : '显示密钥'"
                    @click="showApiKey = !showApiKey"
                  >
                    <Icon :name="showApiKey ? 'eye-off' : 'eye'" size="sm" />
                  </IconButton>
                </div>
              </label>
              <div class="byok-actions">
                <button
                  type="button"
                  class="styled-btn primary"
                  :disabled="apiSaving || apiTesting"
                  @click="saveProviderConfig(false)"
                >
                  {{ apiSaving ? '保存中…' : '保存并启用' }}
                </button>
                <button
                  type="button"
                  class="styled-btn"
                  :disabled="apiSaving || apiTesting"
                  @click="runProviderTest"
                >
                  {{ apiTesting ? '测试中…' : '测试连接' }}
                </button>
                <button
                  v-if="workspace?.provider?.configured"
                  type="button"
                  class="styled-btn danger"
                  :disabled="apiSaving || apiTesting"
                  @click="saveProviderConfig(true)"
                >
                  清除配置
                </button>
              </div>
              <p
                v-if="apiInfo"
                role="status"
                class="panel-status"
                :class="apiInfoKind"
              >
                {{ apiInfo }}
              </p>
            </div>
          </section>

          <details class="connection" @toggle="togglePlatform">
            <summary>
              <span
                class="status-dot"
                :class="cli?.status === 'ready' ? 'online' : 'off'"
              />
              MatVenus 开放平台 CLI ·
              {{ cli?.status === 'ready' ? '已就绪' : '需安装本机 CLI' }}
              <template v-if="choice !== 'offline'"> · 展开将联网检查 CLI</template>
            </summary>
            <div class="cli-status">
              <span aria-live="polite">
                {{
                  needsCliCheck
                    ? '尚未检查 CLI 登录状态'
                    : cli
                      ? cliLabels[cli.status]
                      : '正在检查 CLI…'
                }}
                <template v-if="cli?.version"> · {{ cli.version }}</template>
              </span>
              <button
                type="button"
                class="styled-btn"
                :disabled="checkingCli"
                @click="refreshCli(!needsCliCheck)"
              >
                {{ needsCliCheck ? '联网检查' : '刷新' }}
              </button>
            </div>
            <p class="cli-guide-text">
              MatVenus 登录、ESMFold2 预测提交和任务查询均通过本机 CLI 完成（应用内无需填写开放平台 API Key）。
              需先安装本机 CLI：<code>npm install -g @matwings/matvenus-cli</code>，再运行 <code>matvenus login</code> 完成授权。
            </p>
            <div class="cli-cmd-box">
              <code>npm install -g @matwings/matvenus-cli &amp;&amp; matvenus login</code>
              <CopyButton
                text="npm install -g @matwings/matvenus-cli && matvenus login"
                label="复制安装命令"
              />
            </div>
          </details>

          <p v-if="tokens" class="token-summary">
            本次对话共使用 {{ tokens.toLocaleString() }} tokens。
          </p>
        </template>

        <template v-else>
          <button
            v-if="courseActive || current?.table"
            class="option"
            @click="ask('按当前范围生成报告')"
          >
            <Icon name="file-text" />生成 Markdown 报告
          </button>
          <button v-if="courseActive || current?.table" class="option" @click="csv">
            <Icon name="histogram" />分组统计 · CSV
          </button>
          <button class="option" @click="markdown">
            <Icon name="file-text" />保存对话 · Markdown
          </button>
          <button id="save-json" class="option" @click="json">
            <Icon name="download" />对话与工具记录 · JSON
          </button>
          <button
            v-if="workspace?.hasHistory"
            id="save-local"
            class="option"
            :disabled="working || !!saving"
            @click="storeChat(false)"
          >
            <Icon name="message" />{{ saving || '在本机保存此对话' }}
          </button>
          <p>
            本机保存的对话可在侧栏随时恢复、重命名或删除。分析工作区包含原表与结果文件，保存在本机，删除相应记录时一并移除。
          </p>
        </template>
        </div>
      </div>
    </dialog>
  </div>
</template>
