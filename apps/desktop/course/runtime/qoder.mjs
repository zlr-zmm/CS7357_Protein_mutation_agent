import { existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { makeProviderModel } from '../provider.mjs';

// Only resolve the named provider on explicit use. Never copy the token to settings.
export function localFlash(home) {
  const path = join(home, '.cc-switch', 'cc-switch.db');
  if (!existsSync(path) || !existsSync('/usr/bin/sqlite3')) return;
  return () => {
    try {
      const raw = execFileSync(
        '/usr/bin/sqlite3',
        [
          '-init',
          '/dev/null',
          '-readonly',
          path,
          "SELECT settings_config FROM providers WHERE name='Qoder CN 本地代理' AND app_type='claude-desktop' LIMIT 1",
        ],
        { encoding: 'utf8', timeout: 1500, stdio: ['ignore', 'pipe', 'ignore'] }
      );
      const { env } = JSON.parse(raw);
      const baseUrl = 'http://127.0.0.1:18789';
      if (new URL(env.ANTHROPIC_BASE_URL).origin !== baseUrl) return;
      return makeProviderModel({
        baseUrl,
        protocol: 'anthropic',
        name: 'qoder-anthropic/DeepSeek-Flash',
        label: 'DeepSeek Flash · Qoder CN',
        apiKey: env.ANTHROPIC_AUTH_TOKEN,
      });
    } catch {
      return undefined;
    }
  };
}
