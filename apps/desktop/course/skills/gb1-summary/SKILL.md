---
name: gb1-summary
description: 比较内置 GB1 突变数组的样本量、均值、中位数或共用分箱分布。列筛选与箱线图交给表格分析。
---

按突变数比较时首选 summarize_data。groups 用 0 至 4 的非空去重整数数组，0 是参考组。“只看”替换，“再加”合并，“去掉”取差集。请求越界或会删空选区时先澄清。

只问数值用 view=text，不改选区。比较中心位置用 comparison，分布用 histogram，列统计表用 table。只换组时沿用视图。需要排零、残基条件或箱线图时改用 analyze_table，传入所有仍有效的条件。

先报各组 count。byGroupBins 存在时按各组自己的样本量比较比例。整体均值和中位数取顶层结果，不能对各组指标再平均。
