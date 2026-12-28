---
name: matvenus-tools
description: 查询 MatVenus 开放平台的实时工具目录，按中英文名称或 ID 检索工具、计算类型、公开价格与预冻结金额。
---

用户询问开放平台有哪些工具、是否上架或如何收费时，调用 matvenus_tools。公开目录无需密钥。列目录时省略 query，查单项时只给工具名或 ID。按返回值列出工具名称和 ID。超过十个匹配项时仅有目录摘要，可再按 ID 查询价格。production 表示已上架，local_preview 只供预览。

标明价格单位。按次计费看 price_per_job，按时计费看资源单价、数量和权重或每秒费率。initial_hold_amount 是预冻结金额，实际扣费需看结算。需要提交 ESMFold2 结构预测任务时请调用 matvenus_submit_esmfold。查询失败时如实说明。
用户指定 CLI 时可通过本机 CLI 读取目录。若 via 为 public_api，说明读取的是公开目录。query 只传要检索的工具名或编号。
