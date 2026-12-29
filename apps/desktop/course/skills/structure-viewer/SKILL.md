---
name: structure-viewer
description: 查看本地 PDB、mmCIF 或已有 RCSB、AlphaFold DB 坐标，切换链或标记残基。
---

调用 open_structure。沿用当前结构或查看附件时省略 id。远程传 PDB 编号或 UniProt 主登录号。登录号的 source=auto 优先取首个关联 PDB（已知分辨率从小到大），无关联条目才查 AlphaFold DB。rcsb 限实验结构，alphafold 需登录号，只取已有预测。

chain 和 sites 按首模型坐标编号，优先作者编号，勿直接套用序列位置。sites 传完整选区，追加取并集，清除传 []，显示所有链传 {"chain":"*","sites":[]}。缺链或坐标时报告原因，不替换位点。

注明来源与返回的链和选区。获得坐标不代表已渲染或保存。
