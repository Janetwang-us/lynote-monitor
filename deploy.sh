#!/bin/bash
# 【一键发布脚本】
# 运行这个脚本会：
#   1. 从飞书拉取最新数据，嵌入到 dashboard.html
#   2. 把 dashboard.html 推送到 GitHub
#   3. GitHub Pages 自动更新，1-2分钟内全球可访问
# 使用方式：./deploy.sh

set -e  # 任何步骤出错就立即停止，避免推送了坏数据

cd ~/lynote-monitor

echo "🔄 第一步：从飞书拉取最新数据并嵌入看板..."
node build.js
echo ""

echo "🔄 第二步：提交到 GitHub..."
git add dashboard.html
git commit -m "更新看板 $(date '+%Y-%m-%d %H:%M')"
git push origin main
echo ""

echo "✅ 部署完成！页面将在1-2分钟内更新"
echo "🔗 访问地址：https://janetwang-us.github.io/lynote-monitor/dashboard.html"
