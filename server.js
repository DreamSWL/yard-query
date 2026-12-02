'use strict';
// 三场站箱号聚合查询服务
// 一个查询框 → 并发查 盐港 / 鸿港 / 港航 三套系统 → 统一结果模型
// 零依赖，用 DSH 自带 Node 24 运行即可：node server.js

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = __dirname;
const PUBLIC = path.join(ROOT, 'public');
// 本地用 config.json（含密码）；云端镜像里只有 config.example.json，密码走环境变量
const CONFIG_FILE = path.join(ROOT, 'config.json');
const EXAMPLE_FILE = path.join(ROOT, 'config.example.json');
const CONFIG_SRC = fs.existsSync(CONFIG_FILE) ? CONFIG_FILE : EXAMPLE_FILE;
const cfg = JSON.parse(fs.readFileSync(CONFIG_SRC, 'utf8'));

// 云端部署时用环境变量覆盖配置，避免把密码写进镜像
function applyEnvOverrides(c) {
  const env = process.env;
  c.db = c.db || {};
  if (env.DB_SERVER) c.db.server = env.DB_SERVER;
  if (env.DB_PORT) c.db.port = Number(env.DB_PORT);
  if (env.DB_USER) c.db.user = env.DB_USER;
  if (env.DB_PASSWORD) c.db.password = env.DB_PASSWORD;
  if (env.DB_ENCRYPT) c.db.options = Object.assign({}, c.db.options || {}, { encrypt: env.DB_ENCRYPT === 'true' });
  if (env.TIMEOUT_MS) c.timeoutMs = Number(env.TIMEOUT_MS);
  c.auth = c.auth || {};
  if (env.AUTH_USER) c.auth.user = env.AUTH_USER;
  if (env.AUTH_PASSWORD) c.auth.password = env.AUTH_PASSWORD;
  if (env.AUTH_SECRET) c.auth.secret = env.AUTH_SECRET;
  if (env.AUTH_TTL_HOURS) c.auth.ttlHours = Number(env.AUTH_TTL_HOURS);
  if (env.AUTH_DISABLED === 'true') c.auth.enabled = false;
  return c;
}
applyEnvOverrides(cfg);

const authLib = require('./auth.js');
const authCtl = authLib.createAuth(cfg.auth);
const TTL_HOURS = (cfg.auth && cfg.auth.ttlHours) || 24;
if (authCtl.enabled) console.log('[yard-query] 口令登录已开启（账号 ' + authCtl.user + '）');

const adapters = {
  outsystems: require('./adapters/outsystems.js'),
  http: require('./adapters/http.js'),
  sql: require('./adapters/sqlserver.js')
};

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon'
};

// 短前缀（如 OOLU）在盐港库要扫 5 万条历史回表，单次 4–6 秒。
// 同一个键 30 秒内复用结果，重复查询直接秒回。
const CACHE = new Map();
const CACHE_TTL = Number(process.env.CACHE_TTL || 30000);
const CACHE_MAX = 120;

function cacheGet(key) {
  const hit = CACHE.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at > CACHE_TTL) { CACHE.delete(key); return null; }
  return hit.value;
}

function cacheSet(key, value) {
  if (CACHE.size >= CACHE_MAX) {
    const oldest = CACHE.keys().next().value;
    CACHE.delete(oldest);
  }
  CACHE.set(key, { at: Date.now(), value: value });
}

function json(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body)
  });
  res.end(body);
}

function normalizeInput(raw) {
  return String(raw || '').trim().toUpperCase().replace(/[\s\-]/g, '').slice(0, 11);
}

// 单场站查询：永远不抛，失败也变成一条结构化结果，保证三列都渲染
async function queryYard(key, yardCfg, cntr, opts) {
  const base = {
    key: key,
    label: yardCfg.label || key,
    enabled: yardCfg.enabled !== false,
    records: [],
    count: 0,
    latencyMs: null,
    status: 'ok',
    message: ''
  };

  if (!base.enabled) {
    base.status = 'disabled';
    base.message = '未接入（config.json 里 enabled=false）';
    return base;
  }

  const adapter = adapters[yardCfg.mode];
  if (!adapter) {
    base.status = 'error';
    base.message = '未知适配器模式: ' + yardCfg.mode;
    return base;
  }

  // 公共数据库连接信息与场站自身配置合并（场站字段优先）
  const eff = Object.assign({}, cfg.db || {}, yardCfg);

  const started = Date.now();
  try {
    const out = await adapter.query(key, eff, cntr, Number(cfg.timeoutMs || 8000), opts);
    base.records = out.records || [];
    base.count = base.records.length;
    base.truncated = out.rawCount !== undefined && out.rawCount >= ((opts && opts.limit) || 200);
    base.latencyMs = out.latencyMs !== undefined ? out.latencyMs : (Date.now() - started);
    if (base.count === 0) {
      base.status = 'empty';
      base.message = '没有匹配记录';
    }
  } catch (err) {
    base.status = (err && (err.name === 'TimeoutError' || err.name === 'AbortError')) ? 'timeout' : 'error';
    base.latencyMs = Date.now() - started;
    base.message = (err && err.message) || String(err);
    if (err && err.code) base.code = err.code;
  }
  return base;
}

async function handleQuery(urlObj, res) {
  const cntr = normalizeInput(urlObj.searchParams.get('cntr'));
  const scope = urlObj.searchParams.get('scope') === 'all' ? 'all' : 'in';
  const by = urlObj.searchParams.get('by') === 'ship' ? 'ship' : 'cntr';
  if (!cntr || cntr.length < 2) {
    json(res, 400, { ok: false, error: by === 'ship' ? '请输入船公司代码，例如 COSS' : '请输入至少 2 位箱号或箱主代码' });
    return;
  }
  if (!/^[A-Z0-9]+$/.test(cntr)) {
    json(res, 400, { ok: false, error: '只允许字母与数字' });
    return;
  }

  const started = Date.now();
  const cacheKey = cntr + '|' + scope + '|' + by;
  const cached = cacheGet(cacheKey);
  if (cached) {
    json(res, 200, Object.assign({}, cached, { cached: true, elapsedMs: Date.now() - started }));
    return;
  }

  const keys = Object.keys(cfg.yards);
  const opts = { scope: scope, limit: 200, by: by };
  const results = await Promise.all(keys.map(function (k) {
    return queryYard(k, cfg.yards[k], cntr, opts);
  }));

  const total = results.reduce(function (s, r) { return s + r.count; }, 0);
  const byCntr = {};
  results.forEach(function (r) {
    r.records.forEach(function (rec) {
      if (!rec.cntrNo) return;
      if (!byCntr[rec.cntrNo]) byCntr[rec.cntrNo] = [];
      byCntr[rec.cntrNo].push(r.key);
    });
  });

  const payload = {
    ok: true,
    query: cntr,
    by: by,
    mode: by === 'ship' ? 'ship'
      : (/^[0-9]+$/.test(cntr) ? 'suffix' : (cntr.length === 11 ? 'exact' : 'prefix')),
    scope: scope,
    total: total,
    elapsedMs: Date.now() - started,
    yards: results,
    merged: Object.keys(byCntr).map(function (c) { return { cntrNo: c, yards: byCntr[c] }; })
  };
  // 有场站报错的结果不进缓存，避免把一次故障缓存 30 秒
  const hasError = results.some(function (r) { return r.status === 'error'; });
  if (!hasError) cacheSet(cacheKey, payload);
  json(res, 200, payload);
}

function serveStatic(urlObj, res) {
  let rel = decodeURIComponent(urlObj.pathname);
  if (rel === '/' || rel === '') rel = '/index.html';
  const filePath = path.join(PUBLIC, path.normalize(rel).replace(/^([\\/.])+/, ''));
  if (!filePath.startsWith(PUBLIC)) { res.writeHead(403); res.end('forbidden'); return; }
  fs.readFile(filePath, function (err, data) {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('404'); return; }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': 'no-cache'
    });
    res.end(data);
  });
}

function readBody(req, limit) {
  return new Promise(function (resolve, reject) {
    let size = 0;
    const chunks = [];
    req.on('data', function (c) {
      size += c.length;
      if (size > limit) { reject(new Error('请求体过大')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', function () { resolve(Buffer.concat(chunks).toString('utf8')); });
    req.on('error', reject);
  });
}

function htmlPage(res, code, body) {
  res.writeHead(code, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}

function handleLogin(req, res, secure) {
  if (req.method === 'GET') {
    if (authCtl.isAuthed(req)) { res.writeHead(302, { Location: '/' }); res.end(); return; }
    htmlPage(res, 200, authLib.loginPage({ user: authCtl.user, ttlHours: TTL_HOURS }));
    return;
  }
  if (req.method !== 'POST') { json(res, 405, { ok: false, error: 'method not allowed' }); return; }
  readBody(req, 8192).then(function (body) {
    const form = {};
    new URLSearchParams(body).forEach(function (v, k) { form[k] = v; });
    if (authCtl.checkCredentials(form.u, form.p)) {
      res.writeHead(302, { 'Set-Cookie': authCtl.cookieHeader(authCtl.issue(), secure), Location: '/' });
      res.end();
      return;
    }
    htmlPage(res, 401, authLib.loginPage({ user: authCtl.user, error: '账号或口令不对', ttlHours: TTL_HOURS }));
  }).catch(function (e) { json(res, 400, { ok: false, error: String(e && e.message || e) }); });
}

const server = http.createServer(function (req, res) {
  const urlObj = new URL(req.url, 'http://' + (req.headers.host || 'localhost'));
  const secure = req.headers['x-forwarded-proto'] === 'https' || Boolean(req.headers['cf-connecting-ip']);

  if (urlObj.pathname === '/login') { handleLogin(req, res, secure); return; }
  if (urlObj.pathname === '/logout') {
    res.writeHead(302, { 'Set-Cookie': authCtl.clearHeader, Location: '/login' });
    res.end();
    return;
  }

  if (!authCtl.isAuthed(req)) {
    if (urlObj.pathname.indexOf('/api/') === 0) { json(res, 401, { ok: false, error: '未登录或登录已过期' }); return; }
    res.writeHead(302, { Location: '/login' });
    res.end();
    return;
  }

  if (urlObj.pathname === '/api/query') {
    handleQuery(urlObj, res).catch(function (e) { json(res, 500, { ok: false, error: String(e && e.message || e) }); });
    return;
  }
  if (urlObj.pathname === '/api/config') {
    const out = Object.keys(cfg.yards).map(function (k) {
      return {
        key: k, label: cfg.yards[k].label, enabled: cfg.yards[k].enabled !== false,
        mode: cfg.yards[k].mode, database: cfg.yards[k].database || ''
      };
    });
    json(res, 200, { yards: out, timeoutMs: cfg.timeoutMs, server: (cfg.db && cfg.db.server) || '' });
    return;
  }
  serveStatic(urlObj, res);
});

const PORT = Number(process.env.PORT || cfg.port || 8787);
const HOST = process.env.HOST || cfg.host || '0.0.0.0';
server.listen(PORT, HOST, function () {
  console.log('[yard-query] http://127.0.0.1:' + PORT + '  (bind ' + HOST + ':' + PORT + ')');
  Object.keys(cfg.yards).forEach(function (k) {
    const y = cfg.yards[k];
    console.log('  - ' + (y.label || k) + ': mode=' + y.mode + ' enabled=' + (y.enabled !== false));
  });
});
