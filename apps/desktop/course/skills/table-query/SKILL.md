---
name: table-query
description: 按列排序取前后若干行，或定位当前范围、原表中的缺失与非数值记录。
---

用 query_rows。排名传 sortBy、order（最高 desc、最低 asc）和 limit（默认 15，最多 50）。按条件查询时传完整 filters。全表查询可用 resetScope=true。定位问题行用 missingOnly=true，默认检查全表，若指定当前范围，带上当前 filters。单列用 missingColumn。非数值识别依赖前 200 行，只查空值用 missing 条件。

先交代 totalMatched，再列实际返回的记录。模型最多看到前 20 行，其余以本地明细为准。已有选区和临时预览不因排名而变。首次带条件的 GB1 排名建立的是完整匹配范围，前 K 行只用于展示。
