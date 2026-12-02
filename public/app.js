'use strict';

const $ = function (id) { return document.getElementById(id); };
let lastPayload = null;

function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function toast(msg) {
  let t = document.querySelector('.toast');
  if (!t) { t = document.createElement('div'); t.className = 'toast'; document.body.appendChild(t); }
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(t._timer);
  t._timer = setTimeout(function () { t.classList.remove('show'); }, 1600);
}

/* ---------------- 顶栏场站状态 ---------------- */
async function loadConfig() {
  try {
    const r = await fetch('/api/config');
    const cfg = await r.json();
    $('yardPills').innerHTML = cfg.yards.map(function (y) {
      const cls = y.enabled ? 'on' : 'off';
      const tag = y.enabled ? '在线' : '未接入';
      return '<span class="pill ' + cls + '" title="' + esc(y.database || '') + '"><span class="dot"></span>' + esc(y.label) +
        ' <small>' + tag + '</small></span>';
    }).join('');
  } catch (e) {
    $('yardPills').innerHTML = '<span class="pill off"><span class="dot"></span>服务未连接</span>';
  }
}

/* ---------------- 骨架屏 ---------------- */
function skeleton() {
  const names = ['盐港', '鸿港', '港航'];
  $('grid').innerHTML = names.map(function (n) {
    return '<div class="yard-card loading">' +
      '<div class="yard-head"><span class="bar"></span><span class="yard-name">' + n + '</span>' +
      '<span class="yard-meta">查询中…</span></div>' +
      '<div class="skel" style="width:60%"></div>' +
      '<div class="skel" style="width:85%"></div>' +
      '<div class="skel" style="width:45%"></div>' +
      '</div>';
  }).join('');
}

/* ---------------- 渲染单条箱 ---------------- */
function renderRecord(rec) {
  const tags = (rec.tags || []).map(function (t) {
    const cls = t === '海关锁' ? 'hot' : (t === 'PTI' ? 'blue' : 'amber');
    return '<span class="tag ' + cls + '">' + esc(t) + '</span>';
  }).join('');

  function kv(label, value, opts) {
    opts = opts || {};
    const v = value === null || value === undefined || value === '' ? '' : String(value);
    return '<div class="kv-row' + (opts.span2 ? ' span2' : '') + '">' +
      '<span class="kv-lab">' + label + '</span>' +
      '<span class="kv-val' + (v ? '' : ' mute') + '">' + (v ? esc(v) : (opts.empty || '—')) + '</span>' +
      '</div>';
  }

  const days = rec.days === null || rec.days === undefined ? '' : rec.days + ' 天';
  const isOut = rec.inYard === false;

  return '<div class="cntr' + (isOut ? ' cntr-out' : '') + '">' +
    '<div class="cntr-top">' +
    '<span class="cntr-no">' + esc(rec.cntrNo || '(空箱号)') + '</span>' +
    (rec.shipCom ? '<span class="tag">' + esc(rec.shipCom) + '</span>' : '') +
    (rec.sizeType ? '<span class="tag">' + esc(rec.sizeType) + '</span>' : '') +
    (isOut ? '<span class="tag out">已出场</span>' : '') +
    tags +
    '<button class="copy-btn" data-copy="' + esc(rec.cntrNo || '') + '">复制</button>' +
    '</div>' +
    '<div class="kv">' +
    kv('进场日期', rec.inDate) +
    kv(isOut ? '出场日期' : '在场天数', isOut ? rec.outDate : days) +
    kv('进场单号', rec.inSONO) +
    kv('车牌', rec.plate) +
    kv('状态码', rec.status) +
    kv('维修 / PTI', rec.repair) +
    kv('堆位', rec.location, { span2: true, empty: '未维护（该系统基本不记箱位）' }) +
    (rec.lockRemark ? kv('锁箱备注', rec.lockRemark, { span2: true }) : '') +
    (rec.vessel ? kv('船名 / 航次', rec.vessel, { span2: true }) : '') +
    (rec.inRemark ? kv('进场备注', rec.inRemark, { span2: true }) : '') +
    '</div>' +
    '</div>';
}

/* ---------------- 渲染单个场站卡 ---------------- */
function renderYard(yard) {
  let badge = '', body = '';

  if (yard.status === 'ok') {
    badge = '<span class="state-badge state-ok">正常</span>';
  } else if (yard.status === 'empty') {
    badge = '<span class="state-badge state-empty">无记录</span>';
  } else if (yard.status === 'disabled') {
    badge = '<span class="state-badge state-off">未接入</span>';
  } else if (yard.status === 'timeout') {
    badge = '<span class="state-badge state-bad">超时</span>';
  } else {
    badge = '<span class="state-badge state-bad">异常</span>';
  }

  if (yard.records && yard.records.length) {
    body = yard.records.map(renderRecord).join('');
  } else if (yard.status === 'disabled') {
    body = '<div class="notice">该场站尚未接入。在 <code>config.json</code> 里配置 ' +
      '<code>yards.' + esc(yard.key) + '</code> 的接口地址（HTTP 或 SQL）后重启服务即可。</div>';
  } else if (yard.status === 'ok' || yard.status === 'empty') {
    body = '<div class="notice">接口正常返回，但本场站没有匹配的在场箱。</div>';
  } else {
    body = '<div class="notice bad">' + esc(yard.message || '查询失败') + '</div>';
  }

  return '<div class="yard-card">' +
    '<div class="yard-head"><span class="bar"></span>' +
    '<span class="yard-name">' + esc(yard.label) + '</span>' +
    badge +
    '<span class="yard-meta">' +
    (yard.truncated ? '<span class="state-badge state-off" title="命中数超过单场站上限，只显示前 200 条">已截断</span>' : '') +
    '<span class="count-badge' + (yard.count ? '' : ' zero') + '">' + yard.count + ' 箱</span>' +
    (yard.latencyMs !== null && yard.latencyMs !== undefined ? '<span class="elapsed">' + yard.latencyMs + 'ms</span>' : '') +
    '</span></div>' +
    '<div class="yard-body">' + body + '</div>' +
    '</div>';
}

/* ---------------- 跨场站重复箱提醒 ---------------- */
function renderCrossYard(data) {
  const box = $('crossYard');
  const dup = (data.merged || []).filter(function (m) { return m.yards.length > 1; });
  if (!dup.length) { box.hidden = true; box.innerHTML = ''; return; }

  box.hidden = false;
  box.innerHTML = '<span class="crossbar-icon">⚑</span>' +
    '<span class="crossbar-text"><b>' + dup.length + '</b> 个箱号同时存在于多个场站：</span>' +
    '<span class="crossbar-list">' + dup.slice(0, 12).map(function (m) {
      const labels = m.yards.map(function (k) {
        const y = data.yards.filter(function (yy) { return yy.key === k; })[0];
        return y ? y.label : k;
      }).join(' + ');
      return '<code>' + esc(m.cntrNo) + '</code><small>' + esc(labels) + '</small>';
    }).join('') + '</span>';
}

/* ---------------- 主查询 ---------------- */
let byMode = 'cntr';

async function query() {
  const raw = $('cntr').value.trim().toUpperCase().replace(/[\s-]/g, '');
  if (raw.length < 2) { toast(byMode === 'ship' ? '请输入船公司代码，如 COSS' : '请输入至少 2 位箱号'); $('cntr').focus(); return; }
  const scope = $('scopeAll').checked ? 'all' : 'in';

  $('goBtn').disabled = true;
  $('goBtn').textContent = '查询中';
  skeleton();

  try {
    const r = await fetch('/api/query?cntr=' + encodeURIComponent(raw) + '&scope=' + scope + '&by=' + byMode);
    const data = await r.json();
    if (!data.ok) throw new Error(data.error || '查询失败');

    lastPayload = data;
    renderCrossYard(data);
    $('grid').innerHTML = data.yards.map(renderYard).join('');
    $('summary').hidden = false;
    $('sumTotal').textContent = data.total;
    $('sumElapsed').textContent = data.elapsedMs;
    const modeText = data.mode === 'ship' ? '（船公司）'
      : data.mode === 'suffix' ? '（箱号后段）'
      : data.mode === 'prefix' ? '（前缀）' : '';
    $('sumKey').textContent = data.query + modeText +
      (data.scope === 'all' ? ' · 含已出场' : ' · 仅在场') +
      (data.cached ? ' · 缓存' : '');
  } catch (e) {
    $('grid').innerHTML = '<div class="empty-state"><div class="empty-art">⚠️</div><p>' +
      esc(e.message || '服务异常') + '</p></div>';
    toast('查询失败');
  } finally {
    $('goBtn').disabled = false;
    $('goBtn').textContent = '查询';
  }
}

/* ---------------- 导出 CSV ---------------- */
function exportCsv() {
  if (!lastPayload || !lastPayload.yards) { toast('请先查询'); return; }
  const head = ['场站', '箱号', '箱主', '柜型', '进场日期', '在场天数', '进场单号', '场地位置', '维修/PTI', '锁箱备注', '船名航次', '进场备注'];
  const rows = [head];
  lastPayload.yards.forEach(function (y) {
    (y.records || []).forEach(function (r) {
      rows.push([y.label, r.cntrNo, r.shipCom, r.sizeType, r.inDate, r.days === null ? '' : r.days,
        r.inSONO, r.location, r.repair, r.lockRemark, r.vessel, r.inRemark]);
    });
  });
  const csv = rows.map(function (row) {
    return row.map(function (c) {
      const s = String(c == null ? '' : c);
      return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    }).join(',');
  }).join('\r\n');

  const blob = new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'yard-' + lastPayload.query + '.csv';
  a.click();
  setTimeout(function () { URL.revokeObjectURL(a.href); }, 2000);
  toast('已导出 CSV');
}

/* ---------------- 事件 ---------------- */
$('searchTabs').addEventListener('click', function (e) {
  const t = e.target.closest('.tab');
  if (!t) return;
  const by = t.getAttribute('data-by');
  if (by === byMode) return;
  byMode = by;
  Array.prototype.forEach.call(this.querySelectorAll('.tab'), function (b) {
    b.classList.toggle('active', b === t);
  });
  if (by === 'ship') {
    $('searchLabel').textContent = '船公司代码';
    $('cntr').placeholder = '如 COSS / YGUU / OOLU，列出该船公司名下所有箱';
    $('cntr').maxLength = 6;
    $('searchHint').textContent = '按 vch_ShipCom 精确匹配；它与箱号前四位不是一回事（例：船公司 YGUU 的箱，箱号可能是 EITU/TCNU）';
  } else {
    $('searchLabel').textContent = '集装箱号 / 箱主代码';
    $('cntr').placeholder = '如 HLHU8563645，或只输 8563645 / HLHU';
    $('cntr').maxLength = 11;
    $('searchHint').textContent = '11 位=精确；只输数字=按箱号后段匹配；字母开头=按箱主前缀匹配';
  }
  $('cntr').focus();
});

$('searchForm').addEventListener('submit', function (e) { e.preventDefault(); query(); });
$('exportBtn').addEventListener('click', exportCsv);
$('cntr').addEventListener('input', function (e) {
  e.target.value = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '');
});
document.addEventListener('click', function (e) {
  const btn = e.target.closest && e.target.closest('.copy-btn');
  if (!btn) return;
  const val = btn.getAttribute('data-copy');
  if (!val) return;
  navigator.clipboard.writeText(val).then(function () {
    toast('已复制 ' + val);
  }, function () { toast('复制失败'); });
});

loadConfig();

// 支持 ?cntr=XXXX 直接带参查询（便于收藏/分享链接）
(function () {
  const q = new URLSearchParams(location.search).get('cntr');
  if (q) {
    $('cntr').value = q.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 11);
    query();
  }
})();
