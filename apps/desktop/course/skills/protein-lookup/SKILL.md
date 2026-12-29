---
name: protein-lookup
description: 按名称、UniProt 主登录号或 PDB 编号查公开条目、物种、序列长度或实验结构索引。
---

调用 lookup_protein。query 传原编号或包含物种的英文名称。名称检索最多 6 项，按返回顺序列出名称、物种、登录号与链接。多项匹配时先澄清，“第二个”对应 candidates[1]，不能自行改排。

区分 UniProt 序列长度与坐标覆盖。pdbCount 为关联总数，entries 至多 24 项，已知分辨率按 Å 升序排。PDB 编号返回条目信息，查看坐标用 open_structure。无序列原文时不补写，不发起预测。
