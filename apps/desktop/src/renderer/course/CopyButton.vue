<script setup lang="ts">
import { onUnmounted, ref } from 'vue';
import { copyTextToClipboard } from '../markdown/lib/clipboard';
import Icon from '../ui/components/ui/Icon.vue';
import IconButton from '../ui/components/ui/IconButton.vue';

const props = defineProps<{ text: string; label: string }>();
const status = ref('');
let timer: ReturnType<typeof setTimeout>;
async function copy() {
  clearTimeout(timer);
  status.value = (await copyTextToClipboard(props.text)) ? '已复制' : '复制失败';
  timer = setTimeout(() => (status.value = ''), 1600);
}
onUnmounted(() => clearTimeout(timer));
</script>

<template>
  <IconButton size="sm" :label="status || label" :tooltip="status || label" @click="copy">
    <Icon :name="status === '已复制' ? 'check' : 'copy'" />
  </IconButton>
</template>
