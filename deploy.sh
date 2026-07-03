#!/bin/bash
cd ~/lynote-monitor
git add dashboard.html
git commit -m "更新看板 $(date '+%Y-%m-%d %H:%M')"
git push origin main
echo "✅ 部署完成！页面将在1-2分钟内更新"
echo "🔗 访问地址：https://janetwang-us.github.io/lynote-monitor/dashboard.html"
