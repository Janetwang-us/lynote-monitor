'use strict';
const { chromium } = require('playwright');
const axios = require('axios');
const fs   = require('fs');
const path = require('path');
require('dotenv').config();

// 截图保存目录（供 dashboard 展示）
const SHOT_DIR = path.join(__dirname, 'screenshots');
fs.mkdirSync(SHOT_DIR, { recursive: true });

// ── 配置 ──────────────────────────────────────────────────────────
const CDP_URL  = 'http://127.0.0.1:9222';
const BASE     = process.env.FEISHU_BASE_TOKEN;
const TABLE_ID = 'tbl47VsO9mDofco2'; // 竞品价格监控（直接在这里加列）
const PG_TIMEOUT = 60000;
const WAIT_MS    = 2000;

// ── 新增字段定义 ──────────────────────────────────────────────────
const NEW_FIELDS = [
  { field_name: '套餐概览',    type: 1 },
  { field_name: '个人月付价',  type: 1 }, // 个人版 按月付时每月价格，如 "Free $0 | Plus $16.99"
  { field_name: '个人年付价',  type: 1 }, // 个人版 按年付时折合每月价格，如 "Free $0 | Plus $13.99"
  { field_name: '个人版权益',  type: 1 }, // 各套餐核心权益摘要
  { field_name: '最低月价',    type: 1 },
  { field_name: '货币单位',    type: 1 },
  { field_name: '定价详情JSON', type: 1 },
  { field_name: '价格变动',    type: 1 },
  { field_name: '抓取日期',    type: 5 },
  { field_name: '上次抓取日期', type: 5 },
];

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

// 有 OPENAI_API_KEY 则启用截图+视觉提取（更准确）
const USE_VISION = !!(process.env.OPENAI_API_KEY);
const VISION_MODEL = process.env.VISION_MODEL || 'gpt-4o';

// 滚动到定价区域并截取含所有套餐卡片的区域
async function capturePricingSection(page) {
  // 找到套餐卡片并滚动到可见区域
  await page.evaluate(() => {
    const sels = [
      '[class*="pricing-plan"]', '[class*="plan-card"]', '[class*="price-card"]',
      '[class*="tier"]', '[class*="pricing"]', '[id*="pricing"]',
    ];
    for (const sel of sels) {
      const el = document.querySelector(sel);
      if (el) { el.scrollIntoView({ block: 'start', behavior: 'instant' }); return; }
    }
    window.scrollBy(0, 300);
  });
  await sleep(600);
  const scrollY = await page.evaluate(() => window.scrollY);
  const vpW     = await page.evaluate(() => window.innerWidth);
  const pageH   = await page.evaluate(() => document.documentElement.scrollHeight);
  const clipW   = Math.min(vpW || 1280, 1400);
  const clipH   = Math.min(1600, Math.max(0, pageH - scrollY));
  if (clipW <= 0 || clipH <= 0) {
    return page.screenshot({ type: 'jpeg', quality: 65 });
  }
  try {
    return await page.screenshot({
      type: 'jpeg', quality: 65,
      clip: { x: 0, y: scrollY, width: clipW, height: clipH },
    });
  } catch (e) {
    return page.screenshot({ type: 'jpeg', quality: 65 });
  }
}

// 解析 SSE 流式响应（部分 API 代理强制返回 stream 格式）
function parseAPIContent(rawData) {
  if (typeof rawData === 'object' && rawData !== null) {
    // 标准 JSON 响应
    return rawData.choices?.[0]?.message?.content || '';
  }
  if (typeof rawData !== 'string') return '';
  // SSE 流式：拼接所有 delta.content
  let content = '';
  for (const line of rawData.split('\n')) {
    if (!line.startsWith('data: ') || line === 'data: [DONE]') continue;
    try {
      const chunk = JSON.parse(line.slice(6));
      content += chunk.choices?.[0]?.delta?.content || '';
    } catch {}
  }
  return content;
}

// 用 OpenAI Vision 从截图提取定价信息
async function extractWithVision(monthlyBuf, yearlyBuf) {
  const key  = process.env.OPENAI_API_KEY;
  const base = (process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/$/, '');

  const context = monthlyBuf && yearlyBuf
    ? '图1是月付定价截图，图2是年付定价截图（折合每月价格）。'
    : '';

  const imgContent = [monthlyBuf, yearlyBuf].filter(Boolean).map(buf => ({
    type: 'image_url',
    image_url: { url: `data:image/jpeg;base64,${buf.toString('base64')}`, detail: 'high' },
  }));

  const res = await axios.post(base + '/chat/completions', {
    model: VISION_MODEL,
    max_tokens: 2000,
    messages: [{
      role: 'user',
      content: [
        ...imgContent,
        {
          type: 'text',
          text: `${context}提取此定价页中所有面向个人用户的套餐（包括 Free/Lite/Pro/Plus/Personal/Max 等各档次个人套餐；仅跳过明确需要多个座位/seats 的团队或企业专属方案）。

对每个套餐返回：
- name: 套餐名称（如 Free / Pro / Personal）
- monthlyPrice: 按月付时每月价格（如"$9.99"），不存在则为""
- yearlyPrice: 按年付时折合每月价格（如"$4.99"），不存在则为""
- features: 该套餐的所有功能/权益文字（字符串数组，尽量完整，不要包含价格数字）

只返回有效JSON，不要加代码块 markdown：
{"plans":[{"name":"...","monthlyPrice":"...","yearlyPrice":"...","features":["..."]}]}`,
        },
      ],
    }],
  }, {
    headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
    responseType: 'text', // 兼容 SSE 流式代理
  });

  const text = parseAPIContent(res.data);
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) throw new Error('Vision 未返回 JSON: ' + text.slice(0, 200));
  const data = JSON.parse(m[0]);
  const sym = (s) => (s || '').startsWith('€') ? 'EUR' : (s || '').startsWith('£') ? 'GBP' : 'USD';
  return (data.plans || []).map(p => ({
    name:         String(p.name || 'Unknown').trim(),
    monthlyPrice: String(p.monthlyPrice || '').trim(),
    yearlyPrice:  String(p.yearlyPrice  || '').trim(),
    features:     Array.isArray(p.features) ? p.features.map(f => String(f).trim()).filter(Boolean) : [],
    currency:     sym(p.monthlyPrice || p.yearlyPrice),
  }));
}

// ── 飞书 helpers ──────────────────────────────────────────────────
async function getToken() {
  const res = await axios.post(
    'https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal',
    { app_id: process.env.FEISHU_APP_ID, app_secret: process.env.FEISHU_APP_SECRET }
  );
  if (res.data.code !== 0) throw new Error('飞书 token 失败: ' + res.data.msg);
  return res.data.tenant_access_token;
}

async function ensureFields(token) {
  const res = await axios.get(
    `https://open.feishu.cn/open-apis/bitable/v1/apps/${BASE}/tables/${TABLE_ID}/fields?page_size=100`,
    { headers: { Authorization: 'Bearer ' + token } }
  );
  if (res.data.code !== 0) throw new Error('获取字段失败: ' + res.data.msg);
  const existing = new Set((res.data.data?.items || []).map(f => f.field_name));
  let created = 0;
  for (const f of NEW_FIELDS) {
    if (existing.has(f.field_name)) continue;
    try {
      const r = await axios.post(
        `https://open.feishu.cn/open-apis/bitable/v1/apps/${BASE}/tables/${TABLE_ID}/fields`,
        f,
        { headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' } }
      );
      if (r.data.code !== 0) throw new Error(r.data.msg);
      created++;
      console.log(`  + 新建字段「${f.field_name}」`);
    } catch (e) {
      console.warn(`  ⚠️  字段「${f.field_name}」创建失败（可手动添加）: ${e.message}`);
    }
  }
  if (!created) console.log('  ✓ 字段已就绪');
}

// 读取所有记录，返回 Map<domain, { record_id, pricingUrl, existingJson }>
async function loadRecordMap(token) {
  const map = new Map();
  let pageToken = '';
  do {
    const url = `https://open.feishu.cn/open-apis/bitable/v1/apps/${BASE}/tables/${TABLE_ID}/records`
      + `?page_size=500${pageToken ? '&page_token=' + pageToken : ''}`;
    const res = await axios.get(url, { headers: { Authorization: 'Bearer ' + token } });
    if (res.data.code !== 0) throw new Error('读取记录失败: ' + res.data.msg);
    for (const item of res.data.data?.items || []) {
      const f = item.fields;
      const domain = String(f['域名'] || '').trim();
      const pricingUrl = String(f['定价页URL'] || '').trim();
      const status = String(f['状态'] || '');
      if (domain && (status.includes('有定价页') || status.includes('✅')) && pricingUrl) {
        map.set(domain, {
          record_id:      item.record_id,
          pricingUrl,
          existingJson:   String(f['定价详情JSON'] || ''),
          lastScrapeDate: f['抓取日期'] || null,
        });
      }
    }
    pageToken = res.data.data?.has_more ? res.data.data.page_token : '';
  } while (pageToken);
  return map;
}

// 对比新旧套餐，返回变动摘要字符串，无变化返回 ''
// 套餐名标准化：去掉 Plan/Tier/Subscription 等后缀，统一小写，用于比较
function normPlanName(name) {
  return (name || '').toLowerCase()
    .replace(/\b(plan|tier|subscription|package|license)\b/g, '')
    .replace(/[^a-z0-9一-鿿]/g, ' ')
    .replace(/\s+/g, ' ').trim();
}

function detectChanges(oldJson, newPlans) {
  if (!oldJson) return '';
  let oldPlans;
  try { oldPlans = JSON.parse(oldJson); } catch { return ''; }
  if (!Array.isArray(oldPlans) || !oldPlans.length) return '';

  // 只比较价格数字，忽略套餐名新增/下架（LLM提取名称不稳定，易产生假阳性）
  // 策略：把所有旧价格和新价格分别提取成数字集合，对比是否有涨价/降价
  const changes = [];

  const extractPrices = (plans) => {
    const monthly = [], yearly = [];
    for (const p of plans) {
      const mp = parseFloat((p.monthlyPrice || '').replace(/[^0-9.]/g, ''));
      const yp = parseFloat((p.yearlyPrice  || '').replace(/[^0-9.]/g, ''));
      if (!isNaN(mp) && mp > 0) monthly.push({ name: p.name, price: mp });
      if (!isNaN(yp) && yp > 0) yearly.push({ name: p.name, price: yp });
    }
    return { monthly, yearly };
  };

  const oldPrices = extractPrices(oldPlans);
  const newPrices = extractPrices(newPlans);

  // 按名称标准化匹配，只比较有对应旧价格的套餐
  const oldMap = Object.fromEntries(oldPlans.map(p => [normPlanName(p.name), p]));
  for (const newP of newPlans) {
    const key = normPlanName(newP.name);
    const oldP = oldMap[key];
    if (!oldP) continue; // 新增套餐不报警
    const fields = [['月付', 'monthlyPrice'], ['年付', 'yearlyPrice']];
    for (const [label, field] of fields) {
      const ov = (oldP[field] || '').trim(), nv = (newP[field] || '').trim();
      if (!ov || !nv || ov === nv) continue;
      const on = parseFloat(ov.replace(/[^0-9.]/g, ''));
      const nn = parseFloat(nv.replace(/[^0-9.]/g, ''));
      if (isNaN(on) || isNaN(nn) || Math.abs(on - nn) < 0.01) continue;
      const arrow = nn < on ? '🔽降价' : '🔺涨价';
      changes.push(`${arrow} ${newP.name}(${label}): ${ov}→${nv}`);
    }
  }

  // 最低价对比（兜底：如果套餐名完全变了，用最低价变动判断）
  if (!changes.length) {
    const oldMin = Math.min(...oldPrices.monthly.map(p => p.price), Infinity);
    const newMin = Math.min(...newPrices.monthly.map(p => p.price), Infinity);
    if (isFinite(oldMin) && isFinite(newMin) && Math.abs(oldMin - newMin) > 0.5) {
      const arrow = newMin < oldMin ? '🔽降价' : '🔺涨价';
      changes.push(`${arrow} 最低月付: $${oldMin}→$${newMin}`);
    }
  }

  return changes.join(' | ');
}

async function updateRecord(token, recordId, fields) {
  // null/undefined → 跳过（不改动该字段）；空字符串 '' → 主动清空
  const clean = Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== null && v !== undefined));
  const res = await axios.put(
    `https://open.feishu.cn/open-apis/bitable/v1/apps/${BASE}/tables/${TABLE_ID}/records/${recordId}`,
    { fields: clean },
    { headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' } }
  );
  if (res.data.code !== 0) throw new Error(`更新失败 code=${res.data.code}: ${res.data.msg}`);
}

// ── 浏览器 helpers ────────────────────────────────────────────────
async function connectBrowser(retries = 3) {
  for (let i = 0; i < retries; i++) {
    try {
      const b = await chromium.connectOverCDP(CDP_URL);
      console.log('✅ 已连接浏览器');
      return b;
    } catch (e) {
      console.log(`  连接失败 (${i + 1}/${retries}): ${e.message}`);
      if (i < retries - 1) await sleep(2000);
    }
  }
  throw new Error('无法连接浏览器 CDP，请确保 Chrome 已开启 --remote-debugging-port=9222');
}

const BLOCK_DOMAINS = ['facebook.com', 'connect.facebook.net', 'fbcdn.net', 'facebook.net'];

async function getIsolatedPage(browser) {
  const ctx = browser.contexts()[0] || await browser.newContext();
  const page = await ctx.newPage();
  await page.route('**/*', (route) => {
    const url = route.request().url();
    if (BLOCK_DOMAINS.some(d => url.includes(d))) return route.abort();
    return route.continue();
  });
  return { page, cleanup: async () => { try { await page.close(); } catch {} } };
}

// ── 页面交互 ─────────────────────────────────────────────────────
async function tryClickTab(page, keywords) {
  try {
    const clicked = await page.evaluate((kws) => {
      const els = [...document.querySelectorAll('button, [role="tab"], [role="radio"], label, a[href="#"]')];
      for (const el of els) {
        const text = (el.innerText || el.textContent || '').toLowerCase().trim();
        if (kws.some(kw => text.includes(kw))) { el.click(); return text; }
      }
      return null;
    }, keywords);
    if (clicked) { await sleep(WAIT_MS); return true; }
    return false;
  } catch { return false; }
}

async function hasTabFor(page, keywords) {
  try {
    return await page.evaluate((kws) => {
      const els = [...document.querySelectorAll('button, [role="tab"], [role="radio"], label, a')];
      return els.some(el => kws.some(kw => (el.innerText || '').toLowerCase().includes(kw)));
    }, keywords);
  } catch { return false; }
}

// ── 价格提取 ─────────────────────────────────────────────────────
async function extractPlans(page) {
  return await page.evaluate(() => {
    const bodyText = document.body.innerText || '';
    const currency = /USD|US\$/.test(bodyText) ? 'USD'
      : /EUR|€/.test(bodyText) ? 'EUR'
      : /GBP|£/.test(bodyText) ? 'GBP'
      : /\$/.test(bodyText) ? 'USD' : '';

    // 过滤 JSON-LD / schema.org 污染
    function isClean(text) {
      return !/@context|@type|schema\.org|"@|\{"\w+":/.test(text);
    }
    // 跳过脚本/样式节点
    const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'HEAD', 'META']);

    function hasPrice(el) {
      if (!el || SKIP.has(el.tagName)) return false;
      const text = el.innerText || '';
      return isClean(text) && /[\$€£]\s*\d|(\d+)\s*\/\s*(mo|month|yr|year)/i.test(text);
    }
    function parsePrice(text) {
      const lines = (text || '').split('\n').filter(isClean).join(' ');
      const m = lines.match(/[\$€£]\s*([\d,]+\.?\d*)/);
      return m ? m[0].replace(/\s+/g, '') : '';
    }
    // 提取一张套餐卡的核心权益
    function extractFeatures(el) {
      // 优先找带 class 的权益列表项
      const featureEls = [
        ...el.querySelectorAll('[class*="feature"] li, [class*="benefit"] li, [class*="include"] li'),
        ...el.querySelectorAll('[class*="check"] li, [class*="perk"] li, [class*="item"] li'),
      ];
      if (featureEls.length) {
        return featureEls.slice(0, 7).map(e => e.innerText?.trim()).filter(Boolean).filter(isClean);
      }
      // 次优：所有 li
      const liEls = [...el.querySelectorAll('li')].filter(li => !SKIP.has(li.parentElement?.tagName));
      if (liEls.length) {
        return liEls.slice(0, 7).map(e => e.innerText?.trim())
          .filter(Boolean).filter(isClean)
          .filter(t => t.length > 4 && t.length < 150);
      }
      // 兜底：文本行过滤
      return (el.innerText || '').split('\n').map(l => l.trim())
        .filter(l => l.length > 6 && l.length < 150 && isClean(l) && !/^[\$€£\d\.\-\+]/.test(l))
        .slice(1, 7);
    }

    // Step 1: 优先从 JSON-LD 提取结构化定价
    const jsonLdPlans = [];
    for (const script of document.querySelectorAll('script[type="application/ld+json"]')) {
      try {
        const raw = script.textContent || '';
        const data = JSON.parse(raw);
        const items = Array.isArray(data) ? data : [data];
        for (const item of items) {
          if (!item.offers) continue;
          const offers = Array.isArray(item.offers) ? item.offers : [item.offers];
          for (const offer of offers) {
            if (offer.price == null) continue;
            const sym = offer.priceCurrency === 'EUR' ? '€' : offer.priceCurrency === 'GBP' ? '£' : '$';
            jsonLdPlans.push({
              name: String(offer.name || item.name || 'Plan').replace(/\\u[\da-f]{4}/gi, '').trim(),
              price: sym + offer.price,
              features: [],
              currency: String(offer.priceCurrency || 'USD'),
            });
          }
        }
      } catch {}
    }

    // Step 2: DOM 提取（更完整，包含权益）
    let container = null;
    const semanticSels = [
      '[class*="pricing"]', '[class*="plans"]', '[class*="tiers"]',
      '[class*="packages"]', '[class*="plan-"]', '[id*="pricing"]',
    ];
    for (const sel of semanticSels) {
      const el = document.querySelector(sel);
      if (!el) continue;
      const kids = [...el.children].filter(c => !SKIP.has(c.tagName));
      if (kids.length >= 2 && kids.length <= 8 && kids.filter(hasPrice).length >= 2) { container = el; break; }
      for (const child of kids) {
        const gk = [...child.children].filter(c => !SKIP.has(c.tagName));
        if (gk.length >= 2 && gk.length <= 8 && gk.filter(hasPrice).length >= 2) { container = child; break; }
      }
      if (container) break;
    }
    if (!container) {
      for (const div of [...document.querySelectorAll('div')]) {
        if (SKIP.has(div.parentElement?.tagName)) continue;
        const kids = [...div.children].filter(c => !SKIP.has(c.tagName));
        if (kids.length >= 2 && kids.length <= 6 && kids.filter(hasPrice).length >= 2) {
          const pk = div.parentElement ? [...div.parentElement.children].filter(c => !SKIP.has(c.tagName)) : [];
          if (pk.filter(hasPrice).length < 2) { container = div; break; }
        }
      }
    }

    // 「当前状态」标签 → 整张卡片跳过（不是真实套餐卡，而是账号状态标识）
    const STATE_LABELS = new Set(['CURRENT PLAN', 'CURRENT', 'YOUR PLAN', 'YOUR CURRENT PLAN', 'ACTIVE PLAN', 'ACTIVE']);
    // 「营销徽章」标签 → 不作为套餐名，但保留卡片
    const BADGE_LABELS = new Set([
      'MOST POPULAR', 'POPULAR', 'BEST VALUE', 'RECOMMENDED', 'BEST DEAL',
      'GET STARTED', 'GET STARTED FREE', 'START FREE', 'TRY FREE',
      'UPGRADE', 'BUY NOW', 'SIGN UP', 'SUBSCRIBE', 'CHOOSE PLAN',
      'SELECT', 'SELECT PLAN', 'START NOW',
    ]);
    function isValidPlanName(l) {
      const u = l.toUpperCase().trim();
      return l.length >= 2 && l.length <= 40 && !/^[\$€£\d]/.test(l)
        && !STATE_LABELS.has(u) && !BADGE_LABELS.has(u);
    }

    const plans = [];
    if (container) {
      for (const card of [...container.children].filter(c => !SKIP.has(c.tagName)).filter(hasPrice).slice(0, 6)) {
        const rawText = card.innerText || '';
        const lines = rawText.split('\n').map(l => l.trim()).filter(l => l && isClean(l));
        // 若卡片首行是状态标签（如 CURRENT PLAN），整卡跳过
        const firstLine = lines.find(l => l.length >= 2 && l.length <= 60);
        if (firstLine && STATE_LABELS.has(firstLine.toUpperCase().trim())) continue;
        const name = lines.find(isValidPlanName) || 'Unknown';
        const price = parsePrice(rawText);
        const features = extractFeatures(card).filter(f => f !== name);
        plans.push({ name: name.trim(), price, features, currency });
      }
    }

    // 兜底：找 heading + 近邻价格
    if (!plans.length) {
      for (const h of [...document.querySelectorAll('h2, h3')].slice(0, 15)) {
        const parent = h.closest('[class*="card"],[class*="plan"],[class*="tier"]') || h.parentElement;
        if (!parent || !hasPrice(parent)) continue;
        const features = extractFeatures(parent).filter(f => f !== h.innerText?.trim());
        plans.push({
          name: h.innerText?.trim() || 'Unknown',
          price: parsePrice(parent.innerText || ''),
          features,
          currency,
        });
        if (plans.length >= 5) break;
      }
    }

    // 如果 DOM 提取无结果，用 JSON-LD 数据
    if (!plans.length && jsonLdPlans.length >= 2) {
      return jsonLdPlans.slice(0, 6);
    }

    // 去重（同名套餐只保留第一个）
    const seen = new Set();
    return plans.filter(p => {
      if (seen.has(p.name)) return false;
      seen.add(p.name);
      return true;
    });
  });
}

// 只抓个人版，月付/年付分开返回
async function scrapePricing(page, url) {
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: PG_TIMEOUT });
  await sleep(2000);

  const MONTHLY_KWS  = ['month', 'monthly', '月', '月付'];
  const YEARLY_KWS   = ['year', 'annual', 'yearly', '年', '年付', 'annually'];
  const PERSONAL_KWS = ['individual', 'personal', 'for me', '个人'];
  const TEAM_KWS     = ['team', 'teams', 'business', 'organization', 'enterprise', '团队'];

  // 切到个人/用户 Tab（如有）
  const hasUserTab = await hasTabFor(page, [...PERSONAL_KWS, ...TEAM_KWS]);
  if (hasUserTab) await tryClickTab(page, PERSONAL_KWS);

  const hasBillingToggle = await hasTabFor(page, [...MONTHLY_KWS, ...YEARLY_KWS]);

  // ── 优先使用视觉提取（更准确，能处理取消线价格/复杂布局）──────────
  if (USE_VISION) {
    const slug = url.replace(/https?:\/\//, '').replace(/[^a-z0-9.]/gi, '-').slice(0, 60);
    let monthlyBuf = null, yearlyBuf = null;
    if (hasBillingToggle) {
      await tryClickTab(page, MONTHLY_KWS);
      await sleep(800);
      monthlyBuf = await capturePricingSection(page);
      fs.writeFileSync(path.join(SHOT_DIR, slug + '-monthly.jpg'), monthlyBuf);

      await tryClickTab(page, YEARLY_KWS);
      await sleep(800);
      yearlyBuf = await capturePricingSection(page);
      fs.writeFileSync(path.join(SHOT_DIR, slug + '-yearly.jpg'), yearlyBuf);
    } else {
      monthlyBuf = await capturePricingSection(page);
      fs.writeFileSync(path.join(SHOT_DIR, slug + '-monthly.jpg'), monthlyBuf);
    }
    return await extractWithVision(monthlyBuf, yearlyBuf);
  }

  // ── DOM 兜底（无 OPENAI_API_KEY 时使用）──────────────────────────
  let monthlyPlans = [], yearlyPlans = [];
  if (hasBillingToggle) {
    await tryClickTab(page, MONTHLY_KWS);
    monthlyPlans = await extractPlans(page);
    await tryClickTab(page, YEARLY_KWS);
    yearlyPlans  = await extractPlans(page);
  } else {
    monthlyPlans = await extractPlans(page);
  }

  // 合并：先按名字匹配，再按位置兜底
  const merged = [];
  const yearlyByName = Object.fromEntries(yearlyPlans.map(p => [p.name, p]));
  monthlyPlans.forEach((mp, i) => {
    let yp = yearlyByName[mp.name] || yearlyPlans[i] || {};
    merged.push({
      name: mp.name, monthlyPrice: mp.price || '',
      yearlyPrice: yp.price || '',
      features: mp.features?.length ? mp.features : (yp.features || []),
      currency: mp.currency || yp.currency || '',
    });
  });
  const mergedNames = new Set(merged.map(p => p.name));
  yearlyPlans.forEach(yp => {
    if (!mergedNames.has(yp.name))
      merged.push({ name: yp.name, monthlyPrice: '', yearlyPrice: yp.price || '', features: yp.features || [], currency: yp.currency || '' });
  });
  return merged;
}

// 格式化套餐预览："Free | Pro $9.99 | Biz $29.99"
function formatOverview(plans) {
  return plans.map(p => {
    const price = p.monthlyPrice || p.yearlyPrice || '免费';
    return p.name + (price !== '免费' ? ' ' + price : '');
  }).join(' | ');
}

function lowestMonthly(plans) {
  const sym = plans[0]?.currency === 'EUR' ? '€' : plans[0]?.currency === 'GBP' ? '£' : '$';
  const prices = plans.map(p => {
    const m = (p.monthlyPrice || p.yearlyPrice || '').match(/([\d,]+\.?\d*)/);
    return m ? parseFloat(m[1].replace(',', '')) : Infinity;
  }).filter(n => n < Infinity);
  if (!prices.length) return '';
  const min = Math.min(...prices);
  return sym + (Number.isInteger(min) ? min : min.toFixed(2));
}

// ── 主流程 ────────────────────────────────────────────────────────
async function main() {
  const token = await getToken();

  // 1. 确保新字段存在
  console.log('🔧 检查并创建新字段...');
  await ensureFields(token);

  // 2. 读取所有记录
  console.log('\n📋 读取「竞品价格监控」表记录...');
  const recordMap = await loadRecordMap(token);
  console.log(`  找到 ${recordMap.size} 条有定价页的记录\n`);

  if (!recordMap.size) {
    console.error('❌ 没有可抓取的记录（需要状态为「✅ 有定价页」且有 URL 的行）');
    process.exit(1);
  }

  // 3. 连接浏览器
  const browser = await connectBrowser();
  const today = Date.now();
  let success = 0, failed = 0;

  // 支持 DOMAINS 环境变量指定测试少量域名，例如：
  // DOMAINS="copyleaks.com,grammarly.com" node scrape-pricing.js
  const testFilter = process.env.DOMAINS
    ? new Set(process.env.DOMAINS.split(',').map(d => d.trim()))
    : null;
  const items = [...recordMap.entries()].filter(([d]) => !testFilter || testFilter.has(d));

  if (testFilter) console.log(`🔬 测试模式：只抓取 [${[...testFilter].join(', ')}]\n`);
  else console.log(`🚀 开始抓取 ${items.length} 个定价页...\n`);

  for (let i = 0; i < items.length; i++) {
    const [domain, { record_id, pricingUrl, existingJson, lastScrapeDate }] = items[i];
    const { page, cleanup } = await getIsolatedPage(browser);
    try {
      console.log(`[${i + 1}/${items.length}] 抓取 ${domain} ...`);
      const plans = await scrapePricing(page, pricingUrl);

      if (!plans.length) {
        console.log(`  ⚠️  ${domain} 未提取到套餐（页面结构不匹配）`);
        // 抓取失败时清空旧的价格变动，避免显示假阳性
        await updateRecord(token, record_id, { '价格变动': '' });
        failed++;
      } else {
        // 月付/年付价格字符串（格式：套餐名 价格，竖线分隔）
        const monthlyStr = plans.filter(p => p.monthlyPrice)
          .map(p => `${p.name} ${p.monthlyPrice}`).join(' | ');
        const yearlyStr  = plans.filter(p => p.yearlyPrice)
          .map(p => `${p.name} ${p.yearlyPrice}`).join(' | ');
        // 权益：各套餐全部权益，按套餐分段
        const benefitsStr = plans.filter(p => p.features?.length)
          .map(p => `[${p.name}] ${p.features.join(' · ')}`)
          .join('\n');

        const change = detectChanges(existingJson, plans) || '';
        if (change) console.log(`  🔔 价格变动：${change}`);

        await updateRecord(token, record_id, {
          '套餐概览':     formatOverview(plans),
          '个人月付价':   monthlyStr || '',
          '个人年付价':   yearlyStr  || '',
          '个人版权益':   benefitsStr || '',
          '最低月价':     lowestMonthly(plans) || '',
          '货币单位':     plans[0]?.currency || '',
          '定价详情JSON': JSON.stringify(plans),
          '价格变动':     change,
          '上次抓取日期': lastScrapeDate || null,
          '抓取日期':     today,
        });
        console.log(`  ✅ ${domain} → ${plans.length} 套餐：${formatOverview(plans)}`);
        success++;
      }
    } catch (e) {
      console.log(`  ❌ ${domain} 失败：${e.message.slice(0, 120)}`);
      // 异常时也清空旧的价格变动，避免显示假阳性
      try { await updateRecord(token, record_id, { '价格变动': '' }); } catch {}
      failed++;
    } finally {
      await cleanup();
    }
    await sleep(800);
  }

  console.log(`\n🎉 完成！成功 ${success} 个，失败/无数据 ${failed} 个`);
}

main().catch(e => console.error('Fatal:', e.message));
