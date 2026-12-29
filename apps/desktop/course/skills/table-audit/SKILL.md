---
name: table-audit
description: 核对原表缺失行、整行重复和标识列的空键或重复键，保留当前分析范围。
---

调用 audit_table，按主键检查时传 idColumn。missingCount 计至少一个字段缺失的行，空串、NA、N/A、NaN、null 视为缺失。duplicateCount 计首次出现之后的完全重复行。主键应满足 uniqueKeys + duplicateKeys + missingKeys = rowCount。

只核验，不去重或填补。问某一列的有效值、零值和缺失数用 analyze_table。要定位问题行用 query_rows。
