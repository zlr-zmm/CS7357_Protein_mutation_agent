<script setup lang="ts">
import { computed, ref } from 'vue';

import { axisLabels } from './result-export';
import type { Artifact } from './types';
const props = defineProps<{ item: Artifact }>();
const hover = ref('');
const plot = computed(() => {
  const rows = props.item.rows as [number, number][];
  const axis = (i: 0 | 1) => {
    const values = rows.map((r) => r[i]);
    const min = Math.min(...values),
      max = Math.max(...values);
    return {
      ...axisLabels(min, max),
      scale: (v: number) => (max === min ? 0.5 : (v - min) / (max - min)),
    };
  };
  const x = axis(0),
    y = axis(1);
  const points = rows.map(([a, b]) => ({
    x: 80 + x.scale(a) * 480,
    y: 246 - y.scale(b) * 210,
    text: a + ' , ' + b,
  }));
  const extra = Math.max(0, Math.max(y.low.length, y.high.length) * 8 - 62);
  const viewBox = [-extra, 0, 620 + extra, 302].join(' ');
  return { x, y, viewBox, points, line: points.map((p) => p.x + ',' + p.y).join(' ') };
});
</script>
<template>
  <svg :viewBox="plot.viewBox" width="100%" :aria-label="item.title" @mouseleave="hover = ''">
    <path d="M76 27 V250 H570" fill="none" stroke="currentColor" opacity=".4" />
    <g fill="currentColor" font-size="12">
      <text x="76" y="18">{{ item.columns?.[1] }}</text>
      <text x="66" y="40" text-anchor="end">{{ plot.y.high }}</text>
      <text x="66" y="247" text-anchor="end">{{ plot.y.low }}</text>
      <text x="80" y="270">{{ plot.x.low }}</text>
      <text x="560" y="270" text-anchor="end">{{ plot.x.high }}</text>
      <text x="320" y="287" text-anchor="middle">{{ item.columns?.[0] }}</text>
      <text x="560" y="18" text-anchor="end">{{ hover }}</text>
    </g>
    <polyline v-if="item.kind === 'line'" :points="plot.line" fill="none" stroke="#329989" stroke-width="2" />
    <circle
      v-for="(p, i) in plot.points"
      :key="i"
      :cx="p.x"
      :cy="p.y"
      r="4"
      fill="#329989"
      @mouseenter="hover = p.text"
    >
      <title>{{ p.text }}</title>
    </circle>
  </svg>
</template>
<style scoped>
circle:hover {
  fill: #c17721;
  r: 6px;
}
</style>
