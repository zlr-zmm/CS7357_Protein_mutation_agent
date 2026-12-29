"""Independently check GB1 demo results against the original CSV. Standard library only."""

import argparse
import csv
import json
from collections import defaultdict
from pathlib import Path
from statistics import fmean, median, quantiles

from reproduce import check, describe, read_course, summarize


def load(path):
    return json.loads(path.read_text(encoding="utf-8-sig"))


def read_variants():
    source = Path(__file__).resolve().parents[1] / "data" / "gb1_course.csv"
    with source.open(encoding="utf-8-sig", newline="") as stream:
        return {row["variant"]: row for row in csv.DictReader(stream)}


def verify_sequence(results, groups):
    both, trimmed, restored = results[:3]
    expected = summarize(groups, [1, 2])
    for n in (1, 2):
        expected.setdefault("byGroupBins", []).append({
            "n": n, "counts": [b["count"] for b in summarize(groups, [n])["histogram"]]
        })
    check(both["summary"], expected, "单点及双点分布")
    check(both["scope"]["activeRows"], expected["count"], "首次范围")
    for turn, keep_zero in ((trimmed, False), (restored, True)):
        values = [v for v in groups[2] if keep_zero or v != 0]
        q1, _, q3 = quantiles(values, method="inclusive")
        target = dict(**describe(values), matched=len(values), q1=q1, q3=q3,
                      min=min(values), max=max(values))
        check(turn["table"], target, "双点统计")
        check(turn["trace"][0]["output"], target, "双点工具输出")
        check(turn["scope"]["activeRows"], len(values), "双点范围")


def verify_lookup(turn, previous, records):
    ids = ["VDGV", "IDHV", "ADGV"]
    expected = [[k, records[k]["fitness"], records[k]["n_mutations"]] for k in ids if k in records]
    missing = [k for k in ids if k not in records]
    check(turn["trace"][0]["output"], dict(rows=expected, missing=missing), "原表精确查询")
    if previous["state"] != turn["state"]:
        raise ValueError("查询原表改变了当前筛选")


def verify_table(turns, groups, records):
    verify_sequence(turns, groups)
    pairs = {k: float(r["fitness"]) for k, r in records.items() if r["n_mutations"] == "2"}
    ranked = sorted(pairs, key=pairs.get, reverse=True)[:10]
    top = turns[3]["trace"][0]["output"]
    check(top["totalMatched"], len(pairs), "排名分母")
    check(top["rows"], [records[k] for k in ranked], "前十条记录")
    buckets = defaultdict(list)
    for key, value in pairs.items():
        buckets[key[:2]].append(value)
    heat = turns[4]["table"]
    check(heat, dict(groupBy="site_39", x="site_40", column="fitness", matched=len(pairs)), "热图轴")
    cells = heat["plot"]["cells"]
    observed = {cell["y"] + cell["x"]: cell for cell in cells}
    if len(cells) != len(buckets) or set(observed) != set(buckets):
        raise ValueError("热图出现额外、重复或缺失的格子")
    for key, values in buckets.items():
        check(observed[key], dict(count=len(values), value=fmean(values)), key)
    verify_lookup(turns[5], turns[4], records)
    report = turns[6]["trace"][0]["output"]["markdown"]
    if f"当前范围 {len(pairs)} 行" not in report:
        raise ValueError("报告范围错误")
    singles = sum(len(v) == 1 for v in buckets.values())
    print(f"GB1 排名、查表、报告及 {len(cells)} 个热图格的样本量与均值一致，其中 {singles} 格仅一条。")
    for key, values in sorted(buckets.items()):
        if 0 in values:
            nonzero = [v for v in values if v != 0]
            before = f"{fmean(nonzero):.6f}" if nonzero else "无记录"
            print(f"{key}  恢复零值前 {before}  恢复后 {fmean(values):.6f}  n={len(values)}")


def verify_gemini(directory, groups, records):
    logs = [load(directory / f"turn-{i}.json") for i in range(1, 5)]
    results = [d["result"] for d in logs]
    verify_sequence(results, groups)
    verify_lookup(results[3], results[2], records)
    for i, log in enumerate(logs, start=1):
        result, steps = log["result"], log["steps"]
        if len(steps) != 2 or len(result["trace"]) != 1 or result.get("partial") or result.get("modelError"):
            raise ValueError(f"第 {i} 轮没有完整的两步模型记录和单次工具调用")
        decision = json.loads(steps[0]["response"])
        call = result["trace"][0]
        if decision != {"tool": call["tool"], "args": call["args"]} or call["status"] != "ok":
            raise ValueError(f"第 {i} 轮模型参数与实际工具调用不一致")
        answer = json.loads(steps[1]["response"])["answer"]
        if not result["answer"].startswith(answer.strip()):
            raise ValueError(f"第 {i} 轮未保留模型回答")
        if i > 1 and log["request"]["state"] != results[i-2]["state"]:
            raise ValueError(f"第 {i} 轮状态未衔接")
    totals = [s["usage"]["total_tokens"] for log in logs for s in log["steps"]]
    seconds = sum(t["elapsedMs"] for t in results) / 1000
    print(f"Gemini 四轮决策与工具参数一致，CLI 记录 {len(totals)} 次请求，"
          f"{sum(totals):,} tokens，后端 {seconds:.3f} 秒。")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path, help="node tests/course-demo.mjs 生成的目录")
    parser.add_argument("--gemini", type=Path, help="可选的四轮在线实录目录，仅本地复算")
    args = parser.parse_args()
    groups, audit = read_course()
    records = read_variants()
    check(load(args.directory / "summary.json")["audit"], audit, "课程原表")
    verify_table(load(args.directory / "gb1" / "checks.json"), groups, records)
    print("分组统计、分箱、四分位数和恢复零值后的范围一致，浮点数绝对容差 1e-12。")
    if args.gemini:
        verify_gemini(args.gemini, groups, records)


if __name__ == "__main__":
    main()
