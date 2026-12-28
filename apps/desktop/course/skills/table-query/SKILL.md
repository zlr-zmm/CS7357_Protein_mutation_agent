---
name: table-query
description: 按指定列排序返回 Top-K / Bottom-K 变体记录，或按条件/缺失状态查看具体行明细。
---
使用 query_rows 对当前表格（含内置 GB1 课程表或用户上传的 CSV/TSV）按数值列排序（如 fitness 降序看 Top-K 高适应度突变、升序看最低值），或设 missingOnly=true 找出含缺失/非数值的具体行。

支持 filters 筛选（如仅看双点突变 n_mutations in ["2"]、或第 39 位为 A 的记录 site_39 eq "A"）。limit 默认 15，最大 50。当用户问“哪些突变适应度最高/最低”“排名前 N 的变体”“哪些行有缺失值”时，直接调用 query_rows 获取真实记录，禁止编造变体名称或数值。返回明细用于展示与解释，不覆盖已设置的聚合图表视图（除非用户明确要求改变筛选范围）。
