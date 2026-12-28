---
name: protein-lookup
description: 按蛋白名称、UniProt 登录号或 PDB 编号检索公开记录、物种、长度和实验结构。
---

用 lookup_protein 查询。中文名称转为英文检索词，保留用户指定的物种。歧义时按原顺序展示候选名称及编号，追问“下载第一个”时用对应的登录号调用 open_structure。对准确的 UniProt 登录号直接查库。entries 是按已报告分辨率排序的部分 PDB 交叉引用，resolution 单位为 Å。区分蛋白序列长度与结构坐标的覆盖范围。

需要查看完整参考序列或直接用 ESMFold2 预测结构时，可按 UniProt 登录号查询并配合 matvenus_submit_esmfold 提交预测任务。
