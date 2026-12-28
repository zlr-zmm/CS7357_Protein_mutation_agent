import { createApp } from 'vue';
import { IconResolverKey } from '../ui/iconResolver';
import { getIcon, type IconName } from '../ui/icons/icons';
import { KimiI18nKey } from '../i18n/KimiI18nKey';
import '../style.css';
import { initTheme } from './theme';
import CourseWorkspace from './CourseWorkspace.vue';
import './workspace.css';

initTheme();

const zhMessages: Record<string, string> = {
  'common.loading': '正在处理',
  'common.close': '关闭',
  'common.copy': '复制',
  'common.copied': '已复制',
  'conversation.backToBottom': '回到底部',
};

const app = createApp(CourseWorkspace);
app.provide(IconResolverKey, (name) => getIcon(name as IconName)?.component);
app.provide(KimiI18nKey, {
  locale: 'zh',
  t: (key) => zhMessages[key] ?? key,
});
app.mount('#app');
