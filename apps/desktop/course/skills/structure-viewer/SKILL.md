---
name: structure-viewer
description: 从 UniProt 登录号、PDB ID、AlphaFold DB 或已附加的 PDB/mmCIF 获取结构，显示、下载并按任意实际链及作者编号标记。
---

当用户请求查看、下载、打开或标记结构时直接调用 open_structure，id 传登录号或 PDB 编号。追问“下载它”或读取附件时可省略 id。source=auto 优先选已报告分辨率数值最小的实验条目，无实验条目再查 AlphaFold。rcsb 只找实验结构，alphafold 只找预测模型。

chain 为需要单独显示的作者链标识。切回所有链用 "*"。sites 为作者残基编号的整数列表，注意编号与 UniProt 可能不同。省略时沿用当前选区，清空标记用 []。高亮时传完整选区。工具成功后会在回复下方附上可旋转结构与完整文件的保存按钮。不要声称已写入用户磁盘，不要将预测说成实验。
