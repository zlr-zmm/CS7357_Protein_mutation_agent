import { computed, ref } from 'vue';

export type ThemeMode = 'light' | 'dark' | 'system';

const STORAGE_KEY = 'protein-code-theme';

function readStoredTheme(): ThemeMode {
  try {
    const value = localStorage.getItem(STORAGE_KEY);
    if (value === 'light' || value === 'dark' || value === 'system') return value;
  } catch {}
  return 'light';
}

const themeMode = ref<ThemeMode>(readStoredTheme());
const systemDark = ref(
  typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-color-scheme: dark)').matches
    : false,
);

let mediaBound = false;

export function applyTheme(mode: ThemeMode) {
  themeMode.value = mode;
  if (typeof document !== 'undefined') {
    document.documentElement.dataset.colorScheme = mode;
  }
  try {
    localStorage.setItem(STORAGE_KEY, mode);
  } catch {}
}

export function initTheme() {
  applyTheme(themeMode.value);
  if (!mediaBound && typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    mediaBound = true;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    systemDark.value = mq.matches;
    mq.addEventListener('change', (e) => {
      systemDark.value = e.matches;
    });
  }
}

export const isDark = computed(() =>
  themeMode.value === 'dark' || (themeMode.value === 'system' && systemDark.value),
);

export function useTheme() {
  return {
    themeMode,
    isDark,
    setTheme: applyTheme,
    cycleTheme() {
      const order: ThemeMode[] = ['light', 'dark', 'system'];
      const next = order[(order.indexOf(themeMode.value) + 1) % order.length]!;
      applyTheme(next);
    },
  };
}
