const { chromium } = require('playwright');
require('dotenv').config();

async function main() {
  const browser = await chromium.connectOverCDP('http://localhost:9222');
  const contexts = browser.contexts();
  const ctx = contexts.length > 0 ? contexts[0] : await browser.newContext();
  const page = await ctx.newPage();

  const keyword = 'audio to text';
  const encoded = encodeURIComponent(keyword);
  const url = 'https://sim.3ue.com/#/digitalsuite/acquisition/keyword/organic/search/999/2026.05-2026.05/keywordAnalysis_2?keyword=' + encoded + '&tab=0&mtd=false&webSource=Total&selectedPageTab=Total&graphDuration=1m&timeGranularity=Weekly&graphType=1&category=All';

  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 120000 });
  await page.waitForSelector('span.url-cell-content', { timeout: 30000 });
  await page.waitForTimeout(1000);

  // 滚动表格内部容器，触发虚拟滚动加载
  await page.evaluate(() => {
    const scrollable = document.querySelector('div.swReactTable-scrollable');
    if (scrollable) scrollable.scrollTop = 1200;
  });
  await page.waitForTimeout(1500);

  const info = await page.evaluate(() => {
    // 1. 滚动后有多少 TotalVisitsContainer
    const clicks = [...document.querySelectorAll('div[class*="TotalVisitsContainer"]')]
      .map(el => el.innerText.trim());

    // 2. 滚动后有多少 changePercentage
    const changes = [...document.querySelectorAll('div.changePercentage')]
      .map(el => ({
        val: el.innerText.trim(),
        positive: el.classList.contains('positive')
      }));

    // 3. 找域名列的选择器 — 找 sticky 列中的链接或域名文本
    // swReactTable-container 的第一个子 div = sticky 列
    const container = document.querySelector('div.swReactTable-container');
    let stickyDomains = [];
    if (container) {
      const sticky = container.children[0];
      // 找所有带 domain 文本的元素
      const allInSticky = sticky ? [...sticky.querySelectorAll('*')] : [];
      for (const el of allInSticky) {
        if (el.children.length === 0) {
          const t = el.innerText?.trim();
          if (t && /^[a-zA-Z0-9]([a-zA-Z0-9-]*)?(\.[a-zA-Z]{2,})+$/.test(t) && t.length < 50) {
            stickyDomains.push({ tag: el.tagName, cls: el.className.substring(0, 60), text: t });
          }
        }
      }
    }

    // 4. 月份
    const monthEl = document.querySelector('div.DropdownButton-text');
    const month = monthEl?.innerText?.trim() || '';

    // 5. url-cell-content 数量
    const urls = [...document.querySelectorAll('span.url-cell-content')].map(el => el.innerText.trim());

    return { clicks, changes, stickyDomains: stickyDomains.slice(0, 35), month, urlCount: urls.length, urlSample: urls.slice(0, 5) };
  });

  console.log('clicks 数量:', info.clicks.length, '→', info.clicks.slice(0, 5));
  console.log('changes 数量:', info.changes.length, '→', JSON.stringify(info.changes.slice(0, 5)));
  console.log('month:', info.month);
  console.log('url-cell-content 数量:', info.urlCount, '→', info.urlSample);
  console.log('\n=== sticky 列中的域名元素 ===');
  info.stickyDomains.forEach((d, i) => console.log(`[${i}]`, d));

  await page.close();
}

main().catch(console.error);
