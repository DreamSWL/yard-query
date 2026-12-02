'use strict';
// SQL Server 适配器 —— 三套堆场系统（盐港 / 鸿港 / 港航）共用这一套 CNTR_MAIN 结构。
// 只 SELECT 三库共有列（三库列差异只有 5 个 EDI 扩展列，与本工具无关）。
// 时间：库内 dt_* 字段存的是 UTC，这里统一 +8 小时输出为北京时间。

const sql = require('mssql');

const pools = new Map();

function poolConfig(yardCfg) {
  return {
    server: yardCfg.server,
    port: Number(yardCfg.port) || 1433,
    database: yardCfg.database,
    user: yardCfg.user,
    password: yardCfg.password,
    options: Object.assign(
      { encrypt: false, trustServerCertificate: true, enableArithAbort: true, useUTC: true },
      yardCfg.options || {}
    ),
    pool: Object.assign({ max: 6, min: 0, idleTimeoutMillis: 60000 }, yardCfg.pool || {}),
    connectionTimeout: Number(yardCfg.connectionTimeout) || 15000,
    requestTimeout: Number(yardCfg.requestTimeout) || 20000
  };
}

async function getPool(key, yardCfg) {
  const cached = pools.get(key);
  if (cached) {
    try { return await cached; } catch (e) { pools.delete(key); }
  }
  const p = new sql.ConnectionPool(poolConfig(yardCfg));
  const promise = p.connect().then(() => p);
  pools.set(key, promise);
  try {
    return await promise;
  } catch (e) {
    pools.delete(key);
    throw e;
  }
}

// 三库交集列
const COLUMNS = [
  'vch_CNTRNo', 'vch_ShipCom', 'vch_CNTRTypeCode', 'vch_CNTRSize',
  'dt_MadeDate', 'dt_IN_Date', 'vch_IN_SONO', 'vch_IN_Vessel', 'vch_IN_Voyage',
  'vch_IN_TruckNo_CHN', 'vch_sealno', 'vch_IN_Remark',
  'vch_OF_Zone', 'vch_OF_LineA', 'vch_OF_LineB', 'vch_OF_Row', 'vch_OF_Tier',
  'vch_OperateStatus', 'ch_CNTRStatus',
  'ch_IfHaikwanLock', 'ch_IfShipcomLock', 'ch_IfOtherLock', 'vch_HaikwanLOCK_Remark',
  'ch_IfPTI', 'vch_ptistatus', 'vch_Repair_Remark',
  'dt_OUT_Date', 'vch_OUT_SONO', 'vch_checkcntr_no'
];

const EMPTY_DATE = "dt_OUT_Date IS NULL OR dt_OUT_Date < '1901-01-01'";

function buildQuery(scope) {
  // 用范围条件代替 LIKE，强制走 idx_cntrno 的索引 seek（参数化 LIKE 在前缀匹配时
  // 常被优化器判成全表扫描，61 万行要 5 秒；范围条件稳定在几十毫秒）。
  // 排序同样用 vch_CNTRNo，与索引顺序一致，免排序。
  return `SELECT TOP (@top) ${COLUMNS.join(', ')}
FROM CNTR_MAIN WITH (NOLOCK)
WHERE vch_CNTRNo >= @cntr AND vch_CNTRNo < @upper` +
    (scope === 'all' ? '' : `\n  AND (${EMPTY_DATE})`) +
    `\nORDER BY vch_CNTRNo`;
}

function buildSuffixQuery(scope) {
  // 只输数字（箱号后 7 位序列号）时用后缀匹配。走不了索引 seek，是索引全扫，
  // 盐港库 61 万行约 1 秒，鸿港 0.3 秒，港航 0.1 秒——比其他查法慢，但能用。
  return `SELECT TOP (@top) ${COLUMNS.join(', ')}
FROM CNTR_MAIN WITH (NOLOCK)
WHERE vch_CNTRNo LIKE '%' + @val` +
    (scope === 'all' ? '' : `\n  AND (${EMPTY_DATE})`) +
    `\nORDER BY vch_CNTRNo`;
}

function buildShipQuery(scope) {
  // 按船公司查（vch_ShipCom 没索引，靠全表扫 + NOLOCK，60 万行约几百毫秒）。
  // 用途：YGUU / COSS / SSDU 这类船公司代码不是箱号前缀，按箱号永远查不到。
  return `SELECT TOP (@top) ${COLUMNS.join(', ')}
FROM CNTR_MAIN WITH (NOLOCK)
WHERE vch_ShipCom = @val` +
    (scope === 'all' ? '' : `\n  AND (${EMPTY_DATE})`) +
    `\nORDER BY vch_CNTRNo`;
}

function pad(n) { return n < 10 ? '0' + n : String(n); }

// DB 里的 UTC 值 / Date 对象 → 北京时间 "YYYY-MM-DD HH:mm"
function toLocal(v) {
  if (!v) return '';
  let d;
  if (v instanceof Date) d = v;
  else d = new Date(v);
  if (isNaN(d.getTime())) return String(v);
  if (d.getUTCFullYear() <= 1901) return '';
  const t = new Date(d.getTime() + 8 * 3600 * 1000);
  return t.getUTCFullYear() + '-' + pad(t.getUTCMonth() + 1) + '-' + pad(t.getUTCDate()) +
    ' ' + pad(t.getUTCHours()) + ':' + pad(t.getUTCMinutes());
}

function daysSince(v) {
  if (!v) return null;
  const d = v instanceof Date ? v : new Date(v);
  if (isNaN(d.getTime()) || d.getUTCFullYear() <= 1901) return null;
  return Math.max(0, Math.floor((Date.now() - d.getTime()) / 86400000));
}

function s(v) { return v === null || v === undefined ? '' : String(v).trim(); }

function normalize(r) {
  const loc = [r.vch_OF_Zone, r.vch_OF_LineA, r.vch_OF_LineB, r.vch_OF_Row, r.vch_OF_Tier]
    .map(s).filter(Boolean).join('-');

  const tags = [];
  if (s(r.ch_IfHaikwanLock) === 'Y' || s(r.ch_IfHaikwanLock) === '1' || s(r.vch_HaikwanLOCK_Remark)) tags.push('海关锁');
  if (s(r.ch_IfShipcomLock) === 'Y' || s(r.ch_IfShipcomLock) === '1') tags.push('船公司锁');
  if (s(r.ch_IfOtherLock) === 'Y' || s(r.ch_IfOtherLock) === '1') tags.push('其他锁');
  if (s(r.ch_IfPTI) === 'Y' || s(r.ch_IfPTI) === '1' || s(r.vch_ptistatus)) tags.push('PTI');
  if (s(r.vch_Repair_Remark)) tags.push('修箱');

  const outRaw = r.dt_OUT_Date;
  return {
    cntrNo: s(r.vch_CNTRNo),
    shipCom: s(r.vch_ShipCom),
    sizeType: s(r.vch_CNTRTypeCode),
    madeDate: toLocal(r.dt_MadeDate),
    inDate: toLocal(r.dt_IN_Date),
    outDate: toLocal(outRaw),
    inSONO: s(r.vch_IN_SONO),
    inRemark: s(r.vch_IN_Remark),
    lockRemark: s(r.vch_HaikwanLOCK_Remark),
    location: loc,
    days: daysSince(r.dt_IN_Date),
    repair: s(r.vch_Repair_Remark) || s(r.vch_ptistatus),
    status: s(r.vch_OperateStatus) + (s(r.ch_CNTRStatus) ? '/' + s(r.ch_CNTRStatus) : ''),
    vessel: [s(r.vch_IN_Vessel), s(r.vch_IN_Voyage)].filter(Boolean).join(' / '),
    plate: s(r.vch_IN_TruckNo_CHN),
    sealno: s(r.vch_sealno),
    inYard: !(outRaw && !isNaN(new Date(outRaw).getTime()) && new Date(outRaw).getUTCFullYear() > 1901),
    tags: tags,
    raw: {
      int_status: s(r.vch_OperateStatus),
      cntr_status: s(r.ch_CNTRStatus),
      outSONO: s(r.vch_OUT_SONO),
      checkNo: s(r.vch_checkcntr_no),
      sizeCode: s(r.vch_CNTRSize)
    }
  };
}

async function query(key, yardCfg, cntr, timeoutMs, opts) {
  const scope = (opts && opts.scope) === 'all' ? 'all' : 'in';
  const byOpt = (opts && opts.by) || 'cntr';
  // 纯数字 → 按箱号后段（序列号）匹配；否则按箱号前缀 / 船公司
  const by = byOpt === 'ship' ? 'ship' : (/^[0-9]+$/.test(cntr) ? 'suffix' : 'cntr');
  const top = Math.min(Number((opts && opts.limit) || yardCfg.maxRecords || 200), 1000);

  const started = Date.now();
  const pool = await getPool(key, yardCfg);
  const req = pool.request();
  req.timeout = Number(timeoutMs) || 20000;
  // 必须用 VarChar 参数：vch_CNTRNo 是 varchar(11)，NVarChar 会触发隐式转换，
  // 索引 idx_cntrno 直接失效，61 万行的库从 100ms 掉到 3 秒。
  // 长度要留够：@upper = 输入(最长 11) + 11 个 Z，最大 22 字符，写小了 TDS 会报
  // "Data type 0xA7 has an invalid data length"。
  req.input('top', sql.Int, top);

  let q;
  if (by === 'ship') {
    req.input('val', sql.VarChar(30), cntr);
    q = buildShipQuery(scope);
  } else if (by === 'suffix') {
    req.input('val', sql.VarChar(30), cntr);
    q = buildSuffixQuery(scope);
  } else {
    req.input('cntr', sql.VarChar(30), cntr);
    req.input('upper', sql.VarChar(40), cntr + 'ZZZZZZZZZZZ');
    q = buildQuery(scope);
  }

  const rs = await req.query(q);
  const rows = rs.recordset || [];

  return {
    records: rows.map(normalize),
    latencyMs: Date.now() - started,
    rawCount: rows.length,
    by: by
  };
}

async function closeAll() {
  for (const [k, p] of pools) {
    try { const pool = await p; await pool.close(); } catch (e) { /* ignore */ }
    pools.delete(k);
  }
}

module.exports = { query: query, closeAll: closeAll };
