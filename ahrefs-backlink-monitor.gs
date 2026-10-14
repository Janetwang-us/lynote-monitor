/**
 * Lynote.ai Ahrefs外链恶意攻击监控系统
 * 部署方式：粘贴到 Google Sheet 绑定的 Apps Script 项目里
 * 详细部署/使用说明见 ahrefs-backlink-monitor-使用说明.md
 */

// ========== 配置项（Tab名/表头，如需修改需与Sheet实际结构保持一致）==========
var CONFIG_SHEET_NAME = '配置';
var HISTORY_SHEET_NAME = '历史全量';
var ALERT_SHEET_NAME = '本周预警';
var PROCESSED_PREFIX = '[已处理] ';
var LOOKBACK_DAYS = 8;

/**
 * 主函数：由每周一时间驱动触发器调用
 */
function weeklyBacklinkCheck() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var configSheet = ss.getSheetByName(CONFIG_SHEET_NAME);
  var folderId = configSheet.getRange('B1').getValue();
  var alertEmail = configSheet.getRange('B2').getValue();
  var folder = DriveApp.getFolderById(folderId);

  // 1. 在文件夹里找本周待处理的文件
  var targetFile = findWeeklyFile_(folder);
  if (!targetFile) {
    sendNoFileEmail_(alertEmail, folder.getUrl());
    return;
  }

  // 2. 解析文件（自动兼容编码和分隔符）
  var records = parseAhrefsExport_(targetFile);

  var historySheet = ss.getSheetByName(HISTORY_SHEET_NAME);
  var alertSheet = ss.getSheetByName(ALERT_SHEET_NAME);

  // 3. 读取历史全量的来源URL，构建去重Set
  var existingUrls = getExistingUrls_(historySheet);

  var now = new Date();
  var newRecords = [];
  var maliciousRecords = [];
  var historyRowsToAppend = [];

  // 4. 遍历本次文件的每一行，判断是否是本周新增
  for (var i = 0; i < records.length; i++) {
    var r = records[i];
    if (!r.url || existingUrls.has(r.url)) continue; // 已存在，跳过

    existingUrls.add(r.url); // 防止同一文件内部重复
    newRecords.push(r);
    historyRowsToAppend.push([now, r.url, r.title, r.dr, r.anchor, r.firstSeen]);

    if (isMalicious_(r)) {
      maliciousRecords.push(r);
    }
  }

  // 5. 追加写入历史全量Tab（不清空，永久累积）
  if (historyRowsToAppend.length > 0) {
    historySheet.getRange(historySheet.getLastRow() + 1, 1, historyRowsToAppend.length, 6)
      .setValues(historyRowsToAppend);
  }

  // 6. 本周预警Tab：先清空旧内容，再写入本次识别出的恶意记录
  clearAlertSheet_(alertSheet);
  if (maliciousRecords.length > 0) {
    var alertRows = maliciousRecords.map(function (r) {
      return [now, r.title, r.url, r.dr, r.anchor, r.firstSeen];
    });
    alertSheet.getRange(2, 1, alertRows.length, 6).setValues(alertRows);
  }

  // 7. 给处理过的文件改名，避免下次重复处理
  targetFile.setName(PROCESSED_PREFIX + targetFile.getName());

  // 8. 发送汇总邮件
  sendSummaryEmail_(alertEmail, targetFile.getName(), newRecords.length, maliciousRecords, ss.getUrl());
}

/**
 * 在文件夹里找最近8天内修改过、且文件名不是"[已处理]"开头的文件
 * 如果有多个符合条件的文件，取最近修改的那个
 */
function findWeeklyFile_(folder) {
  var cutoff = new Date();
  cutoff.setDate(cutoff.getDate() - LOOKBACK_DAYS);

  var files = folder.getFiles();
  var candidate = null;
  while (files.hasNext()) {
    var f = files.next();
    if (f.getName().indexOf(PROCESSED_PREFIX) === 0) continue;
    if (f.getLastUpdated() < cutoff) continue;
    if (!candidate || f.getLastUpdated() > candidate.getLastUpdated()) {
      candidate = f;
    }
  }
  return candidate;
}

/**
 * 解析Ahrefs导出文件：自动探测编码（UTF-16LE优先，失败降级UTF-8）
 * 和分隔符（Tab优先，失败降级逗号），按表头动态定位列
 */
function parseAhrefsExport_(file) {
  var blob = file.getBlob();
  var text = readFileAsText_(blob);
  text = text.replace(/^﻿/, ''); // 去掉可能残留的BOM字符

  var firstLine = text.split(/\r\n|\n|\r/)[0];
  var delimiter = firstLine.indexOf('\t') !== -1 ? '\t' : ',';

  var rows = parseDelimitedText_(text, delimiter);
  if (!rows || rows.length < 2) return [];

  var header = rows[0];
  var idx = {
    title: header.indexOf('Referring page title'),
    url: header.indexOf('Referring page URL'),
    dr: header.indexOf('Domain rating'),
    anchor: header.indexOf('Anchor'),
    firstSeen: header.indexOf('First seen')
  };

  var records = [];
  for (var i = 1; i < rows.length; i++) {
    var row = rows[i];
    if (!row || row.length === 0) continue;
    var url = idx.url > -1 ? row[idx.url] : '';
    if (!url) continue; // 跳过空行

    records.push({
      title: idx.title > -1 ? row[idx.title] : '',
      url: url,
      dr: idx.dr > -1 ? row[idx.dr] : '',
      anchor: idx.anchor > -1 ? row[idx.anchor] : '',
      firstSeen: idx.firstSeen > -1 ? row[idx.firstSeen] : ''
    });
  }
  return records;
}

/**
 * 按分隔符手动切分文本为行/列，不用Utilities.parseCsv
 * 原因：Ahrefs导出文件里字段常包含未按标准转义的引号，会导致parseCsv直接抛"Could not parse text"异常，
 * 而Tab分隔场景下字段本身基本不含Tab字符，不需要走严格的CSV引号转义规则，简单切分+去包裹引号即可
 */
function parseDelimitedText_(text, delimiter) {
  var lines = text.split(/\r\n|\n|\r/);
  var rows = [];
  for (var i = 0; i < lines.length; i++) {
    var line = lines[i];
    if (line === '') continue; // 跳过空行

    var cells = line.split(delimiter).map(function (cell) {
      var c = cell;
      if (c.length >= 2 && c.charAt(0) === '"' && c.charAt(c.length - 1) === '"') {
        c = c.substring(1, c.length - 1);
      }
      return c.replace(/""/g, '"');
    });
    rows.push(cells);
  }
  return rows;
}

/**
 * 读取文件字节，探测BOM判断是否UTF-16LE，否则按UTF-8解码
 */
function readFileAsText_(blob) {
  var bytes = blob.getBytes();
  var isUtf16LE = bytes.length >= 2 && (bytes[0] & 0xFF) === 0xFF && (bytes[1] & 0xFF) === 0xFE;

  try {
    if (isUtf16LE) {
      return Utilities.newBlob(bytes).getDataAsString('UTF-16LE');
    }
    return blob.getDataAsString('UTF-8');
  } catch (e) {
    // 兜底：探测失败时统一尝试UTF-8
    return blob.getDataAsString('UTF-8');
  }
}

/**
 * 判断一条外链是否恶意，命中任一规则即为恶意
 */
function isMalicious_(record) {
  var url = record.url || '';
  var anchor = record.anchor || '';
  var title = record.title || '';
  var dr = parseFloat(record.dr);

  // 规则1：垃圾TLD域名 + DR极低（两者同时满足才判定）
  // 域名部分允许含连字符（真实攻击样本里有bhs-links-er.xyz这种写法，严格要求连续字母数字会漏判）
  // 不含.top：实测.top被不少正常的小型AI工具导航站使用（域名是真实单词，非乱码），
  // 而目前观察到的真实攻击样本没有一个用.top，放入会产生大量误报
  var cheapTldPattern = /:\/\/(www\.)?[a-z0-9-]+\.(info|asia|pro|xyz|shop|cfd|club|icu)(\/|$)/i;
  if (cheapTldPattern.test(url) && !isNaN(dr) && dr <= 0.5) return true;

  // 规则2：锚文本或标题包含 Telegram 或 Black Hat SEO
  // （同时检查标题：实测有样本把"Black Hat SEO"字样放在标题里而不是锚文本里，只查锚文本会漏判）
  var combinedText = anchor + ' ' + title;
  if (/telegram/i.test(combinedText) || /black hat seo/i.test(combinedText)) return true;

  // 规则3：来源页标题伪装成政府/国际组织名义
  var titleKeywords = ['Government', 'Ministry', 'Federal Bureau', 'Interpol', 'Department of', 'Bureau of', 'United Nations'];
  var lowerTitle = title.toLowerCase();
  for (var i = 0; i < titleKeywords.length; i++) {
    if (lowerTitle.indexOf(titleKeywords[i].toLowerCase()) !== -1) return true;
  }

  // 原规则4（DR≤0.5单独判定）已删除：实测大量正常的小型/新站（尤其是AI工具导航站）DR也是0-0.5，
  // 单独用DR判断误报率极高，现在DR只作为规则1里TLD判定的辅助条件

  return false;
}

/**
 * 从历史全量Tab的B列读取所有已存在的来源URL，构建去重Set
 */
function getExistingUrls_(historySheet) {
  var set = new Set();
  var lastRow = historySheet.getLastRow();
  if (lastRow < 2) return set;

  var values = historySheet.getRange(2, 2, lastRow - 1, 1).getValues();
  for (var i = 0; i < values.length; i++) {
    if (values[i][0]) set.add(values[i][0]);
  }
  return set;
}

/**
 * 清空本周预警Tab从第2行开始的旧内容
 */
function clearAlertSheet_(alertSheet) {
  var lastRow = alertSheet.getLastRow();
  if (lastRow > 1) {
    alertSheet.getRange(2, 1, lastRow - 1, alertSheet.getLastColumn()).clearContent();
  }
}

/**
 * 找不到本周文件时发送提醒邮件
 */
function sendNoFileEmail_(email, folderUrl) {
  var subject = '⚠️ Lynote外链监控: 本周未收到Ahrefs导出文件';
  var body = '本周（近' + LOOKBACK_DAYS + '天）在监控文件夹里没有找到新的Ahrefs外链导出文件，请尽快手动导出并上传。\n\n' +
    '文件夹链接：' + folderUrl;
  MailApp.sendEmail(email, subject, body);
}

/**
 * 处理完成后发送汇总邮件
 */
function sendSummaryEmail_(email, fileName, newCount, maliciousRecords, sheetUrl) {
  var maliciousCount = maliciousRecords.length;
  var subject = maliciousCount > 0
    ? '🚨 Lynote外链监控: 发现 ' + maliciousCount + ' 条疑似恶意外链'
    : '✅ Lynote外链监控: 本周无异常';

  var lines = [];
  lines.push('本次处理文件：' + fileName);
  lines.push('本周新增外链总数：' + newCount);
  lines.push('本周新增中判定为恶意的数量：' + maliciousCount);

  if (maliciousCount > 0) {
    lines.push('');
    lines.push('前' + Math.min(5, maliciousCount) + '条预览：');
    maliciousRecords.slice(0, 5).forEach(function (r) {
      lines.push('[DR ' + r.dr + '] ' + r.url);
    });
    lines.push('');
    lines.push('完整数据请查看Sheet：' + sheetUrl);
  } else {
    lines.push('');
    lines.push('本周未发现新的恶意外链模式。');
  }

  MailApp.sendEmail(email, subject, lines.join('\n'));
}
