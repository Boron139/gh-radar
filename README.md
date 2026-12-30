# gh-radar · 仓库雷达（GH Radar）

> 应用的显示名已改为「仓库雷达」，仓库名 `gh-radar` 同样不含 GitHub 商标 —— 只是按 GitHub 品牌规范，产品名里不出现 GitHub 字样；正文里提到 GitHub 均属客观描述。

一个不含 Google 服务的轻量 Android 客户端：输入软件名或 GitHub 项目地址，就能盯住该项目的 **Release 新版本**，并借国内镜像站自动加速下载 APK。

> 说明：本项目是第三方工具，与 GitHub 官方无任何关联。仓库名与包名均不含 GitHub 商标，仅作技术描述使用。

## 功能

- **两种检索方式**：直接输入关键词搜项目（GitHub 搜索接口）；或粘贴项目地址，兼容 `https://github.com/owner/repo`、`https://github.com/owner/repo/releases/latest`、`owner/repo`、带镜像前缀（如 `gh-proxy.com/https://github.com/a/b`）等写法。
- **Release 查新**：拉取最近 30 个版本按语义化版本比较取最新，正式版与预发布分开判定；`v1.10 > v1.9`、`2.0.0-beta < 2.0.0` 这类比较都已处理。
- **动态内容检测**：除新版本外，同一版本里换了安装包、加了附件或改了更新说明（指纹变化）也会提示「内容更新」。
- **APK 资产智能挑选**：`.apk / .apks / .xapk` 与 `content_type` 双判定，按本机架构（arm64 / arm32 / x86 / x86_64 / universal）挑包，避开 debug 包；最新版没附包时自动回退到最近一个带包的版本。
- **内置镜像加速器**：API 镜像与下载镜像各一组，启动时自动测速择优，也可手动指定或自定义前缀。
- **应用内多线程下载**：不走系统 DownloadManager，自己用 `HttpURLConnection` 分段并发拉取（默认 8 线程，可调 4/8/16），带重试、进度与速率显示、随时取消；服务器不支持 Range 时自动退化为单流。下载完成直接调起安装器。
- **下载方式可选**：默认内置多线程，个别场景可在设置里切回系统下载。
- **下载中心**：底栏「下载」集中管理所有内置下载——实时进度、暂停 / 继续 / 删除、失败重试、一键换线路（按当前镜像组重下）、清空已完成、直接安装已下好的包；同一时刻的任务数可设 1/2/3 条，多出的排队。
- **后台保活**：下载走前台服务 + `PARTIAL_WAKE_LOCK`（3 小时滚动续期），配常驻通知显示总进度，息屏、切后台、锁屏都不会中断；无任务时服务自动退出，不占后台。另在设置里提供「电池优化白名单」跳转，方便国产 ROM 手动放行。
- **仅 Wi-Fi / 自动安装开关**：「仅 Wi-Fi 下载」开启后移动网络不自动开下；「下载完自动安装」可关，改成到下载中心手动装。
- **软件自更新**：设置里可改本 App 自己的仓库地址（默认 `Boron139/gh-radar`），点「检查新版本」直接读该仓库最新 Release，发现更长版本号就给出下载按钮，走同一套镜像与下载中心。
- **自动巡检**：后台定时任务（AlarmManager，开机自恢复）检查已监控项目是否发新版本，命中就发系统通知。
- **本机版本核对**：绑定手机上已安装的同名应用后，直接读包名与版本号，显示「本机 vX → 最新 vY」。
- **GitHub 登录**：两种方式任选 —— 粘贴 Personal Access Token（可把 60 次/小时的额度提到 5000）；或 OAuth 设备码登录（自建 OAuth App，勾选 Enable Device Flow）。
- **其他**：发现页三榜（热门 / 最近更新 / 新项目）、Release Notes 的 Markdown 渲染（标题、列表、代码块、引用、链接）、README 内嵌查看、只看正式版开关、搜索历史。

## 安装

最新版本：[Releases → latest](../../releases/latest)，下载 `gh-radar-vX.Y.apk` 安装即可。minSdk 21（Android 5.0）以上，targetSdk 34。

校验安装包（Release 里附带 `SHA256SUMS.txt`）：

```bash
sha256sum -c SHA256SUMS.txt     # macOS: shasum -a 256 -c SHA256SUMS.txt
```

首次使用建议：

1. 打开「设置 → 镜像」，点「测速」，让程序挑一个当前网络最快的 API 镜像与下载镜像。
2. 匿名访问 GitHub API 只有 60 次/小时，搜索和巡检多的话，在「设置 → 账号」里登录（Token 或设备码）后额度为 5000 次/小时。
3. 想接收更新提醒，需要允许通知权限，并关闭系统对它的省电限制（后台巡检依赖精确闹钟）。

## 从源码构建

不依赖 Gradle，`build.sh` 直接调用 Android SDK 命令行工具（aapt2 / d8 / zipalign / apksigner）。

环境要求：Android SDK（build-tools 34.0.0 + platforms/android-34）、JDK 11+、python3、zip。

```bash
export ANDROID_HOME=/path/to/android-sdk
export JAVA_HOME=/path/to/jdk
./build.sh          # 产出 GitHubRadar.apk
```

- 首次构建若没有 `~/.android/debug.keystore`，脚本会自动生成一个调试签名。**发布给别人安装请换成自己的 release 签名**：

```bash
export KEYSTORE=/path/to/gh-radar-release.keystore
export KS_PASS='你的密钥口令'
export KS_ALIAS=gh-radar
./build.sh
```

  Release 请用你自己的密钥重新签名，并把证书 SHA-256 写进 Release 说明，方便用户核对。

> ⚠️ 签名切换会影响覆盖安装：从 v1.4 起官方包改用 release 密钥（证书 SHA-256 `cd6ac3790a981c70986a67ff5da3b02bea1e3cdcaf06787492a7976bab6d6686`），与 v1.3 及更早的调试签名包不兼容，升级前需先卸载旧版。
- 想改应用名，编辑 `res/values/strings.xml`；想改包名，编辑 `AndroidManifest.xml` 的 `package` 与 `src/` 下的目录名。

## 从旧版本迁移

> **过渡包不是功能更新版。** `v1.3.1` / `v1.4.1` 整包只多了一个「导出备份」，其余代码与各自基线（v1.3 / v1.4）完全一致，没有下载中心、没有保活、没有自更新。它们存在的唯一目的，是让换签名前先把旧数据导出来。

v1.4 及更早的包与 v1.5 走不通的地方只有一处：**签名**。v1.3 及更早是调试签名，v1.4 起是 release 签名，签名不同不能覆盖安装，直接装新包会提示「安装包签名不一致」，一卸载数据就没了。所以旧版先补了一个只带「导出备份」的过渡包：

| 你原来装的是 | 装哪个过渡包 | 导出入口 | 之后 |
| --- | --- | --- | --- |
| v1.1 / v1.2 / v1.3（调试签名） | [v1.3.1](https://github.com/Boron139/gh-radar/releases/tag/v1.3.1) | 设置 → 数据 → 导出备份 | 卸载 → 装 v1.5 → 设置 → 备份与恢复 → 导入备份 |
| v1.4（release 签名） | [v1.4.1](https://github.com/Boron139/gh-radar/releases/tag/v1.4.1)（可省） | 设置 → 数据 → 导出备份 | 能直接覆盖装 v1.5，数据自动带过去；不能覆盖时再走导出 → 导入 |

导出文件在 `Download/仓库雷达/gh-radar-backup-<时间>.json`（应用私有目录也留一份），导入时用系统文件选择器挑它即可。过渡包的源码在 `legacy/v1.3.1`、`legacy/v1.4.1` 两个分支上（各打同名 tag），只改了备份导出，其他行为不变；两个 Release 的说明里都标了「唯一功能：导出备份」和 APK 的 SHA-256，方便核对。

## 备份与恢复

换机、重装、或从别的签名包迁过来时，不用重新填一遍：

| 入口 | 说明 |
| --- | --- |
| 设置 → 备份与恢复 → 导出备份 | 把 `cfg`（含 Token、镜像、下载偏好）与监控列表打包成 JSON，写到 `Download/仓库雷达/gh-radar-backup-<时间>.json`，应用私有目录也留一份 |
| 导入备份 | 走系统文件选择器挑那个 JSON，校验来源后覆盖当前设置与监控列表，并立即重排定时检查 |
| 分享备份 | 直接把备份 JSON 发给微信 / 文件传输助手 / 自己邮箱 |

备份是明文 JSON（Token 在里面），别发到公开的地方；导入会覆盖当前设置，导之前先导一份旧的比较稳。

## 下载中心与保活

| 位置 | 说明 |
| --- | --- |
| 底栏「下载」 | 任务列表：进度条、已下/总量、线路与线程数、状态标签 |
| 单条操作 | 暂停 / 继续 / 删除（连同文件）/ 换线路 / 安装或打开 |
| 顶部操作 | 全部继续、清空已完成、立即保活、刷新 |
| 设置 → 下载 | 最多同时任务（1/2/3）、仅 Wi-Fi、自动安装、后台保活、电池优化白名单 |
| 断点续传 | 分段进度写在 `<file>.part` 旁的 SharedPreferences `ghr/dl_tasks`，杀进程后重进仍可继续；换线路则从 0 重下 |

下载目录为应用专属外部目录 `Android/data/com.jy.ghwatch/files/downloads`，卸载时随应用一并清除。

## 目录结构

```
AndroidManifest.xml          清单：权限、WebView 主 Activity、后台巡检 Receiver
build.sh                     一键打包脚本
src/com/jy/ghwatch/
  MainActivity.java          WebView 壳 + 注入给前端的 JS 桥（HTTP、下载、安装、包信息、通知、配置持久化）
  Dl.java                    应用内多线程分段下载器（纯 Java，可脱离 Android 单独回归测试）
  ApkProvider.java           极简 ContentProvider，把私有下载目录里的文件以 content:// 交给安装器
  Net.java                   GET / POST 网络层
  CheckReceiver.java         后台巡检 + 系统通知
assets/                      前端（全部离线内置，不走远程页面）
  index.html / style.css     四个标签页：发现、搜索、监控、设置
  api.js                     GitHub API、镜像测速、下载、登录
  app.js                     路由、渲染、状态
res/                         图标与字符串
```

前端与原生通过 `window.GHB.*` 通信，接口清单见 `MainActivity.java` 里的 `@JavascriptInterface` 方法。

## 默认镜像

| 用途 | 列表 |
| --- | --- |
| API | `api.github.com`（直连）、`api.kkgithub.com`、`api.gitmirror.com` |
| 下载 / raw | 直连、`gh-proxy.com`、`ghfast.top`、`ghproxy.net`、`gh.llkk.cc`、`github.moeyy.xyz` |

公共镜像的可用性波动很大，随时可能在设置里换成自己的反代。程序会记录每个镜像的响应耗时与下载速率，测速结果只影响本机选择，不上传任何数据。

## GitHub 登录怎么配

**方式一：Token**

1. 打开 https://github.com/settings/tokens 新建一个 token，勾选 `read:user` 即可。
2. 在「设置 → 账号」粘贴，程序会调 `/user` 校验并显示额度。

**方式二：OAuth 设备码**

1. 打开 https://github.com/settings/applications/new 新建 OAuth App，随意填主页地址。
2. **务必勾选 `Enable Device Flow`**，把 `Client ID` 抄进 App 设置页。
3. App 里点「设备码登录」→ 复制 8 位代码 → 打开 https://github.com/login/device 粘贴授权。
4. App 轮询换取 token；`authorization_pending` / `slow_down` / `expired_token` / `access_denied` 都有对应提示。若返回 404 `{"error":"Not Found"}`，说明 Client ID 不对或没开设备码流程。

token 只保存在本机 SharedPreferences，仅用于调 `api.github.com`，不经过任何第三方服务器。

## 隐私

- 没有账号体系、没有服务端、没有埋点。
- 下载的文件放在应用专属目录（`Android/data/com.jy.ghwatch/files/downloads`），卸载 App 会一起清掉。
- 需要 `QUERY_ALL_PACKAGES` 是为了「绑定本机应用、读版本号」这一功能；不需要可以在清单里删掉，删除后该功能失效。
- 监控列表、历史、配置全部存本地。

## 免责声明

本项目仅做版本信息聚合与镜像加速，所有软件版权归其各自作者，下载后请遵守对应项目的许可证。请勿用于分发未授权内容。

## 发布约定

- **二进制不进 git**：`*.apk`、`*.idsig`、`build/`、签名文件都在 `.gitignore` 里，安装包只挂在 GitHub Release 附件，仓库只存可复现的源码。
- **版本号**：语义化版本 `vX.Y`，`AndroidManifest.xml` 的 `versionCode` 每次发版加一、`versionName` 跟随 tag；tag 打在发布提交上。
- **每次 Release 必须带**：安装包 `gh-radar-vX.Y.apk`、校验文件 `SHA256SUMS.txt`、对应的更新说明（同步写进 `CHANGELOG.md`）。
- **签名**：目前是调试签名（`androiddebugkey`）。正式对外分发应换成自己的 release keystore 重新构建，并在 Release 说明里注明证书指纹，避免与旧包签名不一致导致覆盖安装失败。
- **命名**：产品名不使用 GitHub 商标，仓库名 `gh-radar`、应用名「仓库雷达」。

## 许可证

[MIT](LICENSE)
