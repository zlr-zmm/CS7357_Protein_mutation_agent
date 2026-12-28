<script setup lang="ts">
import { computed, shallowRef, watch } from 'vue';
import type { ThemedToken } from 'shiki/core';
import CopyButton from './CopyButton.vue';
import { isDark } from './theme';

const props = defineProps<{ code: string; language: string }>();
const lang = computed(() => props.language.trim().split(/\s+/)[0]?.toLowerCase() || 'text');
const lines = shallowRef<ThemedToken[][]>();

watch(
  [() => props.code, lang, isDark],
  async ([code, language, dark], _, onCleanup) => {
    lines.value = undefined;
    if (language === 'text' || code.length > 50000) return;
    let active = true;
    onCleanup(() => {
      active = false;
    });
    try {
      const { highlight } = await import('./highlight');
      if (active) lines.value = highlight(code.replace(/\n$/, ''), language, dark);
    } catch {}
  },
  { immediate: true },
);
</script>

<template>
  <div class="source-block">
    <div class="source-heading">
      <span>{{ lang }}</span>
      <CopyButton :text="code" label="复制代码" />
    </div>
    <pre
      tabindex="0"
    ><code v-if="lines"><template v-for="(line, i) in lines" :key="i"><span v-for="(part, j) of line" :key="j" :style="{ color: part.color }">{{ part.content }}</span>{{ i + 1 < lines.length ? '\n' : '' }}</template></code><code v-else>{{ code.replace(/\n$/, '') }}</code></pre>
  </div>
</template>
