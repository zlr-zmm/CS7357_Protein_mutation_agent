---
name: table-lookup
description: 按用户列出的标识在原表精确查记录，适合查询是否收录，不改变当前范围。
---

lookup_rows 用原表的 idColumn 和 1 至 20 个 ids 字符串，保留大小写与前导零。GB1 用 variant。原表查询独立于当前筛选，不能据此断言该记录属于当前子集。

matched 是命中行数，重复键可命中多行。missing 是原表未收录的标识，不能赋零。displayedLocally=true 时，程序会在回答后附上原表明细。只报命中情况与缺项，不猜行号或读数，不重复表格，不为补写明细再调用查询。
