import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { access, readFile, readdir, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { ToolIssue, requireValue } from './web.mjs';

const origin = 'https://open.matvenus.com';
const badResponse = 'MatVenus CLI 返回格式异常。';
const jobPattern = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const authRequired = 'MatVenus CLI 未登录。可在终端运行 matvenus login，完成后刷新连接。';

function compatible(version) {
  if (typeof version !== 'string' || !/^\d{1,5}\.\d{1,5}\.\d{1,5}$/.test(version)) return false;
  const [major, minor, patch] = version.split('.').map(Number);
  return major > 1 || (major === 1 && (minor > 0 || patch >= 1));
}

export async function findMatvenus(home = homedir()) {
  const platform = process.platform === 'win32' ? 'windows' : process.platform;
  const target = platform + '-' + (process.arch === 'x64' ? 'amd64' : process.arch);
  const bins = [
    join(home, '.local/bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
    '/usr/bin',
    join(home, '.npm-global/bin'),
    join(home, '.volta/bin'),
  ];
  const nvm = join(home, '.nvm/versions/node');
  const versions = await readdir(nvm).catch(() => []);
  bins.push(
    ...versions
      .filter((v) => /^v\d+\.\d+\.\d+$/.test(v))
      .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))
      .map((v) => join(nvm, v, 'bin')),
  );
  for (const dir of bins) {
    try {
      const wrapper = await realpath(join(dir, 'matvenus'));
      if (!wrapper.endsWith(sep + join('@matwings', 'matvenus-cli', 'bin', 'matvenus.js'))) continue;
      const root = dirname(dirname(wrapper));
      const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
      if (manifest.name !== '@matwings/matvenus-cli' || !compatible(manifest.version)) continue;
      const bin = resolve(
        root,
        'binaries',
        target,
        platform === 'windows' ? 'matvenus.exe' : 'matvenus',
      );
      if ((await realpath(bin)) !== bin || !(await stat(bin)).isFile()) continue;
      await access(bin, constants.X_OK);
      return bin;
    } catch {}
  }
}

function invoke(executable, args, pinned = true, input) {
  const env = { HOME: homedir(), PATH: '/usr/bin:/bin:/usr/sbin:/sbin', LANG: 'en_US.UTF-8' };
  if (process.env.XDG_CONFIG_HOME) env.XDG_CONFIG_HOME = process.env.XDG_CONFIG_HOME;
  if (pinned) env.MATVENUS_API_URL = origin;
  else if (process.env.MATVENUS_API_URL) env.MATVENUS_API_URL = process.env.MATVENUS_API_URL;
  return new Promise((resolve, reject) => {
    const child = execFile(
      executable,
      ['--json', ...args],
      {
        env,
        cwd: homedir(),
        timeout: input ? 30000 : 10000,
        maxBuffer: args[0] === 'tools' ? 6 * 1024 ** 2 : 256 * 1024,
        windowsHide: true,
        shell: false,
        killSignal: 'SIGKILL',
      },
      (err, stdout) => {
        if (err?.killed) return reject(new ToolIssue('MatVenus CLI 查询超时。'));
        let data;
        try {
          data = JSON.parse(stdout);
        } catch {
          return reject(new ToolIssue(badResponse));
        }
        if (err || data?.error) {
          const code = data?.error?.code;
          const login = [
            'AUTH_REQUIRED',
            'INVALID_API_KEY',
            'UNAUTHORIZED',
            'AUTH_INVALID',
          ].includes(code);
          const issue = new ToolIssue(
            login ? authRequired : data?.error?.message || 'MatVenus CLI 请求未完成，请检查连接和权限。',
          );
          if (login) issue.loginRequired = true;
          if (/^[A-Z][A-Z0-9_]{2,60}$/.test(code)) issue.code = code;
          return reject(issue);
        }
        resolve(data);
      },
    );
    child.stdin?.on('error', () => {});
    child.stdin?.end(input);
  });
}

export function createMatvenusCli({ locate = findMatvenus, run = invoke } = {}) {
  const receipts = new Map();

  async function installation() {
    const executable = await locate();
    if (!executable) return { status: 'unavailable' };
    const versionInfo = await run(executable, ['--version'], false);
    if (versionInfo?.name !== 'matvenus' || !compatible(versionInfo.version))
      return { status: 'unavailable' };
    return { executable, version: versionInfo.version };
  }

  async function inspect() {
    const local = await installation();
    if (!local.executable) return local;
    const { executable, version } = local;
    const config = await run(executable, ['config', 'show'], false);
    if (config?.api_url !== origin) return { status: 'wrong_site', version };
    return { executable, version };
  }

  async function status() {
    try {
      const setup = await inspect();
      if (!setup.executable) return setup;
      const { executable, version } = setup;
      try {
        const info = await run(executable, ['auth', 'status']);
        return {
          status:
            info?.account?.auth_kind === 'key' && info.account.status === 'ACTIVE'
              ? 'ready'
              : 'error',
          version,
        };
      } catch (e) {
        return { status: e?.loginRequired ? 'login_required' : 'error', version };
      }
    } catch {
      return { status: 'error' };
    }
  }

  async function binary() {
    const setup = await inspect();
    requireValue(setup.status !== 'wrong_site', 'CLI 所用站点不是 MatVenus 正式站。');
    requireValue(setup.executable, '未检测到兼容的 MatVenus CLI，请检查安装。');
    return setup.executable;
  }

  async function submitEsmfold({ accession, sequence, label, requestId, signal } = {}) {
    const seq = typeof sequence === 'string' ? sequence.trim().toUpperCase().replace(/\s+/g, '') : '';
    requireValue(
      seq.length > 0 && seq.length <= 4096 && /^[ACDEFGHIKLMNPQRSTVWXY]+$/.test(seq),
      '请提供有效的氨基酸序列（标准单字母编码，长度 1–4096）。',
    );
    const key =
      typeof requestId === 'string' && jobPattern.test(requestId) ? requestId : randomUUID();
    const tag = (label || accession || 'Custom').toString().trim().slice(0, 80);

    const reuse = () => {
      const previous = receipts.get(key);
      requireValue(!accession || !previous.accession || previous.accession === accession, '此提交标识已用于其他条目。');
      return previous.result;
    };
    if (receipts.has(key)) return reuse();

    const exe = await binary();
    const tool = 'esmfold2_protein_folding';
    const detail = await run(exe, ['tools', 'show', tool]);
    requireValue(
      detail?.contract?.tool_id === tool && detail.execution_mode === 'production',
      'MatVenus 正式站当前未开放 ESMFold2 计算。',
    );
    const input = JSON.stringify({
      name: `Protein code · ${tag} · ESMFold2`,
      tool_id: tool,
      parameters: { mode: 'fold', sequence: seq },
    });
    const check = await run(exe, ['jobs', 'validate', '--input', '-'], true, input);
    requireValue(check?.validation_status === 'VALID', 'MatVenus 未通过输入校验。');
    requireValue(!signal?.aborted, '已停止本轮操作。');
    if (receipts.has(key)) return reuse();

    const result = (async () => {
      try {
        const job = await run(
          exe,
          ['jobs', 'submit', '--input', '-', '--submission-key', key],
          true,
          input,
        );
        requireValue(typeof job?.id === 'string' && jobPattern.test(job.id), badResponse);
        const st = /^(SUBMITTING|QUEUED|RUNNING|SUCCEEDED|FAILED|CANCELLED|STOPPED)$/.test(job.status)
          ? job.status
          : 'ACCEPTED';
        return {
          id: job.id,
          status: st,
          ...(accession ? { accession } : {}),
          label: tag,
          length: seq.length,
          tool,
          via: 'cli',
        };
      } catch (e) {
        const code = e?.code ? '（' + e.code + '）' : '';
        if (e?.loginRequired) throw new ToolIssue(authRequired);
        const error = new ToolIssue(
          '未确认提交结果' + code + '。请核对 MatVenus 最近任务，避免重复提交。',
        );
        error.uncertain = true;
        throw error;
      }
    })();
    receipts.set(key, { accession, result });
    return result;
  }

  return {
    status,
    submitEsmfold,
    async submitReference(record, sequence, requestId, signal) {
      requireValue(typeof requestId === 'string' && jobPattern.test(requestId), '提交标识无效。');
      requireValue(
        record?.accession && /^[A-Z0-9]{6,10}$/.test(record.accession),
        '请提供有效的 UniProt 登录号。',
      );
      return submitEsmfold({
        accession: record.accession,
        sequence,
        label: record.accession,
        requestId,
        signal,
      });
    },
    async version() {
      const { version } = await installation();
      return version ? { status: 'installed', version } : { status: 'unavailable' };
    },
    async job(id) {
      requireValue(typeof id === 'string' && jobPattern.test(id), '请指定完整的任务编号。');
      const result = await run(await binary(), ['jobs', 'show', id]);
      return { id: result?.id, status: result?.status, result_available: result?.result_available };
    },
    async catalog(project) {
      const exe = await binary();
      const items = [];
      for (let offset = 0; offset < 1000; ) {
        const page = await run(exe, ['tools', 'list', '--limit', '100', '--offset', String(offset)]);
        requireValue(
          Array.isArray(page?.items) &&
            page.items.length <= 100 &&
            page.offset === offset &&
            page.limit === 100,
          badResponse,
        );
        items.push(...page.items.map(project));
        if (page.next_offset == null) return items;
        requireValue(
          page.items.length > 0 && page.next_offset === offset + page.items.length,
          badResponse,
        );
        offset = page.next_offset;
      }
      throw new ToolIssue('MatVenus CLI 目录超过查询上限。');
    },
  };
}
