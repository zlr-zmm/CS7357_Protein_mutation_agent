<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useId, watch } from 'vue';
import Icon from '../ui/components/ui/Icon.vue';
import IconButton from '../ui/components/ui/IconButton.vue';
import { chartLayout, shorten, viewNames } from './data-figure-chart';
import {
  download,
  fields,
  figureCsv,
  filterText,
  metrics,
  numberText,
  saveFigure,
  statRows,
  type FigureTable,
} from './data-figure';
import { isDark } from './theme';

export type { FigureTable } from './data-figure';

type MetricKey = (typeof fields)[number];

const props = defineProps<{ table: FigureTable }>();

const body = ref<HTMLElement>();
const svg = ref<SVGSVGElement>();
const modalRef = ref<HTMLDialogElement>();
const modalOpen = ref(false);
const width = ref(640);
const gradient = useId();
const modalGradient = useId();
const asTable = ref(false);
const busy = ref(false);
const failure = ref('');
const tip = ref<{ text: string; left: string; top: string; above: boolean }>();
const search = ref('');
const sortKey = ref<'label' | MetricKey | ''>('');
const sortDir = ref<'asc' | 'desc'>('desc');
const showAllCols = ref(false);

const rawRows = computed(() => statRows(props.table));
const hasChart = computed(() => props.table.view !== 'table' && !!props.table.view);
const showTable = computed(() => !hasChart.value || asTable.value);
const heat = computed(() => props.table.view === 'heatmap');

const chart = computed(() =>
  hasChart.value && !showTable.value ? chartLayout(props.table, width.value) : null,
);
const modalChart = computed(() =>
  modalOpen.value && hasChart.value ? chartLayout(props.table, Math.max(820, width.value)) : null,
);

function openModal() {
  modalOpen.value = true;
  void nextTick(() => modalRef.value?.showModal());
}

function closeModal() {
  modalRef.value?.close();
  modalOpen.value = false;
}

const filters = computed(() => props.table.filters?.map(filterText) ?? []);
const title = computed(() => props.table.column || '列统计');
const scope = computed(() => {
  const { matched, rowCount, columns } = props.table;
  const selected = filters.value.length ? '已选 ' + numberText(matched) + ' / ' : '全部 ';
  return selected + numberText(rowCount) + ' 行 · ' + columns.length + ' 列';
});

const optionalZeroCols: MetricKey[] = ['missingCount', 'nonNumeric'];
const hiddenZeroCols = computed(() =>
  optionalZeroCols.filter((k) =>
    rawRows.value.every((r) => (r.stats[k] ?? 0) === 0),
  ),
);

const visibleFields = computed<MetricKey[]>(() => {
  if (showAllCols.value || !hiddenZeroCols.value.length) return fields;
  return fields.filter((k) => !hiddenZeroCols.value.includes(k));
});

const displayedRows = computed(() => {
  const q = search.value.trim().toLowerCase();
  let list = rawRows.value;
  if (q) list = list.filter((r) => r.label.toLowerCase().includes(q));
  if (!sortKey.value) return list;
  const key = sortKey.value;
  const factor = sortDir.value === 'asc' ? 1 : -1;
  return [...list].sort((a, b) => {
    if (key === 'label') return a.label.localeCompare(b.label, 'zh-CN') * factor;
    const va = a.stats[key];
    const vb = b.stats[key];
    if (va == null && vb == null) return 0;
    if (va == null) return 1;
    if (vb == null) return -1;
    return (va - vb) * factor;
  });
});

function toggleSort(key: 'label' | MetricKey) {
  if (sortKey.value !== key) {
    sortKey.value = key;
    sortDir.value = key === 'label' ? 'asc' : 'desc';
  } else if (sortDir.value === 'desc') {
    sortDir.value = 'asc';
  } else {
    sortKey.value = '';
  }
}

const note = computed(() => {
  const { summary, columns, plot, view } = props.table;
  if (summary && summary.length < columns.length) return '仅预览前 ' + summary.length + ' 列';
  if (showTable.value) return '点击表头可按指标排序';
  if (plot?.points) {
    const shown = numberText(plot.points.length);
    const total = plot.totalPoints ?? plot.points.length;
    return total > plot.points.length
      ? '从 ' + numberText(total) + ' 对有效数值中抽样显示 ' + shown + ' 点'
      : '有效数值对 ' + shown + ' 组';
  }
  if (view === 'histogram')
    return props.table.min === props.table.max
      ? '所有有效数值相同，合并为一个区间'
      : '左闭右开，最后一个区间包含右端点';
  if (view === 'box') return '箱体为 Q1 至 Q3，中线为中位数，须线为最小值和最大值';
  if (heat.value) return '颜色表示均值，空白表示无有效数值';
  return '';
});

const name = computed(() => title.value.replace(/[\\/:*?"<>|]/g, '_').slice(0, 60));

const svgSurface = computed(() => (isDark.value ? '#181c24' : '#ffffff'));
const svgInk = computed(() => (isDark.value ? '#a8b3c7' : '#5c6880'));
const svgGridLine = computed(() => (isDark.value ? '#2a3140' : '#e6ebf3'));
const svgZeroLine = computed(() => (isDark.value ? '#4c5973' : '#b6c2d6'));
const svgBoxFill = computed(() => (isDark.value ? '#203864' : '#d4e2ff'));
const svgBoxMedian = computed(() => (isDark.value ? '#8cb4ff' : '#173d99'));

const observer = new ResizeObserver(([item]) => {
  if (item?.contentRect.width) width.value = Math.floor(item.contentRect.width);
  tip.value = undefined;
});
onMounted(() => observer.observe(body.value!));
onBeforeUnmount(() => observer.disconnect());
watch(
  () => props.table,
  () => {
    asTable.value = false;
    failure.value = '';
    tip.value = undefined;
    search.value = '';
    sortKey.value = '';
  },
);

function hover(event: PointerEvent) {
  const text = (event.target as Element).closest('[data-tip]')?.getAttribute('data-tip');
  if (!text || !body.value) {
    tip.value = undefined;
    return;
  }
  const rect = body.value.getBoundingClientRect();
  const y = event.clientY - rect.top;
  const x = event.clientX - rect.left;
  const maxW = Math.min(220, Math.max(120, rect.width - 16));
  const above = y > rect.height * 0.52;
  const clampedLeft = Math.max(6, Math.min(x + 12, rect.width - maxW - 6));
  const clampedTop = Math.max(10, Math.min(rect.height - 10, y + (above ? -12 : 12)));
  tip.value = {
    text,
    above,
    left: clampedLeft + 'px',
    top: clampedTop + 'px',
  };
}

function csv() {
  download(
    name.value + '-统计.csv',
    new Blob([figureCsv(props.table)], { type: 'text/csv;charset=utf-8' }),
  );
}

async function save(format: 'png' | 'svg') {
  if (!svg.value || !chart.value || busy.value) return;
  failure.value = '';
  busy.value = true;
  try {
    const label = viewNames[props.table.view];
    const group = props.table.groupBy && '按 ' + props.table.groupBy + ' 分组';
    const heading = [title.value, label, group].filter(Boolean).join(' · ');
    const captions = [
      shorten(heading, width.value * 0.76),
      scope.value,
      filters.value.join(' · '),
      note.value,
    ]
      .filter(Boolean)
      .map((s) => shorten(s, chart.value!.width));
    await saveFigure(svg.value, name.value + '-' + label, format, captions);
  } catch {
    failure.value = '图片导出失败，请重试或改用其他格式。';
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <section class="file-table data-figure" :data-view="table.view">
    <div class="head">
      <div class="title">
        <strong>{{ title }}</strong>
        <span>{{ scope }}</span>
      </div>
      <div class="head-right">
        <div v-if="showTable && rawRows.length > 6" class="table-search">
          <Icon name="search" size="sm" />
          <input v-model="search" type="search" placeholder="筛选分组…" aria-label="筛选分组" />
        </div>
        <button
          v-if="showTable && hiddenZeroCols.length"
          type="button"
          class="col-toggle"
          @click="showAllCols = !showAllCols"
        >
          {{ showAllCols ? '隐藏全零列' : `显示全部列 (+${hiddenZeroCols.length})` }}
        </button>
        <div v-if="hasChart" class="switch" role="group" aria-label="查看方式">
          <button type="button" :aria-pressed="!showTable" @click="asTable = false">
            <Icon name="chart-bar" size="sm" />{{ viewNames[table.view] }}
          </button>
          <button type="button" :aria-pressed="showTable" @click="asTable = true">统计表</button>
        </div>
        <IconButton
          size="sm"
          label="全屏放大查看"
          tooltip="全屏放大"
          @click="openModal"
        >
          <Icon name="expand" size="sm" />
        </IconButton>
      </div>
    </div>

    <div v-if="filters.length" class="filters">
      <span v-for="(text, i) of filters" :key="i" :title="text">{{ text }}</span>
    </div>

    <div ref="body" class="body">
      <div v-show="showTable" class="scroll table-scroll-wrap">
        <table :aria-label="title + '统计表'">
          <thead>
            <tr>
              <th
                scope="col"
                class="sortable"
                :title="table.groupBy"
                :aria-sort="
                  sortKey === 'label' ? (sortDir === 'asc' ? 'ascending' : 'descending') : 'none'
                "
                @click="toggleSort('label')"
              >
                {{ table.groupBy || '列名'
                }}<span class="sort-mark">{{
                  sortKey === 'label' ? (sortDir === 'asc' ? '↑' : '↓') : '↕'
                }}</span>
              </th>
              <th
                v-for="key in visibleFields"
                :key="key"
                scope="col"
                class="sortable"
                :aria-sort="
                  sortKey === key ? (sortDir === 'asc' ? 'ascending' : 'descending') : 'none'
                "
                @click="toggleSort(key)"
              >
                {{ metrics[key]
                }}<span class="sort-mark">{{
                  sortKey === key ? (sortDir === 'asc' ? '↑' : '↓') : '↕'
                }}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="({ label, stats }, i) in displayedRows" :key="i">
              <td :title="label">{{ label }}</td>
              <td v-for="key in visibleFields" :key="key" :title="String(stats[key] ?? '')">
                {{ numberText(stats[key]) }}
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <div v-if="hasChart && !showTable && chart" class="scroll" @scroll="tip = undefined">
        <svg
          ref="svg"
          class="figure-svg"
          role="img"
          :aria-label="title + ' ' + viewNames[table.view]"
          :width="chart.width"
          :height="chart.height"
          :viewBox="'0 0 ' + chart.width + ' ' + chart.height"
          :fill="svgInk"
          font-size="12"
          font-family="-apple-system, BlinkMacSystemFont, Arial, PingFang SC, Microsoft YaHei, sans-serif"
          @pointermove="hover"
          @pointerleave="tip = undefined"
        >
          <title>{{ title }} · {{ viewNames[table.view] }}</title>
          <desc>{{ [scope, ...filters, note].filter(Boolean).join(' · ') }}</desc>
          <rect width="100%" height="100%" :fill="svgSurface" />
          <g v-for="(item, i) in chart.legend" :key="i" :data-tip="item.label">
            <rect :x="item.x" :y="item.y - 8" width="9" height="9" rx="2" :fill="item.fill" />
            <text :x="item.x + 15" :y="item.y">{{ item.text }}</text>
          </g>
          <g v-if="heat">
            <defs>
              <linearGradient :id="gradient">
                <stop stop-color="#edf2ff" />
                <stop offset="1" stop-color="#234fc7" />
              </linearGradient>
            </defs>
            <template v-if="chart.min !== chart.max">
              <text x="4" y="18">{{ numberText(chart.min, 4) }}</text>
              <rect x="75" y="8" width="116" height="10" rx="3" :fill="'url(#' + gradient + ')'" />
              <text x="201" y="18">{{ numberText(chart.max, 4) }}</text>
            </template>
            <text v-else x="4" y="18">均值 {{ numberText(chart.min) }}</text>
          </g>
          <text x="4" :y="chart.top - 14" :data-tip="chart.yTitle">
            {{ shorten(chart.yTitle || '', chart.width - 12) }}
          </text>
          <g v-for="({ label, at }, i) in chart.yTicks" :key="i">
            <line
              v-if="!heat"
              :data-grid="label === '0' ? 'zero' : 'grid'"
              :x1="chart.left"
              :x2="chart.right"
              :y1="at"
              :y2="at"
              :stroke="label === '0' ? svgZeroLine : svgGridLine"
              :stroke-dasharray="label === '0' ? 'none' : '3 3'"
            />
            <text :x="chart.left - 10" :y="at + 4" text-anchor="end" :data-tip="label">
              {{ shorten(label, chart.left - 12) }}
            </text>
          </g>
          <g text-anchor="middle">
            <text
              v-for="({ label, at }, i) in chart.xTicks"
              :key="i"
              :x="at"
              :y="chart.bottom + 20"
              :data-tip="label"
            >
              {{ shorten(label, chart.labelWidth) }}
            </text>
            <text
              :x="(chart.left + chart.right) / 2"
              :y="chart.bottom + 43"
              :data-tip="chart.xTitle"
            >
              {{ shorten(chart.xTitle || '', chart.right - chart.left) }}
            </text>
          </g>
          <g v-for="(r, i) in chart.bars" :key="i" class="mark" :data-tip="r.tip">
            <rect
              :x="r.x"
              :y="r.y"
              :width="r.width"
              :height="r.height"
              :fill="r.fill"
              :rx="Math.min(3, r.width / 6)"
            />
            <rect
              :x="r.x"
              :y="chart.top"
              :width="r.width"
              :height="chart.bottom - chart.top"
              fill="transparent"
            />
          </g>
          <g
            v-for="(b, i) in chart.boxes"
            :key="i"
            class="mark"
            :data-tip="b.tip"
            :transform="'translate(' + b.x + ', 0)'"
            stroke="#3366ee"
            stroke-width="1.5"
          >
            <line x1="0" x2="0" :y1="b.low" :y2="b.high" />
            <line
              v-for="(y, j) in [b.low, b.high]"
              :key="j"
              :x1="-b.width / 4"
              :x2="b.width / 4"
              :y1="y"
              :y2="y"
            />
            <rect
              :x="-b.width / 2"
              :width="b.width"
              :y="b.q3"
              :height="Math.max(1, b.q1 - b.q3)"
              rx="2"
              :fill="svgBoxFill"
            />
            <line
              :x1="-b.width / 2"
              :x2="b.width / 2"
              :y1="b.median"
              :y2="b.median"
              :stroke="svgBoxMedian"
              stroke-width="2.5"
            />
            <rect
              :x="-b.width / 2"
              :y="chart.top"
              :width="b.width"
              :height="chart.bottom - chart.top"
              fill="transparent"
              stroke="none"
            />
          </g>
          <g v-for="(trace, i) in chart.lines" :key="i" :fill="trace.fill">
            <polyline
              v-if="table.view === 'line'"
              :points="trace.line"
              fill="none"
              :stroke="trace.fill"
              stroke-width="1.8"
              stroke-linejoin="round"
            />
            <circle
              v-for="(p, j) in trace.points"
              :key="j"
              :cx="p.x"
              :cy="p.y"
              :r="trace.points.length > 100 ? 2.5 : 3.8"
              :data-tip="p.tip"
              fill-opacity=".82"
              stroke="transparent"
              stroke-width="5"
            />
          </g>
          <g v-for="(c, i) in chart.tiles" :key="i" class="mark" :data-tip="c.tip">
            <rect
              :x="c.x - c.width / 2"
              :y="c.y - c.height / 2"
              :width="c.width"
              :height="c.height"
              rx="3"
              fill="#234fc7"
              :fill-opacity=".08 + .92 * c.ratio"
            />
            <text
              :x="c.x"
              :y="c.y + 4"
              text-anchor="middle"
              :fill="c.ratio > 0.58 || isDark ? 'white' : '#122447'"
            >
              {{ shorten(c.text, c.width - 4) }}
            </text>
          </g>
        </svg>
      </div>

      <div
        v-if="tip && !showTable"
        role="tooltip"
        class="tip"
        :style="{
          top: tip.top,
          left: tip.left,
          transform: tip.above ? 'translateY(-100%)' : undefined,
        }"
      >
        {{ tip.text }}
      </div>
    </div>

    <div class="foot">
      <span>{{ note }}</span>
      <div class="exports">
        <Icon name="download" size="sm" />
        <template v-if="!showTable">
          <button
            v-for="format in (['svg', 'png'] as const)"
            :key="format"
            type="button"
            :title="'导出 ' + format.toUpperCase() + ' 图片'"
            :disabled="busy"
            @click="save(format)"
          >
            {{ format.toUpperCase() }}
          </button>
        </template>
        <button type="button" title="导出统计表 CSV" @click="csv">CSV</button>
      </div>
    </div>

    <p v-if="failure" role="alert">{{ failure }}</p>

    <dialog ref="modalRef" class="figure-modal" @close="modalOpen = false" @click.self="closeModal">
      <div v-if="modalOpen" class="figure-modal-inner">
        <div class="figure-modal-bar">
          <strong>{{ title }} · {{ viewNames[table.view] }}（{{ scope }}）</strong>
          <div class="head-right">
            <button v-if="!showTable" type="button" class="col-toggle" @click="save('png')">
              <Icon name="download" size="sm" />PNG
            </button>
            <button type="button" class="col-toggle" @click="csv">
              <Icon name="download" size="sm" />CSV
            </button>
            <IconButton label="关闭全屏" @click="closeModal">
              <Icon name="close" size="lg" />
            </IconButton>
          </div>
        </div>
        <div class="figure-modal-body">
          <div v-if="showTable || !modalChart" class="scroll-modal">
            <table>
              <thead>
                <tr>
                  <th class="sortable" @click="toggleSort('label')">{{ table.groupBy || '列名' }}</th>
                  <th v-for="key in fields" :key="key" class="sortable" @click="toggleSort(key)">
                    {{ metrics[key] }}
                  </th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="({ label, stats }, i) in displayedRows" :key="i">
                  <td>{{ label }}</td>
                  <td v-for="key in fields" :key="key">{{ numberText(stats[key]) }}</td>
                </tr>
              </tbody>
            </table>
          </div>
          <div v-else class="scroll-modal">
            <svg
              :width="modalChart.width"
              :height="modalChart.height"
              :viewBox="'0 0 ' + modalChart.width + ' ' + modalChart.height"
              :fill="svgInk"
              font-size="12"
              font-family="-apple-system, BlinkMacSystemFont, Arial, PingFang SC, Microsoft YaHei, sans-serif"
            >
              <rect width="100%" height="100%" :fill="svgSurface" />
              <g v-for="(item, i) in modalChart.legend" :key="i">
                <rect :x="item.x" :y="item.y - 8" width="9" height="9" rx="2" :fill="item.fill" />
                <text :x="item.x + 15" :y="item.y">{{ item.text }}</text>
              </g>
              <g v-if="heat">
                <defs>
                  <linearGradient :id="modalGradient">
                    <stop stop-color="#edf2ff" />
                    <stop offset="1" stop-color="#234fc7" />
                  </linearGradient>
                </defs>
                <template v-if="modalChart.min !== modalChart.max">
                  <text x="4" y="18">{{ numberText(modalChart.min, 4) }}</text>
                  <rect x="75" y="8" width="116" height="10" rx="3" :fill="'url(#' + modalGradient + ')'" />
                  <text x="201" y="18">{{ numberText(modalChart.max, 4) }}</text>
                </template>
              </g>
              <g v-for="({ label, at }, i) in modalChart.yTicks" :key="i">
                <line
                  v-if="!heat"
                  :x1="modalChart.left"
                  :x2="modalChart.right"
                  :y1="at"
                  :y2="at"
                  :stroke="label === '0' ? svgZeroLine : svgGridLine"
                  :stroke-dasharray="label === '0' ? 'none' : '3 3'"
                />
                <text :x="modalChart.left - 10" :y="at + 4" text-anchor="end">
                  {{ shorten(label, modalChart.left - 12) }}
                </text>
              </g>
              <g text-anchor="middle">
                <text
                  v-for="({ label, at }, i) in modalChart.xTicks"
                  :key="i"
                  :x="at"
                  :y="modalChart.bottom + 20"
                >
                  {{ shorten(label, modalChart.labelWidth) }}
                </text>
                <text :x="(modalChart.left + modalChart.right) / 2" :y="modalChart.bottom + 43">
                  {{ modalChart.xTitle }}
                </text>
              </g>
              <g v-for="(r, i) in modalChart.bars" :key="i">
                <title>{{ r.tip }}</title>
                <rect :x="r.x" :y="r.y" :width="r.width" :height="r.height" :fill="r.fill" rx="2" />
              </g>
              <g
                v-for="(b, i) in modalChart.boxes"
                :key="i"
                :transform="'translate(' + b.x + ', 0)'"
                stroke="#3366ee"
                stroke-width="1.5"
              >
                <title>{{ b.tip }}</title>
                <line x1="0" x2="0" :y1="b.low" :y2="b.high" />
                <line
                  v-for="(y, j) in [b.low, b.high]"
                  :key="j"
                  :x1="-b.width / 4"
                  :x2="b.width / 4"
                  :y1="y"
                  :y2="y"
                />
                <rect :x="-b.width / 2" :width="b.width" :y="b.q3" :height="Math.max(1, b.q1 - b.q3)" rx="2" :fill="svgBoxFill" />
                <line :x1="-b.width / 2" :x2="b.width / 2" :y1="b.median" :y2="b.median" :stroke="svgBoxMedian" stroke-width="2.5" />
              </g>
              <g v-for="(trace, i) in modalChart.lines" :key="i" :fill="trace.fill">
                <polyline
                  v-if="table.view === 'line'"
                  :points="trace.line"
                  fill="none"
                  :stroke="trace.fill"
                  stroke-width="1.8"
                />
                <circle v-for="(p, j) in trace.points" :key="j" :cx="p.x" :cy="p.y" r="3.5" fill-opacity=".85">
                  <title>{{ p.tip }}</title>
                </circle>
              </g>
              <g v-for="(c, i) in modalChart.tiles" :key="i">
                <title>{{ c.tip }}</title>
                <rect
                  :x="c.x - c.width / 2"
                  :y="c.y - c.height / 2"
                  :width="c.width"
                  :height="c.height"
                  rx="3"
                  fill="#234fc7"
                  :fill-opacity=".08 + .92 * c.ratio"
                />
                <text :x="c.x" :y="c.y + 4" text-anchor="middle" :fill="c.ratio > 0.58 || isDark ? 'white' : '#122447'">
                  {{ shorten(c.text, c.width - 4) }}
                </text>
              </g>
            </svg>
          </div>
        </div>
      </div>
    </dialog>
  </section>
</template>

<style scoped>
.data-figure {
  max-width: 100%;
  min-width: 0;
  margin: 12px 0;
  padding: 13px 16px 9px;
  border: 1px solid var(--course-hairline);
  border-radius: var(--radius-xl);
  background: var(--course-card-bg);
  font-size: 12px;
  color: var(--color-text-muted);
  font-variant-numeric: tabular-nums;
}
.head,
.title,
.head-right,
.filters,
.foot,
.exports,
.switch {
  display: flex;
  align-items: center;
  gap: 6px 10px;
  flex-wrap: wrap;
}
.head,
.foot {
  justify-content: space-between;
}
.head-right {
  margin-left: auto;
}
.title strong {
  font-size: 14px;
  font-weight: 600;
  color: var(--color-text-strong);
}
.table-search {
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
.table-search input {
  border: 0;
  background: transparent;
  outline: none;
  width: 112px;
  font-size: 12px;
  color: var(--color-text);
}
.col-toggle {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px 8px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--course-hairline);
  background: var(--color-surface);
  color: var(--color-text-muted);
  font-size: 11.5px;
}
.col-toggle:hover {
  border-color: var(--color-accent-bd);
  color: var(--color-accent);
}
.switch {
  border-radius: var(--radius-md);
  padding: 3px;
  background: var(--color-well);
  gap: 2px;
}
button {
  padding: 3px 9px;
  border-radius: var(--radius-sm);
  font-size: 12px;
}
.switch button {
  gap: 5px;
  color: var(--color-text-muted);
}
button:hover {
  background: var(--color-hover);
  color: var(--color-accent);
}
button[aria-pressed='true'] {
  color: var(--color-accent);
  background: var(--color-surface-raised);
  box-shadow: var(--shadow-xs);
  font-weight: 500;
}
.filters {
  gap: 5px;
  margin-top: 8px;
}
.filters span {
  max-width: 100%;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  padding: 2px 8px;
  color: var(--color-accent);
  background: var(--color-accent-soft);
  border-radius: var(--radius-full);
}
.body {
  position: relative;
  margin-top: 10px;
}
.scroll {
  max-height: 460px;
  overflow: auto;
  scrollbar-width: thin;
}
.table-scroll-wrap {
  border: 1px solid var(--course-hairline);
  border-radius: var(--radius-md);
}
table {
  border-collapse: separate;
  border-spacing: 0;
  min-width: 100%;
  color: var(--color-text);
}
th,
td {
  padding: 8px 10px;
  text-align: right;
  white-space: nowrap;
  border-bottom: 1px solid var(--course-hairline);
}
td:first-child,
th:first-child {
  position: sticky;
  left: 0;
  text-align: left;
  background: var(--course-card-bg);
  max-width: 160px;
  overflow: hidden;
  text-overflow: ellipsis;
}
th,
th:first-child {
  position: sticky;
  top: 0;
  z-index: 1;
  font-weight: 550;
  color: var(--color-text-muted);
  background: var(--course-table-head);
}
th:first-child {
  z-index: 2;
}
th.sortable {
  cursor: pointer;
  user-select: none;
}
th.sortable:hover {
  color: var(--color-text);
}
.sort-mark {
  margin-left: 3px;
  font-size: 10px;
  opacity: 0.6;
}
tbody tr:hover td {
  background: var(--course-row-hover);
}
tbody tr:last-child td {
  border-bottom: none;
}
.mark:hover {
  opacity: 0.78;
}
circle:hover {
  fill-opacity: 1;
  stroke: rgba(23, 61, 153, 0.28);
}
.tip {
  position: absolute;
  z-index: 4;
  width: max-content;
  max-width: min(220px, 94%);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  pointer-events: none;
  color: #ffffff;
  background: rgba(18, 28, 52, 0.94);
  padding: 7px 10px;
  border-radius: var(--radius-md);
  box-shadow: var(--shadow-md);
}
.foot {
  margin-top: 8px;
  border-top: 1px solid var(--course-hairline);
  padding-top: 6px;
}
.foot span {
  flex: 1 1 170px;
}
.exports {
  margin-left: auto;
  gap: 0;
}
.exports button {
  color: var(--color-link);
  font-weight: 500;
  padding-inline: 7px;
}
p[role='alert'] {
  color: var(--color-danger);
  margin-top: 6px;
}
.figure-modal {
  margin: auto;
  width: min(1100px, 94vw);
  max-height: 88vh;
  border: 1px solid var(--course-hairline);
  border-radius: var(--radius-xl);
  background: var(--color-surface-raised);
  color: var(--color-text);
  box-shadow: var(--shadow-xl);
  padding: 0;
  overflow: hidden;
}
.figure-modal::backdrop {
  background: var(--color-scrim);
  backdrop-filter: blur(2px);
}
.figure-modal-inner {
  display: flex;
  flex-direction: column;
  max-height: 88vh;
}
.figure-modal-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 18px;
  border-bottom: 1px solid var(--course-hairline);
}
.figure-modal-body {
  padding: 16px 20px 20px;
  overflow: auto;
}
.scroll-modal {
  overflow: auto;
}
</style>
