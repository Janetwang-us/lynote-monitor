const http = require('http');
const fs = require('fs');
const path = require('path');
const axios = require('axios');
require('dotenv').config();

const PORT = 3456;
const CACHE_FILE = path.join(__dirname, 'ai-cache.json');

function loadCache() {
  try { return JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8')); } catch(e) { return {}; }
}
function saveCache(cache) {
  try { fs.writeFileSync(CACHE_FILE, JSON.stringify(cache, null, 2)); } catch(e) {}
}
const KEYWORDS = ['ai detector','humanize ai','youtube transcript','youtube video summarizer','note ai','compress image','compress pdf','video to text','audio to text'];

// ── Feishu helpers ─────────────────────────────────────────────────
async function getFeishuToken(appId, appSecret) {
  const res = await axios.post('https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal',
    { app_id: appId, app_secret: appSecret });
  if (res.data.code !== 0) throw new Error('飞书 token 失败: ' + res.data.msg);
  return res.data.tenant_access_token;
}

async function fetchAllRecords(token, baseToken, tableId) {
  const all = [];
  let pageToken = '';
  do {
    const url = `https://open.feishu.cn/open-apis/bitable/v1/apps/${baseToken}/tables/${tableId}/records`
      + `?page_size=500${pageToken ? '&page_token=' + pageToken : ''}`;
    const res = await axios.get(url, { headers: { Authorization: 'Bearer ' + token } });
    if (res.data.code !== 0) throw new Error('获取记录失败: ' + res.data.msg);
    all.push(...(res.data.data.items || []));
    pageToken = res.data.data.has_more ? res.data.data.page_token : '';
  } while (pageToken);
  return all;
}

// ── request body helper ────────────────────────────────────────────
function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', c => body += c);
    req.on('end', () => { try { resolve(JSON.parse(body || '{}')); } catch(e) { resolve({}); } });
    req.on('error', reject);
  });
}

function send(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' });
  res.end(body);
}

// ── HTTP server ────────────────────────────────────────────────────
const server = http.createServer(async (req, res) => {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type' });
    return res.end();
  }

  if (req.url === '/' || req.url === '/index.html') {
    const html = fs.readFileSync(path.join(__dirname, 'dashboard.html'), 'utf8')
      .replace('__APP_ID__', process.env.FEISHU_APP_ID || '')
      .replace('__APP_SECRET__', process.env.FEISHU_APP_SECRET || '')
      .replace('__BASE_TOKEN__', process.env.FEISHU_BASE_TOKEN || '')
      .replace('__TABLE_ID__', process.env.FEISHU_TABLE_ID || '')
      .replace('__MARKET_TABLE_ID__', process.env.FEISHU_MARKET_TABLE_ID || '');
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end(html);
  }

  if (req.url === '/api/data' && req.method === 'POST') {
    try {
      const { appId, appSecret, baseToken, tableId } = await readBody(req);
      const token = await getFeishuToken(
        appId || process.env.FEISHU_APP_ID,
        appSecret || process.env.FEISHU_APP_SECRET
      );
      const items = await fetchAllRecords(
        token,
        baseToken || process.env.FEISHU_BASE_TOKEN,
        tableId || process.env.FEISHU_TABLE_ID
      );

      const grouped = {};
      KEYWORDS.forEach(k => grouped[k] = []);
      for (const item of items) {
        const f = item.fields;
        const kw = f['关键词'];
        if (!grouped[kw]) continue;
        grouped[kw].push({
          rank:    f['排名'],
          domain:  f['域'] || '',
          clicks:  f['域名搜索点击次数'] || 0,
          change:  f['更改（%）'] ?? f['更改'] ?? null,
          topUrl:  f['排名最高的网址'] || '',
          month:   f['月份'] || '',
        });
      }
      // 每个关键词只保留最新月份的记录（飞书里历史月份数据不删，但只展示最新）
      const MONTH_IDX = {january:1,february:2,march:3,april:4,may:5,june:6,july:7,august:8,september:9,october:10,november:11,december:12};
      function monthToNum(m) {
        // 格式如 "June 2026 全球" → 202606
        const parts = m.toLowerCase().split(' ');
        const mo = MONTH_IDX[parts[0]] || 0;
        const yr = parseInt(parts[1]) || 0;
        return yr * 100 + mo;
      }
      for (const kw of Object.keys(grouped)) {
        const records = grouped[kw];
        if (records.length === 0) continue;
        const months = [...new Set(records.map(r => r.month))].sort((a, b) => monthToNum(a) - monthToNum(b));
        const latestMonth = months[months.length - 1];
        grouped[kw] = records.filter(r => r.month === latestMonth);
      }
      return send(res, 200, { data: grouped, summaries: loadCache() });
    } catch (e) {
      return send(res, 500, { error: e.message });
    }
  }

  if (req.url === '/api/market' && req.method === 'POST') {
    try {
      const { appId, appSecret, baseToken, marketTableId } = await readBody(req);
      const token = await getFeishuToken(
        appId || process.env.FEISHU_APP_ID,
        appSecret || process.env.FEISHU_APP_SECRET
      );
      const items = await fetchAllRecords(
        token,
        baseToken || process.env.FEISHU_BASE_TOKEN,
        marketTableId || process.env.FEISHU_MARKET_TABLE_ID
      );
      function safeJSON(v) { try { return v ? JSON.parse(v) : []; } catch(e) { return []; } }
      const marketData = {};
      for (const item of items) {
        const f = item.fields;
        const kw = f['关键词'];
        if (!kw) continue;
        // 有多条时取搜索量最新的（非null优先）
        const prev = marketData[kw];
        if (prev && (prev.thisMonthVolume != null) && f['本月搜索量'] == null) continue;
        marketData[kw] = {
          month:            f['月份'] || '',
          lastMonthVolume:  f['上月搜索量'] ?? null,
          thisMonthVolume:  f['本月搜索量'] ?? null,
          volumeChangePct:  f['环比变化%'] ?? null,
          top5Countries:    safeJSON(f['前5国家JSON']),
          emergingCount:    f['新兴关键词数'] ?? null,
          decliningCount:   f['下滑关键词数'] ?? null,
          emergingKeywords: safeJSON(f['新兴关键词详细JSON']),
          decliningKeywords:safeJSON(f['下滑关键词详细JSON']),
          mainKeywords:     safeJSON(f['主关键词列表JSON']),
        };
      }
      return send(res, 200, { data: marketData });
    } catch(e) {
      return send(res, 500, { error: e.message });
    }
  }

  if (req.url === '/api/summary' && req.method === 'POST') {
    try {
      const { keyword, tableText, fullPrompt, dataMonth } = await readBody(req);
      const key = process.env.OPENAI_API_KEY;
      const base = (process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/$/, '');
      if (!key) throw new Error('缺少 OPENAI_API_KEY');

      const prompt = fullPrompt || `你是一位 SEO 竞品分析专家。以下是关键词「${keyword}」在 SimilarWeb 的 SERP 竞品数据（May 2026，全球）：\n\n${tableText}\n\n请用中文简洁分析（200字以内）：\n1. 谁是当前流量最强的竞品？\n2. 哪些网站在快速增长（潜在威胁）？\n3. 哪些网站在明显下滑（机会窗口）？\n4. 对 Lynote 有什么竞争启示？`;

      const aiRes = await axios.post(base + '/chat/completions', {
        model: 'gemini-3.7-flash',
        max_tokens: 8000,
        stream: false,
        messages: [{ role: 'user', content: prompt }],
      }, {
        headers: { 'Authorization': 'Bearer ' + key, 'Content-Type': 'application/json' },
        responseType: 'text',
        transformResponse: [d => d],
        timeout: 120000,
      });

      const raw = aiRes.data || '';
      let summary;
      if (typeof raw === 'string' && raw.includes('data:')) {
        summary = raw.split('\n')
          .filter(l => l.startsWith('data: ') && l.trim() !== 'data: [DONE]')
          .map(l => { try { return JSON.parse(l.slice(6)); } catch(e) { return null; } })
          .filter(Boolean)
          .flatMap(c => c.choices || [])
          .map(c => c.delta?.content || '')
          .join('') || '无结果';
      } else {
        const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
        summary = parsed.choices?.[0]?.message?.content?.trim() || '无结果';
      }
      const cache = loadCache();
      cache[keyword] = summary;
      if (dataMonth) { cache.__months__ = cache.__months__ || {}; cache.__months__[keyword] = dataMonth; }
      saveCache(cache);
      return send(res, 200, { summary });
    } catch (e) {
      console.error('[/api/summary 错误]', e.constructor.name, e.message, e.stack?.split('\n')[1]);
      const msg = e.response?.data?.error?.message || e.message || String(e);
      return send(res, 500, { error: msg });
    }
  }

  if (req.url === '/api/cp-history' && req.method === 'GET') {
    try {
      const tableId = process.env.FEISHU_CP_HISTORY_TABLE_ID;
      if (!tableId) return send(res, 200, { data: {} });
      const token = await getFeishuToken(process.env.FEISHU_APP_ID, process.env.FEISHU_APP_SECRET);
      const items = await fetchAllRecords(token, process.env.FEISHU_BASE_TOKEN, tableId);
      const grouped = {};
      for (const item of items) {
        const f = item.fields;
        const domain = f['域名'] || '';
        const month = f['月份'] || '';
        if (!domain || !month) continue;
        if (!grouped[domain]) grouped[domain] = {};
        grouped[domain][month] = {
          aiText:     f['AI分析'] || '',
          currTraffic:f['当期流量'] || 0,
          prevTraffic:f['上期流量'] || 0,
          changePct:  f['变化幅度%'] ?? null,
          newPages:   f['新增页面数'] ?? null,
          dataPeriod: f['数据周期'] || '',
          savedAt:    f['保存时间'] || '',
        };
      }
      return send(res, 200, { data: grouped });
    } catch(e) { return send(res, 500, { error: e.message }); }
  }

  if (req.url === '/api/cp-history' && req.method === 'POST') {
    try {
      const tableId = process.env.FEISHU_CP_HISTORY_TABLE_ID;
      if (!tableId) return send(res, 200, { ok: true, skipped: true });
      const { domain, month, aiText, currTraffic, prevTraffic, changePct, newPages, dataPeriod } = await readBody(req);
      const token = await getFeishuToken(process.env.FEISHU_APP_ID, process.env.FEISHU_APP_SECRET);
      const base = process.env.FEISHU_BASE_TOKEN;
      const savedAt = new Date().toISOString().slice(0, 19).replace('T', ' ');
      const fields = {
        '域名': domain, '月份': month, 'AI分析': aiText,
        '当期流量': currTraffic || 0, '上期流量': prevTraffic || 0,
        '变化幅度%': changePct ?? 0, '新增页面数': newPages || 0,
        '数据周期': dataPeriod || '', '保存时间': savedAt,
      };
      const filter = `AND(CurrentValue.[域名]="${domain}",CurrentValue.[月份]="${month}")`;
      const listRes = await axios.get(
        `https://open.feishu.cn/open-apis/bitable/v1/apps/${base}/tables/${tableId}/records`,
        { headers: { Authorization: 'Bearer ' + token }, params: { filter, page_size: 5 } }
      );
      const existing = listRes.data.data?.items || [];
      if (existing.length > 0) {
        const [first, ...rest] = existing;
        await axios.put(
          `https://open.feishu.cn/open-apis/bitable/v1/apps/${base}/tables/${tableId}/records/${first.record_id}`,
          { fields }, { headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' } }
        );
        for (const r of rest) {
          await axios.delete(
            `https://open.feishu.cn/open-apis/bitable/v1/apps/${base}/tables/${tableId}/records/${r.record_id}`,
            { headers: { Authorization: 'Bearer ' + token } }
          );
        }
      } else {
        await axios.post(
          `https://open.feishu.cn/open-apis/bitable/v1/apps/${base}/tables/${tableId}/records`,
          { fields }, { headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' } }
        );
      }
      return send(res, 200, { ok: true });
    } catch(e) { return send(res, 500, { error: e.message }); }
  }

  // 截图静态文件服务
  if (req.url.startsWith('/screenshots/') && req.method === 'GET') {
    const filename = path.basename(req.url.replace('/screenshots/', ''));
    const filepath = path.join(__dirname, 'screenshots', filename);
    if (fs.existsSync(filepath)) {
      res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'max-age=86400' });
      return res.end(fs.readFileSync(filepath));
    }
    res.writeHead(404); return res.end();
  }

  if (req.url === '/api/cp-backup-save' && req.method === 'POST') {
    let body = '';
    req.on('data', chunk => body += chunk);
    req.on('end', () => {
      try {
        const dataDir = path.join(__dirname, 'data');
        if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir);
        fs.writeFileSync(path.join(dataDir, 'cp-backup.json'), body);
        send(res, 200, { ok: true });
      } catch(e) {
        send(res, 500, { error: e.message });
      }
    });
    return;
  }

  if (req.url === '/api/pricing' && req.method === 'GET') {
    try {
      const token = await getFeishuToken(process.env.FEISHU_APP_ID, process.env.FEISHU_APP_SECRET);
      const items = await fetchAllRecords(token, process.env.FEISHU_BASE_TOKEN, 'tbl47VsO9mDofco2');
      const pricing = items
        .map(item => {
          const f = item.fields;
          return {
            domain:             String(f['域名']        || '').trim(),
            status:             String(f['状态']        || ''),
            pricingUrl:         String(f['定价页URL']   || ''),
            overview:           String(f['套餐概览']    || ''),
            individualMonthly:  String(f['个人月付价']  || ''),
            individualYearly:   String(f['个人年付价']  || ''),
            individualFeatures: String(f['个人版权益']  || ''),
            minPrice:           String(f['最低月价']    || ''),
            currency:           String(f['货币单位']    || ''),
            priceChange:        String(f['价格变动']    || ''),
            detailJson:         String(f['定价详情JSON'] || ''),
            scrapeDate:         f['抓取日期']     || null,
            lastScrapeDate:     f['上次抓取日期'] || null,
          };
        })
        .filter(r => r.domain && r.status.includes('有定价页'));
      return send(res, 200, { data: pricing });
    } catch(e) {
      return send(res, 500, { error: e.message });
    }
  }

  res.writeHead(404);
  res.end('Not found');
});

server.listen(PORT, () => {
  console.log('✅ 看板已启动: http://localhost:' + PORT);
  console.log('   在浏览器打开上面的地址即可');
});
