<script setup lang="ts">
import PointChart from './PointChart.vue';
import { ref } from 'vue';
import type { Artifact } from './types';
defineProps<{ items: Artifact[] }>();
const warning = ref('');
async function download(item: Artifact) {
  warning.value = '';
  try {
    const response = await fetch('/api/artifacts/' + item.id);
    if (!response.ok) throw Error();
    const link = document.createElement('a');
    link.href = URL.createObjectURL(await response.blob());
    link.download = item.name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 30000);
  } catch {
    warning.value = '临时文件已过期，请重新运行分析。';
  }
}
</script>
<template>
  <section v-for="item in items" :key="item.id" class="artifact">
    <header>
      <strong>{{ item.title || item.name }}</strong>
      <span v-if="item.count !== undefined"
        >{{ item.count }} 行{{ item.count > 30 ? ' · 预览前 30 行' : '' }}</span
      >
      <button type="button" @click="download(item)">
        下载 {{ item.name.split('.').pop()?.toUpperCase() }}
      </button>
    </header>
    <PointChart v-if="item.type === 'chart'" :item="item" />
    <img
      v-if="item.type === 'image'"
      :src="'/api/artifacts/' + item.id"
      :alt="item.name"
      @error="warning = '图片已过期，请重新运行分析。'"
    />
    <div v-if="item.type === 'table'" class="scroll">
      <table>
        <thead>
          <tr>
            <th v-for="(c, i) in item.columns" :key="i">{{ c }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="(row, i) in item.rows" :key="i">
            <td v-for="(cell, j) in row" :key="j">{{ cell ?? '—' }}</td>
          </tr>
        </tbody>
      </table>
    </div>
  </section>
  <small v-if="warning" role="alert">{{ warning }}</small>
</template>
<style scoped>
.artifact {
  margin: 14px 0;
  border: 1px solid color-mix(in srgb, currentColor 16%, transparent);
  border-radius: 12px;
  overflow: hidden;
  font-size: 13px;
}
header {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 14px;
  flex-wrap: wrap;
}
strong {
  overflow-wrap: anywhere;
}
span {
  opacity: 0.65;
}
button {
  margin-left: auto;
  font: inherit;
  color: inherit;
  cursor: pointer;
  border: 0;
  border-radius: 7px;
  padding: 5px 10px;
  background: color-mix(in srgb, currentColor 7%, transparent);
}
button:hover {
  background: color-mix(in srgb, currentColor 13%, transparent);
}
img {
  display: block;
  max-width: 100%;
  margin: auto;
}
.scroll {
  overflow: auto;
  max-height: 330px;
}
table {
  width: 100%;
  border-collapse: collapse;
  font-variant-numeric: tabular-nums;
}
th,
td {
  padding: 7px 14px;
  white-space: nowrap;
  text-align: left;
  border-top: 1px solid color-mix(in srgb, currentColor 10%, transparent);
}
th {
  background: color-mix(in srgb, currentColor 4%, transparent);
}
</style>
