// 一次性运行：更新飞书多维表格字段结构，使其与 SimilarWeb 列名一致
const axios = require('axios');
require('dotenv').config();

const BASE = `https://open.feishu.cn/open-apis/bitable/v1/apps/${process.env.FEISHU_BASE_TOKEN}/tables/${process.env.FEISHU_TABLE_ID}`;

async function getToken() {
  const res = await axios.post('https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal', {
    app_id: process.env.FEISHU_APP_ID,
    app_secret: process.env.FEISHU_APP_SECRET
  });
  return res.data.tenant_access_token;
}

async function getFields(token) {
  const res = await axios.get(`${BASE}/fields`, { headers: { Authorization: 'Bearer ' + token } });
  if (res.data.code !== 0) throw new Error('getFields: ' + res.data.msg);
  return res.data.data.items;
}

async function updateField(token, fieldId, body) {
  const res = await axios.put(`${BASE}/fields/${fieldId}`, body,
    { headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' } });
  if (res.data.code !== 0) throw new Error(`updateField ${fieldId}: ${res.data.msg} — ${JSON.stringify(res.data.error)}`);
  return res.data;
}

async function createField(token, body) {
  const res = await axios.post(`${BASE}/fields`, body,
    { headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' } });
  if (res.data.code !== 0) throw new Error(`createField ${body.field_name}: ${res.data.msg} — ${JSON.stringify(res.data.error)}`);
  console.log('  ✅ 创建字段:', body.field_name);
  return res.data;
}

async function deleteField(token, fieldId, name) {
  const res = await axios.delete(`${BASE}/fields/${fieldId}`,
    { headers: { Authorization: 'Bearer ' + token } });
  if (res.data.code !== 0) throw new Error(`deleteField ${name}: ${res.data.msg}`);
  console.log('  🗑  删除字段:', name);
}

async function main() {
  const token = await getToken();
  console.log('✅ token 获取成功');

  const fields = await getFields(token);
  console.log('\n当前字段:');
  fields.forEach(f => console.log(`  id=${f.field_id} name="${f.field_name}" type=${f.type}`));

  // 字段类型常量：1=文本 2=数字
  const byName = Object.fromEntries(fields.map(f => [f.field_name, f]));

  // ── 重命名/类型更新：旧名 → 新名 ──────────────────────────────────
  const renames = [
    { old: '网站',    newName: '域',               type: 1 },
    { old: '关键词',  newName: '关键词',             type: 1 },
    { old: '排名',    newName: '排名',               type: 2 },
  ];

  // 需要删除的旧字段（会被新字段替代）
  const toDelete = ['日期', '月流量', '流量变化%'];

  // 需要新建的字段
  const toCreate = [
    { field_name: '月份',             type: 1 },
    { field_name: '域名搜索点击次数', type: 2 },
    { field_name: '更改',             type: 2 },
    { field_name: '排名最高的网址',   type: 1 },
  ];

  console.log('\n── 重命名字段 ──');
  for (const r of renames) {
    const f = byName[r.old];
    if (!f) { console.log(`  ⚠️  找不到字段 "${r.old}"，跳过`); continue; }
    if (f.field_name === r.newName && f.type === r.type) {
      console.log(`  ✅ 已是目标状态: "${r.newName}"`); continue;
    }
    await updateField(token, f.field_id, { field_name: r.newName, type: r.type });
    console.log(`  ✅ "${r.old}" → "${r.newName}"`);
  }

  console.log('\n── 删除旧字段 ──');
  for (const name of toDelete) {
    const f = byName[name];
    if (!f) { console.log(`  ⚠️  找不到字段 "${name}"，跳过`); continue; }
    await deleteField(token, f.field_id, name);
  }

  console.log('\n── 创建新字段 ──');
  // 刷新字段列表，避免重复创建
  const freshFields = await getFields(token);
  const freshNames = new Set(freshFields.map(f => f.field_name));
  for (const f of toCreate) {
    if (freshNames.has(f.field_name)) {
      console.log(`  ✅ 字段已存在: "${f.field_name}"`); continue;
    }
    await createField(token, f);
  }

  console.log('\n🎉 表格结构更新完成！最终字段:');
  const final = await getFields(token);
  final.forEach(f => console.log(`  name="${f.field_name}" type=${f.type}`));
}

main().catch(e => console.error('❌', e.response?.data || e.message));
