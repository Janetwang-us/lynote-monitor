const axios = require('axios');
require('dotenv').config();

async function main() {
  // 1. 获取 token
  console.log('1. 获取飞书 token...');
  const tokenRes = await axios.post('https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal', {
    app_id: process.env.FEISHU_APP_ID,
    app_secret: process.env.FEISHU_APP_SECRET
  });
  console.log('   token 响应:', JSON.stringify(tokenRes.data));
  const token = tokenRes.data.tenant_access_token;
  if (!token) { console.error('❌ 获取 token 失败'); return; }

  // 2. 查询表格已有记录数
  console.log('\n2. 查询表格记录数...');
  const listRes = await axios.get(
    `https://open.feishu.cn/open-apis/bitable/v1/apps/${process.env.FEISHU_BASE_TOKEN}/tables/${process.env.FEISHU_TABLE_ID}/records?page_size=1`,
    { headers: { Authorization: 'Bearer ' + token } }
  );
  console.log('   查询响应:', JSON.stringify(listRes.data));

  // 3. 写入一条测试记录
  console.log('\n3. 写入测试记录...');
  const writeRes = await axios.post(
    `https://open.feishu.cn/open-apis/bitable/v1/apps/${process.env.FEISHU_BASE_TOKEN}/tables/${process.env.FEISHU_TABLE_ID}/records`,
    { fields: { '日期': Date.now(), '网站': 'test.com', '月流量': 999, '流量变化%': 1.00, '关键词': 'test', '排名': 1 } },
    { headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' } }
  );
  console.log('   写入响应:', JSON.stringify(writeRes.data));
}

main().catch(e => {
  console.error('❌ 错误:', e.response?.data || e.message);
});
