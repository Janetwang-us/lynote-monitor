'use strict';
const axios = require('axios');
const fs = require('fs');

const DOMAINS = [
  'zerogpt.com','quillbot.com','gptzero.me','grammarly.com','humanizeai.pro',
  'copyleaks.com','iloveimg.com','youtubetotranscript.com','aidetector.com',
  'aihumanize.io','justdone.com','scribbr.com','turnitin.app','image.pi7.org',
  'youtube-transcript.io','tools.pdf24.org','textguard.ai','humalingo.com',
  'compress2go.com','superhumanizer.ai','pdfguru.com','bigpdf.11zon.com',
  'notegpt.io','pangram.com','go.phrasly.ai','compressnow.com','finalscanpro.com',
  'sidekicker.ai','scribbr.co.uk','pdfgear.com','decopy.ai','happyscribe.com',
  'audiototext.com','quetext.com','imagecompressor.com','try.undetectable.ai',
  'elevenlabs.io','files-editor.com','evernote.com','pdf.pi7.org','solvely.ai',
  'undetectable.ai','mydetector.ai','tinyjpg.com','humanizeai.io','getsolved.ai',
  'gowinston.ai','duplichecker.com','turboscribe.ai','paperpal.com','humbot.ai',
  'freeconvert.com','tactiq.io','tinypng.com','thebestpdf.com','turnitin.com.au',
  'humanize.ai','imageresizer.com','freepdfconvert.com','tubetranscript.com',
  'pdf2go.com','kome.ai','essayhumanizer.io','pdfleader.com','clideo.com',
  'uniscribe.co','compressjpeg.com','squoosh.app','writehuman.ai','drawboard.com',
  'vizard.ai','compressimage.io','kiin.ai','pdfsimpli.com','opus.pro','sejda.com',
  'gpthuman.ai','stealthwriter.ai','sarvam.ai','videotranscriber.ai','pdfeditor.org',
  'podcast.adobe.com','descript.com','pdfsmart.com','pdfcompressor.com',
  'compressimage.com','proactor.ai','wayin.ai','veed.io','youtubetotext.ai',
  'bestconverter.io','noteai.io','convert2.info','compress-or-die.com',
];

const PATHS = ['/pricing', '/plans', '/upgrade', '/subscribe', '/pricing-plans'];
const TIMEOUT = 8000;

async function checkUrl(url) {
  const opts = {
    timeout: TIMEOUT,
    maxRedirects: 5,
    validateStatus: s => s < 600,
    headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36' },
  };
  // 如果是内容超长错误，说明页面真实存在
  function isContentError(e) {
    return /maxContentLength|maxBodyLength|stream/i.test(e.message);
  }
  try {
    const res = await axios.head(url, opts);
    // 403 = 页面存在但拦截 bot；405 = 不支持 HEAD，降级 GET
    if (res.status === 405) {
      try {
        const g = await axios.get(url, { ...opts, maxContentLength: 2048 });
        return (g.status < 400 || g.status === 403) ? g.status : null;
      } catch(e) {
        return isContentError(e) ? 200 : null;  // 有内容 = 页面存在
      }
    }
    return (res.status < 400 || res.status === 403) ? res.status : null;
  } catch(e) {
    try {
      const g = await axios.get(url, { ...opts, maxContentLength: 2048 });
      return (g.status < 400 || g.status === 403) ? g.status : null;
    } catch(e2) {
      return isContentError(e2) ? 200 : null;
    }
  }
}

async function checkDomain(domain, index, total) {
  for (const path of PATHS) {
    const url = 'https://' + domain + path;
    const status = await checkUrl(url);
    if (status) {
      console.log(`[${index}/${total}] ✅ ${domain} → ${url} (${status})`);
      return { domain, pricingUrl: url, status };
    }
  }
  console.log(`[${index}/${total}] ❌ ${domain} → 无定价页`);
  return { domain, pricingUrl: null, status: '无定价页' };
}

async function main() {
  const total = DOMAINS.length;
  console.log(`开始检测 ${total} 个域名...\n`);
  const results = [];
  for (let i = 0; i < DOMAINS.length; i++) {
    const result = await checkDomain(DOMAINS[i], i + 1, total);
    results.push(result);
  }
  fs.writeFileSync('pricing-urls.json', JSON.stringify(results, null, 2));
  const found = results.filter(r => r.pricingUrl).length;
  console.log(`\n✅ 完成！找到定价页 ${found}/${total} 个，结果已保存到 pricing-urls.json`);
}

main();
