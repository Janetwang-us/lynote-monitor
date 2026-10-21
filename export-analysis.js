'use strict';
const axios = require('axios');
const fs = require('fs');
const path = require('path');
require('dotenv').config();

const KEYWORDS = ['ai detector','humanize ai','youtube transcript','youtube video summarizer','note ai','compress image','compress pdf','video to text','audio to text'];

async function getToken() {
  const r = await axios.post('https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal', {
    app_id: process.env.FEISHU_APP_ID,
    app_secret: process.env.FEISHU_APP_SECRET,
  });
  return r.data.tenant_access_token;
}

async function fetchAll(token, baseToken, tableId) {
  const items = [];
  let cursor = null;
  do {
    const url = `https://open.feishu.cn/open-apis/bitable/v1/apps/${baseToken}/tables/${tableId}/records?page_size=500${cursor ? '&page_token=' + cursor : ''}`;
    const r = await axios.get(url, { headers: { Authorization: 'Bearer ' + token } });
    (r.data.data?.items || []).forEach(i => items.push(i));
    cursor = r.data.data?.has_more ? r.data.data.page_token : null;
  } while (cursor);
  return items;
}

function safeJSON(v) { try { return v ? JSON.parse(v) : []; } catch(e) { return []; } }

function fmt(n) {
  if (n == null) return '—';
  if (n >= 1e6) return (n/1e6).toFixed(1) + 'M';
  if (n >= 1e3) return (n/1e3).toFixed(1) + 'K';
  return String(n);
}

const MONTH_IDX = {january:1,february:2,march:3,april:4,may:5,june:6,july:7,august:8,september:9,october:10,november:11,december:12};
function monthToNum(m) {
  const p = (m||'').toLowerCase().split(' ');
  return (parseInt(p[1])||0)*100 + (MONTH_IDX[p[0]]||0);
}

async function main() {
  console.log('正在获取飞书数据...');
  const token = await getToken();

  const [serpItems, marketItems] = await Promise.all([
    fetchAll(token, process.env.FEISHU_BASE_TOKEN, process.env.FEISHU_TABLE_ID),
    fetchAll(token, process.env.FEISHU_BASE_TOKEN, process.env.FEISHU_MARKET_TABLE_ID),
  ]);

  // SERP data
  const grouped = {};
  KEYWORDS.forEach(k => grouped[k] = []);
  for (const item of serpItems) {
    const f = item.fields;
    const kw = f['关键词'];
    if (!grouped[kw]) continue;
    grouped[kw].push({ rank:f['排名'], domain:f['域']||'', clicks:f['域名搜索点击次数']||0, change:f['更改（%）']??f['更改']??null, topUrl:f['排名最高的网址']||'', month:f['月份']||'' });
  }
  for (const kw of KEYWORDS) {
    const months = [...new Set(grouped[kw].map(r=>r.month))].sort((a,b)=>monthToNum(a)-monthToNum(b));
    const latest = months[months.length-1];
    grouped[kw] = grouped[kw].filter(r=>r.month===latest).sort((a,b)=>a.rank-b.rank);
  }

  // Market data
  const marketData = {};
  for (const item of marketItems) {
    const f = item.fields;
    const kw = f['关键词'];
    if (!kw) continue;
    const prev = marketData[kw];
    if (prev && prev.thisMonthVolume != null && f['本月搜索量'] == null) continue;
    if (prev && monthToNum(prev.month) > monthToNum(f['月份']||'')) continue;
    marketData[kw] = {
      month: f['月份']||'',
      lastMonthVolume: f['上月搜索量']??null,
      thisMonthVolume: f['本月搜索量']??null,
      volumeChangePct: f['环比变化%']??null,
      top5Countries: safeJSON(f['前5国家JSON']),
      emergingCount: f['新兴关键词数']??null,
      decliningCount: f['下滑关键词数']??null,
      emergingKeywords: safeJSON(f['新兴关键词详细JSON']),
      decliningKeywords: safeJSON(f['下滑关键词详细JSON']),
      mainKeywords: safeJSON(f['主关键词列表JSON']),
    };
  }

  // AI summaries
  let cache = {};
  try { cache = JSON.parse(fs.readFileSync(path.join(__dirname,'ai-cache.json'),'utf8')); } catch(e){}

  const exportDate = new Date().toLocaleDateString('zh-CN');
  const html = buildHtml(KEYWORDS, grouped, marketData, cache, exportDate);
  const outFile = path.join(__dirname, 'report.html');
  fs.writeFileSync(outFile, html);
  console.log('✅ 导出完成: ' + outFile);
}

function mdToHtml(text) {
  if (!text) return '';
  return text
    .replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')
    .replace(/\*\*(.+?)\*\*/g,'<strong>$1</strong>')
    .replace(/`(.+?)`/g,'<code style="background:#f1f5f9;padding:1px 5px;border-radius:3px;font-size:0.9em">$1</code>')
    .replace(/^#{1,3} (.+)$/gm,'<h4 style="font-size:14px;font-weight:700;color:#1e293b;margin:16px 0 6px">$1</h4>')
    .replace(/^\* (.+)$/gm,'<li style="margin:4px 0;padding-left:4px">$1</li>')
    .replace(/^- (.+)$/gm,'<li style="margin:4px 0;padding-left:4px">$1</li>')
    .replace(/^(\d+)\. (.+)$/gm,'<li style="margin:4px 0;padding-left:4px"><strong>$1.</strong> $2</li>')
    .replace(/(<li.*<\/li>\n?)+/g, s => `<ul style="padding-left:18px;margin:8px 0">${s}</ul>`)
    .replace(/^---+$/gm,'<hr style="border:none;border-top:1px solid #e2e8f0;margin:12px 0">')
    .replace(/\n\n/g,'</p><p style="margin:8px 0">')
    .replace(/\n/g,'<br>');
}

function pct(v) {
  if (v == null) return '<span style="color:#999">—</span>';
  const n = Number(v);
  const color = n > 0 ? '#16a34a' : n < 0 ? '#dc2626' : '#6b7280';
  const sign = n > 0 ? '+' : '';
  return `<span style="color:${color};font-weight:600">${sign}${n.toFixed(1)}%</span>`;
}

function buildHtml(keywords, serpData, marketData, cache, exportDate) {

  function serpTable(rows) {
    if (!rows || rows.length === 0) return '<p style="color:#999;font-size:13px;padding:20px 0">暂无数据</p>';
    const month = rows[0]?.month || '';
    return `
      <div style="font-size:12px;color:#6b7280;margin-bottom:10px;background:#f8fafc;padding:6px 12px;border-radius:6px;display:inline-block">${month}</div>
      <div style="overflow-x:auto">
      <table style="width:100%;border-collapse:collapse;font-size:13px">
        <thead><tr style="background:#f8fafc;border-bottom:2px solid #e2e8f0">
          <th style="padding:10px 12px;text-align:left;font-weight:600;color:#374151;white-space:nowrap">排名</th>
          <th style="padding:10px 12px;text-align:left;font-weight:600;color:#374151">域名</th>
          <th style="padding:10px 12px;text-align:right;font-weight:600;color:#374151;white-space:nowrap">点击量</th>
          <th style="padding:10px 12px;text-align:right;font-weight:600;color:#374151;white-space:nowrap">环比变化</th>
          <th style="padding:10px 12px;text-align:left;font-weight:600;color:#374151">代表URL</th>
        </tr></thead>
        <tbody>${rows.map((r,i)=>`
          <tr style="border-bottom:1px solid #f1f5f9;${i%2===1?'background:#fafafa':''}">
            <td style="padding:8px 12px;color:#6b7280;font-weight:500">#${r.rank}</td>
            <td style="padding:8px 12px;font-weight:600;color:#1e293b">${r.domain}</td>
            <td style="padding:8px 12px;text-align:right;font-weight:500">${fmt(r.clicks)}</td>
            <td style="padding:8px 12px;text-align:right">${pct(r.change)}</td>
            <td style="padding:8px 12px;color:#64748b;font-size:12px;max-width:200px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${r.topUrl}</td>
          </tr>`).join('')}
        </tbody>
      </table></div>`;
  }

  function marketSection(kw) {
    const m = marketData[kw];
    if (!m) return '<p style="color:#999;padding:16px 0;font-size:13px">暂无市场数据</p>';
    const countries = m.top5Countries.slice(0,5).map((c,i)=>{
      const val = c.thisMonth??c.clicks??c.volume??0;
      const flag = {'美国':'🇺🇸','印度':'🇮🇳','英国':'🇬🇧','澳大利亚':'🇦🇺','加拿大':'🇨🇦','菲律宾':'🇵🇭','巴西':'🇧🇷','德国':'🇩🇪','法国':'🇫🇷','日本':'🇯🇵','韩国':'🇰🇷','中国':'🇨🇳','印度尼西亚':'🇮🇩','墨西哥':'🇲🇽','巴基斯坦':'🇵🇰','越南':'🇻🇳','马来西亚':'🇲🇾','泰国':'🇹🇭','沙特阿拉伯':'🇸🇦','土耳其':'🇹🇷','尼日利亚':'🇳🇬','埃及':'🇪🇬','阿根廷':'🇦🇷','哥伦比亚':'🇨🇴'}[c.country||c.name||'']||'🌍';
      const name = c.country||c.name||'';
      return `<div style="display:flex;justify-content:space-between;align-items:center;padding:6px 0;border-bottom:1px solid #f1f5f9">
        <span style="font-size:13px">${flag} ${name}</span>
        <span style="color:#4f46e5;font-weight:600;font-size:13px">${fmt(val)}</span>
      </div>`;
    }).join('');

    const emergingList = m.emergingKeywords.slice(0,12).map(k=>{
      const kword = k.keyword||k;
      const vol = k.volume!=null ? ` <span style="color:#6b7280">${fmt(k.volume)}</span>` : '';
      const chg = k.change!=null ? ` ${pct(k.change)}` : '';
      return `<div style="padding:5px 0;border-bottom:1px solid #f0fdf4;font-size:13px"><span style="color:#166534">🚀 ${kword}</span>${vol}${chg}</div>`;
    }).join('');

    const decliningList = m.decliningKeywords.slice(0,12).map(k=>{
      const kword = k.keyword||k;
      const vol = k.volume!=null ? ` <span style="color:#6b7280">${fmt(k.volume)}</span>` : '';
      const chg = k.change!=null ? ` ${pct(k.change)}` : '';
      return `<div style="padding:5px 0;border-bottom:1px solid #fff1f2;font-size:13px"><span style="color:#991b1b">📉 ${kword}</span>${vol}${chg}</div>`;
    }).join('');

    return `
      <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:16px;margin-bottom:24px">
        <div style="background:linear-gradient(135deg,#eff6ff,#eef2ff);border-radius:12px;padding:18px">
          <div style="font-size:11px;color:#6b7280;margin-bottom:6px;text-transform:uppercase;letter-spacing:.5px">月搜索量</div>
          <div style="font-size:26px;font-weight:800;color:#1e293b">${fmt(m.thisMonthVolume)}</div>
          <div style="font-size:12px;margin-top:4px">环比 ${pct(m.volumeChangePct)}</div>
          <div style="font-size:11px;color:#94a3b8;margin-top:4px">上期: ${fmt(m.lastMonthVolume)}</div>
        </div>
        <div style="background:#f8fafc;border-radius:12px;padding:18px">
          <div style="font-size:11px;color:#6b7280;margin-bottom:10px;text-transform:uppercase;letter-spacing:.5px">前5国家</div>
          ${countries||'<span style="color:#999;font-size:13px">暂无</span>'}
        </div>
        <div style="background:#f8fafc;border-radius:12px;padding:18px">
          <div style="font-size:11px;color:#6b7280;margin-bottom:4px;text-transform:uppercase;letter-spacing:.5px">关键词趋势</div>
          <div style="display:flex;gap:12px;margin-top:8px">
            <div style="text-align:center"><div style="font-size:22px;font-weight:800;color:#16a34a">${m.emergingCount??'—'}</div><div style="font-size:11px;color:#6b7280">新兴</div></div>
            <div style="text-align:center"><div style="font-size:22px;font-weight:800;color:#dc2626">${m.decliningCount??'—'}</div><div style="font-size:11px;color:#6b7280">下滑</div></div>
          </div>
        </div>
      </div>
      ${emergingList||decliningList ? `
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:16px;margin-bottom:24px">
        ${emergingList ? `<div style="background:#f0fdf4;border-radius:12px;padding:16px"><div style="font-size:12px;font-weight:700;color:#166534;margin-bottom:10px">🚀 新兴关键词 Top 12</div>${emergingList}</div>` : '<div></div>'}
        ${decliningList ? `<div style="background:#fff1f2;border-radius:12px;padding:16px"><div style="font-size:12px;font-weight:700;color:#991b1b;margin-bottom:10px">📉 下滑关键词 Top 12</div>${decliningList}</div>` : '<div></div>'}
      </div>` : ''}`;
  }

  function aiSummaryBlock(text, label, month) {
    if (!text) return '';
    const html = mdToHtml(text);
    return `
      <div style="background:linear-gradient(135deg,#eff6ff,#f0fdf4);border:1px solid #bfdbfe;border-radius:12px;padding:20px;margin-bottom:24px">
        <div style="display:flex;align-items:center;gap:10px;margin-bottom:14px;flex-wrap:wrap">
          <span style="font-size:20px">🐋</span>
          <span style="font-weight:700;color:#1e40af;font-size:15px">${label}</span>
          <span style="font-size:11px;background:#dbeafe;color:#1d4ed8;padding:3px 10px;border-radius:20px;font-weight:500">AI 分析</span>
          ${month ? `<span style="font-size:11px;color:#94a3b8">· ${month}</span>` : ''}
        </div>
        <div style="font-size:13px;color:#1e293b;line-height:1.9"><p style="margin:8px 0">${html}</p></div>
      </div>`;
  }

  // Overview table
  const overviewRows = keywords.map(kw => {
    const rows = serpData[kw] || [];
    const m = marketData[kw];
    const top1 = rows[0];
    const top2 = rows[1];
    return `<tr style="border-bottom:1px solid #f1f5f9" onclick="switchTab(${keywords.indexOf(kw)+1})" style="cursor:pointer">
      <td style="padding:10px 12px;font-weight:600;cursor:pointer;color:#4f46e5;text-decoration:underline;text-underline-offset:2px" onclick="switchTab(${keywords.indexOf(kw)+1})">${kw}</td>
      <td style="padding:10px 12px;color:#6b7280;font-size:12px">${m?.month||'—'}</td>
      <td style="padding:10px 12px;text-align:right;font-weight:600">${fmt(m?.thisMonthVolume)}</td>
      <td style="padding:10px 12px;text-align:right">${m ? pct(m.volumeChangePct) : '—'}</td>
      <td style="padding:10px 12px;font-size:13px"><span style="font-weight:500">${top1?.domain||'—'}</span>${top1?.clicks ? ` <span style="color:#6b7280;font-size:12px">${fmt(top1.clicks)}</span>` : ''}</td>
      <td style="padding:10px 12px;font-size:12px;color:#6b7280">${top2?.domain||'—'}</td>
    </tr>`;
  }).join('');

  // Per-keyword tab contents
  const tabContents = ['overview', ...keywords].map((kw, i) => {
    if (i === 0) {
      const overallAI = cache['__overall__'] || '';
      return `<div id="tab-0" class="tab-panel">
        ${overallAI ? aiSummaryBlock(overallAI, '全局竞品分析总结', '') : ''}
        <h3 style="font-size:15px;font-weight:700;margin:0 0 14px;color:#1e293b">各关键词概览</h3>
        <div style="overflow-x:auto">
        <table style="width:100%;border-collapse:collapse;font-size:13px">
          <thead><tr style="background:#f8fafc;border-bottom:2px solid #e2e8f0">
            <th style="padding:10px 12px;text-align:left;font-weight:600;color:#374151">关键词</th>
            <th style="padding:10px 12px;text-align:left;font-weight:600;color:#374151">数据月份</th>
            <th style="padding:10px 12px;text-align:right;font-weight:600;color:#374151">月搜索量</th>
            <th style="padding:10px 12px;text-align:right;font-weight:600;color:#374151">环比</th>
            <th style="padding:10px 12px;text-align:left;font-weight:600;color:#374151">SERP #1</th>
            <th style="padding:10px 12px;text-align:left;font-weight:600;color:#374151">SERP #2</th>
          </tr></thead>
          <tbody>${overviewRows}</tbody>
        </table></div>
      </div>`;
    }
    const ai = cache[kw];
    const m = marketData[kw];
    return `<div id="tab-${i}" class="tab-panel" style="display:none">
      ${ai ? aiSummaryBlock(typeof ai==='string'?ai:ai.summary||ai.text||'', `「${kw}」竞争格局分析`, m?.month||'') : ''}
      <h3 style="font-size:15px;font-weight:700;margin:0 0 14px;color:#1e293b">市场搜索数据</h3>
      ${marketSection(kw)}
      <h3 style="font-size:15px;font-weight:700;margin:24px 0 14px;color:#1e293b">SERP 竞品排名详情</h3>
      ${serpTable(serpData[kw])}
    </div>`;
  }).join('');

  const tabBtns = ['整体视图', ...keywords].map((label, i) =>
    `<button onclick="switchTab(${i})" id="btn-${i}" class="tab-btn">${label}</button>`
  ).join('');

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Lynote 市场需求分析 ${exportDate}</title>
<style>
*{box-sizing:border-box;margin:0;padding:0}
body{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif;background:#f1f5f9;color:#1e293b;padding:24px 16px}
.wrap{max-width:1000px;margin:0 auto}
.card{background:#fff;border-radius:16px;padding:28px;box-shadow:0 1px 6px rgba(0,0,0,.07);margin-bottom:20px}
.tab-bar{display:flex;gap:8px;flex-wrap:wrap;margin-bottom:24px;padding-bottom:20px;border-bottom:2px solid #f1f5f9}
.tab-btn{padding:7px 16px;border:1.5px solid #e2e8f0;border-radius:20px;background:#fff;font-size:13px;cursor:pointer;white-space:nowrap;transition:all .15s;color:#475569;font-family:inherit}
.tab-btn:hover{border-color:#818cf8;color:#4f46e5;background:#eef2ff}
.tab-btn.active{background:#4f46e5;border-color:#4f46e5;color:#fff;font-weight:600;box-shadow:0 2px 8px rgba(79,70,229,.3)}
code{font-family:'SF Mono',Monaco,monospace}
@media(max-width:640px){.card{padding:16px}.tab-btn{font-size:12px;padding:5px 11px}}
</style>
</head>
<body>
<div class="wrap">
  <div style="display:flex;align-items:flex-start;justify-content:space-between;margin-bottom:20px;gap:12px;flex-wrap:wrap">
    <div>
      <div style="display:flex;align-items:center;gap:10px;margin-bottom:6px">
        <span style="font-size:28px">📊</span>
        <h1 style="font-size:24px;font-weight:800;color:#1e293b">Lynote 市场需求分析</h1>
      </div>
      <div style="font-size:13px;color:#94a3b8">导出日期: ${exportDate} &nbsp;·&nbsp; 数据来源: SimilarWeb SERP + 飞书</div>
    </div>
    <div style="font-size:12px;color:#94a3b8;background:#f1f5f9;padding:8px 14px;border-radius:10px;white-space:nowrap;align-self:flex-start">🔒 仅供内部参考</div>
  </div>

  <div class="card">
    <div class="tab-bar">${tabBtns}</div>
    ${tabContents}
  </div>
</div>

<script>
function switchTab(i) {
  document.querySelectorAll('.tab-panel').forEach(p=>p.style.display='none');
  document.querySelectorAll('.tab-btn').forEach(b=>b.classList.remove('active'));
  document.getElementById('tab-'+i).style.display='block';
  document.getElementById('btn-'+i).classList.add('active');
  window.scrollTo({top:0,behavior:'smooth'});
}
</script>
</body>
</html>`;
}

main().catch(e => { console.error('❌', e.message); process.exit(1); });
