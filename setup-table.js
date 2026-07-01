const axios = require('axios');
require('dotenv').config();

async function getToken() {
  const res = await axios.post('https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal', {
    app_id: process.env.FEISHU_APP_ID,
    app_secret: process.env.FEISHU_APP_SECRET
  });
  return res.data.tenant_access_token;
}

async function setupTable() {
  const token = await getToken();
  const headers = { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' };
  const baseUrl = `https://open.feishu.cn/open-apis/bitable/v1/apps/${process.env.FEISHU_BASE_TOKEN}/tables/${process.env.FEISHU_TABLE_ID}/fields`;

  const fields = [
    { field_name: '日期', type: 5 },
    { field_name: '网站', type: 1 },
    { field_name: '月流量', type: 2 },
    { field_name: '流量变化%', type: 2 },
    { field_name: 'DR', type: 2 },
    { field_name: '关键词数', type: 2 },
    { field_name: '付费关键词数', type: 2 },
    { field_name: '反链数', type: 2 }
  ];

  for (const field of fields) {
    try {
      await axios.post(baseUrl, field, { headers });
      console.log(`✅ 创建字段: ${field.field_name}`);
    } catch(e) {
      console.log(`⚠️ 字段 ${field.field_name}: ${e.response?.data?.msg || e.message}`);
    }
  }
  console.log('完成！');
}

setupTable();

async function addExtraFields() {
  const token = await getToken();
  const headers = { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' };
  const baseUrl = `https://open.feishu.cn/open-apis/bitable/v1/apps/${process.env.FEISHU_BASE_TOKEN}/tables/${process.env.FEISHU_TABLE_ID}/fields`;

  const fields = [
    { field_name: '关键词', type: 1 },
    { field_name: '排名', type: 2 }
  ];

  for (const field of fields) {
    try {
      await axios.post(baseUrl, field, { headers });
      console.log(`✅ 创建字段: ${field.field_name}`);
    } catch(e) {
      console.log(`⚠️ 字段 ${field.field_name}: ${e.response?.data?.msg || e.message}`);
    }
  }
  console.log('完成！');
}

addExtraFields();
