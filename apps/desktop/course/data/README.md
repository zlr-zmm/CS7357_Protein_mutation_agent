# GB1 课程表与数据许可

`gb1_course.csv` 来自 2026 年 12 月 14 日发布的「面向蛋白质突变数据的智能设计与探索」课程作业包，随本项目原样复制。原始实验为 [Wu 等，2016，eLife](https://doi.org/10.7554/eLife.16965)，[补充数据](https://doi.org/10.7554/eLife.16965.024)采用 [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)。[Dallago 等，2021，FLIP](https://datasets-benchmarks-proceedings.neurips.cc/paper/2021/hash/8c19f571e251e61cb8dd3612f26d5ecf-Abstract-round2.html) 整理的[数据及划分](https://github.com/J-SNACKKB/FLIP/tree/main/splits/gb1)采用 [AFL-3.0](./FLIP_LICENSE.txt)。再分发时请保留来源、整理说明与许可。

课程发布方于 2026 年 12 月 8 日获取 [FLIP 完整导出](https://raw.githubusercontent.com/J-SNACKKB/FLIP/main/splits/gb1/four_mutations_full_data.csv.zip)，从 149,361 行中保留 `keep=True` 的 8,733 行，按原顺序提取 `Variants`、`Fitness`、`HD` 三列并改名为 `variant`、`fitness`、`n_mutations`。本项目使用已发布的实验记录，不做重新测量、预测或填补。

- `variant` 是四位标识，依次对应从 1 开始编号的 39、40、41、54 位。参考为 `VDGV`。
- `fitness` 为原筛选实验中的相对富集指标，参考值为 1。零值纳入统计。表外未观察到的记录不计为零。
- `n_mutations` 是相对参考标识的差异位数。0 至 4 组分别有 1、27、396、2,566、5,743 条记录。该数据经过筛选，分组均值不构成因果证据。

## 复核

从 `course/` 运行 `node --test tests/stats.test.mjs`，无需联网或配置语言模型。下面的独立计算也可用 Python 标准库复核全表和每组的数量、均值、中位数、零值数及区间计数。

```python
import csv
from statistics import fmean, median

with open("data/gb1_course.csv", encoding="utf-8") as src:
    rows = list(csv.DictReader(src))

for group in [None, 0, 1, 2, 3, 4]:
    values = [float(r["fitness"]) for r in rows
              if group is None or int(r["n_mutations"]) == group]
    bins = [sum(i / 2 <= v < (i + 1) / 2 for v in values) for i in range(18)]
    bins[-1] += values.count(9)
    print(group, len(values), fmean(values), median(values), values.count(0), bins)
```

统计只覆盖选中组的实际记录，合并多个组时每条记录权重相同。直方图在全表和各组之间使用固定横轴，课程表区间为 0 至 9，宽度为 0.5。每箱左闭右开，最后一箱包含右端点。
