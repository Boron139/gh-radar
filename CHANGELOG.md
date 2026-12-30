# 更新日志

遵循 [语义化版本](https://semver.org/lang/zh-CN/)。

## v1.1 — 2026-12-30

### 新增
- GitHub 登录：Token 登录（自动校验并显示额度）与 OAuth 设备码登录（`/login/device/code` + 轮询换 token，含 `authorization_pending` / `slow_down` / `expired_token` / `access_denied` 处理）。
- 设置页账号卡片：头像、`@login`、额度 `x/5000`、刷新额度、退出登录。
- 下载进度条、README 内嵌查看、发现页三榜（热门 / 最近更新 / 新项目）。

### 修复
- 底栏 4 个标签时换行错位（grid 列数 3 → 4）。
- 下载进度条定位样式被 className 覆盖后丢失。
- 更新说明截断阈值过高（260 → 120 字符），并补上渐隐遮罩。
- 登录失败提示过于笼统，补上 Token 权限说明与设备码 404 的排查提示。

## v1.0 — 2026-12-30

- 首个可安装版本：关键词 / 项目地址检索、Release 查新与版本号比较、按 ABI 挑选 APK 资产、镜像测速自动择优、DownloadManager 下载并自动拉起安装器、AlarmManager 后台巡检 + 通知、本机应用版本核对。
