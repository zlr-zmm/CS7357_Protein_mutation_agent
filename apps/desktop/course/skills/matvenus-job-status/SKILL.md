---
name: matvenus-job-status
description: 只读核实 MatVenus 已有任务的进度及结果可用性，要求本轮唯一任务 UUID。
---

调用 matvenus_job_status，jobId 原样取自本轮用户给出的完整 UUID。缺失或有多个时先澄清，不从历史、链接或附件猜测编号。

分别报告 status 和 result_available。即使状态为 SUCCEEDED，仍按后一字段说明能否取回结果。可用不代表已下载或核验。查询失败只说明未查到状态，不能推断任务失败、换号试查或重提。
