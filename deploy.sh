#!/bin/bash
# 【一键发布脚本】
# 这个脚本是在做什么：把你本地最新改好的 dashboard.html 推送到 GitHub，
#   GitHub 会自动把它发布到公网，1-2 分钟内任何人通过链接都能访问到最新版本。
# 为什么需要这个脚本：不用它的话，每次更新都要手动输 4 条命令，
#   顺序不能错、命令不能拼错，出错了还要排查。一个脚本搞定，不容易出错。
# 怎么用：在终端进入项目目录，运行 ./deploy.sh 即可。

# 第一步：进入项目目录（确保后续操作都在正确的位置执行）
cd ~/lynote-monitor

# 第二步：告诉 git"把 dashboard.html 的改动纳入这次提交"
# 为什么只加这一个文件：其他文件（如 .env 里的 API 密钥）不应该上传到公开的 GitHub
git add dashboard.html

# 第三步：给这次改动打上时间戳备注，方便以后查历史记录时知道哪次是什么时候改的
git commit -m "更新看板 $(date '+%Y-%m-%d %H:%M')"

# 第四步：把提交推送到 GitHub
# 如果不执行这步，改动只存在你自己电脑上，线上页面不会更新
git push origin main

echo "✅ 部署完成！页面将在1-2分钟内更新"
echo "🔗 访问地址：https://janetwang-us.github.io/lynote-monitor/dashboard.html"
