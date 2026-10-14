const { chromium } = require('playwright');
const axios = require('axios');
require('dotenv').config();

const KEYWORDS = ['ai detector','humanize ai','youtube transcript','youtube video summarizer','note ai','compress image','compress pdf','video to text','audio to text'];
const CDP_URL = 'http://127.0.0.1:9222';
const MAX_ATTEMPTS = 3;

// ── 判断是否是浏览器断连类错误 ──────────────────────────────────────
function isBrowserClosed(err) {
  const msg = (err.message || '') + (err.stack || '');
  return /browser.*closed|Target closed|Protocol error|ECONNREFUSED|Connection refused|socket hang up/i.test(msg);
}

// ── 带重试的 CDP 连接 ──────────────────────────────────────────────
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

// ── 在已登录的默认 context 里新建 page，用完后关闭 ─────────────────
async function getIsolatedPage(browser) {
  const contexts = browser.contexts();
  const ctx = contexts.find(c => c.pages().length > 0) || contexts[0] || await browser.newContext();
  const page = await ctx.newPage();
  const cleanup = async () => {
    try { await page.close(); } catch (_) {}
  };
  return { page, cleanup };
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

// 将 "49.6K" / "1.1M" 转为实际数值
function parseKMB(str) {
  if (!str) return 0;
  const s = str.trim();
  if (s.endsWith('M')) return Math.round(parseFloat(s) * 1_000_000);
  if (s.endsWith('K')) return Math.round(parseFloat(s) * 1_000);
  if (s.endsWith('B')) return Math.round(parseFloat(s) * 1_000_000_000);
  return parseFloat(s) || 0;
}

// ── 飞书 token ────────────────────────────────────────────────────
async function getFeishuToken() {
  const res = await axios.post('https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal', {
    app_id: process.env.FEISHU_APP_ID,
    app_secret: process.env.FEISHU_APP_SECRET
  });
  return res.data.tenant_access_token;
}

async function saveToFeishu(token, fields) {
  const base = process.env.FEISHU_BASE_TOKEN;
  const table = process.env.FEISHU_TABLE_ID;
  const filter = `AND(CurrentValue.[关键词]="${fields['关键词']}",CurrentValue.[月份]="${fields['月份']}",CurrentValue.[排名]=${fields['排名']})`;
  const listRes = await axios.get(
    `https://open.feishu.cn/open-apis/bitable/v1/apps/${base}/tables/${table}/records`,
    { headers: { 'Authorization': 'Bearer ' + token }, params: { filter, page_size: 5 } }
  );
  const existing = listRes.data.data?.items || [];
  if (existing.length > 0) {
    const [first, ...rest] = existing;
    await axios.put(
      `https://open.feishu.cn/open-apis/bitable/v1/apps/${base}/tables/${table}/records/${first.record_id}`,
      { fields },
      { headers: { 'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json' } }
    );
    for (const r of rest) {
      await axios.delete(
        `https://open.feishu.cn/open-apis/bitable/v1/apps/${base}/tables/${table}/records/${r.record_id}`,
        { headers: { 'Authorization': 'Bearer ' + token } }
      );
    }
  } else {
    const res = await axios.post(
      `https://open.feishu.cn/open-apis/bitable/v1/apps/${base}/tables/${table}/records`,
      { fields },
      { headers: { 'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json' } }
    );
    if (res.data.code !== 0) throw new Error(`飞书写入失败: ${res.data.msg}`);
  }
}

// ── 核心抓取 ──────────────────────────────────────────────────────
async function scrapeSERP(page, keyword) {
  const encoded = encodeURIComponent(keyword);
  // URL 中月份固定为最新月，若需自动取当月可动态生成
  const now = new Date();
  const prev = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  const ym = `${prev.getFullYear()}.${String(prev.getMonth() + 1).padStart(2, '0')}`;
  const url = `https://sim.3ue.com/#/digitalsuite/acquisition/keyword/organic/search/999/${ym}-${ym}/keywordAnalysis_2?keyword=${encoded}&tab=0&mtd=false&webSource=Total&selectedPageTab=Total&graphDuration=1m&timeGranularity=Weekly&graphType=1&category=All`;
  console.log('  → 抓取:', keyword);

  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 120000 });
  // 等待排名最高的网址列出现（表格完全渲染）
  await page.waitForSelector('span.url-cell-content', { timeout: 90000 });
  await page.waitForTimeout(500);

  // 滚动表格内部容器，触发虚拟滚动，加载所有行的 clicks/change 数据
  await page.evaluate(() => {
    const el = document.querySelector('div.swReactTable-scrollable');
    if (el) el.scrollTop = 1500;
  });
  await page.waitForTimeout(1500);

  const data = await page.evaluate(() => {
    // 1. 域名搜索点击次数：TotalVisitsContainer
    const clickEls = [...document.querySelectorAll('div[class*="TotalVisitsContainer"]')]
      .map(el => el.innerText.trim());

    // 2. 更改：changePercentage，positive=上涨正数，negative=下降负数
    const changeEls = [...document.querySelectorAll('div.changePercentage')]
      .map(el => {
        const raw = el.innerText.trim().replace(/,/g, '');
        const num = parseFloat(raw) || 0;
        return el.classList.contains('negative') ? -num : num;
      });

    // 3. 排名最高的网址：url-cell-content
    const urlEls = [...document.querySelectorAll('span.url-cell-content')]
      .map(el => el.innerText.trim());

    // 4. 域：从 url-cell-content 取 hostname（取路径前的部分）
    const domains = urlEls.map(u => u.split('/')[0]);

    // 5. 月份 + 地区
    const monthEl = document.querySelector('div.DropdownButton-text');
    const month = (monthEl?.innerText?.trim() || '') + ' 全球';

    const results = [];
    const total = Math.min(clickEls.length, changeEls.length, urlEls.length, 30);
    for (let i = 0; i < total; i++) {
      results.push({
        rank: i + 1,
        domain: domains[i] || '',
        clicks: clickEls[i] || '',
        change: changeEls[i] || 0,
        topUrl: urlEls[i] || '',
        month,
      });
    }
    return results;
  });

  console.log('  找到', data.length, '条');
  if (data[0]) console.log('  样本:', JSON.stringify(data[0]));
  return data;
}

// ── 主流程 ────────────────────────────────────────────────────────
async function main() {
  let browser = await connectBrowser();
  const token = await getFeishuToken();

  const runKeywords = process.env.SINGLE_KW ? [process.env.SINGLE_KW] : KEYWORDS;
  for (const keyword of runKeywords) {
    let success = false;

    for (let attempt = 1; attempt <= MAX_ATTEMPTS && !success; attempt++) {
      const { page, cleanup } = await getIsolatedPage(browser);
      try {
        const rows = await scrapeSERP(page, keyword);
        for (const row of rows) {
          if (!row.domain) continue;
          await saveToFeishu(token, {
            '月份': row.month,
            '域': row.domain,
            '域名搜索点击次数': parseKMB(row.clicks),
            '更改（%）': row.change,
            '排名最高的网址': row.topUrl,
            '关键词': keyword,
            '排名': row.rank,
          });
        }
        console.log('✅', keyword, `完成，存入 ${rows.length} 条`);
        success = true;

      } catch (e) {
        console.log(`❌ ${keyword} 第 ${attempt}/${MAX_ATTEMPTS} 次失败: ${e.message}`);

        if (isBrowserClosed(e)) {
          console.log('🔄 浏览器断连，尝试重连...');
          try {
            browser = await connectBrowser(4, 2000);
            console.log('🔄 重连成功');
          } catch (reconnErr) {
            console.log('💥 重连失败，跳过剩余关键词:', reconnErr.message);
            await cleanup();
            break;
          }
        }

        if (attempt < MAX_ATTEMPTS) {
          const wait = attempt * 4000;
          console.log(`  等待 ${wait / 1000}s 后重试...`);
          await sleep(wait);
        }
      } finally {
        await cleanup();
      }
    }

    if (!success) console.log(`⛔ ${keyword} 已达最大重试次数，跳过`);
  }

  console.log('🎉 全部完成！');
}

main();
