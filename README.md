# 星驰API Surge 签到模块（账号密码版）

每天自动签到，查看奖励与累计签到天数。与 MyAPI 模块同款做法：账号密码填在模块参数里。

- 目标站：https://xingchiapi.com（星驰API公益站，AI API Gateway）
- API：https://api.xingchiapi.com/api/v1（前端 JS 已验证）
- 登录接口：`POST /auth/login {email, password}` → `{access_token, refresh_token, expires_in}`
- 签到接口：`GET /user/checkin`（查状态）→ `POST /user/checkin`（签到）
- 状态字段：`claimed_today`（今天是否已签）、`amount`（今日奖励额度）、`total_count`（累计签到天数）、`total_amount`（累计奖励额度）
- 已签过再 POST：错误 reason 为 `CHECKIN_ALREADY_CLAIMED`

## ⚠️ 重要：目前账号密码登录会被拒绝

本站登录接口 `POST /auth/login` **强制要求 Turnstile 人机验证票据**（实测：不带 turnstile 直接返回 `turnstile verification failed`，reason 为 `TURNSTILE_VERIFICATION_FAILED`；带假票据同样失败），Surge 做不了人机验证，所以**账号密码登录目前会被服务器拒绝**，签到会报“登录失败：本站要求 Turnstile 人机验证”。

如果本站之后关掉 Turnstile，本模块无需改动即可正常签到。

**现在能用的签到方式是 Token 版**：浏览器登录一次后自动抓 Token 签到，见仓库里的 `xingchi-token.js`（Token 版签到脚本）与 `xingchi-capture.js`（Token 自动抓取脚本）。Token 版的用法：安装 Token 版模块后，在浏览器里打开一次 https://xingchiapi.com（登录状态），抓包脚本会自动从 API 请求里抓到 Token 并保存；Token 过期了它还会自己用 refresh_token 换新的。

## 安装

在 Surge 里导入模块（安装链接见仓库主页，或直接用下面的 jsdelivr 地址）：

```
https://cdn.jsdelivr.net/gh/JiuYueQingCheng/xingchi-surge-checkin@main/xingchi.sgmodule
```

jsdelivr 的 `@main` 缓存更新有延迟，刚发布后如果打不开或内容是旧的，用提交哈希固定的链接（发布时会给出）。

## 账号密码填写

导入模块后，在 Surge 模块列表里点开「星驰API签到」→ 编辑参数：

| 参数 | 说明 | 默认 |
| --- | --- | --- |
| `username` | 星驰API 账号（邮箱） | — |
| `password` | 网站登录密码 | — |
| `checkin_hour` | 每天签到的小时（0-23） | 9 |
| `checkin_minute` | 每天签到的分钟（0-59） | 0 |
| `policy` | 请求出站策略（代理策略组名） | DIRECT |

密码里如果有 `&` 请写成 `%26`，有 `=` 请写成 `%3D`。

直连到 `api.xingchiapi.com` 超时/挂起时，把 `policy` 改成你的代理策略组名（如 VPS 节点组），请求改走代理。

## 签到脚本的 argument（高级用法）

不经过模块参数，直接在脚本 argument 里传账号密码（字符串或 JSON）：

```
argument=username=你的邮箱&password=你的密码&policy=DIRECT
argument={"username":"...","password":"..."}
```

多账号 JSON：

```
argument={"accounts":[{"username":"...","password":"..."},{"username":"...","password":"..."}]}
```

也可以用 BoxJS：`xingchi_username`、`xingchi_password`，多账号时填 `xingchi_accounts`（JSON 数组）。

## 通知说明

- `✅ 今日签到已确认`：签到成功，显示本次奖励额度和累计签到天数。
- `✅ 今日签到已确认（今日已签到）`：今天已经签过了，不重复签到。
- `❌ 登录失败`：账号密码错误，或本站要求 Turnstile 人机验证（目前就是这个原因）。请先在星驰API 网页确认账号密码，或改用 Token 版。
- `⚠️ 签到待确认`：签到结果不确定，请到网站核对签到记录。

## 文件

- `xingchi.js`：签到脚本（账号密码版，cron，每天 09:00 默认）
- `xingchi.sgmodule`：Surge 模块文件（账号密码版）
- `xingchi-token.js`：签到脚本（Token 版，浏览器抓 Token 后签到）
- `xingchi-capture.js`：Token 自动抓取脚本（Token 版用，http-request）
- `README.md`：本说明
