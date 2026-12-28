"""独立复算课程表，按工具调用参数核对桌面端导出的 JSON。只需要 Python 3.8+。"""

import argparse
import csv
import json
import math
import statistics
from functools import lru_cache
from pathlib import Path


def read_course():
    groups = [[] for _ in range(5)]
    seen = set()
    path = Path(__file__).resolve().parents[1] / "data" / "gb1_course.csv"
    with path.open(encoding="utf-8-sig", newline="") as src:
        for i, row in enumerate(csv.DictReader(src), start=2):
            key, value, n = row["variant"], float(row["fitness"]), int(row["n_mutations"])
            if len(key) != 4 or key in seen or not 0 <= value <= 9:
                raise ValueError(f"课程表第 {i} 行标识或数值异常")
            if n != sum(x != y for x, y in zip(key, "VDGV")):
                raise ValueError(f"课程表第 {i} 行分组异常")
            seen.add(key)
            groups[n].append(value)
    counts = list(map(len, groups))
    zeros = sum(values.count(0) for values in groups)
    if counts != [1, 27, 396, 2566, 5743] or groups[0] != [1] or zeros != 574:
        raise ValueError("数据与课程快照的分组、参考值或零值数不符")
    audit = dict(rowCount=sum(counts), uniqueCount=len(seen), zeroCount=zeros, counts=counts,
                 duplicateCount=0, missingCount=0, matchesCourse=True)
    return groups, audit


def describe(values):
    return dict(count=len(values), mean=statistics.fmean(values),
                median=statistics.median(values), zeroCount=values.count(0))


def summarize(groups, selected):
    values = [v for n in selected for v in groups[n]]
    bins = []
    for i in range(18):
        lo, hi = i / 2, (i + 1) / 2
        count = sum(lo <= v < hi for v in values)
        bins.append(dict(lo=lo, hi=hi, count=count))
    bins[-1]["count"] += values.count(9)
    return dict(**describe(values), histogram=bins,
                groups=[dict(n=n, **describe(groups[n])) for n in selected])


def check(actual, expected, path):
    if isinstance(expected, dict) and isinstance(actual, dict):
        for key, value in expected.items():
            check(actual.get(key), value, f"{path}.{key}")
    elif isinstance(expected, list) and isinstance(actual, list) and len(actual) == len(expected):
        for i, value in enumerate(expected):
            check(actual[i], value, f"{path}[{i}]")
    elif type(expected) is float and type(actual) in (int, float):
        if not math.isclose(actual, expected, rel_tol=0, abs_tol=1e-12):
            raise ValueError(f"{path} 不符，复算值为 {expected}")
    elif type(actual) is not type(expected) or actual != expected:
        raise ValueError(f"{path} 缺失、类型错误或数值不符")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("log", nargs="?", type=Path, help="可选，桌面端导出的 JSON 记录")
    args = parser.parse_args()
    groups, audit = read_course()

    @lru_cache(maxsize=32)
    def summary(selected):
        return summarize(groups, selected)

    full = summary(tuple(range(5)))
    check(full, dict(mean=1.1155379152311058, median=0.784853487248), "全表")
    print(json.dumps(full, ensure_ascii=False, indent=2))
    if args.log is None:
        return

    verified = 0
    turns = json.loads(args.log.read_text(encoding="utf-8-sig"))["turns"]
    if not isinstance(turns, list):
        raise ValueError("turns 必须为数组")
    for i, turn in enumerate(turns):
        if not isinstance(turn["trace"], list):
            raise ValueError(f"turns[{i}].trace 必须为数组")
        for j, call in enumerate(turn["trace"]):
            path = f"turns[{i}].trace[{j}]"
            if call["tool"] == "audit_data":
                expected = audit
            elif call["tool"] == "summarize_data":
                ids = call["args"]["groups"]
                if not isinstance(ids, list) or not ids or any(type(n) is not int or n not in range(5) for n in ids):
                    raise ValueError(f"{path}.args.groups 无效")
                selected = tuple(sorted(set(ids)))
                expected = summary(selected)
                if "byGroupBins" in call["output"]:
                    if not 2 <= len(selected) <= 4:
                        raise ValueError(f"{path}.output.byGroupBins 仅用于比较 2 至 4 组")
                    expected = dict(expected, byGroupBins=[
                        dict(n=n, counts=[b["count"] for b in summary((n,))["histogram"]])
                        for n in selected
                    ])
            elif call["tool"] in (
                "show_reference", "make_report", "lookup_protein", "open_structure",
                "web_search", "fetch_url", "search_papers", "analyze_table", "audit_table",
                "lookup_rows", "query_rows", "table_report", "read_file",
                "matvenus_tools", "matvenus_auth", "matvenus_job_status",
                "matvenus_submit_esmfold",
            ):
                continue
            else:
                raise ValueError(f"{path} 含未知工具")
            check(call["output"], expected, path + ".output")
            verified += 1
    if not verified:
        raise ValueError("记录里没有可复核的统计或核验调用")
    print(f"已核对 {verified} 次统计或核验调用，未检查对话文本、结构视图或 Markdown。")


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, KeyError, TypeError, OverflowError, csv.Error) as exc:
        raise SystemExit(f"复核失败，{exc}") from exc
