<script setup lang="ts">
import { computed, nextTick, ref } from 'vue';
import Icon from '../ui/components/ui/Icon.vue';
import IconButton from '../ui/components/ui/IconButton.vue';
import { download, numberText } from './data-figure';
import type { RowsResult } from './types';

const props = defineProps<{ result: RowsResult }>();

const search = ref('');
const sortCol = ref<string>('');
const sortDir = ref<'asc' | 'desc'>('desc');
const modalRef = ref<HTMLDialogElement>();
const modalOpen = ref(false);

function openModal() {
  modalOpen.value = true;
  void nextTick(() => modalRef.value?.showModal());
}

function closeModal() {
  modalRef.value?.close();
  modalOpen.value = false;
}

const highlightCol = computed(() => {
  if (props.result.highlightColumn) return props.result.highlightColumn;
  return props.result.columns.find((c) => /^(?:fitness|读数|value|score)$/i.test(c));
});

const maxHighlight = computed(() => {
  const col = highlightCol.value;
  if (!col) return 0;
  let peak = 0;
  for (const row of props.result.rows) {
    const n = Number(row[col]);
    if (Number.isFinite(n) && Math.abs(n) > peak) peak = Math.abs(n);
  }
  return peak;
});

function toggleSort(col: string) {
  if (sortCol.value !== col) {
    sortCol.value = col;
    sortDir.value = 'desc';
  } else if (sortDir.value === 'desc') {
    sortDir.value = 'asc';
  } else {
    sortCol.value = '';
  }
}

const filteredRows = computed(() => {
  const q = search.value.trim().toLowerCase();
  let list = props.result.rows;
  if (q) {
    list = list.filter((row) =>
      props.result.columns.some((c) => String(row[c] ?? '').toLowerCase().includes(q)),
    );
  }
  if (!sortCol.value) return list;
  const col = sortCol.value;
  const factor = sortDir.value === 'asc' ? 1 : -1;
  return [...list].sort((a, b) => {
    const va = a[col];
    const vb = b[col];
    const na = typeof va === 'number' ? va : va === '' || va == null ? NaN : Number(va);
    const nb = typeof vb === 'number' ? vb : vb === '' || vb == null ? NaN : Number(vb);
    if (Number.isFinite(na) && Number.isFinite(nb)) return (na - nb) * factor;
    return String(va ?? '').localeCompare(String(vb ?? ''), 'zh-CN') * factor;
  });
});

function isMissing(val: unknown) {
  return val === null || val === undefined || val === '' || /^(?:na|n\/a|nan|null)$/i.test(String(val));
}

function formatCell(val: unknown, isNumericHint = false) {
  if (isMissing(val)) return '缺失';
  if (typeof val === 'number') return numberText(val);
  if (isNumericHint && typeof val === 'string' && val.trim() !== '') {
    const n = Number(val);
    if (Number.isFinite(n)) return numberText(n);
  }
  return String(val);
}

function barPercent(val: unknown) {
  if (!maxHighlight.value) return 0;
  const n = Number(val);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(100, (n / maxHighlight.value) * 100);
}

function exportCsv() {
  const quote = (v: unknown) => {
    const s = String(v ?? '');
    const safe = /^\s*[=+@-]/.test(s) && !Number.isFinite(Number(s)) ? "'" + s : s;
    return '"' + safe.replaceAll('"', '""') + '"';
  };
  const header = props.result.columns.map(quote).join(',');
  const lines = filteredRows.value.map((r) => props.result.columns.map((c) => quote(r[c])).join(','));
  download(
    `${props.result.title.replace(/[^\w\u4e00-\u9fa5-]+/g, '_')}.csv`,
    new Blob(['\uFEFF' + [header, ...lines].join('\r\n') + '\r\n'], {
      type: 'text/csv;charset=utf-8',
    }),
  );
}
</script>

<template>
  <section class="rows-table rows-card">
    <div class="rows-head">
      <div class="rows-title">
        <strong>{{ result.title }}</strong>
        <span class="rows-meta">
          显示 {{ filteredRows.length }} / 共匹配 {{ numberText(result.totalMatched) }} 条
          <template v-if="result.subtitle"> · {{ result.subtitle }}</template>
        </span>
      </div>
      <div class="rows-actions">
        <div v-if="result.rows.length > 6" class="rows-search">
          <Icon name="search" size="sm" />
          <input v-model="search" type="search" placeholder="筛选记录…" aria-label="筛选记录" />
        </div>
        <button type="button" class="rows-btn" title="导出 CSV" @click="exportCsv">
          <Icon name="download" size="sm" />CSV
        </button>
        <IconButton size="sm" label="放大查看表格" tooltip="全屏放大" @click="openModal">
          <Icon name="expand" size="sm" />
        </IconButton>
      </div>
    </div>

    <div class="rows-scroll">
      <table>
        <thead>
          <tr>
            <th class="rank-col">#</th>
            <th
              v-for="col in result.columns"
              :key="col"
              scope="col"
              class="sortable"
              :aria-sort="sortCol === col ? (sortDir === 'asc' ? 'ascending' : 'descending') : 'none'"
              @click="toggleSort(col)"
            >
              <span>{{ col }}</span>
              <span class="sort-arrow">{{
                sortCol === col ? (sortDir === 'asc' ? '↑' : '↓') : '↕'
              }}</span>
            </th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="(row, idx) in filteredRows" :key="idx">
            <td class="rank-col">{{ idx + 1 }}</td>
            <td v-for="col in result.columns" :key="col" :class="{ 'is-highlight': col === highlightCol }">
              <div v-if="col === highlightCol && !isMissing(row[col])" class="metric-cell">
                <span class="metric-bar" :style="{ width: barPercent(row[col]) + '%' }" />
                <span class="metric-val">{{ formatCell(row[col], true) }}</span>
              </div>
              <span v-else-if="isMissing(row[col])" class="missing-badge">缺失</span>
              <span v-else>{{ formatCell(row[col]) }}</span>
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <dialog ref="modalRef" class="rows-modal" @close="modalOpen = false" @click.self="closeModal">
      <div v-if="modalOpen" class="rows-modal-inner">
        <div class="rows-modal-bar">
          <strong>{{ result.title }}（{{ filteredRows.length }} 条）</strong>
          <div class="rows-actions">
            <button type="button" class="rows-btn" @click="exportCsv">
              <Icon name="download" size="sm" />导出 CSV
            </button>
            <IconButton label="关闭" @click="closeModal">
              <Icon name="close" size="lg" />
            </IconButton>
          </div>
        </div>
        <div class="rows-modal-scroll">
          <table>
            <thead>
              <tr>
                <th class="rank-col">#</th>
                <th v-for="col in result.columns" :key="col" class="sortable" @click="toggleSort(col)">
                  <span>{{ col }}</span>
                  <span class="sort-arrow">{{
                    sortCol === col ? (sortDir === 'asc' ? '↑' : '↓') : '↕'
                  }}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="(row, idx) in filteredRows" :key="idx">
                <td class="rank-col">{{ idx + 1 }}</td>
                <td v-for="col in result.columns" :key="col">
                  <div v-if="col === highlightCol && !isMissing(row[col])" class="metric-cell">
                    <span class="metric-bar" :style="{ width: barPercent(row[col]) + '%' }" />
                    <span class="metric-val">{{ formatCell(row[col], true) }}</span>
                  </div>
                  <span v-else-if="isMissing(row[col])" class="missing-badge">缺失</span>
                  <span v-else>{{ formatCell(row[col]) }}</span>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </dialog>
  </section>
</template>

<style scoped>
.rows-card {
  margin: 12px 0;
  padding: 12px 16px 10px;
  border: 1px solid var(--course-hairline);
  border-radius: var(--radius-xl);
  background: var(--course-card-bg);
  font-size: 12.5px;
  font-variant-numeric: tabular-nums;
  max-width: 100%;
  min-width: 0;
}
.rows-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px 12px;
  flex-wrap: wrap;
  margin-bottom: 10px;
}
.rows-title {
  display: flex;
  align-items: baseline;
  gap: 8px;
  flex-wrap: wrap;
}
.rows-title strong {
  font-size: 14px;
  font-weight: 600;
  color: var(--color-text-strong);
}
.rows-meta {
  font-size: 12px;
  color: var(--color-text-muted);
}
.rows-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-left: auto;
}
.rows-search {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 0 8px;
  height: 26px;
  border: 1px solid var(--course-hairline);
  border-radius: var(--radius-md);
  background: var(--color-surface);
  color: var(--color-text-muted);
}
.rows-search input {
  border: 0;
  background: transparent;
  outline: none;
  width: 120px;
  font-size: 12px;
  color: var(--color-text);
}
.rows-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 4px 8px;
  border-radius: var(--radius-sm);
  font-size: 12px;
  font-weight: 500;
  color: var(--color-link);
}
.rows-btn:hover {
  background: var(--color-hover);
}
.rows-scroll {
  max-height: 360px;
  overflow: auto;
  scrollbar-width: thin;
  border: 1px solid var(--course-hairline);
  border-radius: var(--radius-md);
}
table {
  width: 100%;
  border-collapse: separate;
  border-spacing: 0;
  color: var(--color-text);
}
th,
td {
  padding: 7px 10px;
  text-align: left;
  white-space: nowrap;
  border-bottom: 1px solid var(--course-hairline);
}
th {
  position: sticky;
  top: 0;
  z-index: 1;
  background: var(--course-table-head);
  color: var(--color-text-muted);
  font-size: 12px;
  font-weight: 550;
}
th.sortable {
  cursor: pointer;
  user-select: none;
}
th.sortable:hover {
  color: var(--color-text);
}
.sort-arrow {
  margin-left: 4px;
  font-size: 10px;
  opacity: 0.65;
}
.rank-col {
  width: 38px;
  text-align: center;
  color: var(--color-text-faint);
  font-family: var(--font-mono);
}
tbody tr:hover td {
  background: var(--course-row-hover);
}
tbody tr:last-child td {
  border-bottom: none;
}
.metric-cell {
  position: relative;
  display: flex;
  align-items: center;
  min-width: 96px;
  padding: 2px 6px;
  border-radius: var(--radius-xs);
  overflow: hidden;
}
.metric-bar {
  position: absolute;
  left: 0;
  top: 0;
  bottom: 0;
  background: var(--color-accent-soft);
  border-radius: var(--radius-xs);
}
.metric-val {
  position: relative;
  z-index: 1;
  font-weight: 550;
  color: var(--color-text-strong);
}
.missing-badge {
  display: inline-block;
  padding: 1px 6px;
  border-radius: var(--radius-xs);
  background: var(--color-warning-soft);
  color: var(--color-warning);
  font-size: 11px;
}
.rows-modal {
  margin: auto;
  width: min(1040px, 94vw);
  max-height: 86vh;
  border: 1px solid var(--course-hairline);
  border-radius: var(--radius-xl);
  background: var(--color-surface-raised);
  color: var(--color-text);
  box-shadow: var(--shadow-xl);
  padding: 0;
  overflow: hidden;
}
.rows-modal::backdrop {
  background: var(--color-scrim);
}
.rows-modal-inner {
  display: flex;
  flex-direction: column;
  max-height: 86vh;
}
.rows-modal-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12px 18px;
  border-bottom: 1px solid var(--course-hairline);
}
.rows-modal-scroll {
  overflow: auto;
  padding: 12px 16px;
}
</style>
