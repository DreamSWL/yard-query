'use strict';
// 极简口令登录：口令通过后种一个 HMAC 签名的 cookie。
// 公网暴露（cloudflared 隧道）时必须有这一层，否则任何拿到地址的人都能看全场库存。

const crypto = require('node:crypto');

const COOKIE = 'yq_auth';

function createAuth(cfg) {
  const conf = cfg || {};
  const enabled = conf.enabled === true;
  const user = conf.user || 'admin';
  const password = String(conf.password || '');
  const secret = conf.secret || crypto.randomBytes(32).toString('hex');
  const ttlMs = Number(conf.ttlHours || 24) * 3600 * 1000;

  function sig(exp) {
    return crypto.createHmac('sha256', secret).update(String(exp)).digest('base64url');
  }

  function issue() {
    const exp = Date.now() + ttlMs;
    return exp + '.' + sig(exp);
  }

  function verify(token) {
    if (!token) return false;
    const dot = String(token).indexOf('.');
    if (dot <= 0) return false;
    const exp = token.slice(0, dot);
    const got = token.slice(dot + 1);
    if (!/^\d+$/.test(exp)) return false;
    if (Number(exp) < Date.now()) return false;
    const want = sig(exp);
    const a = Buffer.from(got);
    const b = Buffer.from(want);
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  }

  function parseCookies(header) {
    const out = {};
    String(header || '').split(';').forEach(function (part) {
      const i = part.indexOf('=');
      if (i < 0) return;
      out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
    });
    return out;
  }

  function checkCredentials(u, p) {
    const uu = Buffer.from(String(u || ''));
    const pp = Buffer.from(String(p || ''));
    const bu = Buffer.from(user);
    const bp = Buffer.from(password);
    const okU = uu.length === bu.length && crypto.timingSafeEqual(uu, bu);
    const okP = pp.length === bp.length && crypto.timingSafeEqual(pp, bp);
    return okU && okP;
  }

  function isAuthed(req) {
    if (!enabled) return true;
    const c = parseCookies(req.headers.cookie);
    return verify(c[COOKIE]);
  }

  function cookieHeader(token, secure) {
    return COOKIE + '=' + encodeURIComponent(token) +
      '; Path=/; HttpOnly; SameSite=Lax; Max-Age=' + Math.floor(ttlMs / 1000) +
      (secure ? '; Secure' : '');
  }

  const clearHeader = COOKIE + '=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0';

  return {
    enabled: enabled,
    user: user,
    isAuthed: isAuthed,
    checkCredentials: checkCredentials,
    issue: issue,
    cookieHeader: cookieHeader,
    clearHeader: clearHeader
  };
}

function loginPage(opts) {
  const o = opts || {};
  const err = o.error ? '<p class="err">' + o.error + '</p>' : '';
  const notice = o.notice ? '<p class="notice">' + o.notice + '</p>' : '';
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>登录 · 三场站箱号查询</title>
<style>
  :root { color-scheme: light; }
  * { box-sizing: border-box; }
  body { margin:0; min-height:100dvh; display:flex; align-items:center; justify-content:center;
         font: 15px/1.5 -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif;
         background: linear-gradient(160deg,#0f2f4a 0%, #1a4a6e 45%, #0b1e2e 100%); padding:24px; }
  .card { width:100%; max-width:360px; background:#fff; border-radius:16px; padding:28px 24px 24px;
          box-shadow: 0 18px 50px rgba(0,0,0,.35); }
  h1 { margin:0 0 4px; font-size:19px; color:#123 ; letter-spacing:.5px; }
  .sub { margin:0 0 22px; font-size:13px; color:#7a8794; }
  label { display:block; font-size:12px; color:#5b6672; margin:14px 0 6px; font-weight:600; }
  input { width:100%; padding:12px 13px; font-size:16px; border:1px solid #d3dbe3; border-radius:10px;
          outline:none; background:#f8fafb; }
  input:focus { border-color:#1a73b8; background:#fff; box-shadow:0 0 0 3px rgba(26,115,184,.12); }
  button { width:100%; margin-top:20px; padding:13px; font-size:16px; font-weight:600; color:#fff;
           background:#1a73b8; border:0; border-radius:10px; cursor:pointer; }
  button:active { background:#155c94; }
  .err { background:#fdecec; color:#b42318; border-radius:8px; padding:9px 12px; font-size:13px; margin:0 0 4px; }
  .notice { background:#eef6fc; color:#1a5c8f; border-radius:8px; padding:9px 12px; font-size:13px; margin:0 0 4px; }
  .foot { margin-top:16px; font-size:11px; color:#9aa5b1; text-align:center; }
</style>
</head>
<body>
<form class="card" method="POST" action="/login">
  <h1>三场站箱号查询</h1>
  <p class="sub">盐港 · 鸿港 · 港航　内部使用</p>
  ${notice}${err}
  <label for="u">账号</label>
  <input id="u" name="u" autocomplete="username" autocapitalize="none" value="${o.user || ''}" required>
  <label for="p">口令</label>
  <input id="p" name="p" type="password" autocomplete="current-password" required autofocus>
  <button type="submit">进入</button>
  <p class="foot">登录状态保持 ${o.ttlHours || 24} 小时</p>
</form>
</body>
</html>`;
}

module.exports = { createAuth: createAuth, loginPage: loginPage };
