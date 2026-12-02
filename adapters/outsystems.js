'use strict';
// OutSystems Reactive Web 屏幕聚合（ScreenDataSet）适配器
// 盐港 / 鸿港两套系统都走这个适配器，差别只在 endpoint / apiVersion / 输入变量名。

const RECORD_KEY_FALLBACK = {
  yangang: 'CNTR_MAIN',
  honggang: 'CNTR_MAIN1'
};

function buildBody(yardCfg, cntr) {
  const key = yardCfg.inputVar || 'vch_CNTRNo';
  const vars = {
    vch_CNTRNo: '',
    vch_CNTRNo1: '',
    _vch_CNTRNoInDataFetchStatus: 1,
    _vch_CNTRNo1InDataFetchStatus: 1
  };
  vars[key] = cntr;
  vars['_' + key + 'InDataFetchStatus'] = 1;

  // 两个输入框在同一个屏上，接口对未使用的那个字段要求为空
  const inputs = { vch_CNTRNo: '', vch_CNTRNo1: '' };
  inputs[key] = cntr;

  return {
    versionInfo: {
      moduleVersion: yardCfg.moduleVersion,
      apiVersion: yardCfg.apiVersion
    },
    viewName: 'MainFlow.InQuery',
    inputParameters: Object.assign({}, inputs, {
      StartIndex: 0,
      MaxRecords: Number(yardCfg.maxRecords || 50)
    }),
    screenData: {
      variables: vars,
      clientVariables: {}
    }
  };
}

async function query(yardKey, yardCfg, cntr, timeoutMs) {
  const url = (yardCfg.base || '').replace(/\/+$/, '') + yardCfg.endpoint;
  const started = Date.now();

  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Accept': 'application/json',
      // 站点只校验该请求头"是否存在"，空值即可（实测）
      'X-CSRFToken': '',
      'User-Agent': 'yard-query/1.0'
    },
    body: JSON.stringify(buildBody(yardCfg, cntr)),
    signal: AbortSignal.timeout(timeoutMs)
  });

  const text = await res.text();
  if (!res.ok) {
    throw new Error('HTTP ' + res.status + ' ' + text.slice(0, 160));
  }

  let json;
  try {
    json = JSON.parse(text);
  } catch (e) {
    throw new Error('非 JSON 响应: ' + text.slice(0, 120));
  }

  if (json.versionInfo && json.versionInfo.hasApiVersionChanged) {
    // apiVersion 过期时服务端会静默返回空数据，这里显式提示，避免"查不到"被误判为"没有该箱"
    const err = new Error('apiVersion 已过期，需要从屏 bundle 重新提取');
    err.code = 'API_VERSION_STALE';
    throw err;
  }

  const list = (json.data && json.data.List && json.data.List.List) || [];
  const recordKey = yardCfg.recordKey || RECORD_KEY_FALLBACK[yardKey];

  const records = list.map(function (item) {
    const rec = (recordKey && item[recordKey]) || item.CNTR_MAIN || item.CNTR_MAIN1 || item;
    return normalize(rec);
  });

  return {
    records: records,
    latencyMs: Date.now() - started,
    rawCount: list.length
  };
}

function pad(n) {
  return n < 10 ? '0' + n : String(n);
}

// OutSystems 返回 UTC ISO 串，统一转成 Asia/Shanghai 的 "YYYY-MM-DD HH:mm"
function toLocal(iso) {
  if (!iso || typeof iso !== 'string') return '';
  if (iso.indexOf('1900-01-01') === 0) return '';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  const t = new Date(d.getTime() + 8 * 3600 * 1000);
  return t.getUTCFullYear() + '-' + pad(t.getUTCMonth() + 1) + '-' + pad(t.getUTCDate()) +
    ' ' + pad(t.getUTCHours()) + ':' + pad(t.getUTCMinutes());
}

function daysSince(iso) {
  if (!iso || iso.indexOf('1900-01-01') === 0) return null;
  const d = new Date(iso);
  if (isNaN(d.getTime())) return null;
  const diff = Date.now() - d.getTime();
  if (diff < 0) return 0;
  return Math.floor(diff / 86400000);
}

function str(v) {
  if (v === null || v === undefined) return '';
  return String(v).trim();
}

function normalize(c) {
  const inDate = str(c.dt_IN_Date);
  const outDate = str(c.dt_OUT_Date);

  const loc = [c.vch_OF_Zone, c.vch_OF_LineA, c.vch_OF_LineB, c.vch_OF_Row, c.vch_OF_Tier]
    .map(str).filter(Boolean).join('-');

  const tags = [];
  if (str(c.ch_IfHaikwanLock) === 'Y' || str(c.vch_HaikwanLOCK_Remark)) tags.push('海关锁');
  if (str(c.ch_IfShipcomLock) === 'Y') tags.push('船公司锁');
  if (str(c.ch_IfOtherLock) === 'Y') tags.push('其他锁');
  if (str(c.ch_IfPTI) === 'Y' || str(c.vch_ptistatus)) tags.push('PTI');
  if (str(c.vch_Repair_Remark)) tags.push('修箱');

  return {
    cntrNo: str(c.vch_CNTRNo),
    shipCom: str(c.vch_ShipCom),
    sizeType: str(c.vch_CNTRSizeType) || str(c.vch_CNTRTypeCode),
    madeDate: toLocal(c.dt_MadeDate),
    inDate: toLocal(inDate),
    outDate: toLocal(outDate),
    inSONO: str(c.vch_IN_SONO),
    inRemark: str(c.vch_IN_Remark),
    lockRemark: str(c.vch_HaikwanLOCK_Remark),
    location: loc,
    days: daysSince(inDate),
    repair: str(c.vch_Repair_Remark) || str(c.vch_ptistatus),
    status: str(c.vch_OperateStatus),
    vessel: [str(c.vch_IN_Vessel), str(c.vch_IN_Voyage)].filter(Boolean).join(' / '),
    plate: str(c.vch_IN_TruckNo_CHN),
    sealno: str(c.vch_sealno),
    tags: tags,
    raw: c
  };
}

module.exports = { query: query, normalize: normalize };
