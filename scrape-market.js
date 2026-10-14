'use strict';
const { chromium } = require('playwright');
const axios = require('axios');
const fs = require('fs');
require('dotenv').config();

const KEYWORDS = ['ai detector','humanize ai','youtube transcript','youtube video summarizer','note ai','compress image','compress pdf','video to text','audio to text'];
const CDP_URL = 'http://127.0.0.1:9222';
const MAX_ATTEMPTS = 10;

// ── 通用工具 ──────────────────────────────────────────────────────
function isBrowserClosed(err) {
  const msg = (err.message || '') + (err.stack || '');
  return /browser.*closed|Target closed|Protocol error|ECONNREFUSED|Connection refused|socket hang up/i.test(msg);
}

async function connectBrowser(retries = 5, delayMs = 3000) {
  for (let i = 0; i < retries; i++) {
    try {
      const browser = await chromium.connectOverCDP(CDP_URL);
      console.log('✅ 已连接浏览器');
      return browser;
    } catch (e) {
      console.log(`⚠️  连接失败 (${i + 1}/${retries}): ${e.message}`);
      if (i < retries - 1) await sleep(delayMs);
    }
  }
  throw new Error(`无法连接到 ${CDP_URL}，请确认 Chrome 已以 --remote-debugging-port=9222 启动`);
}

async function getIsolatedPage(browser) {
  const contexts = browser.contexts();
  const ctx = contexts.find(c => c.pages().length > 0) || contexts[0] || await browser.newContext();
  const page = await ctx.newPage();
  return { page, cleanup: async () => { try { await page.close(); } catch (_) {} } };
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

function parseKMB(str) {
  if (str == null) return null;
  const s = String(str).trim().replace(/,/g, '');
  if (!s || s === '-' || s === 'N/A' || s === '*' || s === '—') return null;
  if (s.endsWith('M')) return Math.round(parseFloat(s) * 1e6);
  if (s.endsWith('K')) return Math.round(parseFloat(s) * 1e3);
  if (s.endsWith('B')) return Math.round(parseFloat(s) * 1e9);
  const n = parseFloat(s);
  return isNaN(n) ? null : n;
}

// SimilarWeb 页面文字不含符号，通过比较上期/本期推断涨跌方向
function inferChangeSign(changeStr, lastStr, thisStr) {
  if (!changeStr) return changeStr;
  const s = String(changeStr).replace('%', '').trim();
  if (s.startsWith('-') || s.startsWith('+')) return changeStr; // 已有符号
  const last = parseKMB(lastStr), curr = parseKMB(thisStr);
  const mag = Math.abs(parseFloat(s));
  if (isNaN(mag)) return changeStr;
  if (last != null && curr != null) {
    return (curr < last ? '-' : '+') + mag.toFixed(2) + '%';
  }
  return changeStr;
}

// ── 飞书 ──────────────────────────────────────────────────────────
async function getFeishuToken() {
  const res = await axios.post('https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal', {
    app_id: process.env.FEISHU_APP_ID,
    app_secret: process.env.FEISHU_APP_SECRET,
  });
  if (res.data.code !== 0) throw new Error('飞书 token 失败: ' + res.data.msg);
  return res.data.tenant_access_token;
}

// 自动创建缺失字段（直接尝试创建，重复字段会返回非0 code 但不会报错）
async function ensureFields(token, tableId) {
  const base = process.env.FEISHU_BASE_TOKEN;
  const FIELDS = [
    { field_name: '关键词',            type: 1 },
    { field_name: '月份',              type: 1 },
    { field_name: '上月搜索量',         type: 2 },
    { field_name: '本月搜索量',         type: 2 },
    { field_name: '环比变化%',          type: 2 },
    { field_name: '前5国家JSON',        type: 1 },
    { field_name: '新兴关键词数',        type: 2 },
    { field_name: '下滑关键词数',        type: 2 },
    { field_name: '新兴关键词详细JSON',  type: 1 },
    { field_name: '下滑关键词详细JSON',  type: 1 },
    { field_name: '主关键词列表JSON',    type: 1 },
  ];

  for (const field of FIELDS) {
    try {
      const res = await axios.post(
        `https://open.feishu.cn/open-apis/bitable/v1/apps/${base}/tables/${tableId}/fields`,
        field,
        { headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' } }
      );
      if (res.data.code === 0) {
        console.log('  ✅ 创建字段:', field.field_name);
      }
      // code !== 0 通常是字段已存在，忽略
    } catch (e) {
      // 403 等权限问题也忽略，依赖字段已手动创建
    }
  }
}

async function saveMarketRecord(token, tableId, fields) {
  const base = process.env.FEISHU_BASE_TOKEN;
  const cleaned = {};
  for (const [k, v] of Object.entries(fields)) {
    if (v !== null && v !== undefined) cleaned[k] = v;
  }

  // 查找同关键词+同月份的已有记录
  const listRes = await axios.get(
    `https://open.feishu.cn/open-apis/bitable/v1/apps/${base}/tables/${tableId}/records`,
    {
      headers: { Authorization: 'Bearer ' + token },
      params: { filter: `AND(CurrentValue.[关键词]="${cleaned['关键词']}",CurrentValue.[月份]="${cleaned['月份']}")`, page_size: 5 }
    }
  );
  const existing = listRes.data.data?.items || [];

  if (existing.length > 0) {
    // 更新第一条匹配记录，删除多余的
    const [first, ...rest] = existing;
    const upd = await axios.put(
      `https://open.feishu.cn/open-apis/bitable/v1/apps/${base}/tables/${tableId}/records/${first.record_id}`,
      { fields: cleaned },
      { headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' } }
    );
    if (upd.data.code !== 0) throw new Error(`飞书更新失败 code=${upd.data.code}: ${upd.data.msg}`);
    // 删除重复行
    for (const r of rest) {
      await axios.delete(
        `https://open.feishu.cn/open-apis/bitable/v1/apps/${base}/tables/${tableId}/records/${r.record_id}`,
        { headers: { Authorization: 'Bearer ' + token } }
      );
    }
    console.log(`  ↻ 已更新（覆盖原有记录）`);
  } else {
    const res = await axios.post(
      `https://open.feishu.cn/open-apis/bitable/v1/apps/${base}/tables/${tableId}/records`,
      { fields: cleaned },
      { headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' } }
    );
    if (res.data.code !== 0) throw new Error(`飞书写入失败 code=${res.data.code}: ${res.data.msg}`);
  }
}

// ── 文本解析（替代 CSS 选择器） ───────────────────────────────────
function parsePageText(lines, keyword) {
  // 1. 动态搜索量
  let lastMonthVolume = null, thisMonthVolume = null, volumeChangePct = null;
  try {
    const changeIdx = lines.findIndex(l => l.includes('时段对比'));
    if (changeIdx >= 0) {
      const changeNum = parseFloat(lines[changeIdx].replace(/[^0-9.]/g, ''));
      // 找附近的 K/M 数值
      const window = lines.slice(Math.max(0, changeIdx - 8), changeIdx + 8);
      const nums = window.filter(l => /^\d+\.?\d*[KMB]$/.test(l));
      if (nums.length >= 2) {
        lastMonthVolume = parseKMB(nums[0]);
        thisMonthVolume = parseKMB(nums[1]);
        volumeChangePct = (thisMonthVolume < lastMonthVolume ? -1 : 1) * Math.abs(changeNum);
      }
    }
  } catch(e) {}

  // 2. 前5国家
  let top5Countries = [];
  try {
    const headerIdx = lines.findIndex(l => l.includes('按流量排序') || l === '国家/地区');
    if (headerIdx >= 0) {
      const section = lines.slice(headerIdx, headerIdx + 80);
      let i = 0;
      while (i < section.length && top5Countries.length < 5) {
        const line = section[i];
        // 国家名：中文字符，非数字，非表头
        if (/^[一-鿿À-ɏ\w\s]{2,30}$/.test(line) &&
            !/^(国家|按流量|Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec|对比|Worldwide|所有|更改|PoP)/.test(line) &&
            !/^\d/.test(line)) {
          const vals = [];
          let j = i + 1;
          while (j < section.length && vals.length < 3) {
            const v = section[j];
            if (/^\d+\.?\d*[KMB]?$/.test(v) || /^\d+\.?\d*%$/.test(v)) {
              vals.push(v);
            } else if (vals.length > 0) break;
            j++;
          }
          if (vals.length >= 2) {
            top5Countries.push({
              country: line, lastMonth: vals[0], thisMonth: vals[1],
              change: inferChangeSign(vals[2] || '', vals[0], vals[1]),
            });
            i = j;
            continue;
          }
        }
        i++;
      }
    }
  } catch(e) {}

  // 3. 新兴/下滑关键词数量
  let emergingCount = null, decliningCount = null;
  try {
    const eIdx = lines.findIndex(l => l === '新兴关键词');
    if (eIdx >= 0) emergingCount = parseInt(lines[eIdx + 1]) || null;
    const dIdx = lines.findIndex(l => l.includes('热度下滑的关键词'));
    if (dIdx >= 0) decliningCount = parseInt(lines[dIdx + 1]) || null;
  } catch(e) {}

  // 4. 主关键词列表（从 "关键字 (N)" 区段解析）
  let mainKeywords = [];
  try {
    const kwIdx = lines.findIndex(l => /^关键字\s*\([\d,]+\)/.test(l));
    if (kwIdx >= 0) {
      const section = lines.slice(kwIdx + 1);
      let i = 0;
      const SKIP = /^(体量|更改|总计|已选择|用户指南|请使用|前往|联|Apr|May|对比|全球|所有|本月|关键字)/;
      while (i < section.length) {
        const line = section[i];
        // 关键词行：非纯数字，非UI文字，有实际内容
        if (line && !/^\d+\.?\d*[KMB%]?$/.test(line) && !SKIP.test(line) &&
            line !== 'N/A' && line !== '—' && line.length > 1) {
          // 收集后续数值行
          const vals = [];
          let j = i + 1;
          while (j < section.length && vals.length < 6) {
            const v = section[j];
            if (/^\d+\.?\d*[KMB%]?$/.test(v) || v === 'N/A' || v === '—') {
              vals.push(v);
            } else break;
            j++;
          }
          if (vals.length >= 2) {
            // 格式: vol_prev, share_prev%, vol_curr, share_curr%, change%
            // 或 N/A 变体: N/A, vol_curr, share_curr%, change%
            const hasShare = !!(vals[1] && vals[1].endsWith('%'));
            const lastP  = vals[0];
            const thisP  = hasShare ? (vals[2] || '') : (vals[1] || '');
            const rawChg = hasShare ? (vals[4] || vals[3] || '') : (vals[2] || '');
            mainKeywords.push({
              keyword:    line,
              lastPeriod: lastP,
              thisPeriod: thisP,
              change:     inferChangeSign(rawChg, lastP, thisP),
            });
            i = j;
            continue;
          }
        }
        i++;
      }
    }
  } catch(e) {}

  return { lastMonthVolume, thisMonthVolume, volumeChangePct, top5Countries, emergingCount, decliningCount, mainKeywords };
}

// ── 核心抓取 ──────────────────────────────────────────────────────
async function scrapeMarket(page, keyword) {
  const id = encodeURIComponent(`AiTopic;${keyword};999`);
  const url = `https://sim.3ue.com/#/digitalsuite/marketresearch/keywordmarketanalysissearch/demand-search-trends?country=999&webSource=Total&duration=1m&comparedDuration=1m&id=${id}`;

  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 120000 });

  // 等待核心数据渲染（最多 30 秒）
  try {
    await page.waitForFunction(
      () => document.body?.innerText?.includes('时段对比'),
      { timeout: 300000 }
    );
    await sleep(10000); // 等剩余内容（国家表、关键词列表）也渲染完
  } catch(e) {
    console.log('  ⚠️  等待超时，尝试读取当前内容');
  }

  const rawText = await page.evaluate(() => document.body?.innerText || '');
  const lines = rawText.split('\n').map(l => l.trim()).filter(Boolean);

  // 存诊断文件（调试用）
  fs.writeFileSync('/tmp/market-diag.txt', lines.join('\n'));

  const data = parsePageText(lines, keyword);
  console.log(`  搜索量: ${data.lastMonthVolume} → ${data.thisMonthVolume} (${data.volumeChangePct}%)`);
  console.log(`  国家: ${data.top5Countries.length}条 | 新兴: ${data.emergingCount} | 下滑: ${data.decliningCount} | 主词: ${data.mainKeywords.length}条`);
  if (data.lastMonthVolume === null && data.thisMonthVolume === null) {
    throw new Error('搜索量数据为空，页面可能未加载完成');
  }

  // 点击卡片获取新兴/下滑关键词详细列表
  const emergingKeywords  = await scrapeCardKeywords(page, '新兴关键词',       data.emergingCount);
  const decliningKeywords = await scrapeCardKeywords(page, '热度下滑的关键词', data.decliningCount);
  console.log(`  新兴详细: ${emergingKeywords.length}条 | 下滑详细: ${decliningKeywords.length}条`);

  return { ...data, emergingKeywords, decliningKeywords };
}

// ── 点击卡片，读取弹窗关键词列表 ─────────────────────────────────────
async function scrapeCardKeywords(page, cardText, expectedCount) {
  if (!expectedCount) return [];
  try {
    // 找到卡片并点击
    const card = page.locator(`text="${cardText}"`).first();
    await card.click({ timeout: 5000 });
    await sleep(2500);

    // 读取当前页面内容（弹窗/展开后）
    const text = await page.evaluate(() => document.body?.innerText || '');
    const lines = text.split('\n').map(l => l.trim()).filter(Boolean);

    // 诊断文件
    fs.writeFileSync(`/tmp/market-modal-${cardText}.txt`, lines.join('\n'));

    // 找到弹窗中的关键词列表
    // 弹窗标题通常就是 cardText，之后跟着关键词行
    const titleIdx = lines.findIndex(l => l === cardText || l.includes(cardText));
    const keywords = [];
    if (titleIdx >= 0) {
      const section = lines.slice(titleIdx + 1, titleIdx + 200);
      const SKIP = /^(体量|更改|总计|已选择 |关闭|×|Apr|May|对比|全球|所有|本月|关键字|新兴|热度|新关键词)/;
      let i = 0;
      while (i < section.length && keywords.length < (expectedCount || 50)) {
        const line = section[i];
        if (line && !/^\d+\.?\d*[KMB%]?$/.test(line) && !SKIP.test(line) &&
            line !== 'N/A' && line !== '—' && line.length > 1) {
          // 收集后续数值
          const vals = [];
          let j = i + 1;
          while (j < section.length && vals.length < 6) {
            const v = section[j];
            if (/^\d+\.?\d*[KMB%]?$/.test(v) || v === 'N/A' || v === '—') vals.push(v);
            else break;
            j++;
          }
          if (vals.length >= 1) {
            const hasShare = !!(vals[1] && vals[1].endsWith('%'));
            const lastP  = vals[0] || '';
            const thisP  = hasShare ? (vals[2] || '') : (vals[1] || '');
            const rawChg = hasShare ? (vals[4] || vals[3] || '') : (vals[2] || '');
            keywords.push({
              keyword:    line,
              lastPeriod: lastP,
              thisPeriod: thisP,
              change:     inferChangeSign(rawChg, lastP, thisP),
            });
            i = j;
            continue;
          }
        }
        i++;
      }
    }

    // 关闭弹窗
    await page.keyboard.press('Escape');
    await sleep(800);

    return keywords;
  } catch(e) {
    console.log(`  ⚠️  ${cardText} 详细列表失败: ${e.message}`);
    return [];
  }
}

// ── 主流程 ────────────────────────────────────────────────────────
async function main() {
  let browser = await connectBrowser();
  const token = await getFeishuToken();
  const tableId = process.env.FEISHU_MARKET_TABLE_ID;
  if (!tableId) throw new Error('请在 .env 中设置 FEISHU_MARKET_TABLE_ID');

  console.log('🔧 检查并创建飞书字段...');
  await ensureFields(token, tableId);

  const runKeywords = process.env.SINGLE_KW ? [process.env.SINGLE_KW] : KEYWORDS;

  for (const keyword of runKeywords) {
    let success = false;

    for (let attempt = 1; attempt <= MAX_ATTEMPTS && !success; attempt++) {
      const { page, cleanup } = await getIsolatedPage(browser);
      try {
        console.log(`\n▶ 抓取「${keyword}」(第${attempt}次)...`);
        const data = await scrapeMarket(page, keyword);

        const now = new Date();
        // SimilarWeb duration=1m 取的是上一个完整月份（本月数据），环比是再上一月（上月）
        const dataDate = new Date(now.getFullYear(), now.getMonth() - 1, 1);
        const month = `${dataDate.getFullYear()}.${String(dataDate.getMonth() + 1).padStart(2, '0')} 全球`;

        await saveMarketRecord(token, tableId, {
          '关键词':           keyword,
          '月份':             month,
          '上月搜索量':        data.lastMonthVolume,
          '本月搜索量':        data.thisMonthVolume,
          '环比变化%':         data.volumeChangePct,
          '前5国家JSON':       data.top5Countries.length ? JSON.stringify(data.top5Countries) : null,
          '新兴关键词数':       data.emergingCount,
          '下滑关键词数':       data.decliningCount,
          '新兴关键词详细JSON': data.emergingKeywords.length ? JSON.stringify(data.emergingKeywords) : null,
          '下滑关键词详细JSON': data.decliningKeywords.length ? JSON.stringify(data.decliningKeywords) : null,
          '主关键词列表JSON':   data.mainKeywords.length ? JSON.stringify(data.mainKeywords) : null,
        });

        console.log(`✅ ${keyword} 完成`);
        success = true;

      } catch (e) {
        console.log(`❌ ${keyword} 第 ${attempt}/${MAX_ATTEMPTS} 次失败: ${e.message}`, e.response?.data ? JSON.stringify(e.response.data) : '');
        if (isBrowserClosed(e)) {
          try { browser = await connectBrowser(4, 2000); }
          catch (re) { await cleanup(); break; }
        }
        if (attempt < MAX_ATTEMPTS) await sleep(attempt * 4000);
      } finally {
        await cleanup();
      }
    }

    if (!success) console.log(`⛔ ${keyword} 已达最大重试次数，跳过`);
    await sleep(1500);
  }

  console.log('\n🎉 全部完成！');
}

main();
