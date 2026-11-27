# 星驰API Surge 签到模块（Token 版）

每天自动签到，查看奖励与累计签到天数。

- 目标站：https://xingchiapi.com（星驰API公益站，AI API Gateway）
- API：https://api.xingchiapi.com/api/v1（前端 JS 已验证）
- 签到接口：`GET /user/checkin`（查状态）→ `POST /user/checkin`（签到）
- 状态字段：`claimed_today`（今天是否已签）、`amount`（今日奖励额度）、`total_count`（累计签到天数）、`total_amount`（累计奖励额度）
- 已签过再 POST：错误 reason 为 `CHECKIN_ALREADY_CLAIMED`
- 刷新 Token：`POST /auth/refresh {refresh_token}` → `{access_token, refresh_token, expires_in}`

## 为什么是 Token 版

本站登录接口 `POST /auth/login {email, password, turnstile}` **强制要求 Turnstile 人机验证票据**（实测：不带 turnstile 直接返回 `turnstile verification failed`），Surge 做不了人机验证，所以**账号密码登录在 Surge 里走不通**。

改用 Token：在浏览器里登录一次星驰API，模块的抓包脚本会自动从浏览器发往 API 的请求里抓到 `Authorization: Bearer <access_token>` 并保存；浏览器自动刷新 token 时，还会从 `/auth/refresh` 请求体里抓到 `refresh_token`。签到脚本用 Token 调签到接口，`access_token` 过期时用 `refresh_token` 自动换新，不用重新登录。

## 安装

在 Surge 里导入模块（安装链接见仓库主页，或直接用下面的原版地址）：

```
https://raw.githubusercontent.com/JiuYueQingCheng/xingchi-surge-checkin/main/xingchi.sgmodule
```

## 首次使用：抓 Token

1. 安装模块后保持 `capture` 开着（默认开）。
2. 首次使用请按 Surge 提示安装并信任证书（MITM），否则拦截不到 HTTPS 请求，抓不到 Token。
3. 在浏览器里打开一次 https://xingchiapi.com（登录状态），随便浏览/刷新一下。
4. 抓到 Token 后会弹一次通知“✅ 星驰API Token 已更新”。
5. 之后每天 09:00（默认）自动签到，或在 Surge 里手动跑一次“星驰API签到”验证。

## 抓不到 Token 时排查

按顺序检查：

1. **Surge 在运行**：确认 Surge 已开启（VPN 图标在状态栏），请求要走 Surge 才能被拦截。
2. **证书已信任**：iOS 设置 → 通用 → 关于本机 → 证书信任设置 → 打开 Surge 证书的信任开关。只安装不信任是拦截不到 HTTPS 的。装好后重启一次 Surge。
3. **模块已更新**：在 Surge 模块列表里确认“星驰API签到”已启用，且脚本是最新版（抓包脚本版本 2026-11-27.r2）。
4. **在浏览器里登录并刷新**：打开 https://xingchiapi.com，确认已登录（能看到控制台/签到入口），然后刷新一次页面，让浏览器发一次带 Authorization 的 API 请求。
5. **看 Surge 日志**：Surge → 日志里搜“星驰API Token”，有“access_token 已更新”就是抓到了；显示“请求里没有 Authorization Bearer token”说明浏览器这次没发带 token 的请求，换个页面（控制台/签到页）再刷新一次。

## 手动填 Token（抓不到时）

打开星驰API 网站 → 浏览器开发者工具 → Application → Local Storage → 复制 `auth_token` 和 `refresh_token`，粘贴到 BoxJS：

- `xingchi_access_token`：access_token
- `xingchi_refresh_token`：refresh_token

也可以在模块参数里直接传（见下）。Token 是登录凭证，不要发到聊天或公开仓库，只填在 Surge / BoxJS 本地。

## 模块参数

在 Surge 模块列表里点开「星驰API签到」→ 编辑参数：

| 参数 | 说明 | 默认 |
| --- | --- | --- |
| `checkin_hour` | 每天签到的小时（0-23） | 9 |
| `checkin_minute` | 每天签到的分钟（0-59） | 0 |
| `capture` | Token 自动抓取开关 | true |
| `policy` | 请求出站策略（代理策略组名） | DIRECT |

直连到 `api.xingchiapi.com` 超时/挂起时，把 `policy` 改成你的代理策略组名（如 VPS 节点组），请求改走代理。

## 签到脚本的 argument（高级用法）

不经过模块参数，直接在脚本 argument 里传 Token（字符串或 JSON）：

```
argument=access_token=你的token&refresh_token=你的refresh_token&policy=DIRECT
argument={"access_token":"...","refresh_token":"..."}
```

多账号 JSON：

```
argument={"accounts":[{"access_token":"...","refresh_token":"...","name":"号1"},{"access_token":"...","refresh_token":"...","name":"号2"}]}
```

## 通知说明

- `✅ 今日签到已确认`：签到成功，显示本次奖励额度和累计签到天数。
- `✅ 今日签到已确认（今日已签到）`：今天已经签过了，不重复签到。
- `❌ Token 已失效`：access_token 过期且 refresh_token 也失效了。请在浏览器里打开一次星驰API（登录状态，自动重新抓取），或在 BoxJS 重新填写 Token。
- `⚠️ 签到待确认`：签到结果不确定，请到网站核对签到记录。

## 文件

- `xingchi.js`：签到脚本（cron，每天 09:00 默认）
- `xingchi-capture.js`：Token 自动抓取脚本（http-request）
- `xingchi.sgmodule`：Surge 模块文件
- `README.md`：本说明
