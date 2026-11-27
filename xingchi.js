/**
 * 星驰API · 每日签到（Token 版）
 *
 * 目标站：https://xingchiapi.com（星驰API公益站，AI API Gateway）
 * API：https://api.xingchiapi.com/api/v1
 * （前端 JS 已验证：/api/v1/user/checkin、/api/v1/auth/login、
 *  /api/v1/auth/refresh、/api/v1/user/profile 均真实存在）
 *
 * 原理（该站是 New-API 系分支，/api/v1 前缀）：
 *   所有接口返回 {code, data, message, reason} 信封（前端 axios 拦截器会拆开）：
 *   成功时 code === 0，真正的数据在 data 里；失败时 code !== 0，
 *   message/reason 说明原因。本脚本在 request() 里收到 code === 0
 *   就直接取 data，调用方拿到的就是 data 本身。
 *   GET  /user/checkin
 *     -> data = {claimed_today, amount, total_count, total_amount}
 *        claimed_today：今天是否已签到；amount：今日奖励额度；
 *        total_count：累计签到天数；total_amount：累计奖励额度。
 *   POST /user/checkin
 *     -> 成功：data = {status: {claimed_today, amount, total_count, total_amount},
 *               amount}（amount 为本次奖励）
 *     -> 今日已签过：错误 reason = "CHECKIN_ALREADY_CLAIMED"
 *   GET  /user/profile（仅用于取账号名，失败时忽略）
 *   POST /auth/refresh {refresh_token}
 *     -> data = {access_token, refresh_token, expires_in}
 *     access_token 过期时用它换新 token，不用重新登录。
 *
 * 认证：所有请求带 Authorization: Bearer <access_token>。
 *
 * 为什么是 Token 版而不是账号密码版：
 *   登录接口 POST /auth/login {email, password, turnstile} 强制要求
 *   Turnstile 人机验证票据（实测：不带 turnstile 直接返回
 *   "turnstile verification failed"），Surge 做不了人机验证，
 *   所以账号密码登录在 Surge 里走不通。
 *   改用 Token：你在浏览器里登录一次星驰API，模块的抓包脚本
 *   （xingchi-capture.js）会自动从浏览器发往 API 的请求里抓到
 *   Authorization 头里的 access_token 并保存；refresh_token 会在
 *   浏览器自动刷新 token 时从 /auth/refresh 请求体里抓到。
 *   抓不到时，把浏览器 localStorage 里的 auth_token / refresh_token
 *   粘贴到 BoxJS（键 xingchi_access_token / xingchi_refresh_token）。
 *
 * 流程：读 token → GET 签到状态（401 则先刷新 token 再重试一次）
 *   → 今日已签到直接确认 → 未签到则 POST 签到 → 报告奖励。
 *   access_token 过期且 refresh_token 也失效时，报 Token 已失效，
 *   请在浏览器里打开一次星驰API（自动重新抓取）或重新粘贴 token。
 *
 * Token 填写（优先 $argument，其次自动抓取 / BoxJS）：
 *   1. 自动抓取（推荐）：模块参数 capture 默认开，在浏览器里打开一次
 *      星驰API（登录状态）即可，抓到后会弹“Token 已更新”。
 *   2. Surge 脚本的 argument 参数（字符串）：
 *        argument=access_token=你的token&refresh_token=你的refresh_token
 *      或 JSON：
 *        argument={"access_token":"...","refresh_token":"..."}
 *      多账号 JSON：
 *        argument={"accounts":[{"access_token":"...","refresh_token":"...","name":"号1"}]}
 *   3. BoxJS / $persistentStore：
 *        xingchi_access_token、xingchi_refresh_token
 *      多账号时在 BoxJS 填 xingchi_accounts（JSON 数组，同上格式）。
 *   注意：access_token 是登录凭证，不要发到聊天或公开仓库，
 *   只填在 Surge / BoxJS 本地。
 *
 * 签到：cron 每天在模块参数设定的时间自动运行（默认 09:00）。
 * 时间在 xingchi.sgmodule 的「编辑参数」里改：checkin_hour（0-23，默认 9）、
 * checkin_minute（0-59，默认 0），例如 8 点 30 分就填 8 和 30。结果未确认时请到网站核对。
 *
 * 本版作者：Muse，按 https://xingchiapi.com 的前端 JS（DashboardView、
 * AppLayout、LoginView）与实测 API 响应编写。
 *
 * ===== Surge =====
 * [Script]
 * 星驰API签到 = type=cron,cronexp="0 9 * * *",timeout=60,script-path=https://cdn.jsdelivr.net/gh/JiuYueQingCheng/xingchi-surge-checkin@main/xingchi.js,argument=policy=DIRECT
 * 也可以直接用随附的 xingchi.sgmodule 导入 Surge（见 README.md）。
 *
 * ===== Loon / Quantumult X / Stash =====
 * 与 MyAPI / AgentRouter 原脚本用法相同，Loon 的 $argument 是对象，
 * Quantumult X / Stash 用 BoxJS 填 token。
 */

const $ = new Env("星驰API");

// 签到合集开启「统一通知」时不单独弹通知，结果由签到汇总统一发送
$.merge = typeof $argument === "object" && !!$argument && $argument.merge === true;

if ($.merge) $.msg = (...a) => console.log(a.filter((x) => typeof x === "string" && x).join("\n"));

const SCRIPT_VERSION = "2026-11-27.r3";

$.log(`[INFO] 脚本版本 ${SCRIPT_VERSION}`);

const ACCESS_KEY = "xingchi_access_token";
const REFRESH_KEY = "xingchi_refresh_token";
const ACCOUNTS_KEY = "xingchi_accounts";
const CLEAR_KEY = "xingchi_clear";
const DEBUG_KEY = "xingchi_debug";

const IS_LOON = $.isLoon();

// $argument 在 Surge 里是字符串，在 Loon 里是对象，在 QX/Stash 里不存在。
// 统一解析成对象，解析失败时当作空对象。
const PLUGIN = parseArgument(typeof $argument !== "undefined" ? $argument : null);

const SETTINGS_PAGE = IS_LOON ? "Loon 插件设置或 BoxJS" : "BoxJS / Surge 模块 argument";

// 出站策略：模块参数 policy（策略组名）。默认 DIRECT 直连；
// 直连到 api.xingchiapi.com 超时/挂起时，把它改成你的代理策略组名。
let HTTP_POLICY = "DIRECT";
if (PLUGIN.policy && String(PLUGIN.policy).trim()) HTTP_POLICY = String(PLUGIN.policy).trim();
const HTTP_TIMEOUT = 30;

const BASE_URL = "https://api.xingchiapi.com/api/v1";

const UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";

run().catch((error) => {
    // 只输出脚本主动生成的错误，不转储 token、请求和原始响应。
    saveStatus("fail", error.message);
    $.msg($.name, "❌ 运行失败", error.message);
}).finally(() => $.done());

function parseArgument(raw) {
    if (!raw) return {};
    if (typeof raw === "object") return raw;
    if (typeof raw !== "string") return {};
    const text = raw.trim();
    if (!text) return {};
    // JSON：{"access_token":"..."} 或 {"accounts":[...]}
    if (text.startsWith("{")) {
        try { return JSON.parse(text); } catch (_) { return {}; }
    }
    // 查询串：access_token=...&refresh_token=...&policy=...&debug=true
    const out = {};
    for (const part of text.split("&")) {
        const eq = part.indexOf("=");
        if (eq <= 0) continue;
        const k = decodeURIComponent(part.slice(0, eq).trim());
        const v = decodeURIComponent(part.slice(eq + 1).trim());
        if (k) out[k] = v;
    }
    return out;
}

async function run() {
    const clear = $.getdata(CLEAR_KEY);

    if (clear === "true" || clear === "1") {
        const aCleared = $.setdata("", ACCESS_KEY);
        const rCleared = $.setdata("", REFRESH_KEY);
        if (!aCleared || !rCleared) {
            throw new Error("Token 清除失败，请在 BoxJS 中检查并手动清空");
        }
        $.setdata("false", CLEAR_KEY);
        $.msg($.name, "✅ Token 已清除", "需要继续签到时，请在浏览器里打开一次星驰API重新抓取，或在 BoxJS 重新填写 Token");
        return;
    }

    const accounts = readAccounts();

    if (!accounts.length) {
        saveStatus("none", "未配置 Token");
        $.msg($.name, "🚫 未配置 Token", `请在浏览器里打开一次星驰API（登录状态，自动抓取），或在 ${SETTINGS_PAGE} 填写 access_token / refresh_token`);
        return;
    }

    const results = [];

    for (let i = 0; i < accounts.length; i++) {
        debug(`开始账号 ${i + 1}/${accounts.length}`);
        try {
            results.push(await checkin(accounts[i]));
        } catch (error) {
            results.push({ title: "❌ 运行失败", content: error.message });
        }
    }

    // Token 失效 = 需要重新抓取，对应体检里的「需重新抓取」
    const tokenFailed = results.some((result) => result.title === "❌ Token 已失效");
    const failed = results.find((result) => result.title === "❌ 运行失败");

    if (tokenFailed) saveStatus("cookie", "Token 已失效,请重新抓取");
    else if (failed) saveStatus("fail", failed.content);
    else saveStatus("ok", results.map((result) => result.content.split("\n")[0].replace(/^🎁\s*/, "")).join(" · "), results.length === 1 ? results[0].balance : undefined);

    if (results.length === 1) {
        $.msg($.name, results[0].title, `👤 账号：${maskAccount(accounts[0].name || accounts[0].label || "星驰API")}\n${results[0].content}`);
    } else {
        $.msg($.name, `签到汇总（${results.length} 个账号）`, results.map((result, i) =>
            `👤 账号 ${i + 1} · ${maskAccount(accounts[i].name || accounts[i].label || "星驰API")}\n${result.title}\n${result.content}`).join("\n\n"));
    }
}

function readAccounts() {
    // 1. $argument（Surge 字符串 / Loon 对象）里的多账号
    const multi = PLUGIN.accounts;
    if (multi) {
        let accounts;
        if (typeof multi === "string") {
            try { accounts = JSON.parse(multi); } catch (_) {
                throw new Error("多账号格式错误，请按使用说明填写 JSON 数组");
            }
        } else {
            accounts = multi;
        }
        if (!Array.isArray(accounts) || !accounts.length) {
            throw new Error("多账号必须是非空 JSON 数组；使用单账号时请清空多账号输入框");
        }
        return accounts.map((account, i) => normalizeAccount(account, i));
    }

    // 2. BoxJS 里存的多账号
    const storedMulti = $.getdata(ACCOUNTS_KEY);
    if (storedMulti) {
        try {
            const accounts = JSON.parse(storedMulti);
            if (Array.isArray(accounts) && accounts.length) {
                return accounts.map((account, i) => normalizeAccount(account, i));
            }
        } catch (e) {
            if (e.message && e.message.includes("多账号第")) throw e;
            throw new Error("BoxJS 多账号格式错误，请填写 JSON 数组");
        }
    }

    // 3. 单账号：$argument 优先，其次 BoxJS / $persistentStore（自动抓取存这里）
    const access = (PLUGIN.access_token || $.getdata(ACCESS_KEY) || "").trim();
    const refresh = (PLUGIN.refresh_token || $.getdata(REFRESH_KEY) || "").trim();
    const name = (PLUGIN.name || "").trim();

    return access ? [{ access_token: access, refresh_token: refresh, name }] : [];
}

function normalizeAccount(account, i) {
    if (!account || typeof account.access_token !== "string" || !account.access_token.trim()) {
        throw new Error(`多账号第 ${i + 1} 项缺少有效的 access_token，请检查插件设置`);
    }
    return {
        access_token: account.access_token.trim(),
        refresh_token: typeof account.refresh_token === "string" ? account.refresh_token.trim() : "",
        name: typeof account.name === "string" ? account.name.trim() : "",
    };
}

function bearerHeaders(accessToken) {
    return {
        "User-Agent": UA,
        Accept: "application/json, text/plain, */*",
        "Content-Type": "application/json",
        Origin: "https://xingchiapi.com",
        Referer: "https://xingchiapi.com/console",
        Authorization: `Bearer ${accessToken}`,
    };
}

async function checkin(account) {
    let accessToken = account.access_token;
    let refreshToken = account.refresh_token || "";
    // 记住这次用的 token 是不是 $argument 传进来的：是的话刷新后也写回 $persistentStore，
    // 下次没传 argument 时能直接用新的；不是的话本来就在 $persistentStore 里，刷新后同样更新。
    const persistTokens = (access, refresh) => {
        if (access) $.setdata(access, ACCESS_KEY);
        if (refresh !== undefined && refresh !== null) $.setdata(refresh || "", REFRESH_KEY);
    };

    // 1. 查今日签到状态；401 时先刷新 token 再重试一次
    let statusRes = await requestWithRefresh("GET", "/user/checkin", accessToken, refreshToken, persistTokens, "签到状态查询");
    if (statusRes.refreshed) {
        accessToken = statusRes.accessToken;
        refreshToken = statusRes.refreshToken;
    }
    if (statusRes.expired) {
        return { title: "❌ Token 已失效", content: "access_token 已过期且刷新失败，请在浏览器里打开一次星驰API（登录状态，自动重新抓取），或在 BoxJS 重新填写 Token" };
    }

    const status = statusRes.json;
    if (!status || typeof status !== "object" || Array.isArray(status) || typeof status.claimed_today !== "boolean") {
        // 把实际返回的内容摘要带上，方便从通知里直接看出问题（不含 token）
        const keys = status && typeof status === "object" && !Array.isArray(status) ? Object.keys(status).join(",") : "";
        const hint = keys ? `（返回字段：${keys}）` : "";
        return { title: "⚠️ 签到待确认", content: `签到状态查询未返回有效结果${hint}，请到网站核对签到记录` };
    }

    // 账号名：优先用 $argument/BoxJS 里填的 name，否则查 profile，查不到就用 token 尾号
    let displayName = (account.name || "").trim();
    if (!displayName) {
        try {
            const profile = await request("GET", "/user/profile", bearerHeaders(accessToken), undefined, "账号查询");
            displayName = profileName(profile.json) || "";
        } catch (_) {
            debug("账号名查询失败，用 token 尾号代替");
        }
    }
    if (!displayName) displayName = `token…${accessToken.slice(-4)}`;
    account.label = displayName;

    const stats = formatStats(status);

    // 2. 今天已签到过：直接确认，不重复 POST
    if (status.claimed_today === true) {
        return { title: "✅ 今日签到已确认", content: `🎁 今日奖励：+${formatAmount(status.amount)}（今日已签到）\n${stats}`, balance: stats };
    }

    // 3. 未签到：POST 签到
    let doRes;
    try {
        doRes = await request("POST", "/user/checkin", bearerHeaders(accessToken), undefined, "签到");
    } catch (error) {
        // 今日已签过（竞态：状态查询时还没签，POST 时已签）：按已签到处理
        if (error && (error.reason === "CHECKIN_ALREADY_CLAIMED" || /already claimed/i.test(`${error.apiMessage || ""} ${error.message || ""}`))) {
            return await confirmAlreadyClaimed();
        }
        // POST 时 token 刚好过期：刷新一次再试
        if (error && isAuthError(error) && refreshToken) {
            const refreshed = await tryRefresh(refreshToken);
            if (refreshed) {
                persistTokens(refreshed.access_token, refreshed.refresh_token);
                accessToken = refreshed.access_token;
                refreshToken = refreshed.refresh_token;
                try {
                    doRes = await request("POST", "/user/checkin", bearerHeaders(accessToken), undefined, "签到（刷新后重试）");
                } catch (e2) {
                    if (e2 && (e2.reason === "CHECKIN_ALREADY_CLAIMED" || /already claimed/i.test(`${e2.apiMessage || ""} ${e2.message || ""}`))) {
                        return await confirmAlreadyClaimed();
                    }
                    if (e2 && isAuthError(e2)) {
                        return { title: "❌ Token 已失效", content: "access_token 已过期且刷新失败，请在浏览器里打开一次星驰API（登录状态，自动重新抓取），或在 BoxJS 重新填写 Token" };
                    }
                    return { title: "⚠️ 签到待确认", content: `🎁 签到奖励：待确认\n${stats}\n\n签到请求失败\n${e2.message}`, balance: stats };
                }
            } else {
                return { title: "❌ Token 已失效", content: "access_token 已过期且刷新失败，请在浏览器里打开一次星驰API（登录状态，自动重新抓取），或在 BoxJS 重新填写 Token" };
            }
        } else if (error && isAuthError(error)) {
            return { title: "❌ Token 已失效", content: "access_token 已过期且刷新失败，请在浏览器里打开一次星驰API（登录状态，自动重新抓取），或在 BoxJS 重新填写 Token" };
        } else {
            return { title: "⚠️ 签到待确认", content: `🎁 签到奖励：待确认\n${stats}\n\n签到请求失败\n${error.message}`, balance: stats };
        }
    }

    // POST 返回已签过也可能以 code !== 0 的错误形式出现（上面 catch 已处理），
    // 这里再兜底一次：万一返回的是 200 带 reason 的旧格式。
    async function confirmAlreadyClaimed() {
        try {
            const again = await request("GET", "/user/checkin", bearerHeaders(accessToken), undefined, "签到状态复查");
            if (again.json && again.json.claimed_today === true) {
                return { title: "✅ 今日签到已确认", content: `🎁 今日奖励：+${formatAmount(again.json.amount)}（今日已签到）\n${formatStats(again.json)}`, balance: formatStats(again.json) };
            }
        } catch (_) {}
        return { title: "✅ 今日签到已确认", content: `🎁 今日奖励：今日已签到\n${stats}`, balance: stats };
    }

    const body = doRes.json;
    if (body && typeof body === "object" && !Array.isArray(body) && typeof body.amount === "number") {
        const newStatus = body.status && typeof body.status === "object" ? body.status : status;
        return { title: "✅ 今日签到已确认", content: `🎁 本次奖励：+${formatAmount(body.amount)}\n${formatStats(newStatus)}`, balance: formatStats(newStatus) };
    }

    // 今日已签过（竞态：状态查询时还没签，POST 时已签；旧格式返回 200 带 reason）
    const reason = body && typeof body.reason === "string" ? body.reason : "";
    const message = body && typeof body.message === "string" ? body.message : "";
    if (reason === "CHECKIN_ALREADY_CLAIMED" || /already/i.test(message)) {
        return await confirmAlreadyClaimed();
    }

    return { title: "⚠️ 签到待确认", content: `🎁 签到奖励：待确认\n${stats}\n\n签到未成功：${message || "请到网站核对"}`, balance: stats };
}

function profileName(json) {
    if (!json || typeof json !== "object" || Array.isArray(json)) return "";
    const data = json.data && typeof json.data === "object" ? json.data : json;
    const user = data.user && typeof data.user === "object" ? data.user : data;
    for (const key of ["username", "name", "nickname", "email"]) {
        if (typeof user[key] === "string" && user[key].trim()) return user[key].trim();
    }
    return "";
}

function formatAmount(value) {
    if (typeof value !== "number" || !Number.isFinite(value)) return "金额未识别";
    return `${value} 额度`;
}

function formatStats(status) {
    const parts = [];
    if (typeof status.total_count === "number") parts.push(`📅 累计签到：${status.total_count} 天`);
    if (typeof status.total_amount === "number") parts.push(`💰 累计奖励：${formatAmount(status.total_amount)}`);
    return parts.join("\n");
}

// 判断一个请求错误是不是 Token 失效/未授权：HTTP 401，或 body 里 code/reason
// 表明 token 无效/过期（有的错误 HTTP 状态是 200，只看 HTTP 状态会漏掉）。
function isAuthError(error) {
    if (!error) return false;
    if (error.status === 401) return true;
    const code = error.code;
    if (code === 401 || code === "INVALID_TOKEN" || code === "UNAUTHORIZED" || code === "TOKEN_EXPIRED" || code === "TOKEN_INVALID") return true;
    const text = `${error.apiMessage || ""} ${error.reason || ""} ${error.message || ""}`;
    return /invalid token|unauthorized|token (expired|invalid|required)|authorization/i.test(text);
}

// 带一次刷新重试的请求：Token 失效时用 refresh_token 换新 access_token 再请求一次。
// 返回 {json, refreshed, accessToken, refreshToken} 或 {expired: true}。
async function requestWithRefresh(method, path, accessToken, refreshToken, persistTokens, label) {
    try {
        const res = await request(method, path, bearerHeaders(accessToken), undefined, label);
        return { json: res.json, refreshed: false, accessToken, refreshToken };
    } catch (error) {
        if (error && isAuthError(error) && refreshToken) {
            debug(`${label} Token 失效（${error.code || error.status || ""}），尝试刷新 token`);
            const refreshed = await tryRefresh(refreshToken);
            if (refreshed) {
                persistTokens(refreshed.access_token, refreshed.refresh_token);
                const res = await request(method, path, bearerHeaders(refreshed.access_token), undefined, `${label}（刷新后重试）`);
                return { json: res.json, refreshed: true, accessToken: refreshed.access_token, refreshToken: refreshed.refresh_token };
            }
        }
        if (error && isAuthError(error)) return { expired: true };
        throw error;
    }
}

// POST /auth/refresh {refresh_token} -> {access_token, refresh_token, expires_in}
// 失败（401 / 非 JSON / 缺字段）返回 null，不抛错。
async function tryRefresh(refreshToken) {
    try {
        const res = await request("POST", "/auth/refresh", {
            "User-Agent": UA,
            Accept: "application/json, text/plain, */*",
            "Content-Type": "application/json",
            Origin: "https://xingchiapi.com",
            Referer: "https://xingchiapi.com/login",
        }, JSON.stringify({ refresh_token: refreshToken }), "Token 刷新");
        const body = res.json;
        if (body && typeof body.access_token === "string" && body.access_token) {
            return {
                access_token: body.access_token,
                refresh_token: typeof body.refresh_token === "string" && body.refresh_token ? body.refresh_token : refreshToken,
            };
        }
        debug("刷新响应里没有 access_token");
        return null;
    } catch (error) {
        debug(`刷新失败：${error.message}`);
        return null;
    }
}

// 记录本次结果，供「签到汇总」：ok 正常 / cookie 需重新抓取 / fail 其他失败 / none 未使用
function saveStatus(s, msg, asset) {
    msg = String(msg).slice(0, 100);

    // 服务器明确提示 Token 过期的失败，按需要重新抓取处理
    if (s === "fail" && /过期|重新登录|未登录|请登录|登录失效|登录已失效|token\s*(失效|过期|无效)|not\s*login/i.test(msg)) s = "cookie";

    // 同一天已有带奖励的成功记录时，再次运行得到的「今日已签」不覆盖它的奖励文字，只合并本次的资产等信息
    let keep = null;

    if (s === "ok" && /^今日已/.test(msg)) {
        const day = (t) => new Date(t + 8 * 3600 * 1000).toISOString().slice(0, 10);
        let old = null;
        try { old = JSON.parse($.getdata("xingchi_status") || "null"); } catch (e) {}
        if (old && old.s === "ok" && !/^今日已/.test(old.msg) && day(old.t) === day(Date.now())) keep = old;
    }

    checkinReport("xingchi_status", keep ? keepReward(keep, { s, msg, asset }) : { s, msg, asset }, { name: "星驰API", author: "Muse" });
}

function maskAccount(name) {
    const text = String(name || "星驰API");
    if (text.includes("@")) {
        const local = text.split("@")[0];
        return local.length > 4 ? `${local.slice(0, 2)}***${local.slice(-2)}` : `${local.slice(0, 1)}***`;
    }
    return text.length > 6 ? `${text.slice(0, 3)}***${text.slice(-2)}` : text;
}

function request(method, path, headers, body, label) {
    return new Promise((resolve, reject) => {
        const options = { url: BASE_URL + path, headers, timeout: HTTP_TIMEOUT };
        if (HTTP_POLICY) options.policy = HTTP_POLICY;
        if (body !== undefined) options.body = body;

        // Token 只发给固定 HTTPS 站点；Loon 默认允许不受信任证书，需显式关闭。
        if ($.isLoon()) {
            options.insecure = false;
            options["auto-redirect"] = false;
            options["auto-cookie"] = false;
        }

        $.send(options, method, (error, response, text) => {
            if (error) {
                const err = new Error(`${label}网络请求失败，请检查该网站的 Surge 分流或稍后重试`);
                reject(err);
                return;
            }

            const status = Number(response && (response.status || response.statusCode));
            debug(`${label} HTTP ${status}`);

            // 401 由调用方处理（刷新或报 Token 失效），不要在这里直接抛通用错误
            if (status === 401) {
                const err = new Error(`${label}返回 401，未授权`);
                err.status = 401;
                reject(err);
                return;
            }

            if (status < 200 || status >= 300 || !status) {
                const err = new Error(`${label}返回 HTTP ${status || "未知"}，请在浏览器确认网站是否可访问或需要验证`);
                err.status = status;
                reject(err);
                return;
            }

            let json;
            try {
                json = JSON.parse(text);
            } catch (_) {
                reject(new Error(`${label}返回非 JSON 内容，可能是网页验证或服务异常，请到网站检查`));
                return;
            }

            if (!json || typeof json !== "object" || Array.isArray(json)) {
                reject(new Error(`${label}响应格式异常，请到网站检查`));
                return;
            }

            // 本站 API 返回 {code, data, message, reason} 信封：
            // 成功时 code === 0，真正的数据在 data 里（前端 axios 拦截器就是这么拆的）；
            // 这里直接拆开，让调用方拿到 data 本身。
            // code !== 0 是业务错误：直接抛错，并把 code/message/reason 带上，
            // 调用方按 reason 判断（如已签到），按 code 判断是不是 Token 失效。
            // 注意：有的错误 HTTP 状态是 200（不是 401），所以不能只看 HTTP 状态。
            if (typeof json.code !== "undefined" && json.code !== 0) {
                const err = new Error(`${label}失败：${typeof json.message === "string" && json.message ? json.message : `code=${json.code}`}`);
                err.status = status;
                err.code = json.code;
                err.reason = typeof json.reason === "string" ? json.reason : "";
                err.apiMessage = typeof json.message === "string" ? json.message : "";
                reject(err);
                return;
            }
            if (json.code === 0 && json.data !== undefined) {
                json = json.data;
            }

            resolve({ json, headers: response.headers || {} });
        });
    });
}

function debug(message) {
    if (PLUGIN.debug === true || PLUGIN.debug === "true" || $.getdata(DEBUG_KEY) === "true") $.log(`[DEBUG] ${message}`);
}

// 保留当天带奖励的旧记录（状态、奖励文字、时间），合并本次拿到的资产、过期时间等；本次没有的沿用旧值
function keepReward(old, rec) {
    const out = { s: old.s, msg: old.msg, t: old.t, asset: old.asset, exp: old.exp };
    for (const k in rec) if (rec[k] !== undefined && k !== "s" && k !== "msg") out[k] = rec[k];
    return out;
}

// 签到状态协议 v1：写本次结果，并把自己登记进公共索引 checkin_registry（Loon/Surge/QX/Stash 通用，不依赖 Env）
function checkinReport(key, rec, info) {
    const read = (k) => (typeof $prefs !== "undefined" ? $prefs.valueForKey(k) : $persistentStore.read(k));
    const write = (v, k) => (typeof $prefs !== "undefined" ? $prefs.setValueForKey(v, k) : $persistentStore.write(v, k));
    const registry = () => { try { return JSON.parse(read("checkin_registry") || "{}") || {}; } catch (e) { return {}; } };
    write(JSON.stringify(Object.assign({ v: 1, t: Date.now(), name: info.name, author: info.author }, rec)), key);
    const reg = registry();
    if (JSON.stringify(reg[key]) === JSON.stringify(info)) return;
    reg[key] = info;
    write(JSON.stringify(reg), "checkin_registry");
    if (!registry()[key]) console.log(`[checkin] ${key} 登记没写上，下次运行再补`);
}

function Env(s) {
    this.name = s;
    this.isSurge = () => typeof $httpClient !== "undefined";
    this.isQuanX = () => typeof $task !== "undefined";
    this.isLoon = () => typeof $loon !== "undefined";
    this.log = (...a) => console.log(a.join("\n"));
    this.msg = (t = this.name, s = "", b = "") => {
        if (this.isSurge() || this.isLoon()) $notification.post(t, s, b);
        else if (this.isQuanX()) $notify(t, s, b);
        console.log(["", `====📣${t}====`, s, b].filter(Boolean).join("\n"));
    };
    this.getdata = (k) => {
        if (this.isSurge() || this.isLoon()) return $persistentStore.read(k);
        if (this.isQuanX()) return $prefs.valueForKey(k);
        return null;
    };
    this.setdata = (v, k) => {
        if (this.isSurge() || this.isLoon()) return $persistentStore.write(v, k);
        if (this.isQuanX()) return $prefs.setValueForKey(v, k);
        return false;
    };
    this.send = (req, method, cb) => {
        if (this.isSurge() || this.isLoon()) {
            const fn = method === "POST" ? $httpClient.post : $httpClient.get;
            fn(req, (err, resp, data) => {
                if (resp) {
                    resp.body = data;
                    resp.statusCode = resp.status || resp.statusCode;
                }
                cb(err, resp, data);
            });
        } else if (this.isQuanX()) {
            req.method = method;
            $task.fetch(req).then(
                (r) => {
                    r.status = r.statusCode;
                    cb(null, r, r.body);
                },
                (e) => cb(e.error || e, null, null),
            );
        }
    };
    this.done = (v = {}) => {
        if (typeof $done !== "undefined") $done(v);
    };
}
