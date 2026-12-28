<script setup lang="ts">
import example from '../../../course/data/example.json';
import { computed, nextTick, ref, watch } from 'vue';
import Icon from '../ui/components/ui/Icon.vue';
import IconButton from '../ui/components/ui/IconButton.vue';
import { download, saveFigure } from './data-figure';
import MolViewer from './MolViewer.vue';

type Tab = 'structure' | 'analysis';
type Stats = { count: number; mean: number | null; median: number | null; zeroCount: number };
type Summary = Stats & {
  groups: (Stats & { n: number })[];
  histogram: { lo: number; hi: number; count: number }[];
  byGroupBins?: { n: number; counts: number[] }[];
};

const props = defineProps<{
  state: { groups: number[]; sites: number[]; view: string };
  summary: Summary;
  tab: Tab;
}>();

const format = (value: number) => value.toLocaleString('en-US');
const fixed = (value: number | null) => (value === null ? '—' : value.toFixed(3));
const all = computed(() => props.state.groups.length === example.counts.length);
const scope = computed(() => (all.value ? '全部记录' : props.state.groups.join('、') + ' 点组'));

const asTable = ref(props.state.view === 'table');
const fullRange = ref(false);
const modalRef = ref<HTMLDialogElement>();
const modalOpen = ref(false);
const plotWrap = ref<HTMLElement>();

function openModal() {
  modalOpen.value = true;
  void nextTick(() => modalRef.value?.showModal());
}

function closeModal() {
  modalRef.value?.close();
  modalOpen.value = false;
}

watch(
  () => [props.state.view, props.summary],
  () => {
    asTable.value = props.state.view === 'table';
    hover.value = undefined;
    tip.value = undefined;
  },
);

const histogram = computed(() => props.state.view === 'histogram');
const hasChart = computed(() => props.state.view !== 'table');
const showTable = computed(() => !hasChart.value || asTable.value);
const bins = computed(() => props.summary.histogram);
const colors = ['var(--brand)', '#14988f', '#935ac4', '#d7802b', '#dc607c'];
const exportPaletteColors = ['#3366ee', '#14988f', '#935ac4', '#d7802b', '#dc607c'];

const series = computed(() =>
  histogram.value
    ? props.summary.byGroupBins?.map(({ n, counts }, index) => {
        const size = props.summary.groups.find((g) => g.n === n)?.count || 0;
        return {
          n,
          size,
          counts,
          shares: counts.map((count) => (size > 0 ? (100 * count) / size : 0)),
          color: colors[index % colors.length]!,
        };
      })
    : undefined,
);

const lastActiveBinIndex = computed(() => {
  const list = bins.value;
  let last = list.length - 1;
  while (last > 3 && (list[last]?.count ?? 0) === 0) last--;
  return Math.min(list.length - 1, last + 1);
});

const hasEmptyTail = computed(
  () => histogram.value && bins.value.length - 1 - lastActiveBinIndex.value >= 3,
);

const visibleEndIndex = computed(() =>
  !histogram.value || fullRange.value || !hasEmptyTail.value
    ? bins.value.length - 1
    : lastActiveBinIndex.value,
);

function niceStep(peak: number, countMode: boolean) {
  if (!Number.isFinite(peak) || peak <= 0) return countMode ? 1 : 0.25;
  const raw = peak / 4;
  const unit = 10 ** Math.floor(Math.log10(raw));
  const nice = ([1, 2, 2.5, 5, 10].find((m) => m * unit >= raw) ?? 10) * unit;
  return countMode ? Math.max(1, Math.ceil(nice)) : nice;
}

const ticks = computed(() => {
  if (series.value) {
    const peak = Math.max(0, ...series.value.flatMap((g) => g.shares));
    const step = peak <= 0 ? 5 : Math.ceil(peak / 20) * 5;
    return [4, 3, 2, 1, 0].map((i) => i * step);
  }
  const peak = histogram.value
    ? Math.max(0, ...bins.value.map((b) => b.count))
    : Math.max(0, ...props.summary.groups.map((g) => Math.max(g.mean ?? 0, g.median ?? 0)));
  const step = niceStep(peak, histogram.value);
  return [4, 3, 2, 1, 0].map((i) => Number((i * step).toPrecision(6)));
});

const yMarginPx = computed(() => {
  const longest = Math.max(
    ...ticks.value.map((t) => (format(t) + (series.value ? '%' : '')).length),
  );
  return Math.max(44, longest * 8 + 14);
});

const scale = (n: number | null) => {
  const top = ticks.value[0] || 1;
  if (!Number.isFinite(top) || top <= 0) return '0%';
  return Math.max(0, Math.min(100, ((n ?? 0) / top) * 100)) + '%';
};

const hover = ref<number>();
const tip = ref<{ text: string; left: string; top: string; above: boolean }>();

function describeColumn(index: number) {
  if (histogram.value) {
    const b = bins.value[index];
    if (!b) return '';
    const range = '[' + b.lo + ', ' + b.hi + (index === bins.value.length - 1 ? ']' : ')');
    if (series.value) {
      return (
        range +
        '\n' +
        series.value
          .map((g) => `${g.n} 点组：${format(g.counts[index] ?? 0)} 条 (${(g.shares[index] ?? 0).toFixed(1)}%)`)
          .join('\n')
      );
    }
    return `${range}\n${format(b.count)} 条记录`;
  }
  const g = props.summary.groups[index];
  return g
    ? `${g.n} 点组（n = ${format(g.count)}）\n均值 ${fixed(g.mean)} · 中位数 ${fixed(g.median)}\n零值 ${format(g.zeroCount)} 条`
    : '';
}

function onColPointerMove(index: number, event: PointerEvent) {
  hover.value = index;
  const container = plotWrap.value;
  if (!container) return;
  const text = describeColumn(index);
  if (!text) {
    tip.value = undefined;
    return;
  }
  const rect = container.getBoundingClientRect();
  const x = event.clientX - rect.left;
  const y = event.clientY - rect.top;
  const tipW = Math.min(230, Math.max(140, rect.width - 16));
  const above = y > rect.height * 0.52;
  tip.value = {
    text,
    above,
    left: Math.max(6, Math.min(x + 12, rect.width - tipW - 6)) + 'px',
    top: Math.max(8, Math.min(rect.height - 8, y + (above ? -12 : 12))) + 'px',
  };
}

function clearHover() {
  hover.value = undefined;
  tip.value = undefined;
}

const exporting = ref(false);
const exportError = ref('');
const exportSvg = ref<SVGSVGElement>();

const exportPlot = computed(() => {
  const labels = series.value
    ? series.value.map((s) => s.n + ' 点组 (n = ' + format(s.size) + ')')
    : histogram.value
      ? ['记录数']
      : ['均值', '中位数'];
  const palette = histogram.value ? exportPaletteColors : ['#3366ee', '#35aaa3'];
  const activeBins = bins.value.slice(0, visibleEndIndex.value + 1);
  const columns = histogram.value
    ? activeBins.map((b, i) => ({
        label: i % 2 ? '' : String(b.lo),
        values: series.value?.map((s) => s.shares[i] ?? 0) ?? [b.count],
      }))
    : props.summary.groups.map((g) => ({ label: g.n + ' 点', values: [g.mean, g.median] }));

  const legendItems: { label: string; x: number; y: number; fill: string }[] = [];
  let lx = 60;
  let ly = 18;
  for (const [j, label] of labels.entries()) {
    const itemW = Math.max(120, label.length * 10 + 30);
    if (lx + itemW > 780 && lx > 60) {
      lx = 60;
      ly += 22;
    }
    legendItems.push({ label, x: lx, y: ly, fill: palette[j % palette.length]! });
    lx += itemW;
  }
  const plotTop = ly + 26;
  const plotBottom = plotTop + 220;
  const totalHeight = plotBottom + 58;
  const slot = 720 / Math.max(1, columns.length);
  const bar = Math.min(44, (slot * 0.88) / Math.max(1, labels.length));
  const topTick = ticks.value[0] || 1;
  return {
    labels,
    legendItems,
    palette,
    columns,
    activeBins,
    slot,
    bar,
    plotTop,
    plotBottom,
    totalHeight,
    axis: histogram.value ? '相对适应度（fitness）' : '突变数',
    height: (value: number | null) => Math.max(0, (220 * (value ?? 0)) / topTick),
  };
});

async function save(formatName: 'svg' | 'png') {
  if (exporting.value) return;
  exporting.value = true;
  exportError.value = '';
  try {
    await nextTick();
    if (!exportSvg.value) return;
    const label = histogram.value ? (series.value ? '组内百分比' : '记录数分布') : '分组比较';
    await saveFigure(exportSvg.value, example.name + '-' + label, formatName, [
      example.name + ' · 相对适应度 · ' + label,
      scope.value + ' · ' + format(props.summary.count) + ' 条记录',
    ]);
  } catch {
    exportError.value = '图片导出失败，请重试或改用其他格式。';
  } finally {
    exporting.value = false;
  }
}

function saveCsv() {
  const rows = props.summary.groups.map((g) =>
    [g.n, g.count, g.mean ?? '', g.median ?? '', g.zeroCount].join(','),
  );
  download(
    `${example.name}-分组统计.csv`,
    new Blob(['\uFEFF' + ['n_mutations,count,mean,median,zeroCount', ...rows].join('\r\n') + '\r\n'], {
      type: 'text/csv;charset=utf-8',
    }),
  );
}
</script>

<template>
  <section class="course-results">
    <section v-if="tab === 'structure'" class="structure">
      <MolViewer
        :title="example.name"
        :badge="example.pdb"
        :subtitle="`${example.chain} 链 · ${example.caption}`"
        :sites="state.sites"
        :available-sites="example.positions"
        aria-label="参考结构交互视图"
        :footer-right="`${example.pdb} 参考坐标 · 拖动旋转`"
      />
    </section>

    <section v-else class="plot">
      <div class="row plot-heading">
        <div class="title-block">
          <h3>相对适应度</h3>
          <span class="scope-pill">{{ scope }} · {{ format(summary.count) }} 条记录</span>
        </div>
        <div class="head-controls">
          <button
            v-if="hasEmptyTail && !showTable"
            type="button"
            class="range-toggle"
            :aria-pressed="fullRange"
            @click="fullRange = !fullRange"
          >
            {{ fullRange ? '紧凑显示' : '全量区间 (0–9)' }}
          </button>
          <div v-if="hasChart" class="switch" role="group" aria-label="查看方式">
            <button type="button" :aria-pressed="!showTable" @click="asTable = false">
              <Icon name="chart-bar" size="sm" />{{ histogram ? '分布图' : '分组比较' }}
            </button>
            <button type="button" :aria-pressed="showTable" @click="asTable = true">统计表</button>
          </div>
          <IconButton
            size="sm"
            label="全屏放大图表"
            tooltip="全屏放大"
            @click="openModal"
          >
            <Icon name="expand" size="sm" />
          </IconButton>
        </div>
      </div>

      <div ref="plotWrap" class="graph" @pointerleave="clearHover">
        <div v-if="showTable" class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>突变数</th>
                <th>记录数</th>
                <th>均值</th>
                <th>中位数</th>
                <th>零值数</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="g in summary.groups" :key="g.n">
                <td>{{ g.n }}</td>
                <td>{{ format(g.count) }}</td>
                <td>{{ fixed(g.mean) }}</td>
                <td>{{ fixed(g.median) }}</td>
                <td>{{ format(g.zeroCount) }}</td>
              </tr>
            </tbody>
          </table>
        </div>

        <template v-else>
          <div v-if="series" class="legend">
            <span v-for="g in series" :key="g.n">
              <i :style="{ background: g.color }" />{{ g.n }} 点组 (n = {{ format(g.size) }})
            </span>
          </div>
          <div v-else class="legend">
            <span><i />{{ histogram ? '记录数' : '均值' }}</span>
            <span v-if="!histogram"><i class="median" />中位数</span>
          </div>

          <div
            class="plot-area"
            :style="{ marginLeft: yMarginPx + 'px' }"
          >
            <div class="grid">
              <div v-for="tick in ticks" :key="tick">
                <span>{{ format(tick) }}{{ series ? '%' : '' }}</span>
              </div>
            </div>

            <template v-if="histogram">
              <div
                v-for="(bin, i) in bins"
                :key="bin.lo"
                class="column bin"
                :class="{ active: hover === i, 'tail-hidden': i > visibleEndIndex }"
                @pointermove="onColPointerMove(i, $event)"
              >
                <template v-if="series">
                  <div
                    v-for="g in series"
                    :key="g.n"
                    class="bar"
                    :style="{ height: scale(g.shares[i] ?? 0), background: g.color }"
                  />
                </template>
                <div v-else class="bar" :style="{ height: scale(bin.count) }" />
                <span v-if="i % 2 === 0">{{ bin.lo }}</span>
                <span v-if="i === visibleEndIndex" class="end">{{ bin.hi }}</span>
              </div>
            </template>

            <template v-else>
              <div
                v-for="(group, i) in summary.groups"
                :key="group.n"
                class="column"
                :class="{ active: hover === i }"
                @pointermove="onColPointerMove(i, $event)"
              >
                <div class="bar" :style="{ height: scale(group.mean) }" />
                <div class="bar median" :style="{ height: scale(group.median) }" />
                <span>{{ group.n }} 点</span>
              </div>
            </template>
          </div>

          <p class="readout">{{ histogram ? '相对适应度（fitness）' : '突变数' }}</p>

          <div
            v-if="tip"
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
        </template>
      </div>

      <div class="foot">
        <span class="foot-note">
          {{
            showTable
              ? 'GB1 内置教学案例分组统计（默认保留有效零值）'
              : hasEmptyTail && !fullRange
                ? `已自动隐藏右侧空区间（>${bins[visibleEndIndex]?.hi}），点击上方可切换 0–9 全量区间`
                : '悬停柱体查看详细统计值'
          }}
        </span>
        <div class="downloads">
          <Icon name="download" size="sm" />
          <template v-if="!showTable">
            <button type="button" title="导出 SVG 图片" :disabled="exporting" @click="save('svg')">
              SVG
            </button>
            <button type="button" title="导出 PNG 图片" :disabled="exporting" @click="save('png')">
              PNG
            </button>
          </template>
          <button type="button" title="导出分组统计 CSV" @click="saveCsv">CSV</button>
        </div>
      </div>

      <p v-if="exportError" role="alert" class="export-err">{{ exportError }}</p>

      <div v-if="exporting" hidden>
        <svg
          ref="exportSvg"
          :viewBox="'0 0 800 ' + exportPlot.totalHeight"
          fill="#5c6880"
          font-size="13"
          font-family="-apple-system, BlinkMacSystemFont, Arial, PingFang SC, Microsoft YaHei, sans-serif"
        >
          <rect width="100%" height="100%" fill="white" />
          <g v-for="(item, j) of exportPlot.legendItems" :key="j">
            <rect :x="item.x" :y="item.y - 10" width="10" height="10" rx="2" :fill="item.fill" />
            <text :x="item.x + 16" :y="item.y">{{ item.label }}</text>
          </g>
          <g
            v-for="(tick, i) in ticks"
            :key="tick"
            :transform="'translate(0,' + (exportPlot.plotTop + 55 * i) + ')'"
          >
            <line
              x1="60"
              x2="780"
              :data-grid="tick ? 'grid' : 'zero'"
              stroke="#dce3ef"
              :stroke-dasharray="tick ? '4 3' : 'none'"
            />
            <text x="50" y="4" text-anchor="end">{{ format(tick) }}{{ series ? '%' : '' }}</text>
          </g>
          <g
            v-for="(column, i) of exportPlot.columns"
            :key="i"
            :transform="'translate(' + (60 + exportPlot.slot * (i + 0.5)) + ',0)'"
          >
            <title>{{ describeColumn(i) }}</title>
            <rect
              v-for="(v, j) of column.values"
              :key="j"
              :x="(j - column.values.length / 2) * exportPlot.bar + 0.75"
              :y="exportPlot.plotBottom - exportPlot.height(v)"
              :height="exportPlot.height(v)"
              :width="Math.max(1, exportPlot.bar - 1.5)"
              :fill="exportPlot.palette[j % exportPlot.palette.length]"
              rx="2"
            />
            <text :x="histogram ? -exportPlot.slot / 2 : 0" :y="exportPlot.plotBottom + 20" text-anchor="middle">
              {{ column.label }}
            </text>
          </g>
          <text v-if="histogram" x="780" :y="exportPlot.plotBottom + 20" text-anchor="middle">
            {{ exportPlot.activeBins.at(-1)?.hi }}
          </text>
          <text x="420" :y="exportPlot.plotBottom + 46" text-anchor="middle">{{ exportPlot.axis }}</text>
        </svg>
      </div>

      <dialog ref="modalRef" class="figure-modal" @close="modalOpen = false" @click.self="closeModal">
        <div v-if="modalOpen" class="figure-modal-inner">
          <div class="figure-modal-bar">
            <strong>{{ example.name }} · 相对适应度（{{ scope }} · {{ format(summary.count) }} 条）</strong>
            <div class="head-controls">
              <button v-if="!showTable" type="button" class="modal-action" @click="save('png')">
                <Icon name="download" size="sm" />PNG
              </button>
              <button type="button" class="modal-action" @click="saveCsv">
                <Icon name="download" size="sm" />CSV
              </button>
              <IconButton label="关闭全屏" @click="closeModal">
                <Icon name="close" size="lg" />
              </IconButton>
            </div>
          </div>
          <div class="figure-modal-body">
            <div v-if="showTable" class="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>突变数</th>
                    <th>记录数</th>
                    <th>均值</th>
                    <th>中位数</th>
                    <th>零值数</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="g in summary.groups" :key="g.n">
                    <td>{{ g.n }}</td>
                    <td>{{ format(g.count) }}</td>
                    <td>{{ fixed(g.mean) }}</td>
                    <td>{{ fixed(g.median) }}</td>
                    <td>{{ format(g.zeroCount) }}</td>
                  </tr>
                </tbody>
              </table>
            </div>
            <template v-else>
              <div v-if="series" class="legend">
                <span v-for="g in series" :key="g.n">
                  <i :style="{ background: g.color }" />{{ g.n }} 点组 (n = {{ format(g.size) }})
                </span>
              </div>
              <div class="plot-area plot-area-large" :style="{ marginLeft: yMarginPx + 'px' }">
                <div class="grid">
                  <div v-for="tick in ticks" :key="tick">
                    <span>{{ format(tick) }}{{ series ? '%' : '' }}</span>
                  </div>
                </div>
                <template v-if="histogram">
                  <div
                    v-for="(bin, i) in bins"
                    :key="bin.lo"
                    class="column bin"
                    :class="{ 'tail-hidden': i > visibleEndIndex }"
                    :title="describeColumn(i)"
                  >
                    <template v-if="series">
                      <div
                        v-for="g in series"
                        :key="g.n"
                        class="bar"
                        :style="{ height: scale(g.shares[i] ?? 0), background: g.color }"
                      />
                    </template>
                    <div v-else class="bar" :style="{ height: scale(bin.count) }" />
                    <span v-if="i % 2 === 0">{{ bin.lo }}</span>
                    <span v-if="i === visibleEndIndex" class="end">{{ bin.hi }}</span>
                  </div>
                </template>
                <template v-else>
                  <div
                    v-for="(group, i) in summary.groups"
                    :key="group.n"
                    class="column"
                    :title="describeColumn(i)"
                  >
                    <div class="bar" :style="{ height: scale(group.mean) }" />
                    <div class="bar median" :style="{ height: scale(group.median) }" />
                    <span>{{ group.n }} 点</span>
                  </div>
                </template>
              </div>
              <p class="readout">{{ histogram ? '相对适应度（fitness）' : '突变数' }}</p>
            </template>
          </div>
        </div>
      </dialog>
    </section>
  </section>
</template>

<style scoped>
.course-results {
  border: 1px solid var(--course-hairline);
  background: var(--course-card-bg);
  padding: 14px 18px 10px;
  border-radius: var(--radius-xl);
  margin-top: 12px;
  font-size: 13px;
  min-width: 0;
  overflow: hidden;
  font-variant-numeric: tabular-nums;
}
.row,
.legend,
.legend span,
.title-block,
.head-controls {
  display: flex;
  align-items: center;
  gap: 8px;
}
.row {
  justify-content: space-between;
}
.plot-heading {
  flex-wrap: wrap;
}
.title-block {
  flex-wrap: wrap;
}
h3 {
  font-size: 14px;
  font-weight: 600;
  color: var(--color-text-strong);
}
.scope-pill {
  font-size: 12px;
  color: var(--color-text-muted);
}
.head-controls {
  margin-left: auto;
  flex-wrap: wrap;
}
.range-toggle {
  padding: 3px 8px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--course-hairline);
  background: var(--color-surface);
  color: var(--color-text-muted);
  font-size: 12px;
}
.range-toggle:hover,
.range-toggle[aria-pressed='true'] {
  color: var(--color-accent);
  border-color: var(--color-accent-bd);
  background: var(--color-accent-soft);
}
.switch {
  display: flex;
  align-items: center;
  border-radius: var(--radius-md);
  padding: 3px;
  background: var(--color-well);
  gap: 2px;
}
.switch button {
  padding: 3px 9px;
  border-radius: var(--radius-sm);
  font-size: 12px;
  color: var(--color-text-muted);
  gap: 5px;
}
.switch button:hover {
  color: var(--color-text);
}
.switch button[aria-pressed='true'] {
  color: var(--color-accent);
  background: var(--color-surface-raised);
  box-shadow: var(--shadow-xs);
  font-weight: 500;
}
.legend {
  flex-wrap: wrap;
  font-size: 12px;
  color: var(--color-text-muted);
  margin-bottom: 4px;
}
.legend i {
  width: 9px;
  height: 9px;
  background: var(--brand);
  border-radius: 3px;
  flex: none;
}
.graph {
  position: relative;
  margin-top: 12px;
}
.table-wrap {
  overflow-x: auto;
  scrollbar-width: thin;
}
table {
  width: 100%;
  border-collapse: collapse;
  font-size: 13px;
  color: var(--color-text);
}
th,
td {
  text-align: left;
  padding: 9px 10px;
  border-bottom: 1px solid var(--course-hairline);
}
th {
  background: var(--course-table-head);
  color: var(--color-text-muted);
  font-size: 12px;
  font-weight: 550;
}
tbody tr:hover td {
  background: var(--course-row-hover);
}
.plot-area {
  position: relative;
  display: flex;
  height: 184px;
  margin: 20px 10px 32px 46px;
  font-size: 12px;
  color: var(--color-text-muted);
}
.plot-area-large {
  height: 340px;
}
.grid {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  pointer-events: none;
}
.grid div {
  position: relative;
  border-top: 1px dashed var(--course-hairline);
}
.grid div:last-child {
  border-top-style: solid;
  border-top-color: var(--color-line);
}
.grid span {
  position: absolute;
  white-space: nowrap;
  right: calc(100% + 8px);
  transform: translateY(-50%);
}
.column {
  flex: 1;
  position: relative;
  display: flex;
  justify-content: center;
  align-items: end;
  gap: 3px;
  transition: background 0.12s ease;
}
.column:hover,
.column.active {
  background: color-mix(in srgb, var(--color-accent) 7%, transparent);
}
.column.tail-hidden {
  display: none;
}
.column span {
  position: absolute;
  top: calc(100% + 6px);
  white-space: nowrap;
}
.bin span {
  left: 0;
  transform: translateX(-50%);
}
.bin .end {
  left: 100%;
}
.bar {
  width: min(32%, 40px);
  background: var(--brand);
  border-radius: 3px 3px 0 0;
  transition: height 0.2s var(--ease-out);
}
.bar.median,
.legend .median {
  background: #35aaa3;
}
.bin .bar {
  width: 84%;
}
.bin {
  gap: 1px;
  padding: 0 2px;
}
.readout {
  text-align: center;
  font-size: 12px;
  color: var(--color-text-muted);
}
.tip {
  position: absolute;
  z-index: 4;
  width: max-content;
  max-width: min(230px, 92%);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  pointer-events: none;
  color: #ffffff;
  background: rgba(18, 28, 52, 0.94);
  padding: 7px 10px;
  border-radius: var(--radius-md);
  font-size: 12px;
  line-height: 1.5;
  box-shadow: var(--shadow-md);
}
.foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  margin-top: 10px;
  padding-top: 7px;
  border-top: 1px solid var(--course-hairline);
  font-size: 12px;
  color: var(--color-text-muted);
}
.foot-note {
  flex: 1 1 180px;
}
.downloads {
  display: flex;
  align-items: center;
  gap: 2px;
  color: var(--color-text-muted);
  margin-left: auto;
}
.downloads button {
  color: var(--color-link);
  font-weight: 500;
  padding: 3px 7px;
  border-radius: var(--radius-sm);
  font-size: 12px;
}
.downloads button:hover {
  background: var(--color-hover);
}
.export-err {
  margin-top: 6px;
  font-size: 12px;
  color: var(--color-danger);
}
.figure-modal {
  margin: auto;
  width: min(1040px, 94vw);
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
  padding: 18px 22px 22px;
  overflow: auto;
}
.modal-action {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 4px 10px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--course-hairline);
  font-size: 12px;
  color: var(--color-link);
}
</style>
