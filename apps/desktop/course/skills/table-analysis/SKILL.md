---
name: table-analysis
description: 对当前 GB1 或上传表格做列统计、连续筛选、分组和换图。精确查编号与明细排名使用专用查询。
---

用 analyze_table。以 columns 和 previous 为准核对 suggested。column 是数值列，groupBy 是分组列。换图沿用原条件，改条件时传完整 filters，最多 8 项，按 AND 组合。

- “排除零值”在目标列加 {"op":"ne","value":0} 并填 column。保留负数，缺失和非数值不参与。恢复零值仅撤销该条件。多选用 in 和字符串数组。
- “有几个零或缺失”直接读 zeroCount、missingCount，勿为回答计数再筛一次。missing、present 不带 value。
- preview 是上下文标志，不是工具参数。预览报本轮范围，不能称已更新后续报告。无匹配时停止，说明哪个条件未命中，不改用全表。

按行计数，不按 ID 去重。零与负数均有效，NA 归缺失。区分原表 rowCount、命中 matched 与有效 count。选定数值列时核对 matched = count + missingCount + nonNumeric。先答用户所问，只有影响解读时再补充分母、缺失与分组差异。
