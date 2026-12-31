<script setup lang="ts">
import { computed, reactive } from 'vue';
import Icon from '../ui/components/ui/Icon.vue';
import Spinner from '../ui/components/ui/Spinner.vue';
import type { Call } from './types';

const props = defineProps<{
  trace: Call[];
  thinking?: string;
  elapsedMs?: number;
  streaming?: boolean;
}>();

const openSteps = reactive<Record<number, boolean>>({});
const traceOpen = reactive({ value: false });

const totalMs = computed(() => {
  if (typeof props.elapsedMs === 'number' && props.elapsedMs > 0) return props.elapsedMs;
  const sum = props.trace.reduce((acc, s) => acc + (s.durationMs ?? 0), 0);
  return sum > 0 ? sum : undefined;
});

function formatDuration(ms?: number) {
  if (ms == null || !Number.isFinite(ms)) return '';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(1)} s`;
}

function stepStatus(step: Call): 'ok' | 'error' | 'running' {
  if (step.status) return step.status;
  if (step.output && typeof step.output === 'object' && 'error' in step.output && step.output.error) {
    return 'error';
  }
  return 'ok';
}

function formatCompactValue(v: unknown): string {
  if (v === null || v === undefined) return '—';
  if (typeof v === 'boolean') return v ? '是' : '否';
  if (typeof v === 'number' || typeof v === 'string') return String(v);
  if (Array.isArray(v)) {
    return v
      .map((item) => {
        if (item && typeof item === 'object' && !Array.isArray(item)) {
          const f = item as { column?: unknown; op?: unknown; value?: unknown };
          if (f.column && f.op) {
            const val = Array.isArray(f.value) ? f.value.join('、') : f.value ?? '';
            return `${f.column} ${f.op} ${val}`.trim();
          }
          return JSON.stringify(item);
        }
        return String(item);
      })
      .join('；');
  }
  return JSON.stringify(v);
}

function allArgChips(args: unknown): { key: string; value: string }[] {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return [];
  return Object.entries(args as Record<string, unknown>)
    .filter(([, v]) => v !== undefined && v !== null && v !== '' && (!Array.isArray(v) || v.length > 0))
    .map(([key, v]) => ({ key, value: formatCompactValue(v) }));
}

function argPills(args: unknown): { key: string; value: string }[] {
  return allArgChips(args)
    .slice(0, 3)
    .map(({ key, value }) => ({
      key,
      value: value.length > 36 ? value.slice(0, 35) + '…' : value,
    }));
}

function formatPayload(value: unknown): string {
  if (value === undefined) return '';
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function stepOutput(step: Call): unknown {
  return step.output !== undefined ? step.output : step.result;
}

const hasErrors = computed(() => props.trace.some((s) => stepStatus(s) === 'error'));

function onStepToggle(index: number, event: Event) {
  openSteps[index] = (event.currentTarget as HTMLDetailsElement).open;
}

function onTraceToggle(event: Event) {
  traceOpen.value = (event.currentTarget as HTMLDetailsElement).open;
}
</script>

<template>
  <details
    v-if="trace.length || thinking"
    class="trace"
    :class="{ 'has-error': hasErrors }"
    @toggle="onTraceToggle"
  >
    <summary class="trace-summary">
      <span class="trace-dot" :class="streaming ? 'running' : hasErrors ? 'error' : 'ok'" />
      <span class="trace-label">处理过程</span>
      <span v-if="trace.length" class="trace-meta">· {{ trace.length }} 步</span>
      <span v-if="thinking && !trace.length" class="trace-meta">· 含思考过程</span>
      <span v-if="totalMs" class="trace-meta">· {{ formatDuration(totalMs) }}</span>
      <Icon name="chevron-down" size="sm" class="trace-chevron" />
    </summary>

    <div v-if="traceOpen.value" class="trace-body">
      <details v-if="thinking" class="trace-thinking">
        <summary>
          <Icon name="thinking" size="sm" />
          <span>思考过程</span>
          <span class="trace-meta">{{ thinking.length }} 字</span>
          <Icon name="chevron-down" size="sm" class="trace-chevron" />
        </summary>
        <div class="trace-thinking-text">{{ thinking }}</div>
      </details>

      <details
        v-for="(step, idx) in trace"
        :key="step.id || idx"
        class="trace-step"
        @toggle="onStepToggle(idx, $event)"
      >
        <summary class="trace-step-summary">
          <span class="step-index">{{ String(idx + 1).padStart(2, '0') }}</span>
          <Spinner v-if="stepStatus(step) === 'running'" size="xs" label="工具运行中" />
          <span v-else class="step-dot" :class="stepStatus(step)" />
          <span class="step-title">{{ step.title || step.tool || step.name }}</span>
          <span v-if="step.summary" class="step-summary-text">{{ step.summary }}</span>
          <span v-else-if="argPills(step.args).length" class="step-pills">
            <span v-for="pill in argPills(step.args)" :key="pill.key" class="step-pill">
              <b>{{ pill.key }}</b> {{ pill.value }}
            </span>
          </span>
          <span v-if="step.durationMs != null" class="step-duration">
            {{ formatDuration(step.durationMs) }}
          </span>
          <Icon name="chevron-down" size="sm" class="trace-chevron" />
        </summary>

        <div v-if="openSteps[idx]" class="trace-step-body">
          <div v-if="step.tool === 'run_python'" class="trace-section">
            <div class="trace-section-label">Python</div>
            <pre class="trace-pre">{{ allArgChips(step.args).find(c => c.key === 'code')?.value }}</pre>
          </div>
          <div v-else-if="allArgChips(step.args).length" class="trace-section">
            <div class="trace-section-label">调用参数 · {{ step.tool || step.name }}</div>
            <div class="trace-kv-grid">
              <span v-for="chip in allArgChips(step.args)" :key="chip.key" class="trace-kv">
                <b>{{ chip.key }}</b>
                <span>{{ chip.value }}</span>
              </span>
            </div>
          </div>
          <div v-if="stepOutput(step) !== undefined" class="trace-section">
            <div class="trace-section-label">返回结果</div>
            <pre class="trace-pre">{{ formatPayload(stepOutput(step)) }}</pre>
          </div>
        </div>
      </details>
    </div>
  </details>
</template>

<style scoped>
.trace {
  margin: 0 0 12px;
  border: 1px solid var(--course-hairline);
  border-radius: var(--radius-lg);
  background: var(--color-surface);
  max-width: 100%;
  min-width: 0;
  overflow: hidden;
}
.trace.has-error {
  border-color: var(--color-warning-bd);
}
.trace-summary {
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 8px 12px;
  cursor: pointer;
  list-style: none;
  font-size: 12.5px;
  color: var(--color-text-muted);
  user-select: none;
  min-width: 0;
}
.trace-summary::-webkit-details-marker {
  display: none;
}
.trace-summary:hover {
  color: var(--color-text);
  background: var(--color-hover);
}
.trace-label {
  font-weight: 550;
  color: var(--color-text);
}
.trace-meta {
  color: var(--color-text-muted);
  font-variant-numeric: tabular-nums;
}
.trace-dot,
.step-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex: none;
  background: var(--color-success);
}
.trace-dot.error,
.step-dot.error {
  background: var(--color-danger);
}
.trace-dot.running {
  background: var(--color-accent);
  animation: ui-breathe 1.2s ease-in-out infinite;
}
.trace-chevron {
  margin-left: auto;
  flex: none;
  transition: transform 0.16s ease;
}
.trace[open] > .trace-summary .trace-chevron,
.trace-step[open] > .trace-step-summary .trace-chevron,
.trace-thinking[open] > summary .trace-chevron {
  transform: rotate(180deg);
}
.trace-body {
  border-top: 1px solid var(--course-hairline);
  padding: 6px;
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-height: 440px;
  overflow-y: auto;
  scrollbar-width: thin;
}
.trace-thinking {
  border: 1px solid var(--course-hairline);
  border-radius: var(--radius-md);
  background: var(--course-card-bg);
  max-width: 100%;
  min-width: 0;
}
.trace-thinking > summary {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 10px;
  font-size: 12px;
  color: var(--color-text-muted);
  cursor: pointer;
  list-style: none;
}
.trace-thinking > summary::-webkit-details-marker {
  display: none;
}
.trace-thinking-text {
  padding: 8px 12px 10px;
  border-top: 1px solid var(--course-hairline);
  font-size: 12.5px;
  line-height: 1.65;
  color: var(--color-text-muted);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  max-height: 200px;
  overflow-y: auto;
}
.trace-step {
  border: 1px solid transparent;
  border-radius: var(--radius-md);
  background: var(--course-card-bg);
  max-width: 100%;
  min-width: 0;
  overflow: hidden;
}
.trace-step[open] {
  border-color: var(--course-hairline);
}
.trace-step-summary {
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 6px 10px;
  cursor: pointer;
  list-style: none;
  font-size: 12px;
  color: var(--color-text);
  min-width: 0;
}
.trace-step-summary::-webkit-details-marker {
  display: none;
}
.trace-step-summary:hover {
  background: var(--color-hover);
}
.step-index {
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--color-text-faint);
  flex: none;
}
.step-title {
  font-weight: 500;
  flex: none;
}
.step-summary-text {
  color: var(--color-text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
  flex: 1;
}
.step-pills {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  overflow: hidden;
  flex: 1;
}
.step-pill {
  font-size: 11px;
  color: var(--color-text-muted);
  background: var(--color-well);
  padding: 1px 6px;
  border-radius: var(--radius-xs);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 200px;
}
.step-pill b {
  font-weight: 500;
  color: var(--color-text-faint);
}
.step-duration {
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--color-text-faint);
  flex: none;
}
.trace-step-body {
  padding: 8px 10px 10px;
  border-top: 1px solid var(--course-hairline);
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
  max-width: 100%;
}
.trace-section {
  min-width: 0;
  max-width: 100%;
}
.trace-section-label {
  font-size: 11px;
  font-weight: 500;
  color: var(--color-text-faint);
  margin-bottom: 4px;
}
.trace-kv-grid {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.trace-kv {
  display: inline-flex;
  align-items: baseline;
  gap: 5px;
  padding: 3px 8px;
  border-radius: var(--radius-sm);
  background: var(--color-well);
  border: 1px solid var(--course-hairline);
  font-size: 11.5px;
  color: var(--color-text);
  max-width: 100%;
  overflow-wrap: anywhere;
}
.trace-kv b {
  font-family: var(--font-mono);
  font-weight: 550;
  color: var(--color-text-muted);
  flex: none;
}
.trace-pre {
  margin: 0;
  padding: 8px 10px;
  border-radius: var(--radius-sm);
  background: var(--color-well);
  font-family: var(--font-mono);
  font-size: 11.5px;
  line-height: 1.5;
  color: var(--color-text);
  max-height: 155px;
  max-width: 100%;
  overflow: auto;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  word-break: break-word;
  scrollbar-width: thin;
}
</style>
