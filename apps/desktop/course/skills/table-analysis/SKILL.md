---
name: table-analysis
description: 在当前表格上统计、分组、连续筛选，按真实列名执行可复现的描述性查询。
---
使用 analyze_table 处理 CSV 或 TSV。先看上下文的列名与上次查询，空参数可查看列概览。column 是待统计的数值列，groupBy 是分组列，filters 按 AND 组合。用 eq/ne/gt/gte/lt/lte 表示比较，in 对应字符串数组，missing/present 检查缺失。指定筛选才改变范围，追问默认沿用。数值零不是缺失，排除零值用 ne 0。没有匹配记录就说明原因，不拿全表结果代替。语言解释应区分记录数和有效数值数，勿用统计差异推断因果。
记录数是组内 rowCount，等于有效数值 count 加缺失 missingCount 及非数值 nonNumeric。零值已包含在有效数值里。请勿将 count 直接标为记录数。
每轮只执行一次表格查询。说明零值或缺失的请求使用统计结果的 zeroCount 和 missingCount，不要为解释另加筛选，不要再次调用分析工具。
