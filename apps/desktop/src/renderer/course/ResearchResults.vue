<script setup lang="ts">
import { computed } from 'vue';
import type { StructureFile } from './mol-viewer.js';
import MolViewer from './MolViewer.vue';

const props = defineProps<{ structure: StructureFile }>();

const subtitle = computed(() =>
  [props.structure.method, props.structure.resolution && props.structure.resolution + ' Å']
    .filter(Boolean)
    .join(' · '),
);

const footerLeft = computed(() => `${props.structure.source} · ${props.structure.chainCount} 条链`);

const footerRight = computed(() => {
  if (props.structure.chain) {
    const sites = props.structure.sites.length
      ? ' · 标记 ' + props.structure.sites.join('、') + ' 位'
      : '';
    return `显示 ${props.structure.chain} 链${sites}`;
  }
  const preview = props.structure.chains.slice(0, 8).join('、');
  return preview + (props.structure.chainCount > 8 ? '…' : '');
});
</script>

<template>
  <section v-if="structure" class="structure-file panel">
    <MolViewer
      :structure="structure"
      :title="structure.id"
      :subtitle="subtitle"
      :sites="structure.sites"
      :aria-label="structure.id + ' 结构交互视图'"
      :download-href="structure.path"
      :download-filename="structure.filename"
      :download-label="'保存 ' + structure.format.toUpperCase()"
      :footer-left="footerLeft"
      :footer-right="footerRight"
    />
  </section>
</template>

<style scoped>
.panel {
  border: 1px solid var(--course-hairline);
  background: var(--course-card-bg);
  padding: 14px 18px 12px;
  border-radius: var(--radius-xl);
  margin: 12px 0;
  font-size: 13px;
  overflow: hidden;
  min-width: 0;
}
</style>
