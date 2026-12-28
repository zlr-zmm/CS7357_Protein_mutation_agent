<script lang="ts">
import { ref } from 'vue';

const activeViewerKey = ref<string>('');
const suspendCallbacks = new Map<string, () => Promise<void>>();
let viewerCounter = 0;

async function claimActiveViewer(key: string, onSuspend: () => Promise<void>) {
  const prev = activeViewerKey.value;
  if (prev && prev !== key) {
    const suspendPrev = suspendCallbacks.get(prev);
    if (suspendPrev) await suspendPrev();
  }
  suspendCallbacks.set(key, onSuspend);
  activeViewerKey.value = key;
}

function releaseViewer(key: string) {
  suspendCallbacks.delete(key);
  if (activeViewerKey.value === key) activeViewerKey.value = '';
}
</script>

<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, watch } from 'vue';
import Icon from '../ui/components/ui/Icon.vue';
import IconButton from '../ui/components/ui/IconButton.vue';
import Spinner from '../ui/components/ui/Spinner.vue';
import {
  createViewer,
  type MolRepresentation,
  type ReferenceViewer,
  type StructureFile,
} from './mol-viewer.js';
import { isDark } from './theme';

const props = withDefaults(
  defineProps<{
    structure?: StructureFile;
    sites?: number[];
    availableSites?: number[];
    title: string;
    subtitle?: string;
    badge?: string;
    ariaLabel?: string;
    downloadHref?: string;
    downloadFilename?: string;
    downloadLabel?: string;
    footerLeft?: string;
    footerRight?: string;
  }>(),
  {
    sites: () => [],
    availableSites: () => [],
    ariaLabel: '三维结构交互视图',
  },
);

const instanceKey = `mol-${++viewerCounter}`;
const stageRef = ref<HTMLElement>();
const canvasRef = ref<HTMLElement>();
const modalCanvasRef = ref<HTMLElement>();
const modalRef = ref<HTMLDialogElement>();

const ready = ref<boolean | undefined>(undefined);
const loading = ref(true);
const failure = ref('');
const suspended = ref(false);
const snapshotUrl = ref('');
const interactive = ref(false);
const expanded = ref(false);
const representation = ref<MolRepresentation>('cartoon');
const localSites = ref<number[]>([...props.sites]);

let viewer: ReferenceViewer | undefined;
let modalViewer: ReferenceViewer | undefined;
let disposed = false;

const reprOptions: { id: MolRepresentation; label: string }[] = [
  { id: 'cartoon', label: '飘带' },
  { id: 'surface', label: '表面' },
  { id: 'ball_and_stick', label: '球棍' },
];

function bgHex() {
  return isDark.value ? '#161a23' : '#ffffff';
}

async function suspendViewer() {
  if (!viewer || suspended.value) return;
  try {
    const img = await viewer.snapshot();
    if (img) snapshotUrl.value = img;
  } catch {}
  viewer.dispose();
  viewer = undefined;
  ready.value = undefined;
  loading.value = false;
  suspended.value = true;
  interactive.value = false;
}

async function mountViewer() {
  if (disposed || !canvasRef.value) return;
  loading.value = true;
  failure.value = '';
  suspended.value = false;
  ready.value = undefined;
  await claimActiveViewer(instanceKey, suspendViewer);
  if (disposed || !canvasRef.value) return;
  try {
    const instance = await createViewer(canvasRef.value, props.structure, {
      background: bgHex(),
      representation: representation.value,
    });
    if (disposed) {
      instance.dispose();
      return;
    }
    viewer = instance;
    if (!props.structure) {
      viewer.setSites(localSites.value);
    }
    ready.value = true;
  } catch (err) {
    ready.value = false;
    failure.value = err instanceof Error ? err.message : '结构显示失败，请重试。';
  } finally {
    loading.value = false;
  }
}

async function setRepr(mode: MolRepresentation) {
  representation.value = mode;
  if (viewer && ready.value) {
    await viewer.setRepresentation(mode).catch(() => {});
  }
  if (modalViewer) {
    await modalViewer.setRepresentation(mode).catch(() => {});
  }
}

function toggleSite(site: number) {
  const next = localSites.value.includes(site)
    ? localSites.value.filter((s) => s !== site)
    : [...localSites.value, site].sort((a, b) => a - b);
  localSites.value = next;
  viewer?.setSites(next);
  modalViewer?.setSites(next);
}

async function savePng() {
  const target = expanded.value ? modalViewer : viewer;
  let url = snapshotUrl.value;
  if (target) {
    const captured = await target.snapshot();
    if (captured) url = captured;
  }
  if (!url) return;
  const link = document.createElement('a');
  link.download = `${props.title.replace(/[^\w\u4e00-\u9fa5-]+/g, '_')}-3d.png`;
  link.href = url;
  link.click();
}

async function openFullscreen() {
  expanded.value = true;
  await nextTick();
  modalRef.value?.showModal();
  if (!modalCanvasRef.value) return;
  try {
    modalViewer = await createViewer(modalCanvasRef.value, props.structure, {
      background: bgHex(),
      representation: representation.value,
    });
    if (!props.structure) modalViewer.setSites(localSites.value);
  } catch {}
}

function closeFullscreen() {
  modalViewer?.dispose();
  modalViewer = undefined;
  modalRef.value?.close();
  expanded.value = false;
}

function onStageWheel(event: WheelEvent) {
  if (!interactive.value) {
    event.stopPropagation();
  }
}

function onStagePointerDown() {
  if (ready.value && !suspended.value) {
    interactive.value = true;
  }
}

function onDocPointerDown(event: PointerEvent) {
  if (!interactive.value) return;
  if (stageRef.value && !stageRef.value.contains(event.target as Node)) {
    interactive.value = false;
  }
}

function onDocKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape' && interactive.value) {
    interactive.value = false;
  }
}

watch(
  () => props.sites.join(','),
  () => {
    localSites.value = [...props.sites];
    if (!props.structure && viewer && ready.value) {
      viewer.setSites(localSites.value);
    }
  },
);

watch(isDark, () => {
  const hex = bgHex();
  viewer?.setBackground(hex);
  modalViewer?.setBackground(hex);
});

onMounted(() => {
  document.addEventListener('pointerdown', onDocPointerDown, true);
  document.addEventListener('keydown', onDocKeydown);
  void mountViewer();
});

onBeforeUnmount(() => {
  disposed = true;
  document.removeEventListener('pointerdown', onDocPointerDown, true);
  document.removeEventListener('keydown', onDocKeydown);
  modalViewer?.dispose();
  viewer?.dispose();
  releaseViewer(instanceKey);
});
</script>

<template>
  <div class="mol-card">
    <div class="mol-head">
      <div class="mol-title-wrap">
        <div class="mol-title-row">
          <strong class="mol-title">{{ title }}</strong>
          <span v-if="badge" class="mol-badge">{{ badge }}</span>
        </div>
        <p v-if="subtitle" class="mol-sub">{{ subtitle }}</p>
      </div>
      <div class="mol-controls">
        <div class="mol-seg" role="group" aria-label="三维显示模式">
          <button
            v-for="opt in reprOptions"
            :key="opt.id"
            type="button"
            :aria-pressed="representation === opt.id"
            :disabled="!ready && !suspended"
            @click="setRepr(opt.id)"
          >
            {{ opt.label }}
          </button>
        </div>
        <a
          v-if="downloadHref"
          class="mol-link"
          :href="downloadHref"
          :download="downloadFilename"
        >
          <Icon name="download" size="sm" />{{ downloadLabel || '保存结构' }}
        </a>
        <IconButton
          size="sm"
          label="保存 PNG 截图"
          tooltip="保存 PNG 截图"
          :disabled="!ready && !snapshotUrl"
          @click="savePng"
        >
          <Icon name="camera" size="sm" />
        </IconButton>
        <IconButton
          size="sm"
          label="重置视角"
          tooltip="重置视角"
          :disabled="!ready"
          @click="viewer?.reset()"
        >
          <Icon name="refresh" size="sm" />
        </IconButton>
        <IconButton
          size="sm"
          label="全屏查看三维结构"
          tooltip="全屏放大"
          :disabled="!ready && !suspended"
          @click="openFullscreen"
        >
          <Icon name="expand" size="sm" />
        </IconButton>
      </div>
    </div>

    <div v-if="availableSites.length" class="mol-sites">
      <span class="mol-sites-label">高亮位点：</span>
      <button
        v-for="site in availableSites"
        :key="site"
        type="button"
        class="site-chip"
        :class="{ active: localSites.includes(site) }"
        :disabled="!ready"
        @click="toggleSite(site)"
      >
        <i class="site-dot" />{{ site }} 位
      </button>
    </div>

    <div
      ref="stageRef"
      class="stage"
      :class="{ 'is-interactive': interactive, 'is-suspended': suspended }"
      @wheel.capture="onStageWheel"
      @pointerdown="onStagePointerDown"
    >
      <div
        v-show="!suspended"
        ref="canvasRef"
        class="mol"
        :data-ready="ready"
        :aria-label="ariaLabel"
      />
      <div v-if="suspended" class="mol-suspended">
        <img v-if="snapshotUrl" :src="snapshotUrl" :alt="title + ' 预览'" class="mol-snapshot" />
        <button type="button" class="mol-resume" @click="mountViewer">
          <Icon name="play" size="sm" />点击激活 3D 交互
        </button>
      </div>
      <div v-else-if="loading" class="mol-overlay" role="status">
        <Spinner size="md" label="正在载入三维结构" />
        <span>正在载入三维结构…</span>
      </div>
      <div v-else-if="ready === false" class="mol-overlay is-error" role="alert">
        <Icon name="alert-circle" size="md" />
        <p>{{ failure || '无法载入参考结构。' }}</p>
        <button type="button" class="mol-retry" @click="mountViewer">
          <Icon name="refresh" size="sm" />重试载入
        </button>
      </div>
      <span v-if="ready && !suspended" class="mol-hint" :class="{ active: interactive }">
        {{ interactive ? '滚轮缩放已启用 · 点击外部退出' : '拖动旋转 · 点击启用滚轮缩放' }}
      </span>
    </div>

    <div class="mol-foot">
      <span v-if="footerLeft">{{ footerLeft }}</span>
      <span v-else-if="localSites.length" class="mol-foot-sites">
        <i class="dot" />标记 {{ localSites.join('、') }} 位
      </span>
      <span class="mol-foot-right">{{ footerRight || 'Mol* 3D 交互视图' }}</span>
    </div>

    <dialog ref="modalRef" class="mol-modal" @close="closeFullscreen" @click.self="closeFullscreen">
      <div v-if="expanded" class="mol-modal-inner">
        <div class="mol-modal-bar">
          <strong>{{ title }} · 三维结构视图</strong>
          <div class="mol-controls">
            <div class="mol-seg" role="group" aria-label="三维显示模式">
              <button
                v-for="opt in reprOptions"
                :key="opt.id"
                type="button"
                :aria-pressed="representation === opt.id"
                @click="setRepr(opt.id)"
              >
                {{ opt.label }}
              </button>
            </div>
            <button type="button" class="mol-btn" @click="savePng">
              <Icon name="camera" size="sm" />截图 PNG
            </button>
            <button type="button" class="mol-btn" @click="modalViewer?.reset()">
              <Icon name="refresh" size="sm" />重置视角
            </button>
            <IconButton label="关闭全屏" @click="closeFullscreen">
              <Icon name="close" size="lg" />
            </IconButton>
          </div>
        </div>
        <div class="mol-modal-stage">
          <div ref="modalCanvasRef" class="mol" />
        </div>
      </div>
    </dialog>
  </div>
</template>

<style scoped>
.mol-card {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.mol-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px 14px;
  flex-wrap: wrap;
}
.mol-title-wrap {
  min-width: 0;
}
.mol-title-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.mol-title {
  font-size: 14px;
  font-weight: 600;
  color: var(--color-text-strong);
}
.mol-badge {
  font-size: 11px;
  font-weight: 600;
  font-family: var(--font-mono);
  padding: 1px 6px;
  border-radius: var(--radius-xs);
  background: var(--color-accent-soft);
  color: var(--color-accent);
}
.mol-sub {
  margin-top: 2px;
  font-size: 12px;
  color: var(--color-text-muted);
}
.mol-controls {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  margin-left: auto;
}
.mol-seg {
  display: inline-flex;
  align-items: center;
  padding: 2px;
  border-radius: var(--radius-md);
  background: var(--color-well);
  gap: 2px;
}
.mol-seg button {
  padding: 3px 8px;
  border-radius: var(--radius-sm);
  font-size: 12px;
  color: var(--color-text-muted);
  transition: var(--motion-hover);
}
.mol-seg button:hover:not(:disabled) {
  color: var(--color-text);
}
.mol-seg button[aria-pressed='true'] {
  background: var(--color-surface-raised);
  color: var(--color-accent);
  font-weight: 500;
  box-shadow: var(--shadow-xs);
}
.mol-link {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 4px 9px;
  border-radius: var(--radius-sm);
  font-size: 12px;
  font-weight: 500;
  color: var(--color-link);
  background: var(--color-accent-soft);
}
.mol-link:hover {
  filter: brightness(0.96);
}
.mol-sites {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  font-size: 12px;
}
.mol-sites-label {
  color: var(--color-text-muted);
}
.site-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 9px;
  border-radius: var(--radius-full);
  border: 1px solid var(--course-hairline);
  background: var(--color-surface);
  color: var(--color-text-muted);
  font-size: 12px;
  transition: var(--motion-hover);
}
.site-chip:hover:not(:disabled) {
  border-color: var(--color-accent-bd);
  color: var(--color-text);
}
.site-chip.active {
  background: color-mix(in srgb, #f18338 14%, transparent);
  border-color: color-mix(in srgb, #f18338 45%, transparent);
  color: var(--color-orange);
  font-weight: 500;
}
.site-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: currentColor;
  opacity: 0.7;
}
.stage {
  position: relative;
  height: clamp(248px, 38vh, 380px);
  border-radius: var(--radius-lg);
  border: 1px solid var(--course-hairline);
  overflow: hidden;
  background: var(--course-card-bg);
}
.stage.is-interactive {
  border-color: var(--color-accent-bd);
  box-shadow: 0 0 0 2px var(--color-accent-soft);
}
.mol {
  position: absolute;
  inset: 0;
}
.mol :deep(.msp-layout-standard) {
  border: 0 !important;
}
.mol-overlay,
.mol-suspended {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  background: var(--course-card-bg);
  color: var(--color-text-muted);
  font-size: 13px;
}
.mol-overlay.is-error {
  color: var(--color-danger);
  padding: 16px;
  text-align: center;
}
.mol-retry,
.mol-resume,
.mol-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 6px 12px;
  border-radius: var(--radius-md);
  border: 1px solid var(--course-hairline);
  background: var(--color-surface-raised);
  color: var(--color-text);
  font-size: 12px;
  font-weight: 500;
  box-shadow: var(--shadow-xs);
}
.mol-retry:hover,
.mol-resume:hover,
.mol-btn:hover {
  border-color: var(--color-accent-bd);
  color: var(--color-accent);
}
.mol-snapshot {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: contain;
  opacity: 0.88;
}
.mol-resume {
  position: relative;
  z-index: 2;
  backdrop-filter: blur(8px);
  background: color-mix(in srgb, var(--color-surface-raised) 90%, transparent);
}
.mol-hint {
  position: absolute;
  right: 10px;
  bottom: 8px;
  z-index: 2;
  padding: 2px 8px;
  border-radius: var(--radius-full);
  background: color-mix(in srgb, var(--color-bg) 82%, transparent);
  border: 1px solid var(--course-hairline);
  color: var(--color-text-muted);
  font-size: 11px;
  pointer-events: none;
  backdrop-filter: blur(6px);
}
.mol-hint.active {
  color: var(--color-accent);
  border-color: var(--color-accent-bd);
}
.mol-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  font-size: 12px;
  color: var(--color-text-muted);
}
.mol-foot-sites {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.mol-foot-sites .dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: #f18338;
}
.mol-modal {
  margin: auto;
  width: min(1100px, 94vw);
  height: min(760px, 88vh);
  border: 1px solid var(--course-hairline);
  border-radius: var(--radius-xl);
  background: var(--color-surface-raised);
  color: var(--color-text);
  box-shadow: var(--shadow-xl);
  padding: 0;
  overflow: hidden;
}
.mol-modal::backdrop {
  background: var(--color-scrim);
  backdrop-filter: blur(2px);
}
.mol-modal-inner {
  display: flex;
  flex-direction: column;
  height: 100%;
}
.mol-modal-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 18px;
  border-bottom: 1px solid var(--course-hairline);
  flex: none;
}
.mol-modal-stage {
  position: relative;
  flex: 1;
  min-height: 0;
}
</style>
