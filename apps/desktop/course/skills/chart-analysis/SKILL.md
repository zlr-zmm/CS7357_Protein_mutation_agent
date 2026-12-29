---
name: chart-analysis
description: 为 analyze_table 选择视图和统计口径，区分汇总、分布、配对数据与热图。
---

通过 view 选图。table 列统计量，bar 比均值与中位数，box 用四分位数和中位数，须线取极值。histogram 共用分箱，bins 为 1 至 60，左闭右开，末箱包含右端。

scatter 和 line 用 x、column 均有效的数值对，折线按 x 排序。样本量看 chart.totalPoints，超过 1000 对时图中抽样。heatmap 用 groupBy 作行、x 作列，格内为 column 的均值。空格无有效值，零是有效值。只有格数或箱数时不猜单格数值或峰形。
