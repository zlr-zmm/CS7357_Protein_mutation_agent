---
name: matvenus-tools
description: 查 MatVenus 公开工具目录、上架情况、计价方式或预冻结金额。
---

列目录调用 matvenus_tools({})，查单项用 query 传名称或 ID。total 为目录总数，matched 为本次匹配数。超过 10 项时只有摘要，询价须按具体 ID 缩小范围。production 表示已上架，local_preview 仅预览。via=public_api 时注明来源，无法确认账号状态。

按 price 给出元/次、资源数量与每小时单价及权重，或元/资源秒。initial_hold_amount 是预冻结金额，实际费用以结算为准。无价格时不猜价、不沿用旧报价，询价不提交。
