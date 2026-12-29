import assert from 'node:assert/strict';
import test from 'node:test';

import { CrossSiteRedirect, fetchPage, searchWeb, ToolIssue } from '../tools/web.mjs';

const query = 'human catalase & structure';
const path = '/search?q=human+catalase+%26+structure&format=rss&mkt=en-US';
const primary = 'https://www.bing.com' + path;
const regional = 'https://cn.bing.com' + path;

test('聚合搜索仅在收到同一路径、同一查询的地域跳转后读取固定 RSS 入口', async () => {
  const calls = [];
  const read = async (url) => {
    if (url.startsWith('https://en.wikipedia.org/')) throw new ToolIssue('超时');
    calls.push(url);
    if (url === primary) throw new CrossSiteRedirect(primary, regional);
    return '<rss><channel><item><title>Test</title><link>https://example.org/</link></item></channel></rss>';
  };
  const result = await searchWeb(read, query);
  assert.deepEqual(calls, [primary, regional]);
  assert.equal(result.results[0].url, 'https://example.org/');

  // Even the approved pair of RSS origins is forbidden in ordinary page reads.
  await assert.rejects(fetchPage(read, primary, new Set([primary])), CrossSiteRedirect);
  assert.deepEqual(calls, [primary, regional, primary]);
});

test('拒绝改变主机、来源、路径或查询的跳转，未收到地域跳转时不转发搜索词', async () => {
  for (const failure of [
    new CrossSiteRedirect(primary, 'https://example.org' + path),
    new CrossSiteRedirect('https://example.org' + path, regional),
    new CrossSiteRedirect(primary, regional.replace('/search?', '/other?')),
    new CrossSiteRedirect(primary, regional + '&extra=true'),
    new ToolIssue('超时'),
  ]) {
    const calls = [];
    const read = async (url) => {
      if (url.startsWith('https://en.wikipedia.org/')) throw new ToolIssue('超时');
      calls.push(url);
      throw failure;
    };
    await assert.rejects(searchWeb(read, query), /在线检索失败/);
    assert.deepEqual(calls, [primary]);
  }
});
