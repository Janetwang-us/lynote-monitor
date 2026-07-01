const { chromium } = require('playwright');
require('dotenv').config();

const CDP_URL = 'http://localhost:9222';

async function main() {
  const browser = await chromium.connectOverCDP(CDP_URL);
  const contexts = browser.contexts();
  const ctx = contexts.length > 0 ? contexts[0] : await browser.newContext();
  const page = await ctx.newPage();

  const keyword = 'youtube transcript';
  const encoded = encodeURIComponent(keyword);
  const url = 'https://sim.3ue.com/#/digitalsuite/acquisition/keyword/organic/search/999/2026.05-2026.05/keywordAnalysis_2?keyword=' + encoded + '&tab=0&mtd=false&webSource=Total&selectedPageTab=Total&graphDuration=1m&timeGranularity=Weekly&graphType=1&category=All';

  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 120000 });
  await page.waitForSelector('[class*="Row"]', { timeout: 30000 });
  await page.evaluate(() => window.scrollTo(0, 800));
  await page.waitForTimeout(3000);

  const info = await page.evaluate(() => {
    // 1. 所有含 Row 的类名
    const rowEls = document.querySelectorAll('[class*="Row"]');
    const rowClasses = [...new Set([...rowEls].map(e => e.className))].slice(0, 20);

    // 2. 找含 domain 样式的文本（.com / .net / .io 结尾）
    const allText = document.body.innerText;
    const domainMatches = allText.match(/[a-zA-Z0-9-]+\.[a-zA-Z]{2,}(?:\.[a-zA-Z]{2,})?/g) || [];
    const uniqueDomains = [...new Set(domainMatches)].filter(d => d.length < 40).slice(0, 30);

    // 3. 抓 table / tbody / tr
    const tables = document.querySelectorAll('table');
    const tbodyRows = document.querySelectorAll('tbody tr');

    // 4. 找包含数字+K/M/B 的元素
    const allEls = document.querySelectorAll('*');
    const kmbEls = [];
    for (const el of allEls) {
      if (el.children.length === 0) {
        const t = el.innerText?.trim();
        if (t && /^\d[\d.]*[KMB]$/.test(t)) kmbEls.push({ tag: el.tagName, cls: el.className, text: t });
      }
    }

    // 5. 前5个 Row 元素的 innerText
    const rowTexts = [...rowEls].slice(0, 8).map(e => e.innerText?.trim().substring(0, 200));

    // 6. 找百分比元素
    const pctEls = [];
    for (const el of allEls) {
      if (el.children.length === 0) {
        const t = el.innerText?.trim();
        if (t && /[\d.]+%/.test(t) && t.length < 20) pctEls.push({ tag: el.tagName, cls: el.className, text: t });
      }
    }

    return {
      rowClassSamples: rowClasses,
      uniqueDomains,
      tableCount: tables.length,
      tbodyRowCount: tbodyRows.length,
      kmbElements: kmbEls.slice(0, 15),
      pctElements: pctEls.slice(0, 15),
      rowTexts,
    };
  });

  console.log('=== Row class names ===');
  console.log(info.rowClassSamples.join('\n'));
  console.log('\n=== Domains found in page ===');
  console.log(info.uniqueDomains.join(', '));
  console.log('\n=== Tables:', info.tableCount, ' tbody rows:', info.tbodyRowCount);
  console.log('\n=== KMB elements ===');
  console.log(JSON.stringify(info.kmbElements, null, 2));
  console.log('\n=== % elements ===');
  console.log(JSON.stringify(info.pctElements, null, 2));
  console.log('\n=== Row innerTexts ===');
  info.rowTexts.forEach((t, i) => console.log(`[${i}]`, t));

  await page.close();
}

main().catch(console.error);
