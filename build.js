/**
 * build.js — 数据内嵌构建脚本
 *
 * 做什么：从飞书读取最新数据，嵌入到 dashboard.html 里，
 *         让 GitHub Pages 版本打开即看到数据，不需要填任何凭据。
 * 怎么用：node build.js（deploy.sh 会自动调用，不需要手动运行）
 * 凭据来源：.env 文件（不会推送到 GitHub）
 */

require('dotenv').config();
const axios = require('axios');
const fs    = require('fs');
const path  = require('path');

const KEYWORDS = [
  'ai detector','humanize ai','youtube transcript','youtube video summarizer',
  'note ai','compress image','compress pdf','video to text','audio to text'
];

// ── 飞书工具函数 ────────────────────────────────────────────────────────────

async function getFeishuToken() {
  const res = await axios.post(
    'https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal',
    { app_id: process.env.FEISHU_APP_ID, app_secret: process.env.FEISHU_APP_SECRET }
  );
  if (res.data.code !== 0) throw new Error('飞书授权失败: ' + res.data.msg);
  return res.data.tenant_access_token;
}

async function fetchAllRecords(token, tableId) {
  const baseToken = process.env.FEISHU_BASE_TOKEN;
  const all = [];
  let pageToken = '';
  do {
    const url = `https://open.feishu.cn/open-apis/bitable/v1/apps/${baseToken}/tables/${tableId}/records`
      + `?page_size=500${pageToken ? '&page_token=' + pageToken : ''}`;
    const res = await axios.get(url, { headers: { Authorization: 'Bearer ' + token } });
    if (res.data.code !== 0) throw new Error('读取表格失败: ' + res.data.msg);
    all.push(...(res.data.data.items || []));
    pageToken = res.data.data.has_more ? res.data.data.page_token : '';
  } while (pageToken);
  return all;
}

// ── 主流程 ──────────────────────────────────────────────────────────────────

async function build() {
  if (!process.env.FEISHU_APP_ID || !process.env.FEISHU_APP_SECRET) {
    throw new Error('缺少 FEISHU_APP_ID 或 FEISHU_APP_SECRET，请检查 .env 文件');
  }

  console.log('🔄 正在连接飞书...');
  const token = await getFeishuToken();
  console.log('✅ 飞书授权成功');

  console.log('🔄 正在并行读取三张表...');
  const [serpItems, marketItems, pricingItems] = await Promise.all([
    fetchAllRecords(token, process.env.FEISHU_TABLE_ID),
    fetchAllRecords(token, process.env.FEISHU_MARKET_TABLE_ID),
    fetchAllRecords(token, 'tbl47VsO9mDofco2'), // 定价表（固定 ID）
  ]);

  // 处理 SERP 关键词排名数据
  const allData = {};
  KEYWORDS.forEach(k => allData[k] = []);
  for (const item of serpItems) {
    const f = item.fields;
    const kw = f['关键词'];
    if (!allData[kw]) continue;
    allData[kw].push({
      rank:   f['排名'],
      domain: f['域'] || '',
      clicks: f['域名搜索点击次数'] || 0,
      change: f['更改（%）'] ?? f['更改'] ?? null,
      topUrl: f['排名最高的网址'] || '',
      month:  f['月份'] || '',
    });
  }
  // 每个关键词只保留最新月份的记录
  const MONTH_IDX = {january:1,february:2,march:3,april:4,may:5,june:6,july:7,august:8,september:9,october:10,november:11,december:12};
  function monthToNum(m) {
    const parts = m.toLowerCase().split(' ');
    return (parseInt(parts[1]) || 0) * 100 + (MONTH_IDX[parts[0]] || 0);
  }
  for (const kw of Object.keys(allData)) {
    const records = allData[kw];
    if (records.length === 0) continue;
    const months = [...new Set(records.map(r => r.month))].sort((a, b) => monthToNum(a) - monthToNum(b));
    const latestMonth = months[months.length - 1];
    allData[kw] = records.filter(r => r.month === latestMonth);
  }
  console.log('✅ SERP 排名数据：' + serpItems.length + ' 条原始，保留最新月份');

  // 处理市场搜索量数据
  function safeJSON(v) { try { return v ? JSON.parse(v) : []; } catch(e) { return []; } }
  const marketData = {};
  for (const item of marketItems) {
    const f = item.fields;
    const kw = f['关键词'];
    if (!kw) continue;
    const prev = marketData[kw];
    if (prev && prev.thisMonthVolume != null && f['本月搜索量'] == null) continue;
    marketData[kw] = {
      month:             f['月份'] || '',
      lastMonthVolume:   f['上月搜索量']          ?? null,
      thisMonthVolume:   f['本月搜索量']          ?? null,
      volumeChangePct:   f['环比变化%']           ?? null,
      top5Countries:     safeJSON(f['前5国家JSON']),
      emergingCount:     f['新兴关键词数']         ?? null,
      decliningCount:    f['下滑关键词数']         ?? null,
      emergingKeywords:  safeJSON(f['新兴关键词详细JSON']),
      decliningKeywords: safeJSON(f['下滑关键词详细JSON']),
      mainKeywords:      safeJSON(f['主关键词列表JSON']),
    };
  }
  console.log('✅ 市场搜索量数据：' + marketItems.length + ' 条');

  // 处理定价数据
  const pricingData = pricingItems
    .map(item => {
      const f = item.fields;
      return {
        domain:             String(f['域名']         || '').trim(),
        status:             String(f['状态']         || ''),
        pricingUrl:         String(f['定价页URL']    || ''),
        overview:           String(f['套餐概览']     || ''),
        individualMonthly:  String(f['个人月付价']   || ''),
        individualYearly:   String(f['个人年付价']   || ''),
        individualFeatures: String(f['个人版权益']   || ''),
        minPrice:           String(f['最低月价']     || ''),
        currency:           String(f['货币单位']     || ''),
        priceChange:        String(f['价格变动']     || ''),
        detailJson:         String(f['定价详情JSON'] || ''),
        scrapeDate:         f['抓取日期']            || null,
        lastScrapeDate:     f['上次抓取日期']        || null,
      };
    })
    .filter(r => r.domain && r.status.includes('有定价页'));
  console.log('✅ 定价数据：' + pricingData.length + ' 条');

  // 读取本地 AI 摘要缓存
  let summaries = {};
  try {
    summaries = JSON.parse(fs.readFileSync(path.join(__dirname, 'ai-cache.json'), 'utf8'));
    console.log('✅ AI 摘要缓存：' + Object.keys(summaries).length + ' 条');
  } catch(e) {
    console.log('ℹ️  未找到 AI 摘要缓存，跳过');
  }

  // 把数据嵌入 dashboard.html
  const buildTime = new Date().toISOString();
  const embeddedData = { allData, marketData, pricingData, summaries, buildTime };
  const dataBlock = `/* BUILD_DATA_START */\nvar EMBEDDED_FEISHU_DATA = ${JSON.stringify(embeddedData)};\n/* BUILD_DATA_END */`;

  let html = fs.readFileSync(path.join(__dirname, 'dashboard.html'), 'utf8');
  const newHtml = html.replace(/\/\* BUILD_DATA_START \*\/[\s\S]*?\/\* BUILD_DATA_END \*\//, dataBlock);

  if (newHtml === html) {
    throw new Error('dashboard.html 中找不到 BUILD_DATA_START/END 标记，请检查文件');
  }

  fs.writeFileSync(path.join(__dirname, 'dashboard.html'), newHtml);

  const sizeKB = Math.round(Buffer.byteLength(JSON.stringify(embeddedData)) / 1024);
  console.log(`✅ 数据已嵌入 dashboard.html（${sizeKB} KB），构建时间：${buildTime.slice(0,19).replace('T',' ')}`);
}

build().catch(e => {
  console.error('❌ 构建失败：' + e.message);
  process.exit(1);
});
