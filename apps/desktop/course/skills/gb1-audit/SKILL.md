---
name: gb1-audit
description: 核对内置 GB1 数据快照的完整性、重复记录、零值和各突变组行数。
---

audit_data({}) 检查整个课程表，保留选区。先核对 rowCount、uniqueCount、duplicateCount、missingCount 和 zeroCount，再按 0 至 4 个突变的顺序读取 counts。各组合计应等于行数，matchesCourse 只核对分组规模。

注明 Wu 等（2016）的 FLIP 课程子集。字段齐全不表示所有组合均有测量。若问某组有几个零，用分组统计。若问某个标识是否收录，查原表。
