"""从 integrated-smoke.mjs 输出目录的 readings.csv 独立复算 checks.json 中的图表。"""

import argparse
import csv
import json
import math
import statistics
from collections import defaultdict
from pathlib import Path


COLUMNS = ["编号", "类别", "时间", "读数", "批次"]
VIEWS = ["bar", "box", "histogram", "scatter", "line", "heatmap"]
NONZERO = {"column": "读数", "op": "ne", "value": 0}


def check(actual, expected, path):
    if isinstance(expected, dict) and isinstance(actual, dict):
        for key, value in expected.items():
            check(actual.get(key), value, f"{path}.{key}")
    elif isinstance(expected, list) and isinstance(actual, list):
        check(len(actual), len(expected), path + " 长度")
        for i, value in enumerate(expected):
            check(actual[i], value, f"{path}[{i}]")
    elif isinstance(expected, float) and type(actual) in (int, float):
        if not math.isclose(actual, expected, rel_tol=0, abs_tol=1e-12):
            raise ValueError(f"{path} 不符，预期 {expected}，实际 {actual}")
    elif type(actual) is not type(expected) or actual != expected:
        raise ValueError(f"{path} 缺失、类型或数值不符")


def read_table(path):
    with path.open(encoding="utf-8-sig", newline="") as source:
        reader = csv.DictReader(source)
        check(reader.fieldnames, COLUMNS, "表头")
        rows = list(reader)
    check(len(rows), 36, "合成表行数")
    for i, row in enumerate(rows):
        check(row["编号"], f"R{i + 1:02d}", f"第 {i + 1} 条编号")
        row["时间"] = int(row["时间"])
        value = row["读数"]
        row["读数"] = None if value == "NA" else float(value)
        if row["读数"] is not None and not math.isfinite(row["读数"]):
            raise ValueError(f"第 {i + 1} 条读数非有限")
    values = [r["读数"] for r in rows]
    check(values.count(None), 1, "原表缺失数")
    check(values.count(0), 1, "原表零值数")
    return rows


def grouped(rows, column):
    result = defaultdict(list)
    for row in rows:
        result[row[column]].append(row)
    return result


def describe(rows):
    values = [row["读数"] for row in rows if row["读数"] is not None]
    q1, median, q3 = statistics.quantiles(values, n=4, method="inclusive")
    return dict(count=len(values), zeroCount=values.count(0), nonNumeric=0,
                missingCount=len(rows) - len(values), mean=statistics.fmean(values),
                min=min(values), max=max(values), q1=q1, median=median, q3=q3)


def plot(view, groups, stats, bins):
    if view == "histogram":
        lo, hi = stats["min"], stats["max"]
        edges = [lo + (hi - lo) * i / bins for i in range(bins)] + [hi]
        ranges = [dict(lo=a, hi=b) for a, b in zip(edges, edges[1:])]
        series = []
        for label, rows in groups.items():
            values = [r["读数"] for r in rows]
            counts = [sum(a <= v < b for v in values) for a, b in zip(edges, edges[1:])]
            counts[-1] += values.count(hi)
            series.append(dict(label=label, values=counts))
        return dict(bins=ranges, series=series)
    if view in ("scatter", "line"):
        points = []
        for label, rows in groups.items():
            if view == "line":
                rows = sorted(rows, key=lambda row: row["时间"])
            points.extend(dict(x=r["时间"], y=r["读数"], label=label) for r in rows)
        return dict(points=points, totalPoints=len(points))
    cells = []
    for label, rows in groups.items():
        for batch, subset in grouped(rows, "批次").items():
            mean = statistics.fmean(r["读数"] for r in subset)
            cells.append(dict(x=batch, y=label, count=len(subset), value=mean))
    return dict(cells=cells)


def verify(rows, turns, live=False):
    calls = []
    for i, turn in enumerate(turns):
        for j, call in enumerate(turn["trace"]):
            if call["tool"] != "analyze_table":
                continue
            if call["args"].get("column") == "读数" or call["output"].get("columns") == COLUMNS:
                calls.append((f"checks[{i}].trace[{j}]", turn, call))
    if not calls:
        raise ValueError("没有找到 readings.csv 的图表分析记录")
    live = live or any(turn.get("preview") for _, turn, _ in calls)
    views = VIEWS[:3] if live else VIEWS
    check(len(calls), len(views), "图表调用次数")

    # 用测试问题确定筛选范围，不能直接采信工具返回的筛选条件和计数。
    nonzero = [r for r in rows if r["读数"] not in (None, 0)]
    for view, (path, turn, call) in zip(views, calls):
        preview = live and view == "histogram"
        selected = rows if view == "bar" else nonzero
        filters = [] if view == "bar" else [NONZERO]
        if preview:
            selected = [r for r in selected if r["类别"] == "乙"]
            filters.append(dict(column="类别", op="eq", value="乙"))
        args = dict(view=view, column="读数", groupBy="类别", filters=filters)
        if view in ("scatter", "line", "heatmap"):
            args["x"] = "批次" if view == "heatmap" else "时间"
        check(call["args"], args, path + ".args")
        check(turn["preview"], preview, path + ".preview")
        active = dict(args, view="box", filters=[NONZERO]) if preview else args
        check(turn["state"]["analysis"], active, path + ".state.analysis")

        groups = grouped(selected, "类别")
        stats = describe(selected)
        expected = dict(**args, **stats, columns=COLUMNS, rowCount=len(rows), matched=len(selected),
                        groups=[dict(label=k, **describe(v)) for k, v in groups.items()])
        if view not in ("bar", "box"):
            bins = call["args"].get("bins", 12) if preview else 8
            if type(bins) is not int or not 1 <= bins <= 60:
                raise ValueError(f"{path} 分箱数无效")
            if view == "histogram" and not preview:
                check(call["args"].get("bins"), 8, path + ".args.bins")
            expected["plot"] = plot(view, groups, stats, bins)
        check(call["output"], expected, path + ".output")
    return views


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path, help="包含 readings.csv 和 checks.json 的目录")
    parser.add_argument("--live", action="store_true", help="仅复核模型测试的三张图，默认自动识别")
    args = parser.parse_args()
    rows = read_table(args.directory / "readings.csv")
    turns = json.loads((args.directory / "checks.json").read_text(encoding="utf-8-sig"))
    views = verify(rows, turns, args.live)
    print(f"已复核 readings.csv 的 {len(views)} 张图及筛选范围，包含 " + "、".join(views))


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, KeyError, TypeError, AttributeError, OverflowError, csv.Error) as exc:
        raise SystemExit(f"复核失败，{exc}") from exc
