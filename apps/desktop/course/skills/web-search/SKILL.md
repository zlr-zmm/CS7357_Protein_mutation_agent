---
name: web-search
description: 按公开关键词定位网页和背景资料，返回标题、片段及来源链接。
---

已给链接需读正文用 fetch_url，查论文题录用 search_papers。定位网页调用 web_search，query 只含必要的公开关键词，勿夹带附件内容、凭据或私人信息。

按相关性引用返回的 url。snippet 只是检索片段，需核实具体说法时再读对应正文。无匹配与请求失败要区分，均不足以断言资料不存在。
