'use strict';
const axios = require('axios');
const fs = require('fs');
require('dotenv').config();

// ── 二次探测额外路径（首次已试过 /pricing /plans /upgrade /subscribe /pricing-plans）
const EXTRA_PATHS = [
  '/premium', '/pro', '/price', '/prices', '/buy',
  '/subscription', '/subscriptions', '/payment',
  '/get-premium', '/upgrade-plan', '/plan', '/offers',
  '/pricing.html', '/plans.html',
];

const TIMEOUT = 8000;

// ── axios HEAD 检测 ────────────────────────────────────────────────
async function checkUrl(url) {
  try {
    const res = await axios.head(url, {
      timeout: TIMEOUT,
      maxRedirects: 5,
      validateStatus: s => s < 500,
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; PricingChecker/1.0)' },
    });
    return res.status < 400 ? res.status : null;
  } catch {
    return null;
  }
}

// ── 对单个域名尝试额外路径 ────────────────────────────────────────
async function retryDomain(domain, index, total) {
  for (const path of EXTRA_PATHS) {
    const url = 'https://' + domain + path;
    const status = await checkUrl(url);
    if (status) {
      console.log(`[${index}/${total}] ✅ ${domain} → ${url} (${status})`);
      return { domain, pricingUrl: url, status };
    }
  }
  console.log(`[${index}/${total}] ❌ ${domain} → 仍无定价页`);
  return { domain, pricingUrl: null, status: '无定价页' };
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

async function listTables(token) {
  const res = await axios.get(
    `https://open.feishu.cn/open-apis/bitable/v1/apps/${process.env.FEISHU_BASE_TOKEN}/tables`,
    { headers: { Authorization: 'Bearer ' + token } }
  );
  return res.data.data?.items || [];
}

async function createTable(token, name) {
  const res = await axios.post(
    `https://open.feishu.cn/open-apis/bitable/v1/apps/${process.env.FEISHU_BASE_TOKEN}/tables`,
    { table: { name, fields: [{ field_name: '域名', type: 1 }] } },
    { headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' } }
  );
  if (res.data.code !== 0) throw new Error('创建表失败: ' + res.data.msg);
  return res.data.data.table_id;
}

async function ensureFields(token, tableId) {
  const needed = [
    { field_name: '定价页URL', type: 1 },
    { field_name: '状态',      type: 1 },
  ];
  const res = await axios.get(
    `https://open.feishu.cn/open-apis/bitable/v1/apps/${process.env.FEISHU_BASE_TOKEN}/tables/${tableId}/fields`,
    { headers: { Authorization: 'Bearer ' + token } }
  );
  const existing = new Set((res.data.data?.items || []).map(f => f.field_name));
  for (const f of needed) {
    if (!existing.has(f.field_name)) {
      await axios.post(
        `https://open.feishu.cn/open-apis/bitable/v1/apps/${process.env.FEISHU_BASE_TOKEN}/tables/${tableId}/fields`,
        f,
        { headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' } }
      );
    }
  }
}

async function clearRecords(token, tableId) {
  // 分页拉取所有 record_id，批量删除
  let pageToken = '';
  const ids = [];
  do {
    const url = `https://open.feishu.cn/open-apis/bitable/v1/apps/${process.env.FEISHU_BASE_TOKEN}/tables/${tableId}/records`
      + `?page_size=500${pageToken ? '&page_token=' + pageToken : ''}`;
    const res = await axios.get(url, { headers: { Authorization: 'Bearer ' + token } });
    (res.data.data?.items || []).forEach(r => ids.push(r.record_id));
    pageToken = res.data.data?.has_more ? res.data.data.page_token : '';
  } while (pageToken);

  // 批量删除（每次最多 500）
  for (let i = 0; i < ids.length; i += 500) {
    await axios.delete(
      `https://open.feishu.cn/open-apis/bitable/v1/apps/${process.env.FEISHU_BASE_TOKEN}/tables/${tableId}/records/batch_delete`,
      {
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        data: { records: ids.slice(i, i + 500) },
      }
    );
  }
  if (ids.length) console.log(`  🗑️  已清空 ${ids.length} 条旧记录`);
}

async function batchInsert(token, tableId, records) {
  const base = process.env.FEISHU_BASE_TOKEN;
  for (const r of records) {
    const res = await axios.post(
      `https://open.feishu.cn/open-apis/bitable/v1/apps/${base}/tables/${tableId}/records`,
      { fields: { '域名': r.domain, '定价页URL': r.pricingUrl || '', '状态': r.pricingUrl ? '✅ 有定价页' : '❌ 无定价页' } },
      { headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' } }
    );
    if (res.data.code !== 0) throw new Error(`写入失败 code=${res.data.code}: ${res.data.msg}`);
  }
}

// ── 主流程 ────────────────────────────────────────────────────────
async function main() {
  // 1. 读取上次结果
  const all = JSON.parse(fs.readFileSync('pricing-urls.json', 'utf8'));
  const failed = all.filter(r => !r.pricingUrl);

  // 2. 二次探测
  console.log(`\n🔍 对 ${failed.length} 个域名补充路径探测...\n`);
  for (let i = 0; i < failed.length; i++) {
    const result = await retryDomain(failed[i].domain, i + 1, failed.length);
    // 更新 all 数组中对应项
    const idx = all.findIndex(r => r.domain === result.domain);
    if (idx !== -1) all[idx] = result;
  }

  // 3. 保存更新后的 JSON
  fs.writeFileSync('pricing-urls.json', JSON.stringify(all, null, 2));
  const found = all.filter(r => r.pricingUrl).length;
  console.log(`\n📄 JSON 已更新：共 ${found}/${all.length} 个有定价页\n`);

  // 4. 写入飞书
  console.log('📡 连接飞书...');
  const token = await getToken();

  // 直接使用 .env 中的 table ID，跳过 listTables（权限不足）
  const tableId = process.env.FEISHU_PRICING_TABLE_ID;
  if (!tableId) {
    console.log('\n⚠️  请在 .env 中设置 FEISHU_PRICING_TABLE_ID=tblXXXXXX');
    process.exit(1);
  }
  console.log(`  📋 使用表 (${tableId})`);

  // 确保字段存在（失败则跳过，手动在飞书建字段也可）
  try { await ensureFields(token, tableId); } catch(e) {
    console.log('  ⚠️  字段检查跳过（权限不足，请在飞书手动添加字段"域名"、"定价页URL"、"状态"）:', e.message);
  }
  await clearRecords(token, tableId);

  console.log(`  ⬆️  写入 ${all.length} 条记录...`);
  await batchInsert(token, tableId, all);

  console.log(`\n🎉 完成！${found}/${all.length} 个有定价页，数据已同步到飞书「${TABLE_NAME}」表`);
}

main().catch(e => console.error('❌', e.message));
