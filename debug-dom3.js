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

  const info = await page.evaluate(() => {
    const urlCells = [...document.querySelectorAll('span.url-cell-content')];

    // 从第一个 url-cell-content 往上找行容器
    const firstUrl = urlCells[0];
    const parentChain = [];
    if (firstUrl) {
      let el = firstUrl;
      for (let i = 0; i < 15; i++) {
        el = el.parentElement;
        if (!el) break;
        parentChain.push({
          depth: i,
          tag: el.tagName,
          cls: el.className.substring(0, 100),
          childCount: el.children.length,
          text: el.innerText?.trim().substring(0, 300)
        });
      }
    }

    // 找所有包含 KMB 数字的非 label/button 元素（表格中的点击次数）
    const kmbNonLabel = [];
    for (const el of document.querySelectorAll('*')) {
      if (el.children.length === 0 && el.tagName !== 'LABEL' && el.tagName !== 'BUTTON') {
        const t = el.innerText?.trim();
        if (t && /^[\d.]+[KMB]$/.test(t)) {
          kmbNonLabel.push({ tag: el.tagName, cls: el.className.substring(0, 60), text: t });
        }
      }
    }

    // 找变化百分比的完整元素（可能带正负号或颜色class）
    const pctFull = [];
    for (const el of document.querySelectorAll('*')) {
      if (el.children.length <= 2) {
        const t = el.innerText?.trim();
        if (t && /^[+\-]?[\d,.]+%$/.test(t) && t.length < 15) {
          pctFull.push({ tag: el.tagName, cls: el.className.substring(0, 80), text: t, childCount: el.children.length });
        }
      }
    }

    // 找带颜色class的变化容器（green/red/positive/negative/increase/decrease）
    const colorEls = [];
    for (const el of document.querySelectorAll('[class*="positive"],[class*="negative"],[class*="increase"],[class*="decrease"],[class*="green"],[class*="red"],[class*="up"],[class*="down"]')) {
      const t = el.innerText?.trim();
      if (t && t.length < 20 && /\d/.test(t)) {
        colorEls.push({ tag: el.tagName, cls: el.className.substring(0, 80), text: t });
      }
    }

    return {
      urlCellCount: urlCells.length,
      firstUrlText: urlCells[0]?.innerText,
      parentChain,
      kmbNonLabel: kmbNonLabel.slice(0, 20),
      pctFull: pctFull.slice(0, 20),
      colorEls: colorEls.slice(0, 20),
    };
  });

  console.log('url-cell-content 数量:', info.urlCellCount);
  console.log('第一个 URL:', info.firstUrlText);

  console.log('\n=== 从第一个 url-cell-content 往上的父链 ===');
  for (const p of info.parentChain) {
    console.log(`[${p.depth}] ${p.tag} children=${p.childCount} cls="${p.cls}"`);
    console.log(`    text: ${p.text}\n`);
  }

  console.log('\n=== 非 label/button 的 KMB 元素 ===');
  info.kmbNonLabel.forEach(e => console.log(e));

  console.log('\n=== 完整百分比元素 ===');
  info.pctFull.forEach(e => console.log(e));

  console.log('\n=== 带颜色class的元素 ===');
  info.colorEls.forEach(e => console.log(e));

  await page.close();
}

main().catch(console.error);
