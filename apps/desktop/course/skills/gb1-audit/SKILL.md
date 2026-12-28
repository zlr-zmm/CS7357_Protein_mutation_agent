---
name: gb1-audit
description: 核对 GB1 课程快照的字段、完整性、重复项和零值，解释数据来源与覆盖范围。适用于数据检查和缺失值问题。
---

调用 audit_data，按返回的 rowCount、uniqueCount、duplicateCount 和 missingCount 核对表内记录。counts 按 0 到 4 处差异排列，求和应等于 rowCount。matchesCourse 只核对各组行数，不能证明所有数值都正确。

说明这份表来自 Wu 等人 2016 年研究的 FLIP 子集，保留原始相对富集指标。zeroCount 记录有测量且数值为 0 的行，缺少整条记录时只能说课程表未收录。表内字段齐全不代表覆盖全部组合。读取或校验失败时报告具体错误，停止本次统计，不填充数据。

全表核验不会改变当前分组。从子集提问零值数量时，改用 summarize_data 返回的 zeroCount，说明分母。
