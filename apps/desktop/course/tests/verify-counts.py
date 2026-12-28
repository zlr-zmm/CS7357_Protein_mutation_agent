"""从合成表独立核对首轮工具分组和最终 Markdown 回答中的五项计数。"""

import argparse
import csv
import json
import math
import re
from pathlib import Path


FIELDS = ("记录数", "有效数值", "缺失", "非数值", "零值")
ALIASES = {"有效读数": "有效数值", "缺失数": "缺失", "非数值数": "非数值", "零值数": "零值"}
NUMBER = re.compile(r"[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?")


def count_rows(rows):
    groups = {}
    for row in rows:
        counts = groups.setdefault(row["类别"].strip(), dict.fromkeys(FIELDS, 0))
        counts["记录数"] += 1
        raw = row["读数"].strip()
        if raw.lower() in ("", "na", "n/a", "nan", "null"):
            counts["缺失"] += 1
        elif not NUMBER.fullmatch(raw) or not math.isfinite(float(raw)):
            counts["非数值"] += 1
        else:
            counts["有效数值"] += 1
            counts["零值"] += int(float(raw) == 0)
    if not groups:
        raise ValueError("readings.csv 没有数据")
    return groups


def tool_counts(output):
    groups = {}
    for group in output["groups"]:
        label = group["label"]
        if label in groups:
            raise ValueError(f"工具输出重复列出类别 {label}")
        valid, missing, invalid = group["count"], group["missingCount"], group["nonNumeric"]
        if group.get("validCount", valid) != valid:
            raise ValueError(f"工具输出中{label}类的有效数值与 count 不一致")
        # 旧版没有组内行数字段，三类单元格互斥且覆盖所有行。
        total = group.get("rowCount", valid + missing + invalid)
        groups[label] = dict(zip(FIELDS, (total, valid, missing, invalid, group["zeroCount"])))
    return groups


def cells(line):
    return [part.strip().strip("*`").strip() for part in line.strip().strip("|").split("|")]


def answer_counts(answer):
    lines = answer.splitlines()
    for i, line in enumerate(lines[:-1]):
        raw = cells(line)
        header = [ALIASES.get(name, name) for name in raw]
        if "类别" not in header or "记录数" not in header:
            continue
        alignment = cells(lines[i + 1])
        if len(alignment) != len(header) or not all(re.fullmatch(r":?-+:?", s) for s in alignment):
            continue
        legacy = "有效读数" in raw and "非数值" not in header
        groups = {}
        for body in lines[i + 2:]:
            if "|" not in body:
                break
            values = cells(body)
            if len(values) != len(header):
                raise ValueError("回答表格列数与表头不符")
            record = dict(zip(header, values))
            label = record["类别"]
            if label in groups:
                raise ValueError(f"回答表格重复列出类别 {label}")
            groups[label] = {}
            for field in FIELDS:
                if legacy and field == "非数值":
                    continue
                if not record.get(field, "").isdigit():
                    raise ValueError(f"回答中{label}的{field}缺失或不是整数")
                groups[label][field] = int(record[field])
        return groups
    raise ValueError("未找到首轮回答的类别计数表")


def compare(expected, actual, source):
    if expected.keys() != actual.keys():
        raise ValueError(f"{source}的类别与 readings.csv 不一致")
    for label, counts in expected.items():
        for field, wanted in counts.items():
            if field == "非数值" and field not in actual[label] and wanted == 0:
                continue  # 旧版回答表头未单列非数值，仍逐项核对其他计数。
            value = actual[label].get(field)
            if type(value) is not int or value != wanted:
                raise ValueError(f"{source}中{label}类的{field}为 {value}，原表复算为 {wanted}")


def verify(rows, turns, live=False):
    expected = count_rows(rows)
    total = sum(group["记录数"] for group in expected.values())
    for turn in turns:
        for call in turn["trace"]:
            if call["tool"] != "analyze_table" or call["args"].get("column") != "读数":
                continue
            if live and turn.get("mode", "") in ("", "本地规则", "联网工具"):
                raise ValueError("首轮记录不属于在线模型测试")
            result = call["output"]
            if (result["groupBy"] != "类别" or result["column"] != "读数" or result["filters"]
                    or result["rowCount"] != total or result["matched"] != total):
                raise ValueError("首轮工具没有按原表全量记录分组")
            compare(expected, tool_counts(result), "工具输出")
            compare(expected, answer_counts(turn["answer"]), "首轮回答")
            return expected
    raise ValueError("未找到 readings.csv 的首轮分析记录")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path, help="包含 readings.csv 和 checks.json 的目录")
    parser.add_argument("--live", action="store_true", help="同时确认首轮来自在线模型测试")
    args = parser.parse_args()
    turns = json.loads((args.directory / "checks.json").read_text(encoding="utf-8-sig"))
    with (args.directory / "readings.csv").open(encoding="utf-8-sig", newline="") as source:
        groups = verify(csv.DictReader(source), turns, args.live)
    print("首轮工具与回答计数核对通过")
    for label, counts in groups.items():
        print(label, "，".join(f"{key} {n}" for key, n in counts.items()))


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, KeyError, TypeError, AttributeError, OverflowError, csv.Error) as exc:
        raise SystemExit(f"复核失败，{exc}") from exc
