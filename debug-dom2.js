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
  await page.waitForSelector('span.min-value', { timeout: 30000 });
  await page.waitForTimeout(2000);

  // 先滚动到底，触发懒加载更多行
  for (let i = 0; i < 6; i++) {
    await page.evaluate((step) => window.scrollTo(0, 800 + step * 400), i);
    await page.waitForTimeout(600);
  }
  await page.waitForTimeout(1000);

  const info = await page.evaluate(() => {
    // 1. label 数量（点击次数）
    const labels = [...document.querySelectorAll('label')]
      .filter(el => /^[\d.]+[KMB]$/.test(el.innerText?.trim()));

    // 2. span.min-value 数量（流量占比%）
    const minValues = [...document.querySelectorAll('span.min-value')];

    // 3. 找变化方向：找含有↑↓或 increase/decrease 的元素
    const changeEls = [];
    for (const el of document.querySelectorAll('*')) {
      if (el.children.length === 0) {
        const t = el.innerText?.trim();
        if (t && /[↑↓▲▼]/.test(t)) {
          changeEls.push({ tag: el.tagName, cls: el.className.substring(0, 60), text: t });
        }
      }
    }

    // 4. 找含有完整 change % 的父元素（同时有箭头和%）
    const changeContainers = [];
    for (const el of document.querySelectorAll('*')) {
      const t = el.innerText?.trim();
      if (t && /[↑↓]/.test(t) && /\d+\.\d+%/.test(t) && t.length < 30) {
        changeContainers.push({ tag: el.tagName, cls: el.className.substring(0, 60), text: t, childCount: el.children.length });
      }
    }

    // 5. 找排名最高的网址 — 找包含路径的 URL 文本（含 /）
    const urlEls = [];
    for (const el of document.querySelectorAll('*')) {
      if (el.children.length === 0) {
        const t = el.innerText?.trim();
        if (t && /^[a-zA-Z0-9-]+\.[a-zA-Z]{2,}\//.test(t) && t.length < 100) {
          urlEls.push({ tag: el.tagName, cls: el.className.substring(0, 60), text: t });
        }
      }
    }

    // 6. 第一个 label 的父链，看看能不能找到整行结构
    const firstLabel = labels[0];
    const parentChain = [];
    if (firstLabel) {
      let el = firstLabel;
      for (let i = 0; i < 12; i++) {
        el = el.parentElement;
        if (!el) break;
        parentChain.push({
          tag: el.tagName,
          cls: el.className.substring(0, 80),
          childCount: el.children.length,
          textPreview: el.innerText?.trim().substring(0, 150)
        });
      }
    }

    return {
      labelCount: labels.length,
      minValueCount: minValues.length,
      changeElsSample: changeEls.slice(0, 10),
      changeContainersSample: changeContainers.slice(0, 10),
      urlElsSample: urlEls.slice(0, 15),
      parentChain,
    };
  });

  console.log('label 数量:', info.labelCount);
  console.log('min-value 数量:', info.minValueCount);
  console.log('\n=== 含↑↓的元素 ===');
  info.changeElsSample.forEach(e => console.log(e));
  console.log('\n=== 含↑↓+%的容器 ===');
  info.changeContainersSample.forEach(e => console.log(e));
  console.log('\n=== 排名最高的网址元素 ===');
  info.urlElsSample.forEach(e => console.log(e));
  console.log('\n=== 第一个 label 的父链 ===');
  info.parentChain.forEach((p, i) => console.log(`[${i}] ${p.tag} cls="${p.cls}" children=${p.childCount}\n    text: ${p.textPreview}\n`));

  await page.close();
}

main().catch(console.error);
