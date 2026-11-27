/**
 * 星驰API · 每日签到（账号密码版）
 *
 * 目标站：https://xingchiapi.com（星驰API公益站，AI API Gateway）
 * API：https://api.xingchiapi.com/api/v1
 * （前端 JS 已验证：/api/v1/user/checkin、/api/v1/auth/login、
 *  /api/v1/auth/refresh、/api/v1/user/profile 均真实存在）
 *
 * 原理（该站是 New-API 系分支，/api/v1 前缀）：
 *   POST /auth/login {email, password}
 *     -> {access_token, refresh_token, expires_in}
 *        （登录成功后所有请求带 Authorization: Bearer <access_token>）
 *   GET  /user/checkin
 *     -> {claimed_today, amount, total_count, total_amount}
 *        claimed_today：今天是否已签到；amount：今日奖励额度；
 *        total_count：累计签到天数；total_amount：累计奖励额度。
 *   POST /user/checkin
 *     -> 成功：{status: {claimed_today, amount, total_count, total_amount},
 *               amount}（amount 为本次奖励）
 *     -> 今日已签过：错误 reason = "CHECKIN_ALREADY_CLAIMED"
 *   GET  /user/profile（仅用于取账号名，失败时忽略）
 *
 * 流程：登录 → 查今日签到状态 → 未签到则 POST 签到 → 报告奖励。
 * 今天已签到过时不重复 POST，直接按状态接口确认并显示今日奖励。
 *
 * 注意（重要）：本站登录接口强制要求 Turnstile 人机验证票据
 * （实测：POST /auth/login 不带 turnstile 直接返回
 * "turnstile verification failed"，reason 为
 * TURNSTILE_VERIFICATION_FAILED；带假票据同样失败）。
 * Surge 做不了人机验证，所以账号密码登录在当前会被服务器拒绝，
 * 签到会报“登录失败：本站要求 Turnstile 人机验证”。
 * 如果本站之后关掉 Turnstile，本模块无需改动即可正常签到。
 * 现在能用的签到方式是 Token 版（见仓库 README.md 与 xingchi-token.js.bak，
 * 浏览器登录一次后自动抓 Token 签到）。
 *
 * 账号填写（三选一，优先 $argument）：
 *   1. Surge 模块参数（推荐）：xingchi.sgmodule 里用 #!arguments 声明了
 *      username、password，导入模块后在 Surge「编辑参数」里填写，
 *      模块会把它们拼成 argument=username=...&password=... 传给脚本。
 *      密码里有 & 请写成 %26，有 = 请写成 %3D（脚本会解码回来）。
 *   2. Surge 脚本的 argument 参数（字符串）：
 *        argument=username=你的账号&password=你的密码
 *      或 JSON：
 *        argument={"username":"你的账号","password":"你的密码"}
 *      多账号 JSON：
 *        argument={"accounts":[{"username":"a","password":"p1"},{"username":"b","password":"p2"}]}
 *   3. BoxJS / $persistentStore：
 *        xingchi_username、xingchi_password
 *      多账号时在 BoxJS 填 xingchi_accounts（JSON 数组，同上格式）。
 *
 * 签到：cron 每天在模块参数设定的时间自动运行（默认 09:00）。
 * 时间在 xingchi.sgmodule 的「编辑参数」里改：checkin_hour（0-23，默认 9）、
 * checkin_minute（0-59，默认 0），例如 8 点 30 分就填 8 和 30。结果未确认时请到网站核对。
 *
 * 本版作者：Muse，按 https://xingchiapi.com 的前端 JS（DashboardView、
 * AppLayout、LoginView）与实测 API 响应编写；结构与 MyAPI 模块一致。
 *
 * ===== Surge =====
 * [Script]
 * 星驰API签到 = type=cron,cronexp="0 9 * * *",timeout=60,script-path=https://cdn.jsdelivr.net/gh/JiuYueQingCheng/xingchi-surge-checkin@main/xingchi.js,argument=username=你的账号&password=你的密码
 * 也可以直接用随附的 xingchi.sgmodule 导入 Surge（见 README.md）。
 *
 * ===== Loon / Quantumult X / Stash =====
 * 与 MyAPI / AgentRouter 原脚本用法相同，Loon 的 $argument 是对象，
 * Quantumult X / Stash 用 BoxJS 填账号。
 */

const $ = new Env("星驰API");

// 签到合集开启「统一通知」时不单独弹通知，结果由签到汇总统一发送
$.merge = typeof $argument === "object" && !!$argument && $argument.merge === true;

if ($.merge) $.msg = (...a) => console.log(a.filter((x) => typeof x === "string" && x).join("\n"));

const SCRIPT_VERSION = "2026-11-27.r2";

$.log(`[INFO] 脚本版本 ${SCRIPT_VERSION}`);

const USER_KEY = "xingchi_username";
const PASSWORD_KEY = "xingchi_password";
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
    // 只输出脚本主动生成的错误，不转储账号、请求和原始响应。
    saveStatus("fail", error.message);
    $.msg($.name, "❌ 运行失败", error.message);
}).finally(() => $.done());

function parseArgument(raw) {
    if (!raw) return {};
    if (typeof raw === "object") return raw;
    if (typeof raw !== "string") return {};
    const text = raw.trim();
    if (!text) return {};
    // JSON：{"username":"...","password":"..."} 或 {"accounts":[...]}
    if (text.startsWith("{")) {
        try { return JSON.parse(text); } catch (_) { return {}; }
    }
    // 查询串：username=...&password=...&policy=...&debug=true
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
        const userCleared = $.setdata("", USER_KEY);
        const passwordCleared = $.setdata("", PASSWORD_KEY);
        if (!userCleared || !passwordCleared) {
            throw new Error("账号信息清除失败，请在 BoxJS 中检查并手动清空");
        }
        $.setdata("false", CLEAR_KEY);
        $.msg($.name, "✅ 账号信息已清除", "需要继续签到时，请在 BoxJS 重新填写账号和密码");
        return;
    }

    const accounts = readAccounts();

    if (!accounts.length) {
        saveStatus("none", "未配置账号");
        $.msg($.name, "🚫 未配置账号", `请在 ${SETTINGS_PAGE} 的星驰API 中分别填写账号和密码并保存`);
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

    // 登录失败 = 账号密码需要更新，对应体检里的「需重新抓取」
    const loginFailed = results.some((result) => result.title === "❌ 登录失败");
    const failed = results.find((result) => result.title === "❌ 运行失败");

    if (loginFailed) saveStatus("cookie", "登录失败,请检查账号密码");
    else if (failed) saveStatus("fail", failed.content);
    else saveStatus("ok", results.map((result) => result.content.split("\n")[0].replace(/^🎁\s*/, "")).join(" · "), results.length === 1 ? results[0].balance : undefined);

    if (results.length === 1) {
        $.msg($.name, results[0].title, `👤 账号：${maskAccount(accounts[0].username)}\n${results[0].content}`);
    } else {
        $.msg($.name, `签到汇总（${results.length} 个账号）`, results.map((result, i) =>
            `👤 账号 ${i + 1} · ${maskAccount(accounts[i].username)}\n${result.title}\n${result.content}`).join("\n\n"));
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
        return accounts.map((account, i) => {
            if (!account || typeof account.username !== "string" || !account.username.trim()
                || typeof account.password !== "string" || !account.password) {
                throw new Error(`多账号第 ${i + 1} 项缺少有效的 username 或 password，请检查插件设置`);
            }
            return { username: account.username.trim(), password: account.password };
        });
    }

    // 2. BoxJS 里存的多账号
    const storedMulti = $.getdata(ACCOUNTS_KEY);
    if (storedMulti) {
        try {
            const accounts = JSON.parse(storedMulti);
            if (Array.isArray(accounts) && accounts.length) {
                return accounts.map((account, i) => {
                    if (!account || typeof account.username !== "string" || !account.username.trim()
                        || typeof account.password !== "string" || !account.password) {
                        throw new Error(`多账号第 ${i + 1} 项缺少有效的 username 或 password`);
                    }
                    return { username: account.username.trim(), password: account.password };
                });
            }
        } catch (e) {
            if (e.message && e.message.includes("多账号第")) throw e;
            throw new Error("BoxJS 多账号格式错误，请填写 JSON 数组");
        }
    }

    // 3. 单账号：$argument 优先，其次 BoxJS / $persistentStore
    const username = (PLUGIN.username || $.getdata(USER_KEY) || "").trim();
    const password = PLUGIN.password || $.getdata(PASSWORD_KEY) || "";

    return username && password ? [{ username, password }] : [];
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

async function checkin({ username, password }) {
    const headers = {
        "User-Agent": UA,
        Accept: "application/json, text/plain, */*",
        "Content-Type": "application/json",
        Origin: "https://xingchiapi.com",
        Referer: "https://xingchiapi.com/login",
    };

    // 登录：POST /auth/login {email, password}
    // 注意：本站强制 Turnstile 人机验证，不带有效 turnstile 票据会被拒绝，
    // 详见文件头注释。登录失败时直接返回，不再继续。
    let login;
    try {
        login = await request("POST", "/auth/login", headers, JSON.stringify({ email: username, password }), "登录");
    } catch (error) {
        return { title: "❌ 登录失败", content: `登录请求失败：${error.message}` };
    }

    const body = login.json;

    // Turnstile 拒绝：服务器明确返回 reason TURNSTILE_VERIFICATION_FAILED
    if (body && (body.reason === "TURNSTILE_VERIFICATION_FAILED"
        || (typeof body.message === "string" && /turnstile/i.test(body.message)))) {
        return { title: "❌ 登录失败", content: "本站登录要求 Turnstile 人机验证，Surge 做不了验证，账号密码登录被服务器拒绝。请用 Token 版签到（浏览器登录一次后自动抓 Token），或等本站关掉 Turnstile 后再用本模块。" };
    }

    const accessToken = body && typeof body.access_token === "string" && body.access_token ? body.access_token : "";

    if (!accessToken) {
        const message = body && typeof body.message === "string" && body.message ? body.message : "登录未返回访问令牌";
        return { title: "❌ 登录失败", content: `请先在星驰API 网页确认账号、密码及是否需要验证，再更新 ${SETTINGS_PAGE}\n服务器返回：${message}` };
    }

    const authHeaders = bearerHeaders(accessToken);

    // 账号名：优先用登录返回的用户名，否则查 profile，查不到就用账号本身
    let displayName = "";
    const loginUser = body.user && typeof body.user === "object" ? body.user : null;
    if (loginUser) {
        for (const key of ["username", "name", "nickname", "email"]) {
            if (typeof loginUser[key] === "string" && loginUser[key].trim()) { displayName = loginUser[key].trim(); break; }
        }
    }
    if (!displayName) {
        try {
            const profile = await request("GET", "/user/profile", authHeaders, undefined, "账号查询");
            displayName = profileName(profile.json) || "";
        } catch (_) {
            debug("账号名查询失败，用登录账号代替");
        }
    }

    // 1. 查今日签到状态
    let status;
    try {
        const statusRes = await request("GET", "/user/checkin", authHeaders, undefined, "签到状态查询");
        status = statusRes.json;
    } catch (error) {
        return { title: "⚠️ 签到待确认", content: `🎁 签到奖励：待确认\n\n签到状态查询失败\n${error.message}` };
    }

    if (!status || typeof status !== "object" || Array.isArray(status) || typeof status.claimed_today !== "boolean") {
        return { title: "⚠️ 签到待确认", content: "签到状态查询未返回有效结果，请到网站核对签到记录" };
    }

    const stats = formatStats(status);

    // 2. 今天已签到过：直接确认，不重复 POST
    if (status.claimed_today === true) {
        return { title: "✅ 今日签到已确认", content: `🎁 今日奖励：+${formatAmount(status.amount)}（今日已签到）\n${stats}`, balance: stats };
    }

    // 3. 未签到：POST 签到
    let doRes;
    try {
        doRes = await request("POST", "/user/checkin", authHeaders, undefined, "签到");
    } catch (error) {
        return { title: "⚠️ 签到待确认", content: `🎁 签到奖励：待确认\n${stats}\n\n签到请求失败\n${error.message}`, balance: stats };
    }

    const doBody = doRes.json;
    if (doBody && typeof doBody === "object" && !Array.isArray(doBody) && typeof doBody.amount === "number") {
        const newStatus = doBody.status && typeof doBody.status === "object" ? doBody.status : status;
        return { title: "✅ 今日签到已确认", content: `🎁 本次奖励：+${formatAmount(doBody.amount)}\n${formatStats(newStatus)}`, balance: formatStats(newStatus) };
    }

    // 今日已签过（竞态：状态查询时还没签，POST 时已签）
    const reason = doBody && typeof doBody.reason === "string" ? doBody.reason : "";
    const message = doBody && typeof doBody.message === "string" ? doBody.message : "";
    if (reason === "CHECKIN_ALREADY_CLAIMED" || /already/i.test(message)) {
        try {
            const again = await request("GET", "/user/checkin", authHeaders, undefined, "签到状态复查");
            if (again.json && again.json.claimed_today === true) {
                return { title: "✅ 今日签到已确认", content: `🎁 今日奖励：+${formatAmount(again.json.amount)}（今日已签到）\n${formatStats(again.json)}`, balance: formatStats(again.json) };
            }
        } catch (_) {}
        return { title: "✅ 今日签到已确认", content: `🎁 今日奖励：今日已签到\n${stats}`, balance: stats };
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

// 记录本次结果，供「签到汇总」：ok 正常 / cookie 需重新抓取 / fail 其他失败 / none 未使用
function saveStatus(s, msg, asset) {
    msg = String(msg).slice(0, 100);

    // 服务器明确提示登录过期的失败，按需要重新抓取处理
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

function maskAccount(username) {
    const name = String(username || "").split("@")[0];
    return name.length > 4 ? `${name.slice(0, 2)}***${name.slice(-2)}` : `${name.slice(0, 1)}***`;
}

function request(method, path, headers, body, label) {
    return new Promise((resolve, reject) => {
        const options = { url: BASE_URL + path, headers, timeout: HTTP_TIMEOUT };
        if (HTTP_POLICY) options.policy = HTTP_POLICY;
        if (body !== undefined) options.body = body;

        // 账号密码只发给固定 HTTPS 站点；Loon 默认允许不受信任证书，需显式关闭。
        if ($.isLoon()) {
            options.insecure = false;
            options["auto-redirect"] = false;
            options["auto-cookie"] = false;
        }

        $.send(options, method, (error, response, text) => {
            if (error) {
                reject(new Error(`${label}网络请求失败，请检查该网站的 Surge 分流或稍后重试`));
                return;
            }

            const status = Number(response && (response.status || response.statusCode));
            debug(`${label} HTTP ${status}`);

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

            // 登录接口的 Turnstile 拒绝是 400 带 reason，调用方要识别它，
            // 所以 400 也当作正常响应返回（不抛错），由 checkin() 判断。
            if (status === 400 && path === "/auth/login") {
                resolve({ json, headers: response.headers || {} });
                return;
            }

            if (status < 200 || status >= 300 || !status) {
                reject(new Error(`${label}返回 HTTP ${status || "未知"}，请在浏览器确认网站是否可访问或需要验证`));
                return;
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
