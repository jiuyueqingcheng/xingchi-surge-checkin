/**
 * 星驰API · 在浏览器里自动抓 Token（供 Token 版签到用）
 *
 * 这是一个 http-request 脚本：你在浏览器里打开星驰API（登录状态）时，
 * Surge 会拦截到发往 api.xingchiapi.com 的请求，本脚本从请求头里取出
 * Authorization: Bearer <access_token>，存到 $persistentStore
 * （xingchi_access_token），签到脚本（xingchi.js）下次运行直接用它，
 * 不用手动复制。
 * 浏览器自动刷新 token 时（POST /auth/refresh），本脚本还会从请求体里
 * 取出 refresh_token，存到 $persistentStore（xingchi_refresh_token），
 * 供签到脚本在 access_token 过期时换新 token 用。
 *
 * 开关：模块参数 capture（默认开）。
 *   - 想让它自动抓：保持 capture=true（默认），在浏览器里打开一次
 *     星驰API 即可（要登录状态）。
 *   - 不想让它自动抓：把 capture 改成 false，或在 Surge 脚本列表里
 *     单独关掉“星驰API Token 获取”这一项。
 *   只在 Token 变了的时候才保存并弹一次通知“Token 已更新”；没变、没登录、
 *   或开关关着时不打扰。
 *
 * 注意：
 *   - 需要 MITM：模块里已配 hostname = api.xingchiapi.com、xingchiapi.com，
 *     首次使用请按 Surge 提示安装并信任证书，否则拦截不到 HTTPS 请求，
 *     抓不到 Token。
 *   - 只抓你自己浏览器发往星驰API 的请求，不改请求内容，不发任何数据出去。
 *   - Token 等于登录态，存在本机 $persistentStore，只给签到脚本自己用。
 *   - 没登录时请求头里没有 Authorization，本脚本不会保存
 *     （避免把空值覆盖掉已有的 Token）。
 *
 * 本版作者：Muse，Surge / Loon / Quantumult X / Stash 通用脚本。
 * 配合 xingchi.js（Token 版签到）使用，见 README.md。
 *
 * ===== Surge（见 xingchi.sgmodule）=====
 * [Script]
 * 星驰API Token获取 = type=http-request,pattern=^https://(api\\.)?xingchiapi\\.com/api/v1/,requires-body=true,script-path=https://raw.githubusercontent.com/JiuYueQingCheng/xingchi-surge-checkin/main/xingchi-capture.js,argument=capture=true
 */

const $ = new Env("星驰API Token 获取");

const SCRIPT_VERSION = "2026-11-27.r1";

$.log(`[INFO] 脚本版本 ${SCRIPT_VERSION}`);

const ACCESS_KEY = "xingchi_access_token";
const REFRESH_KEY = "xingchi_refresh_token";
const CAPTURE_KEY = "xingchi_capture";
const UPDATED_AT_KEY = "xingchi_token_updated_at";

// $argument 在 Surge 里是字符串，在 Loon 里是对象，在 QX/Stash 里不存在。
const PLUGIN = parseArgument(typeof $argument !== "undefined" ? $argument : null);

function parseArgument(raw) {
    if (!raw) return {};
    if (typeof raw === "object") return raw;
    if (typeof raw !== "string") return {};
    const text = raw.trim();
    if (!text) return {};
    if (text.startsWith("{")) {
        try { return JSON.parse(text); } catch (_) { return {}; }
    }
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

// 捕获开关是否打开：模块参数 capture（true/false），
// 或 BoxJS 的 xingchi_capture；都没填时默认开。
function isCaptureOn() {
    const raw = (PLUGIN.capture !== undefined && PLUGIN.capture !== null)
        ? PLUGIN.capture
        : $.getdata(CAPTURE_KEY);
    if (raw === undefined || raw === null || raw === "") return true;
    if (typeof raw === "boolean") return raw;
    return !/^(false|0|off|no)$/i.test(String(raw).trim());
}

// 不区分大小写取请求头
function getHeader(headers, name) {
    if (!headers || typeof headers !== "object") return "";
    const want = String(name).toLowerCase();
    for (const key of Object.keys(headers)) {
        if (key.toLowerCase() === want) {
            const v = headers[key];
            return Array.isArray(v) ? v.join("; ") : String(v == null ? "" : v);
        }
    }
    return "";
}

// 从 "Bearer <token>" 里取出 token；不是 Bearer 格式返回 ""。
function extractBearer(header) {
    if (typeof header !== "string") return "";
    const m = header.trim().match(/^Bearer\s+(.+)$/i);
    if (!m) return "";
    const token = m[1].trim();
    // JWT 是三段 base64url，太短的不是有效 token，不保存。
    if (token.length < 20 || token.split(".").length < 2) return "";
    return token;
}

// 从 /auth/refresh 请求体 JSON 里取出 refresh_token。
function extractRefreshToken(body) {
    if (typeof body !== "string" || !body.trim()) return "";
    try {
        const obj = JSON.parse(body);
        if (obj && typeof obj.refresh_token === "string" && obj.refresh_token.trim()) {
            return obj.refresh_token.trim();
        }
    } catch (_) {}
    return "";
}

(function main() {
    try {
        if (!isCaptureOn()) {
            debug("捕获开关已关，不抓 Token");
            return $done({});
        }

        if (typeof $request === "undefined" || !$request) {
            debug("没有 $request，不抓");
            return $done({});
        }

        const url = String($request.url || "");
        const headers = $request.headers || {};
        let changed = false;
        let changedWhat = [];

        // 1. 抓 access_token：Authorization: Bearer <token>
        const bearer = getHeader(headers, "Authorization");
        const accessToken = extractBearer(bearer);
        if (accessToken) {
            const stored = $.getdata(ACCESS_KEY) || "";
            if (stored !== accessToken) {
                $.setdata(accessToken, ACCESS_KEY);
                $.setdata(String(Date.now()), UPDATED_AT_KEY);
                changed = true;
                changedWhat.push("access_token");
                debug("access_token 已更新并保存");
            } else {
                debug("access_token 没变，不重复保存");
            }
        }

        // 2. 抓 refresh_token：POST /auth/refresh 的请求体 JSON
        if (/\/auth\/refresh\b/.test(url)) {
            const body = typeof $request.body === "string" ? $request.body : "";
            const refreshToken = extractRefreshToken(body);
            if (refreshToken) {
                const stored = $.getdata(REFRESH_KEY) || "";
                if (stored !== refreshToken) {
                    $.setdata(refreshToken, REFRESH_KEY);
                    $.setdata(String(Date.now()), UPDATED_AT_KEY);
                    changed = true;
                    changedWhat.push("refresh_token");
                    debug("refresh_token 已更新并保存");
                } else {
                    debug("refresh_token 没变，不重复保存");
                }
            }
        }

        if (!changed) {
            if (!accessToken) debug("请求里没有 Authorization Bearer token，不抓");
            return $done({});
        }

        $.msg($.name, "✅ 星驰API Token 已更新", `浏览器里刚抓到的登录凭证已保存（${changedWhat.join(" + ")}），签到脚本下次运行直接用它`);
    } catch (error) {
        // 抓 Token 失败不拦请求，只记一条日志。
        $.log(`[WARN] 抓 Token 失败：${error && error.message ? error.message : error}`);
    }
    return $done({});
})();

function debug(message) {
    if (PLUGIN.debug === true || PLUGIN.debug === "true" || $.getdata("xingchi_debug") === "true") $.log(`[DEBUG] ${message}`);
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
    this.done = (v = {}) => {
        if (typeof $done !== "undefined") $done(v);
    };
}
