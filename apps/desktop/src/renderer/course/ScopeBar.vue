<script setup lang="ts">
import Icon from '../ui/components/ui/Icon.vue';
import { numberText } from './data-figure';
import type { ScopeInfo } from './types';

defineProps<{
  scope: ScopeInfo;
  busy: boolean;
  isGb1: boolean;
}>();

const emit = defineEmits<{
  removeFilter: [index: number];
  resetScope: [];
  quickPrompt: [text: string];
}>();
</script>

<template>
  <div class="scope-bar" role="region" aria-label="当前分析范围">
    <div class="scope-left">
      <span class="scope-dataset">
        <Icon name="database" size="sm" />
        <strong>{{ scope.dataset }}</strong>
      </span>
      <span class="scope-count" :class="{ filtered: scope.activeRows !== scope.totalRows }">
        {{
          scope.sourceCount
            ? `${scope.sourceCount} 张表 · 首表 ${numberText(scope.totalRows)} 行`
            : scope.multiple
              ? `当前 ${numberText(scope.activeRows)} 行`
              : scope.activeRows !== scope.totalRows
                ? `当前 ${numberText(scope.activeRows)} / ${numberText(scope.totalRows)} 行`
                : `全表 ${numberText(scope.totalRows)} 行`
        }}
      </span>
      <span v-if="scope.groupBy" class="scope-meta">分组: {{ scope.groupBy }}</span>
      <span v-if="scope.sites?.length" class="scope-meta">
        3D 位点: {{ scope.sites.join('、') }}
      </span>
      <template v-if="scope.filters.length">
        <span
          v-for="(f, idx) in scope.filters"
          :key="idx"
          class="scope-chip"
          :title="f.label"
        >
          <span>{{ f.label }}</span>
          <button
            type="button"
            class="scope-chip-x"
            :aria-label="'移除筛选 ' + f.label"
            :disabled="busy"
            @click="emit('removeFilter', idx)"
          >
            <Icon name="close" size="sm" />
          </button>
        </span>
        <button
          type="button"
          class="scope-reset"
          :disabled="busy"
          @click="emit('resetScope')"
        >
          重置筛选
        </button>
      </template>
    </div>

    <div class="scope-quick">
      <button
        v-if="isGb1"
        type="button"
        class="scope-action"
        :disabled="busy"
        @click="emit('quickPrompt', '在参考结构上显示当前位点')"
      >
        <Icon name="microscope" size="sm" />3D 结构
      </button>
      <button
        type="button"
        class="scope-action"
        :disabled="busy"
        @click="emit('quickPrompt', '按当前范围生成报告')"
      >
        <Icon name="file-text" size="sm" />生成报告
      </button>
    </div>
  </div>
</template>

<style scoped>
.scope-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px 10px;
  flex-wrap: wrap;
  padding: 6px 12px;
  margin-bottom: 8px;
  border: 1px solid var(--course-hairline);
  border-radius: var(--radius-lg);
  background: var(--color-surface);
  font-size: 12px;
  color: var(--color-text-muted);
  font-variant-numeric: tabular-nums;
}
.scope-left,
.scope-quick {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  min-width: 0;
}
.scope-dataset {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  color: var(--color-text);
}
.scope-dataset strong {
  font-weight: 550;
  max-width: 180px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.scope-count {
  padding: 1px 7px;
  border-radius: var(--radius-full);
  background: var(--color-well);
  color: var(--color-text-muted);
  font-size: 11.5px;
}
.scope-count.filtered {
  background: var(--color-accent-soft);
  color: var(--color-accent);
  font-weight: 500;
}
.scope-meta {
  font-size: 11.5px;
  color: var(--color-text-muted);
}
.scope-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-width: 200px;
  padding: 1px 4px 1px 8px;
  border-radius: var(--radius-full);
  background: var(--color-accent-soft);
  border: 1px solid var(--color-accent-bd);
  color: var(--color-accent);
  font-size: 11.5px;
}
.scope-chip > span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.scope-chip-x {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  color: inherit;
  opacity: 0.75;
}
.scope-chip-x:hover:not(:disabled) {
  opacity: 1;
  background: color-mix(in srgb, var(--color-accent) 18%, transparent);
}
.scope-reset {
  padding: 2px 7px;
  border-radius: var(--radius-sm);
  font-size: 11.5px;
  color: var(--color-text-muted);
}
.scope-reset:hover:not(:disabled) {
  color: var(--color-danger);
  background: var(--color-danger-soft);
}
.scope-quick {
  margin-left: auto;
}
.scope-action {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--course-hairline);
  background: var(--color-surface-raised);
  color: var(--color-text);
  font-size: 11.5px;
  font-weight: 500;
}
.scope-action:hover:not(:disabled) {
  border-color: var(--color-accent-bd);
  color: var(--color-accent);
}
</style>
