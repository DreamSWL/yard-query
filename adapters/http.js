'use strict';
// 通用 HTTP 适配器：用于第三套（港航）系统，只要它对外有 HTTP 接口即可接入。
// 通过 config.json 里的 url / method / headers / bodyTemplate / recordsPath / fieldMap 描述，
// 无需改代码。如果港航是本地 SQL Server，用 adapters/sqlserver.js。

function pick(obj, dotted) {
  if (!dotted) return obj;
  return dotted.split('.').reduce(function (acc, key) {
    if (acc === null || acc === undefined) return undefined;
    if (key === '') return acc;
    return acc[key];
  }, obj);
}

function fill(tpl, cntr) {
  return String(tpl || '').replace(/\{cntr\}/g, encodeURIComponent(cntr));
}

function toLocal(v) {
  if (!v) return '';
  if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(v)) {
    const d = new Date(v);
    if (isNaN(d.getTime())) return v;
    const t = new Date(d.getTime() + 8 * 3600 * 1000);
    const p = function (n) { return n < 10 ? '0' + n : String(n); };
    return t.getUTCFullYear() + '-' + p(t.getUTCMonth() + 1) + '-' + p(t.getUTCDate()) +
      ' ' + p(t.getUTCHours()) + ':' + p(t.getUTCMinutes());
  }
  return String(v);
}

function normalizeItem(item, fieldMap, yardLabel) {
  const get = function (k) {
    const path = fieldMap && fieldMap[k];
    const v = path ? pick(item, path) : item[k];
    return v === null || v === undefined ? '' : String(v).trim();
  };
  const inRaw = get('inDate');
  const inDate = toLocal(inRaw);
  let days = null;
  if (inRaw) {
    const d = new Date(inRaw);
    if (!isNaN(d.getTime())) days = Math.max(0, Math.floor((Date.now() - d.getTime()) / 86400000));
  }
  return {
    cntrNo: get('cntrNo'),
    shipCom: get('shipCom'),
    sizeType: get('sizeType'),
    madeDate: toLocal(get('madeDate')),
    inDate: inDate,
    outDate: toLocal(get('outDate')),
    inSONO: get('inSONO'),
    inRemark: get('inRemark'),
    lockRemark: get('lockRemark'),
    location: get('location'),
    days: days,
    repair: get('repair'),
    status: get('status'),
    vessel: get('vessel'),
    plate: get('plate'),
    sealno: get('sealno'),
    tags: get('tags') ? String(get('tags')).split(/[,;|]/).filter(Boolean) : [],
    raw: item
  };
}

async function query(yardKey, yardCfg, cntr, timeoutMs) {
  if (!yardCfg.url || yardCfg.url.indexOf('{cntr}') === -1) {
    const e = new Error('港航未配置接口地址（config.json → yards.ganghang.url 需含 {cntr}）');
    e.code = 'NOT_CONFIGURED';
    throw e;
  }

  const started = Date.now();
  const url = fill(yardCfg.url, cntr);
  const method = (yardCfg.method || 'GET').toUpperCase();
  const headers = Object.assign({ Accept: 'application/json' }, yardCfg.headers || {});

  const init = { method: method, headers: headers, signal: AbortSignal.timeout(timeoutMs) };
  if (method !== 'GET' && method !== 'HEAD') {
    if (!headers['Content-Type']) headers['Content-Type'] = 'application/json; charset=utf-8';
    const body = yardCfg.bodyTemplate ? fill(yardCfg.bodyTemplate, cntr) : JSON.stringify({ cntrNo: cntr, vch_CNTRNo: cntr });
    init.body = body;
  }

  const res = await fetch(url, init);
  const text = await res.text();
  if (!res.ok) throw new Error('HTTP ' + res.status + ' ' + text.slice(0, 160));

  let json;
  try { json = JSON.parse(text); } catch (e) { throw new Error('非 JSON 响应: ' + text.slice(0, 120)); }

  let list = pick(json, yardCfg.recordsPath || 'data.list');
  if (!Array.isArray(list)) {
    if (Array.isArray(json)) list = json;
    else if (json && Array.isArray(json.data)) list = json.data;
    else list = [];
  }

  return {
    records: list.map(function (it) { return normalizeItem(it, yardCfg.fieldMap, yardCfg.label); }),
    latencyMs: Date.now() - started,
    rawCount: list.length
  };
}

module.exports = { query: query };
