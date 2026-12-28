---
name: matvenus-submit
description: 通过 MatVenus CLI 提交 ESMFold2 蛋白质单链三维结构预测任务（支持 UniProt 登录号或直接提供氨基酸序列）。
---

当用户要求用 MatVenus / ESMFold2 预测蛋白质三维结构或提交折叠计算任务时，调用 matvenus_submit_esmfold。

可传 accession（UniProt 主登录号；追问“用 ESMFold2 预测一下”时可省略，默认沿用上下文中的登录号），或直接传 sequence（氨基酸序列字符串）与可选的 label。工具会自动完成 UniProt 序列读取（若未直接传序列）、输入校验并提交任务，返回真实的任务编号（id）与当前状态（status）。

收到返回值后，清晰告知用户任务编号、当前状态与蛋白长度，提示可随时通过“查询状态”或发送任务编号查询进度。不得编造任务编号，也不得在任务未完成前声称已生成预测结构。
