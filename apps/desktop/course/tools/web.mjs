import https from 'node:https';
import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';
import { DOMParser } from 'linkedom/worker';

export class ToolIssue extends Error {}
export class CrossSiteRedirect extends ToolIssue {
  constructor(from, to) {
    super('页面跳转到了其他站点，请直接提供目标公开链接。');
    this.from = from;
    this.to = to;
  }
}
export const requireValue = (condition, hint) => {
  if (!condition) throw new ToolIssue(hint);
};
const blocked = new BlockList();
for (const range of [
  '0.0.0.0/8',
  '10.0.0.0/8',
  '100.64.0.0/10',
  '127.0.0.0/8',
  '169.254.0.0/16',
  '172.16.0.0/12',
  '192.0.0.0/24',
  '192.0.2.0/24',
  '192.168.0.0/16',
  '198.51.100.0/24',
  '203.0.113.0/24',
  '224.0.0.0/3',
]) {
  const [base, bits] = range.split('/');
  blocked.addSubnet(base, Number(bits));
}
const designated = new BlockList();
designated.addSubnet('198.18.0.0', 15);
const ipv6 = new BlockList();
ipv6.addSubnet('2000::', 3, 'ipv6');
const trusted =
  /(?:^|\.)(?:uniprot\.org|rcsb\.org|ebi\.ac\.uk|wikipedia\.org|bing\.com|ncbi\.nlm\.nih\.gov|doi\.org|europepmc\.org|crossref\.org|wwpdb\.org|pdbe\.org|nature\.com|science\.org|biorxiv\.org|arxiv\.org|github\.com)$/i;
export function checkedUrl(value) {
  let u;
  try {
    u = new URL(value);
  } catch {
    throw new ToolIssue('需要完整的公开 HTTPS 链接。');
  }
  requireValue(
    u.protocol === 'https:' &&
      !u.port &&
      !u.username &&
      !u.password &&
      !isIP(u.hostname) &&
      /^(?:[a-z0-9-]+\.)+[a-z]{2,}$/i.test(u.hostname) &&
      !/\.(?:local|localhost|internal|lan|home|test|invalid|onion)$/i.test(u.hostname) &&
      !/(?:key|token|secret|auth|password|signature|session|cookie)=/i.test(u.search),
    '只允许无凭据的公开 HTTPS 页面。',
  );
  u.hash = '';
  return u;
}
export function publicAddress(host, { address, family }) {
  if (family === 6) return ipv6.check(address, 'ipv6') && !/^2001:(?:db8|0):|^2002:/i.test(address);
  return (
    family === 4 && !blocked.check(address) && (!designated.check(address) || trusted.test(host))
  );
}
const ua = 'ProteinCode/0.1 (educational desktop client)';
async function read(url, limit, signal, redirects) {
  const u = checkedUrl(url);
  const addresses = await lookup(u.hostname, { all: true });
  const target = addresses.find((a) => publicAddress(u.hostname, a));
  requireValue(target, '无法访问本地、内网或保留地址。');
  const res = await new Promise((resolve, reject) => {
    const req = https.get(
      u,
      {
        signal,
        agent: false,
        autoSelectFamily: false,
        family: target.family,
        lookup: (_name, _opts, done) => done(null, target.address, target.family),
        headers: { 'User-Agent': ua, 'Accept-Encoding': 'identity' },
      },
      resolve,
    );
    req.on('error', reject);
  });
  const { statusCode, headers } = res;
  if (statusCode >= 300 && statusCode < 400 && headers.location && redirects) {
    res.destroy();
    const dest = checkedUrl(new URL(headers.location, u));
    if (dest.hostname !== u.hostname) throw new CrossSiteRedirect(u.href, dest.href);
    return read(dest, limit, signal, redirects - 1);
  }
  if (statusCode !== 200 || Number(headers['content-length']) > limit) {
    res.destroy();
    throw new ToolIssue(
      statusCode !== 200 ? u.hostname + ' 返回 HTTP ' + statusCode : '文件超过大小限制。',
    );
  }
  let size = 0;
  const chunks = [];
  for await (const chunk of res) {
    size += chunk.length;
    requireValue(size <= limit, '文件超过大小限制。');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}
export async function readPublic(url, limit = 4 * 1024 ** 2, timeoutMs = 20_000) {
  const signal = AbortSignal.timeout(timeoutMs);
  try {
    return await Promise.race([
      read(url, limit, signal, 3),
      new Promise((_, reject) =>
        signal.addEventListener('abort', () => reject(signal.reason), { once: true }),
      ),
    ]);
  } catch (e) {
    if (e instanceof ToolIssue) throw e;
    throw new ToolIssue(
      signal.aborted ? '公开数据库请求超时。' : '无法连接公开数据库，请稍后重试。',
    );
  }
}
export async function jsonAt(read, url) {
  const text = await read(url);
  try {
    return JSON.parse(text);
  } catch {
    throw new ToolIssue('数据库没有返回可解析的 JSON。');
  }
}
const compact = (s) => s?.replace(/\s+/g, ' ').trim() ?? '';
function content(text) {
  const doc = new DOMParser().parseFromString(text, 'text/html');
  for (const n of doc.querySelectorAll(
    'style,script,noscript,template,svg,header,footer,nav,iframe,form',
  ))
    n.remove();
  return compact(
    (doc.querySelector('article,main') ?? doc).textContent || doc.documentElement?.textContent,
  );
}
export async function fetchPage(read, address, allowed) {
  const url = checkedUrl(address).href;
  requireValue(allowed.has(url), '只能读取用户明确提供或搜索结果中的链接。');
  const body = await read(url, 2 * 1024 ** 2);
  requireValue(
    !body.includes('\0') && !body.startsWith('%PDF'),
    '网页工具仅读取 HTML、JSON 和纯文本。',
  );
  const text = body.trimStart().startsWith('<') ? content(body) : compact(body);
  requireValue(text.length, '网页未提供静态正文。');
  return { url, text: text.slice(0, 5000), truncated: text.length > 5000 };
}
export async function papers(read, query) {
  const data = await jsonAt(
    read,
    'https://www.ebi.ac.uk/europepmc/webservices/rest/search?' +
      new URLSearchParams({ query, pageSize: '6', format: 'json' }),
  );
  return {
    provider: 'Europe PMC',
    results: (data.resultList?.result ?? []).map((r) => ({
      title: r.title,
      year: r.pubYear,
      journal: r.journalTitle,
      authors: r.authorString?.slice(0, 130),
      url: r.doi
        ? 'https://doi.org/' + r.doi
        : 'https://europepmc.org/article/' + r.source + '/' + r.id,
    })),
  };
}
async function searchRss(read, query) {
  const params = new URLSearchParams({ q: query, format: 'rss', mkt: 'en-US' });
  const primary = 'https://www.bing.com/search?' + params;
  const regional = 'https://cn.bing.com/search?' + params;
  try {
    return await read(primary);
  } catch (error) {
    // Rebuild the exact RSS request locally. Never follow an arbitrary Location header.
    if (!(error instanceof CrossSiteRedirect) || error.from !== primary || error.to !== regional)
      throw error;
    return read(regional);
  }
}

export async function searchWeb(read, query) {
  const lang = /[\u4e00-\u9fa5]/.test(query) ? 'zh' : 'en';
  const [rss, wiki] = await Promise.allSettled([
    searchRss(read, query),
    jsonAt(
      // An unavailable secondary index should not delay the live demo by the full page timeout.
      (url) => read(url, undefined, 6_000),
      'https://' +
        lang +
        '.wikipedia.org/w/api.php?' +
        new URLSearchParams({
          action: 'query',
          list: 'search',
          srsearch: query,
          format: 'json',
          srlimit: '3',
        }),
    ),
  ]);
  const results = [];
  if (wiki.status === 'fulfilled') {
    for (const item of wiki.value.query?.search ?? []) {
      results.push({
        title: item.title,
        url:
          'https://' +
          lang +
          '.wikipedia.org/wiki/' +
          encodeURIComponent(item.title.replaceAll(' ', '_')),
        snippet: content('<p>' + item.snippet + '</p>').slice(0, 300),
      });
    }
  }
  if (rss.status === 'fulfilled') {
    const doc = new DOMParser().parseFromString(rss.value, 'text/xml');
    for (const item of doc.querySelectorAll('item')) {
      const get = (key) => compact(item.querySelector(key)?.textContent);
      const url = get('link');
      if (!url.startsWith('https://') || results.some((x) => x.url === url)) continue;
      results.push({ title: get('title'), url, snippet: get('description').slice(0, 300) });
      if (results.length >= 8) break;
    }
  }
  if (!results.length && rss.status === 'rejected' && wiki.status === 'rejected')
    throw new ToolIssue('在线检索失败，请检查网络。');
  return { provider: 'Bing RSS / Wikipedia', results };
}
