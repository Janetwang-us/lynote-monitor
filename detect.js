const { chromium } = require('playwright');
require('dotenv').config();

async function main() {
  const browser = await chromium.connectOverCDP('http://localhost:9222');
  const contexts = browser.contexts();
  const context = contexts[0];
  const pages = context.pages();
  
  const page = pages.find(p => p.url().includes('sim.3ue.com')) || pages[pages.length-1];
  console.log('当前页面:', page.url());
  
  const result = await page.evaluate(() => {
    const rows = document.querySelectorAll('tr, [class*="TableRow"], [class*="table-row"], [class*="Row"]');
    if (rows.length > 0) {
      return {
        type: 'rows',
        count: rows.length,
        firstRowHTML: rows[1]?.innerHTML?.substring(0, 500)
      };
    }
    const links = document.querySelectorAll('a[href*="sim.3ue.com"]');
    return {
      type: 'links',
      count: links.length,
      sample: Array.from(links).slice(0,3).map(l => l.innerText?.trim())
    };
  });
  
  console.log(JSON.stringify(result, null, 2));
}

main();
