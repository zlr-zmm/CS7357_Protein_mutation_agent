---
name: matvenus-auth
description: 用户要求核实本机 MatVenus CLI 版本或登录状态时只读检查。
---

“怎么登录”只说明步骤。要求核实版本或登录状态时调用 matvenus_auth({})。不索取、回显或尝试验证用户发来的密钥。

按 status 回答。installed 只确认版本，ready 才确认已登录。unavailable 提示检查官方 @matwings/matvenus-cli，login_required 提示运行 matvenus login，wrong_site 提示检查正式站配置，error 表示未能核实。目录可访问不能证明登录，登录也不授权提交。
