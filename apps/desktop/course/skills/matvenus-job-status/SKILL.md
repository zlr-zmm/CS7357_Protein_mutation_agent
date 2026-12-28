---
name: matvenus-job-status
description: 通过本机 MatVenus CLI 查询指定已有任务的状态和结果是否可用。
---

当用户要求查阅某个 MatVenus 已有任务的状态并给出完整 UUID 时调用 matvenus_job_status。只报告平台返回的任务状态和结果可用性，结果可用时仍未读取结果文件，不要推断未读取的内容。

本工具使用本机 MatVenus CLI 的登录身份查询；若未安装或未登录 CLI，提示用户安装 `@matwings/matvenus-cli` 并运行 `matvenus login`。
