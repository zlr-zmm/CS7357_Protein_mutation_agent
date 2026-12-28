---
name: matvenus-auth
description: 检查本机 MatVenus CLI 的安装版本和开放平台登录状态。
---

用户明确要求检查 MatVenus CLI 安装版本、平台连接或登录状态时调用 matvenus_auth，无需参数。只查版本时，installed 仅表示本机检测到 CLI，不能推断账号是否可用。只询问配置方法时说明操作，勿触发检查。只报告本次检查结果。

MatVenus 登录认证完全通过本机官方 CLI（`@matwings/matvenus-cli`）完成，应用内不配置开放平台 API Key。ready 表示可用，login_required 表示需在终端运行 `matvenus login` 完成浏览器授权，unavailable 表示需先安装 `npm install -g @matwings/matvenus-cli`。
