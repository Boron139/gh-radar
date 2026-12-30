/* 仓库雷达（GH Radar）— 界面与业务逻辑（ES5，兼容旧 WebView） */
(function () {
  'use strict';

  var A = window.API;
  var Native = window.GHB || null;

  var cfg = A.cfg.load();
  var watch = A.readJSON('gh_watch', []);
  var hist = A.readJSON('gh_hist', []);

  var S = {
    tab: 'discover',
    dltasks: [],
    dlDir: '',
    appVer: '',
    selfRel: null,
    selfMsg: '',
    selfName: '',
    selfUrl: '',
    bakPath: '',
    disc: 'trend',
    discData: {},
    discErr: {},
    discLoading: null,
    q: '',
    results: [],
    searchErr: '',
    searching: false,
    page: 1,
    hasMore: false,
    detail: null,
    detailRepo: null,
    detailRels: [],
    detailErr: '',
    showReadme: false,
    readme: null,
    releasesAll: false,
    checking: false,
    checkDone: 0,
    checkTotal: 0,
    apps: [],
    pickerFull: null
  };

  var DEVICE_ABI = '';
  try { if (Native && Native.abi) DEVICE_ABI = String(Native.abi() || ''); } catch (e) {}

  /* ---------------- 小工具 ---------------- */
  function $(id) { return document.getElementById(id); }
  function h(s) { return A.esc(s); }
  function pad(n) { return n < 10 ? '0' + n : '' + n; }

  function letter(name) {
    var c = (name || '?').charAt(0).toUpperCase();
    var svg = '<svg xmlns="http://www.w3.org/2000/svg" width="76" height="76"><rect width="76" height="76" rx="18" fill="#1b2733"/>' +
      '<text x="38" y="50" font-size="32" fill="#56d364" text-anchor="middle" font-family="sans-serif">' + c + '</text></svg>';
    return 'data:image/svg+xml;utf8,' + encodeURIComponent(svg);
  }
  function av(url, name) {
    return '<img class="avatar" src="' + h(url || letter(name)) + '" onerror="this.onerror=null;this.src=\'' + letter(name) + '\'">';
  }

  var toastTimer;
  function toast(msg) {
    var t = $('toast');
    t.textContent = msg;
    t.className = 'show';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.className = ''; }, 2200);
  }

  function findWatch(full) {
    for (var i = 0; i < watch.length; i++) if (watch[i].full === full) return watch[i];
    return null;
  }
  function updateBadge() {
    var n = 0;
    for (var i = 0; i < watch.length; i++) if (watch[i].hasUpdate) n++;
    var b = $('tabBadge');
    if (n > 0) { b.textContent = n > 99 ? '99+' : n; b.className = 'badge show'; }
    else b.className = 'badge';

    var run = 0, list = S.dltasks || [];
    for (var k = 0; k < list.length; k++) if (list[k].state === 'run') run++;
    var db = $('dlBadge');
    if (db) {
      if (run > 0) { db.textContent = run; db.className = 'badge show'; }
      else db.className = 'badge';
    }
  }

  function saveWatch() {
    try {
      watch.sort(function (a, b) { return (b.hasUpdate ? 1 : 0) - (a.hasUpdate ? 1 : 0); });
      A.writeJSON('gh_watch', watch);
      if (Native && Native.saveWatch) {
        var slim = [];
        for (var i = 0; i < watch.length; i++) {
          slim.push({ full: watch[i].full, name: watch[i].name, tag: watch[i].latest || watch[i].tag || '' });
        }
        Native.saveWatch(JSON.stringify(slim));
      }
    } catch (e) {}
    updateBadge();
  }

  function pushHist(q) {
    for (var i = hist.length - 1; i >= 0; i--) if (hist[i] === q) hist.splice(i, 1);
    hist.unshift(q);
    if (hist.length > 8) hist.length = 8;
    A.writeJSON('gh_hist', hist);
  }

  function official(rels) {
    var out = [];
    for (var i = 0; i < rels.length; i++) {
      if (rels[i].draft) continue;
      if (cfg.officialOnly && rels[i].prerelease) continue;
      out.push(rels[i]);
    }
    return out;
  }

  /* ---------------- 版本 / 附件识别 ---------------- */
  function hashStr(s) {
    var h = 5381;
    s = String(s || '');
    for (var i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
    return (h >>> 0).toString(36);
  }

  /* 安装包判定：后缀 + content_type 双保险，兼容 .apk / .apks / .xapk */
  function apkLike(a) {
    if (!a) return false;
    if (/\.(apk|apks|xapk)$/i.test(String(a.name || ''))) return true;
    return String(a.content_type || '').toLowerCase().indexOf('android.package') >= 0;
  }

  function apkAssets(rel) {
    var out = [], as = (rel && rel.assets) || [];
    for (var i = 0; i < as.length; i++) if (apkLike(as[i])) out.push(as[i]);
    return out;
  }

  /* 按语义化版本挑最新；includePre=false 只算正式版 */
  function latestOf(rels, includePre) {
    var best = null;
    for (var i = 0; i < (rels || []).length; i++) {
      var r = rels[i];
      if (!r || r.draft || !r.tag_name) continue;
      if (!includePre && r.prerelease) continue;
      if (!best || A.isNewer(r.tag_name, best.tag_name)) best = r;
    }
    return best;
  }

  /* 最新“带安装包”的版本，供最新版没附包时回退 */
  function newestWithApk(rels) {
    var best = null;
    for (var i = 0; i < (rels || []).length; i++) {
      var r = rels[i];
      if (!r || r.draft || !r.tag_name) continue;
      if (!apkAssets(r).length) continue;
      if (!best || A.isNewer(r.tag_name, best.tag_name)) best = r;
    }
    return best;
  }

  /* 版本内容指纹：标签 + 附件名单与大小 + 说明正文，用来发现“同一版本被改过” */
  function assetSig(rel) {
    if (!rel) return '';
    var as = rel.assets || [], parts = [];
    for (var i = 0; i < as.length; i++) parts.push(as[i].name + ':' + as[i].size);
    parts.sort();
    return hashStr(rel.tag_name + '|' + parts.join(',') + '|' + String(rel.body || ''));
  }

  function skeleton(n) {
    var s = '';
    for (var i = 0; i < n; i++) {
      s += '<div class="card"><div class="row"><div class="sk" style="width:38px;height:38px;border-radius:9px"></div>' +
        '<div style="flex:1"><div class="sk" style="height:13px;width:62%"></div>' +
        '<div class="sk" style="height:11px;width:92%;margin-top:7px"></div>' +
        '<div class="sk" style="height:11px;width:44%;margin-top:5px"></div></div></div></div>';
    }
    return s;
  }

  function errBox(msg, btnText, act) {
    return '<div class="empty"><span class="big">📡</span>' + h(msg) +
      '<br><button class="btn" data-act="' + h(act) + '" style="margin-top:12px">' + h(btnText) + '</button>' +
      '<br><span style="font-size:11px;color:#5d6b7a">可在设置里换 API 镜像，或填一个 GitHub Token 提高额度</span></div>';
  }

  /* ---------------- 顶栏状态 ---------------- */
  function refreshStatus(ok) {
    var dot = $('dot'), t = $('statusText');
    if (ok === false) { dot.className = 'dot bad'; t.textContent = '镜像不可用'; return; }
    var best = null;
    for (var i = 0; i < cfg.api.length; i++) {
      var m = cfg.api[i];
      if (m.on === false || m.ok === false) continue;
      if (!best || (m.ms && best.ms && m.ms < best.ms) || (!best.ms && m.ms)) best = m;
    }
    if (best && best.ms) {
      dot.className = 'dot ok';
      t.textContent = '在线 · ' + best.url.replace(/^https?:\/\//, '').replace(/\/$/, '') + ' · ' + best.ms + 'ms';
    } else if (best) {
      dot.className = 'dot ok';
      t.textContent = '镜像就绪 · ' + best.url.replace(/^https?:\/\//, '').replace(/\/$/, '');
    } else {
      dot.className = 'dot';
      t.textContent = '镜像待测';
    }
  }

  /* ---------------- 渲染：发现 ---------------- */
  function discQuery(kind) {
    var now = new Date();
    function d(n) {
      var t = new Date(now.getTime() - n * 86400000);
      return t.getFullYear() + '-' + pad(t.getMonth() + 1) + '-' + pad(t.getDate());
    }
    if (kind === 'trend') return { q: 'stars:>5000 pushed:>' + d(45), sort: 'stars' };
    if (kind === 'updated') return { q: 'stars:>200 pushed:>' + d(5), sort: 'updated' };
    return { q: 'created:>' + d(120) + ' stars:>20', sort: 'stars' };
  }
  function discTitle(k) {
    return k === 'trend' ? '🔥 近期热门' : (k === 'updated' ? '🆕 最近更新' : '✨ 新项目');
  }
  function segBtn(v, label, act) {
    var on = (act === 'disc' ? S.disc === v : false);
    return '<button data-act="' + act + '" data-v="' + v + '" class="' + (on ? 'on' : '') + '">' + label + '</button>';
  }

  function repoCard(r, ctx) {
    var full = r.full_name || '';
    if (!full) return '';
    var parts = full.split('/');
    var w = findWatch(full);
    var desc = r.description || '作者未填写简介';
    var meta = '<span class="star">★ ' + A.fmtNum(r.stargazers_count) + '</span>';
    if (r.language) meta += '<span>' + h(r.language) + '</span>';
    if (r.pushed_at) meta += '<span>更新 ' + A.ago(r.pushed_at) + '</span>';
    if (r.archived) meta += '<span style="color:#d29922">已归档</span>';
    return '<div class="card">' +
      '<div class="row" data-act="open" data-v="' + h(full) + '">' +
      av(r.owner && r.owner.avatar_url, parts[1]) +
      '<div style="flex:1;min-width:0">' +
      '<div class="name">' + h(parts[0]) + '<span class="owner">/</span>' + h(parts[1]) + '</div>' +
      '<p class="desc">' + h(desc) + '</p>' +
      '<div class="meta">' + meta + '</div>' +
      '</div></div>' +
      '<div class="btns">' +
      '<button class="btn sm ghost" data-act="open" data-v="' + h(full) + '">详情</button>' +
      '<button class="btn sm ghost" data-act="open-ext" data-v="' + h(r.html_url || ('https://github.com/' + full)) + '">浏览器</button>' +
      '<span style="flex:1"></span>' +
      (w ? '<button class="btn sm primary" data-act="open" data-v="' + h(full) + '">已监控</button>'
        : '<button class="btn sm" data-act="watch-add" data-v="' + h(full) + '">＋ 监控</button>') +
      '</div></div>';
  }

  function viewDiscover() {
    var k = S.disc, data = S.discData[k], err = S.discErr[k];
    var html = '<div class="seg">' +
      '<button data-act="disc" data-v="trend" class="' + (k === 'trend' ? 'on' : '') + '">热门榜</button>' +
      '<button data-act="disc" data-v="updated" class="' + (k === 'updated' ? 'on' : '') + '">最近更新</button>' +
      '<button data-act="disc" data-v="new" class="' + (k === 'new' ? 'on' : '') + '">新项目</button>' +
      '</div>';
    html += '<div class="hint">榜单来自 GitHub 搜索接口，自动走当前最快的 API 镜像。</div>';
    if (S.discLoading === k) html += skeleton(5);
    else if (err) html += errBox(err, '重新加载', 'disc-reload');
    else if (!data) html += skeleton(5);
    else {
      html += '<div class="section-title">' + discTitle(k) + '<span class="act">' + data.length + ' 个</span></div>';
      if (!data.length) html += '<div class="empty">这里暂时没有结果</div>';
      for (var i = 0; i < data.length; i++) html += repoCard(data[i], 'disc');
    }
    return html;
  }

  /* ---------------- 渲染：搜索 ---------------- */
  function viewSearch() {
    var html = '<div class="searchbox">' +
      '<input id="q" type="search" placeholder="软件名，或粘贴 github.com/作者/仓库" value="' + h(S.q) + '" data-act="noop">' +
      '<button class="go" data-act="search">检索</button></div>' +
      '<div class="hint">支持 <b>关键词</b>（如 shizuku / adblock / 开源阅读）、<b>项目网址</b>、<b>owner/repo</b> 三种写法。</div>';

    if (hist.length) {
      html += '<div class="chips">';
      for (var i = 0; i < hist.length; i++) {
        html += '<button class="chip" data-act="hist" data-v="' + h(hist[i]) + '">' + h(hist[i]) + '</button>';
      }
      html += '</div>';
    }

    if (S.searching) html += '<div style="margin-top:14px">' + skeleton(4) + '</div>';
    else if (S.searchErr) html += errBox(S.searchErr, '重新检索', 'search');
    else if (S.results.length) {
      html += '<div class="section-title">搜索结果<span class="act">已加载 ' + S.results.length + ' 个</span></div>';
      for (var j = 0; j < S.results.length; j++) html += repoCard(S.results[j], 'search');
      if (S.hasMore) html += '<button class="btn" data-act="more" style="width:100%;padding:10px;margin-top:4px">加载更多</button>';
    } else {
      html += '<div class="empty"><span class="big">🔍</span>输入软件名或项目网址开始检索<br>' +
        '<span style="font-size:11.5px">例：Shizuku、https://github.com/RikkaApps/Shizuku</span></div>';
    }
    return html;
  }

  /* ---------------- 渲染：监控 ---------------- */
  function viewWatch() {
    var n = watch.length, up = 0;
    for (var i = 0; i < n; i++) if (watch[i].hasUpdate) up++;
    var html = '<div class="summary">' +
      '<div class="col"><div class="n">' + up + '</div><div class="lab">待更新</div></div>' +
      '<div class="col"><div class="n">' + n + '</div><div class="lab">已监控</div></div>' +
      '<div class="grow"></div>' +
      '<button class="btn primary" data-act="check-all">' + (S.checking ? '检查中 ' + S.checkDone + '/' + S.checkTotal : '↻ 全部检查') + '</button>' +
      '</div>';

    if (!n) {
      return html + '<div class="empty"><span class="big">📡</span>还没有监控任何项目<br>' +
        '在搜索页找到项目后点“＋ 监控”<br>' +
        '<button class="btn primary" data-act="tab" data-v="search" style="margin-top:14px">去搜索</button></div>';
    }

    for (var k = 0; k < watch.length; k++) {
      var w = watch[k];
      var statusPill = '';
      if (w.hasUpdate && w.soft) statusPill = '<span class="pill" style="color:#d29922;border-color:#5a4310">内容更新</span>';
      else if (w.hasUpdate) statusPill = '<span class="pill green">新版本 ' + h(w.latest) + '</span>';
      else if (w.status === 'none') statusPill = '<span class="pill gray">无 Release</span>';
      else if (w.status === 'pre') statusPill = '<span class="pill" style="color:#d29922;border-color:#5a4310">仅预发布</span>';
      else if (w.status === 'err') statusPill = '<span class="pill red">检查失败</span>';
      else if (w.latest) statusPill = '<span class="pill gray">已是最新</span>';
      else statusPill = '<span class="pill gray">未检查</span>';

      var pair = '';
      if (w.hasUpdate && w.tag && w.latest) {
        pair = '<div class="pair"><span class="from">' + h(w.tag) + '</span><span class="arrow">→</span>' +
          '<span class="to">' + h(w.latest) + '</span></div>';
      } else if (w.localVer && w.latest) {
        pair = '<div class="pair"><span class="from">本机 ' + h(w.localVer) + '</span><span class="arrow">→</span>' +
          '<span class="to">' + h(w.latest) + '</span></div>';
      }

      html += '<div class="card ' + (w.hasUpdate ? 'new' : '') + '">' +
        '<div class="row" data-act="open" data-v="' + h(w.full) + '">' +
        av(w.avatar, w.name) +
        '<div style="flex:1;min-width:0">' +
        '<div class="name">' + h(w.name) + '<span class="owner">/' + h(w.full.split('/')[0]) + '</span></div>' +
        '<div class="tagline">' + statusPill +
        (w.pkg ? '<span class="pill blue">' + h(w.pkg) + '</span>' : '') +
        (w.apkTag && w.latest && w.apkTag !== w.latest ? '<span class="pill gray">含包 ' + h(w.apkTag) + '</span>' : '') +
        (w.latest && !w.apkTag ? '<span class="pill red">无安装包</span>' : '') + '</div>' + pair +
        (w.soft ? '<div class="meta"><span style="color:#d29922">' + h(w.soft) + '</span></div>' : '') +
        '<div class="meta"><span>检查 ' + (w.checkAt ? A.ago(new Date(w.checkAt).toISOString()) : '未检查') + '</span>' +
        '<span class="star">★ ' + A.fmtNum(w.stars) + '</span></div>' +
        '</div></div>' +
        '<div class="btns">' +
        '<button class="btn sm" data-act="check" data-v="' + h(w.full) + '">检查更新</button>' +
        '<button class="btn sm ghost" data-act="open" data-v="' + h(w.full) + '">详情／下载</button>' +
        '<span style="flex:1"></span>' +
        '<button class="btn sm ghost" data-act="watch-del" data-v="' + h(w.full) + '">移除</button>' +
        '</div></div>';
    }
    return html;
  }


  /* ---------------- 下载中心 ---------------- */
  var dlTimer = null;

  function loadDlTasks() {
    if (!Native || !Native.dlTasks) { S.dltasks = []; return; }
    try { S.dltasks = JSON.parse(Native.dlTasks() || '[]'); } catch (e) { S.dltasks = []; }
  }

  function dlStatePill(t) {
    if (t.state === 'run') return '<span class="pill green">下载中</span>';
    if (t.state === 'queue') return '<span class="pill">排队中</span>';
    if (t.state === 'pause') return '<span class="pill" style="color:#d29922;border-color:#5a4310">已暂停</span>';
    if (t.state === 'done') return '<span class="pill blue">已完成</span>';
    if (t.state === 'err') return '<span class="pill red">失败</span>';
    return '<span class="pill gray">未知</span>';
  }

  function dlRowsHtml() {
    var list = S.dltasks || [], html = '';
    for (var i = 0; i < list.length; i++) {
      var t = list[i];
      var pct = t.total > 0 ? Math.min(100, Math.round(t.done / t.total * 100)) : 0;
      var shown = t.state === 'done' ? (t.size || t.total) : t.done;
      html += '<div class="dlcard" data-id="' + h(t.id) + '">' +
        '<div class="row1"><div class="nm">' + h(t.name) + '</div>' + dlStatePill(t) + '</div>' +
        '<div class="bar"><i style="width:' + pct + '%"></i></div>' +
        '<div class="row2"><span>' + A.fmtSize(shown) + (t.total > 0 ? ' / ' + A.fmtSize(t.total) : '') +
        (t.state !== 'done' ? ' · ' + pct + '%' : '') + '</span>' +
        '<span>' + (t.line ? h(hostOf(t.line)) : '直连') + (t.threads > 1 ? ' · ' + t.threads + ' 线程' : '') + '</span></div>' +
        (t.err ? '<div class="errtxt">' + h(t.err) + '</div>' : '') +
        '<div class="btns">' +
        (t.state === 'run' || t.state === 'queue' ? '<button class="btn sm" data-act="dl-pause" data-v="' + h(t.id) + '">暂停</button>' : '') +
        (t.state === 'pause' || t.state === 'err' ? '<button class="btn sm primary" data-act="dl-resume" data-v="' + h(t.id) + '">继续</button>' : '') +
        (t.state === 'done' ? '<button class="btn sm primary" data-act="dl-open" data-v="' + h(t.id) + '">' + (t.apk ? '安装' : '打开') + '</button>' : '') +
        (t.state !== 'done' ? '<button class="btn sm ghost" data-act="dl-line" data-v="' + h(t.id) + '">换线路</button>' : '') +
        '<span style="flex:1"></span>' +
        '<button class="btn sm ghost" data-act="dl-del" data-v="' + h(t.id) + '">删除</button>' +
        '</div></div>';
    }
    return html || '<div class="empty"><span class="big">⬇</span>还没有下载任务<br>在项目详情页点「安装」，任务就会出现在这里</div>';
  }

  function dlSummaryHtml() {
    var list = S.dltasks || [], run = 0, pause = 0, done = 0, err = 0;
    for (var i = 0; i < list.length; i++) {
      var st = list[i].state;
      if (st === 'run') run++;
      else if (st === 'pause' || st === 'queue') pause++;
      else if (st === 'done') done++;
      else if (st === 'err') err++;
    }
    return '<div class="card">' +
      '<div class="set-item"><div class="lab"><b>任务概览</b><span>下载中 ' + run + ' · 等待 ' + pause + ' · 完成 ' + done + (err ? ' · 失败 ' + err : '') + '</span></div>' +
      '<div style="display:flex;gap:6px">' +
      '<button class="btn sm" data-act="dl-all">全部继续</button>' +
      '<button class="btn sm ghost" data-act="dl-clear">清空已完成</button></div></div>' +
      '<div class="set-item"><div class="lab"><b>后台保活</b><span>前台服务 + 唤醒锁，息屏、切后台也能继续下</span></div>' +
      '<button class="btn sm ghost" data-act="dl-keep">立即保活</button></div>' +
      '</div>';
  }

  function viewDownloads() {
    var html = '';
    html += '<div class="section-title">下载中心<span class="act" data-act="dl-refresh">刷新</span></div>';
    html += '<div id="dlSummary">' + dlSummaryHtml() + '</div>';
    html += '<div id="dlList">' + dlRowsHtml() + '</div>';
    html += '<div class="hint" style="margin-top:10px;line-height:1.6">' +
      '换线路会按当前选中的下载镜像重新从头下；文件存在应用专属目录，卸载一并清除。<br>' +
      '下载目录：<span style="color:#6cb6ff" id="dlDirPath">' + h(S.dlDir || '') + '</span></div>';
    return html;
  }

  function startDlTimer() {
    stopDlTimer();
    dlTimer = setInterval(function () {
      if (S.tab !== 'downloads') { stopDlTimer(); return; }
      var box = $('dlList');
      if (!box) { stopDlTimer(); return; }
      loadDlTasks();
      box.innerHTML = dlRowsHtml();
      var sum = $('dlSummary');
      if (sum) sum.innerHTML = dlSummaryHtml();
      updateBadge();
    }, 1000);
  }

  function stopDlTimer() { if (dlTimer) { clearInterval(dlTimer); dlTimer = null; } }

  /* ---------------- 备份 / 恢复 ---------------- */
  function backupJson() {
    var payload = {
      app: 'gh-radar',
      type: 'backup',
      ver: S.appVer || '',
      at: Date.now(),
      cfg: cfg,
      watch: watch
    };
    return JSON.stringify(payload, null, 2);
  }

  function backupExport() {
    var body = backupJson();
    if (Native && Native.backupExport) {
      var where = '';
      try { where = Native.backupExport(body) || ''; } catch (e) { where = ''; }
      if (where) {
        var first = where.split('\n')[0];
        toast('已导出备份：' + first);
        S.bakPath = where;
        render();
        return;
      }
      toast('导出失败，试试「分享备份」');
      return;
    }
    toast('导出需要在 App 内操作');
  }

  function backupShare() {
    var body = backupJson();
    if (Native && Native.shareText) { Native.shareText(body); return; }
    toast('分享需要在 App 内操作');
  }

  function applyBackup(text) {
    if (!text) return;
    var o = null;
    try { o = JSON.parse(text); } catch (e) { toast('文件不是合法 JSON'); return; }
    if (!o || (!o.cfg && !o.watch)) { toast('这不是仓库雷达的备份文件'); return; }
    if (o.app && o.app !== 'gh-radar') { toast('备份来自其他应用：' + o.app); return; }
    var n = 0;
    cfg = A.mergeCfg(o.cfg || {});
    A.cfg.save(cfg);
    if (Object.prototype.toString.call(o.watch) === '[object Array]') {
      watch = o.watch;
      n = watch.length;
    }
    saveWatch();
    applyAlarm();
    if (Native && Native.dlSetMax) { try { Native.dlSetMax(cfg.maxTasks || 1); } catch (e) {} }
    S.tested = null;
    toast('已导入：监控 ' + n + ' 项 · 账号 ' + (cfg.token ? '已带' : '未带') + ' · 设置已恢复');
    render();
    refreshStatus();
    if (cfg.token) setTimeout(refreshRate, 800);
  }

  window.__onBackupEvent = function (text, err) {
    if (err) { toast('导入失败：' + err); return; }
    applyBackup(text);
  };

  /* ---------------- 本 App 自身的更新 ---------------- */
  function selfCheck() {
    if (!Native) { toast('请在 App 内使用'); return; }
    S.selfMsg = '检查中…';
    S.selfRel = null;
    render();
    A.getReleases(cfg, cfg.repoFull, 10).then(function (rels) {
      var rel = latestOf(rels || [], false);
      if (!rel) { S.selfMsg = '仓库还没发过 Release'; render(); return; }
      var ab = bestAsset(rel.assets || []);
      var tag = rel.tag_name || '';
      var newer = !S.appVer || !tag || A.isNewer(tag, 'v' + S.appVer);
      if (!ab || !ab.apk) {
        S.selfRel = null;
        S.selfMsg = '最新 ' + tag + ' 没有附安装包';
      } else if (!newer) {
        S.selfRel = null;
        S.selfMsg = '已是最新（当前 v' + S.appVer + '，仓库 ' + tag + '）';
      } else {
        S.selfRel = rel;
        S.selfName = ab.a.name;
        S.selfUrl = ab.a.browser_download_url;
        S.selfMsg = '发现新版本 ' + tag;
      }
      render();
    }).catch(function (e) {
      S.selfMsg = '检查失败：' + (e.message || '');
      render();
    });
  }

  /* ---------------- 渲染：设置 ---------------- */
  function mirrorRows(kind) {
    var list = cfg[kind], html = '';
    for (var i = 0; i < list.length; i++) {
      var m = list[i];
      var label = m.url || '直连 GitHub（不走反代）';
      var stat = '未测';
      var cls = '';
      if (m.ok === false) { stat = '不可用'; cls = 'fail'; }
      else if (m.ok) {
        cls = 'fast';
        stat = kind === 'dl' ? ((m.spd || 0) + ' KB/s') : ((m.ms || 0) + ' ms');
      }
      var chosen = (kind === 'dl' && cfg.dlPick === m.url);
      html += '<div class="mrow">' +
        '<div class="switch ' + (m.on === false ? '' : 'on') + '" data-act="mirror-toggle" data-k="' + kind + '" data-i="' + i + '"></div>' +
        '<div class="u">' + h(label) + (chosen ? ' <span class="pill green">当前</span>' : '') + '</div>' +
        '<div class="ms ' + cls + '">' + stat + '</div>' +
        (kind === 'dl' ? '<button class="mini" data-act="mirror-pick" data-v="' + h(m.url) + '">选用</button>' : '') +
        (m.url ? '<button class="del" data-act="mirror-del" data-k="' + kind + '" data-i="' + i + '">×</button>' : '') +
        '</div>';
    }
    return html;
  }

  function viewSettings() {
    var html = '';
    html += '<div class="section-title">GitHub 账号</div>';
    html += accountCard();

    html += '<div class="section-title">自动检查</div>';
    html += '<div class="card">' +
      '<div class="set-item"><div class="lab"><b>检查间隔</b><span>后台定时巡检已监控项目</span></div>' +
      '<div style="display:flex;gap:4px">' +
      [0, 3, 6, 12, 24].map(function (v) {
        return '<button class="mini ' + (cfg.interval === v ? 'on' : '') + '" data-act="interval" data-v="' + v + '" style="' +
          (cfg.interval === v ? 'background:#14361f;border-color:#2b6b3a;color:#56d364' : '') + '">' + (v === 0 ? '关' : v + 'h') + '</button>';
      }).join('') +
      '</div></div>' +
      '<div class="set-item"><div class="lab"><b>版本提醒</b><span>发现新版本时发系统通知</span></div>' +
      '<div class="switch ' + (cfg.notify ? 'on' : '') + '" data-act="toggle" data-k="notify"></div></div>' +
      '<div class="set-item"><div class="lab"><b>只看正式版</b><span>忽略 pre-release 预发布版本</span></div>' +
      '<div class="switch ' + (cfg.officialOnly ? 'on' : '') + '" data-act="toggle" data-k="officialOnly"></div></div>' +
      '</div>';

    html += '<div class="section-title">API 镜像<span class="act" data-act="mirror-test">测速</span></div>';
    html += '<div class="card">' + mirrorRows('api') +
      '<div class="addrow"><input id="addApi" placeholder="自定义 API 镜像，如 https://api.xxx.com"><button class="btn sm" data-act="add-mirror" data-k="api">添加</button></div>' +
      '</div>';

    html += '<div class="section-title">下载</div>';
    html += '<div class="card">' +
      '<div class="set-item"><div class="lab"><b>下载方式</b><span>内置多线程更稳，系统下载偶尔会被拦</span></div>' +
      '<div style="display:flex;gap:4px">' +
      [['builtin', '内置'], ['system', '系统']].map(function (o) {
        var on = cfg.dlMode === o[0];
        return '<button class="mini ' + (on ? 'on' : '') + '" data-act="dl-mode" data-v="' + o[0] + '" style="' +
          (on ? 'background:#14361f;border-color:#2b6b3a;color:#56d364' : '') + '">' + o[1] + '</button>';
      }).join('') +
      '</div></div>' +
      '<div class="set-item"><div class="lab"><b>并发线程</b><span>镜像限速时调到 4，一般 8 够用</span></div>' +
      '<div style="display:flex;gap:4px">' +
      [4, 8, 16].map(function (v) {
        var on = (cfg.threads || 8) === v;
        return '<button class="mini ' + (on ? 'on' : '') + '" data-act="dl-threads" data-v="' + v + '" style="' +
          (on ? 'background:#14361f;border-color:#2b6b3a;color:#56d364' : '') + '">' + v + '</button>';
      }).join('') +
      '</div></div>' +
      '<div class="set-item"><div class="lab"><b>最多同时任务</b><span>多开的会排队，一般 1 条就够</span></div>' +
      '<div style="display:flex;gap:4px">' +
      [1, 2, 3].map(function (v) {
        var on = (cfg.maxTasks || 1) === v;
        return '<button class="mini ' + (on ? 'on' : '') + '" data-act="dl-maxtasks" data-v="' + v + '" style="' +
          (on ? 'background:#14361f;border-color:#2b6b3a;color:#56d364' : '') + '">' + v + ' 条</button>';
      }).join('') + '</div></div>' +
      '<div class="set-item"><div class="lab"><b>仅 Wi-Fi 下载</b><span>移动网络下不自动开下</span></div>' +
      '<div class="switch ' + (cfg.wifiOnly ? 'on' : '') + '" data-act="toggle" data-k="wifiOnly"></div></div>' +
      '<div class="set-item"><div class="lab"><b>下载完自动安装</b><span>关掉后到下载中心手动装</span></div>' +
      '<div class="switch ' + (cfg.autoInstall ? 'on' : '') + '" data-act="toggle" data-k="autoInstall"></div></div>' +
      '<div class="set-item"><div class="lab"><b>后台保活</b><span>常驻通知 + 唤醒锁，息屏不中断</span></div>' +
      '<button class="btn sm" data-act="dl-keep">保活</button></div>' +
      '<div class="set-item"><div class="lab"><b>电池优化白名单</b><span>国产 ROM 建议手动放行，减少被杀</span></div>' +
      '<button class="btn sm ghost" data-act="battery-guide">去设置</button></div>' +
      '<div class="set-item"><div class="lab"><b>下载中心</b><span>' + (((S.dltasks || []).length) || 0) + ' 个任务</span></div>' +
      '<button class="btn sm" data-act="tab" data-v="downloads">打开</button></div>' +
      '<div class="hint" style="margin-top:6px">内置下载会分段并发拉取，支持断线重试；下载的文件存在应用专属目录，安装包可直接调起安装器。</div>' +
      '</div>';

    html += '<div class="section-title">下载加速器<span class="act" data-act="mirror-test">测速</span></div>';
    html += '<div class="card">' + mirrorRows('dl') +
      '<div class="addrow"><input id="addDl" placeholder="反代前缀，如 https://ghproxy.xxx/"><button class="btn sm" data-act="add-mirror" data-k="dl">添加</button></div>' +
      '<div class="hint" style="margin-top:6px">下载时自动走测速最快的线路，也可在上面点“选用”固定一条。</div>' +
      '</div>';

    html += '<div class="section-title">备份与恢复</div>';
    html += '<div class="card">' +
      '<div class="set-item"><div class="lab"><b>导出备份</b><span>设置、登录 Token、监控列表一起打包成 JSON</span></div>' +
      '<button class="btn sm primary" data-act="backup-export">导出</button></div>' +
      '<div class="set-item"><div class="lab"><b>导入备份</b><span>换机或重装后，选之前导出的 JSON 即可还原</span></div>' +
      '<button class="btn sm" data-act="backup-import">选择文件</button></div>' +
      '<div class="set-item"><div class="lab"><b>分享备份</b><span>直接发到微信 / 文件传输助手 / 自己邮箱</span></div>' +
      '<button class="btn sm ghost" data-act="backup-share">分享</button></div>' +
      (S.bakPath ? '<div class="hint" style="margin-top:6px">最近导出：' + h(S.bakPath.split('\n').join('<br>')) + '</div>' : '') +
      '<div class="hint" style="margin-top:6px">备份含明文 Token，别发到公开的地方；导入会覆盖当前设置与监控列表。</div>' +
      '</div>';

    html += '<div class="section-title">软件更新</div>';
    html += '<div class="card">' +
      '<div class="set-item"><div class="lab"><b>当前版本</b><span>v' + h(S.appVer || '?') + ' · 仓库 ' + h(cfg.repoFull) + '</span></div>' +
      '<button class="btn sm ghost" data-act="open-self">打开仓库</button></div>' +
      '<div class="set-item"><div class="lab"><b>检查新版本</b><span>' + h(S.selfMsg || '从仓库的最新 Release 取安装包') + '</span></div>' +
      '<button class="btn sm primary" data-act="self-check">检查</button></div>' +
      (S.selfRel ? '<div class="set-item"><div class="lab"><b>最新 ' + h(S.selfRel.tag_name || '') + '</b><span>' +
        h(A.ago(S.selfRel.published_at || '')) + ' · ' + h(S.selfName || '') + '</span></div>' +
        '<button class="btn sm primary" data-act="dl" data-u="' + h(S.selfUrl) + '" data-n="' + h(S.selfName) + '" data-apk="1">下载</button></div>' : '') +
      '<div class="addrow"><input id="repoInput" placeholder="仓库，如 owner/repo" value="' + h(cfg.repoFull) + '">' +
      '<button class="btn sm" data-act="save-repo">保存</button></div>' +
      '</div>';

    html += '<div class="section-title">数据</div>';
    html += '<div class="card">' +
      '<div class="set-item"><div class="lab"><b>清空接口缓存</b><span>接口异常时试一下</span></div>' +
      '<button class="btn sm" data-act="clear-cache">清理</button></div>' +
      '<div class="set-item"><div class="lab"><b>监控项</b><span>共 ' + watch.length + ' 个</span></div>' +
      '<button class="btn sm danger" data-act="clear-watch">清空</button></div>' +
      '</div>';

    html += '<div class="foot">仓库雷达 1.4<br>内置多镜像自动测速 · Release 更新提醒 · APK 直装<br>数据仅保存在本机</div>';
    return html;
  }

  /* ---------------- 主渲染 ---------------- */
  function render() {
    var tabs = document.querySelectorAll('.tabbar button');
    for (var i = 0; i < tabs.length; i++) {
      tabs[i].className = tabs[i].getAttribute('data-v') === S.tab ? 'on' : '';
    }
    var v = $('view');
    if (S.tab !== 'downloads') stopDlTimer();
    if (S.tab === 'discover') v.innerHTML = viewDiscover();
    else if (S.tab === 'search') v.innerHTML = viewSearch();
    else if (S.tab === 'watch') v.innerHTML = viewWatch();
    else if (S.tab === 'downloads') {
      loadDlTasks();
      v.innerHTML = viewDownloads();
      if (Native && Native.dlDir) { try { S.dlDir = Native.dlDir(); } catch (e) {} }
      startDlTimer();
    }
    else { stopDlTimer(); v.innerHTML = viewSettings(); }
    updateBadge();
    refreshStatus();
    if (S.tab === 'discover' && !S.discData[S.disc] && !S.discErr[S.disc] && !S.discLoading) loadDisc();
  }

  /* ---------------- Markdown ---------------- */
  function inlineMd(t) {
    var s = h(t);
    s = s.replace(/!\[[^\]]*\]\((https?:\/\/[^)\s]+)\)/g, '<a href="#" data-act="open-ext" data-v="$1">🖼 查看图片</a>');
    s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="#" data-act="open-ext" data-v="$2">$1</a>');
    s = s.replace(/`([^`]+)`/g, '<code>$1</code>');
    s = s.replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>');
    s = s.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<i>$2</i>');
    s = s.replace(/~~([^~]+)~~/g, '<s>$1</s>');
    return s;
  }

  function md(src) {
    var text = String(src || '').replace(/\r/g, '');
    var lines = text.split('\n');
    var out = [], inCode = false, inList = false, buf = [];
    for (var i = 0; i < lines.length; i++) {
      var ln = lines[i];
      if (/^\s*```/.test(ln)) {
        if (inCode) { out.push('<pre><code>' + h(buf.join('\n')) + '</code></pre>'); buf = []; inCode = false; }
        else inCode = true;
        continue;
      }
      if (inCode) { buf.push(ln); continue; }
      if (!ln.trim()) { if (inList) { out.push('</ul>'); inList = false; } continue; }
      if (/^\s*[-*+]\s+/.test(ln)) {
        if (!inList) { out.push('<ul>'); inList = true; }
        out.push('<li>' + inlineMd(ln.replace(/^\s*[-*+]\s+/, '')) + '</li>');
        continue;
      }
      if (inList) { out.push('</ul>'); inList = false; }
      if (/^#{1,6}\s+/.test(ln)) { out.push('<h4>' + inlineMd(ln.replace(/^#{1,6}\s+/, '')) + '</h4>'); continue; }
      if (/^>\s?/.test(ln)) { out.push('<blockquote>' + inlineMd(ln.replace(/^>\s?/, '')) + '</blockquote>'); continue; }
      if (/^\s*(---+|\*\*\*+)\s*$/.test(ln)) { out.push('<hr>'); continue; }
      if (/^\s*\|.*\|\s*$/.test(ln)) { out.push('<p style="color:#8b98a6;font-size:11.5px">' + inlineMd(ln) + '</p>'); continue; }
      out.push('<p>' + inlineMd(ln) + '</p>');
    }
    if (inList) out.push('</ul>');
    if (inCode) out.push('<pre><code>' + h(buf.join('\n')) + '</code></pre>');
    return out.join('');
  }

  /* ---------------- 详情 ---------------- */
  function openRepo(full) {
    S.detail = full;
    S.detailRepo = null;
    S.detailRels = [];
    S.detailErr = '';
    S.showReadme = false;
    S.readme = null;
    S.releasesAll = false;
    $('sheet').className = 'open';
    renderSheet();
    A.getRepo(cfg, full).then(function (r) {
      if (!r || !r.full_name) { S.detailErr = '接口返回异常'; renderSheet(); return; }
      S.detailRepo = r;
      renderSheet();
      A.getReleases(cfg, full, 12).then(function (rels) {
        S.detailRels = rels || [];
        renderSheet();
        refreshStatus(true);
      }).catch(function (e) {
        S.detailRels = [];
        renderSheet();
      });
    }).catch(function (e) {
      S.detailErr = (e && e.code === 404) ? '项目不存在，或链接格式不对' : ((e && e.message) || '加载失败');
      renderSheet();
      refreshStatus(false);
    });
  }

  function closeDetail() {
    $('sheet').className = '';
    S.detail = null;
  }

  function bestAsset(assets) {
    var apks = [], i, abi = (DEVICE_ABI || '').toLowerCase();
    for (i = 0; i < assets.length; i++) if (apkLike(assets[i])) apks.push(assets[i]);
    var keys = [];
    if (abi.indexOf('arm64') >= 0 || abi.indexOf('aarch64') >= 0) keys = ['arm64', 'aarch64'];
    else if (abi.indexOf('armeabi') >= 0 || abi.indexOf('armv7') >= 0) keys = ['armeabi', 'armv7', 'arm32'];
    else if (abi.indexOf('x86_64') >= 0) keys = ['x86_64', 'x64'];
    else if (abi.indexOf('x86') >= 0) keys = ['x86'];
    for (var k = 0; k < keys.length; k++) {
      for (i = 0; i < apks.length; i++) {
        var n0 = apks[i].name.toLowerCase();
        if (n0.indexOf(keys[k]) >= 0 && !/debug|dev|test/i.test(n0)) return { a: apks[i], apk: true };
      }
    }
    for (i = 0; i < apks.length; i++) if (/universal|noarch|all-abi/i.test(apks[i].name)) return { a: apks[i], apk: true };
    for (i = 0; i < apks.length; i++) if (!/debug|dev|test/i.test(apks[i].name)) return { a: apks[i], apk: true };
    if (apks.length) return { a: apks[0], apk: true };
    for (i = 0; i < assets.length; i++) if (/\.(zip|apks|aab)$/i.test(assets[i].name)) return { a: assets[i], apk: false };
    return assets.length ? { a: assets[0], apk: false } : null;
  }

  function assetRows(assets) {
    var html = '';
    for (var i = 0; i < assets.length; i++) {
      var a = assets[i];
      var isApk = /\.apk$/i.test(a.name);
      var abi = '';
      var n = a.name.toLowerCase();
      if (/arm64/.test(n)) abi = 'arm64';
      else if (/armeabi|armv7/.test(n)) abi = 'arm32';
      else if (/x86_64|x64/.test(n)) abi = 'x86_64';
      else if (/universal/.test(n)) abi = '通用';
      html += '<div class="asset">' +
        '<div class="f"><b>' + h(a.name) + '</b><span>' + A.fmtSize(a.size) +
        (abi ? ' · ' + abi : '') +
        (a.download_count ? ' · ' + A.fmtNum(a.download_count) + ' 次下载' : '') + '</span></div>' +
        '<button class="btn sm ' + (isApk ? 'primary' : '') + '" data-act="dl" data-u="' + h(a.browser_download_url) +
        '" data-n="' + h(a.name) + '" data-apk="' + (isApk ? '1' : '0') + '">' + (isApk ? '安装' : '下载') + '</button>' +
        '</div>';
    }
    return html;
  }

  function releaseBlock(rel, primary) {
    var tag = rel.tag_name || '';
    var assets = rel.assets || [];
    var html = '<div class="rel">';
    html += '<div class="v">' + h(tag) + ' ' +
      (rel.prerelease ? '<span class="pill" style="color:#d29922;border-color:#5a4310">预发布</span>'
        : '<span class="pill green">正式版</span>') + '</div>';
    html += '<div class="d">' + (rel.published_at ? A.ago(rel.published_at) : '') +
      (rel.name && rel.name !== tag ? ' · ' + h(rel.name) : '') + '</div>';

    if (primary && assets.length) {
      var best = bestAsset(assets);
      if (best) {
        html += '<div style="margin:9px 0 3px"><button class="btn primary" style="width:100%;padding:10px" data-act="dl"' +
          ' data-u="' + h(best.a.browser_download_url) + '" data-n="' + h(best.a.name) + '" data-apk="' + (best.apk ? '1' : '0') + '">' +
          (best.apk ? '⬇ 下载并安装 ' : '⬇ 下载 ') + h(tag) + ' · ' + A.fmtSize(best.a.size) + '</button></div>';
      }
    }

    if (rel.body) {
      html += '<div class="md notes" id="relNotes">' + md(rel.body) + '</div>';
      if (String(rel.body).length > 120) {
        html += '<button class="btn ghost sm" data-act="notes-more" style="padding:4px 0;color:#6cb6ff">展开全文 ▾</button>';
      }
    } else {
      html += '<div class="d">该版本没有填写更新说明</div>';
    }
    if (assets.length) html += assetRows(assets);
    return html + '</div>';
  }

  function renderSheet() {
    var body = $('sheetBody');
    if (!S.detail) { body.innerHTML = ''; return; }
    $('sheetTitle').textContent = S.detail;

    if (S.detailErr) {
      body.innerHTML = errBox(S.detailErr + '（' + S.detail + '）', '在浏览器打开',
        'open-ext-fixed');
      return;
    }
    if (!S.detailRepo) {
      body.innerHTML = '<div class="sk" style="height:76px;border-radius:14px;margin-bottom:10px"></div>' + skeleton(2);
      return;
    }

    var r = S.detailRepo;
    var full = r.full_name || S.detail;
    var w = findWatch(full);
    var rels = S.detailRels || [];
    var latest = rels.length ? rels[0] : null;
    var html = '';

    html += '<div class="repo-head">' + av(r.owner && r.owner.avatar_url, r.name) +
      '<div style="flex:1;min-width:0"><div class="name">' + h(full) + '</div>' +
      '<div class="meta">' + (r.language ? '<span>' + h(r.language) + '</span>' : '') +
      '<span>更新 ' + A.ago(r.pushed_at) + '</span>' + (r.archived ? '<span style="color:#d29922">已归档</span>' : '') +
      '</div></div></div>';

    html += '<p class="desc" style="-webkit-line-clamp:8">' + h(r.description || '作者未填写简介') + '</p>';
    if (r.topics && r.topics.length) {
      html += '<div class="tagline">';
      for (var t = 0; t < Math.min(6, r.topics.length); t++) {
        html += '<span class="pill blue" data-act="topic" data-v="' + h(r.topics[t]) + '">#' + h(r.topics[t]) + '</span>';
      }
      html += '</div>';
    }

    html += '<div class="stats">' +
      '<div class="stat"><b>' + A.fmtNum(r.stargazers_count) + '</b><span>Stars</span></div>' +
      '<div class="stat"><b>' + A.fmtNum(r.forks_count) + '</b><span>Forks</span></div>' +
      '<div class="stat"><b>' + A.fmtNum(r.open_issues_count) + '</b><span>Issues</span></div>' +
      '</div>';

    html += '<div class="btns">' +
      (w ? '<button class="btn primary" data-act="watch-del" data-v="' + h(full) + '">✓ 已监控 · 点此取消</button>'
        : '<button class="btn primary" data-act="watch-add" data-v="' + h(full) + '">＋ 加入监控</button>') +
      '<button class="btn" data-act="open-ext" data-v="' + h(r.html_url || ('https://github.com/' + full)) + '">GitHub 页面</button>' +
      '</div>';

    html += '<div class="btns">' +
      '<button class="btn ghost" data-act="bind-app" data-v="' + h(full) + '">' +
      (w && w.pkg ? '📱 已绑定 ' + h(w.pkg) + '（本机 v' + h(w.localVer || '?') + '）' : '📱 绑定本机已装应用，核对版本') +
      '</button></div>';

    html += '<div class="section-title">最新发布<span class="act">' +
      (rels.length ? rels.length + ' 个版本' : '') + '</span></div>';
    if (!latest) {
      html += '<div class="rel"><div class="v none">该项目没有发布 Release</div>' +
        '<div class="d">Go 项目/库类仓库常见这种情况，可看 README 的安装方式</div></div>';
    } else {
      html += releaseBlock(latest, true);
      if (!apkAssets(latest).length) {
        var ar = newestWithApk(rels);
        var ab = ar ? bestAsset(ar.assets || []) : null;
        if (ar && ab && ab.apk) {
          html += '<div class="rel"><div class="d">最新版 ' + h(latest.tag_name) + ' 没有附安装包，下面是最近一个带安装包的版本</div>' +
            '<div style="margin:7px 0 2px"><button class="btn primary" style="width:100%;padding:10px" data-act="dl"' +
            ' data-u="' + h(ab.a.browser_download_url) + '" data-n="' + h(ab.a.name) + '" data-apk="1">' +
            '⬇ 下载并安装 ' + h(ar.tag_name) + ' · ' + A.fmtSize(ab.a.size) + '</button></div></div>';
        } else {
          html += '<div class="rel"><div class="d">该版本没有附安装包，也没有找到更早的安装包，可点上方 GitHub 页面看项目说明</div></div>';
        }
      }
    }

    if (rels.length > 1) {
      html += '<div class="section-title">历史版本<span class="act" data-act="rel-toggle">' +
        (S.releasesAll ? '收起' : '展开全部') + '</span></div>';
      var list = S.releasesAll ? rels.slice(1) : rels.slice(1, 3);
      for (var i = 0; i < list.length; i++) html += releaseBlock(list[i], false);
      if (!S.releasesAll && rels.length > 3) {
        html += '<button class="btn ghost sm" data-act="rel-toggle">查看全部 ' + (rels.length - 1) + ' 个历史版本</button>';
      }
    }

    html += '<div class="section-title">README<span class="act" data-act="load-readme">' +
      (S.readme == null ? '加载' : '刷新') + '</span></div>';
    html += '<div class="card"><div class="md" id="readmeBox">' +
      (S.readme == null ? '<span style="color:#5d6b7a;font-size:12px">点右上角加载项目说明</span>' : md(S.readme)) +
      '</div></div>';

    html += '<div class="foot">数据来自 GitHub API · 经镜像加速</div>';
    body.innerHTML = html;
  }

  /* ---------------- 数据流 ---------------- */
  function loadDisc() {
    var k = S.disc;
    S.discLoading = k;
    delete S.discErr[k];
    render();
    var q = discQuery(k);
    A.search(cfg, q.q, q.sort, 'desc', 1).then(function (d) {
      S.discData[k] = (d && d.items) || [];
      S.discLoading = null;
      render();
      refreshStatus(true);
    }).catch(function (e) {
      S.discErr[k] = e.message || '加载失败';
      S.discLoading = null;
      render();
      refreshStatus(false);
    });
  }

  function doSearch() {
    var raw = String(S.q || '').trim();
    if (!raw) { toast('请输入软件名或项目网址'); return; }
    pushHist(raw);
    var p = A.parseRepoInput(raw);
    if (p) { openRepo(p.owner + '/' + p.repo); return; }
    S.searching = true;
    S.searchErr = '';
    S.results = [];
    S.page = 1;
    render();
    A.searchRepos(cfg, raw, 1).then(function (d) {
      S.searching = false;
      if (!d || !d.items) { S.searchErr = '接口返回异常'; }
      else {
        S.results = d.items;
        S.hasMore = d.items.length >= 20;
      }
      render();
      refreshStatus(true);
    }).catch(function (e) {
      S.searching = false;
      S.searchErr = e.message || '检索失败';
      render();
      refreshStatus(false);
    });
  }

  function loadMore() {
    S.page++;
    render();
    A.searchRepos(cfg, S.q.trim(), S.page).then(function (d) {
      if (d && d.items) {
        S.results = S.results.concat(d.items);
        S.hasMore = d.items.length >= 20;
      } else S.hasMore = false;
      render();
    }).catch(function (e) {
      S.page--;
      toast('加载失败：' + e.message);
      render();
    });
  }

  function addWatch(full) {
    if (findWatch(full)) { toast('已经在监控列表里了'); return; }
    toast('正在读取最新版本…');
    A.getReleases(cfg, full, 3).then(function (rels) {
      var list = official(rels || []);
      var latest = list.length ? list[0] : null;
      var r = (S.detailRepo && S.detailRepo.full_name === full) ? S.detailRepo : null;
      var parts = full.split('/');
      watch.unshift({
        full: full,
        name: parts[1],
        avatar: r && r.owner ? r.owner.avatar_url : '',
        desc: r ? (r.description || '') : '',
        stars: r ? r.stargazers_count : 0,
        tag: latest ? latest.tag_name : '',
        latest: latest ? latest.tag_name : '',
        notes: latest ? String(latest.body || '').slice(0, 4000) : '',
        assets: latest ? latest.assets : [],
        html_url: 'https://github.com/' + full,
        checkAt: Date.now(),
        hasUpdate: false,
        status: latest ? 'ok' : 'none',
        pkg: '',
        localVer: ''
      });
      saveWatch();
      render();
      if ($('sheet').className === 'open') renderSheet();
      toast('已加入监控' + (latest ? '：' + latest.tag_name : '（暂无 Release）'));
    }).catch(function (e) {
      toast('加入失败：' + (e.message || ''));
    });
  }

  function delWatch(full) {
    for (var i = 0; i < watch.length; i++) {
      if (watch[i].full === full) { watch.splice(i, 1); break; }
    }
    saveWatch();
    render();
    if ($('sheet').className === 'open') renderSheet();
    toast('已移除监控');
  }

  function checkOne(full, silent) {
    var it = findWatch(full);
    if (!it) return Promise.resolve();
    return A.getReleases(cfg, full, 30).then(function (rels) {
      var raw = rels || [];
      var stable = latestOf(raw, false);
      var pre = latestOf(raw, true);
      var target = cfg.officialOnly ? stable : pre;
      var apkRel = newestWithApk(raw);
      var bset = apkRel ? bestAsset(apkRel.assets || []) : null;

      it.checkAt = Date.now();
      it.apkTag = (apkRel && bset && bset.apk) ? apkRel.tag_name : '';
      it.apkName = (bset && bset.apk) ? bset.a.name : '';
      it.preTag = pre ? pre.tag_name : '';

      var hard = false, soft = '';
      if (!target) {
        it.status = pre ? 'pre' : 'none';
        it.hasUpdate = false;
        it.soft = '';
        it.latest = '';
      } else {
        var tag = target.tag_name;
        var sig = assetSig(target);
        var prevLatest = it.latest || '';
        hard = !!(it.tag && A.isNewer(tag, it.tag));
        if (!hard && it.sig && sig !== it.sig) soft = '同版本内容有更新（安装包或说明被改动）';
        it.status = 'ok';
        it.latest = tag;
        it.isPre = target.prerelease ? 1 : 0;
        it.notes = String(target.body || '').slice(0, 4000);
        it.assets = target.assets || [];
        it.hasUpdate = hard || !!soft;
        it.soft = soft;
        it.sig = sig;
        if (!prevLatest) it.latest = tag;
      }
      saveWatch();

      if (it.hasUpdate && cfg.notify && Native && Native.notifyUpdate) {
        try {
          if (hard) {
            var extra = '';
            if (!it.apkTag || it.apkTag !== it.latest) {
              extra = it.apkTag ? '（该版本未附安装包，最新含包 ' + it.apkTag + '）' : '（该版本未附安装包）';
            }
            Native.notifyUpdate(it.full + ' 有新版本', (it.tag ? it.tag + ' → ' : '') + it.latest + extra);
          } else {
            Native.notifyUpdate(it.full + ' 内容有更新', it.latest + ' · ' + it.soft);
          }
        } catch (e) {}
      }

      if (!silent) {
        var msg;
        if (it.hasUpdate) msg = hard ? ('发现新版本 ' + it.latest) : ('内容有更新：' + it.soft);
        else if (it.status === 'none') msg = '暂无 Release';
        else if (it.status === 'pre') msg = '只有预发布版本 ' + (it.preTag || '');
        else msg = '已是最新 ' + it.latest + (it.apkTag && it.apkTag !== it.latest ? '（安装包 ' + it.apkTag + '）' : '');
        toast(msg);
        render();
        if ($('sheet').className === 'open') renderSheet();
      }
      refreshStatus(true);
      return it;
    }).catch(function (e) {
      it.checkAt = Date.now();
      it.status = 'err';
      saveWatch();
      if (!silent) toast('检查失败：' + (e.message || ''));
      refreshStatus(false);
    });
  }

  function checkAll(silent) {
    if (S.checking) { toast('正在检查中…'); return; }
    if (!watch.length) { toast('监控列表是空的'); return; }
    S.checking = true;
    S.checkDone = 0;
    S.checkTotal = watch.length;
    render();
    var idx = 0;
    var snapshot = watch.slice();
    function next() {
      if (idx >= snapshot.length) {
        S.checking = false;
        saveWatch();
        render();
        if (!silent) toast('检查完成');
        return;
      }
      var item = snapshot[idx++];
      checkOne(item.full, true).then(function () {
        S.checkDone = idx;
        if (S.tab === 'watch') render();
        setTimeout(next, 320);
      });
    }
    next();
  }

  /* ---------------- 下载 ---------------- */
  function hostOf(u) {
    return String(u || '').replace(/^https?:\/\//, '').replace(/\/$/, '');
  }

  /* 当前进行的下载任务 */
  var DL = { id: '', name: '', apk: false, kind: 'builtin' };

  function dlBarShow(name) {
    var bar = $('dlbar');
    if (!bar) return;
    bar.className = 'dlbar show';
    bar.innerHTML =
      '<div class="dlmain">' +
        '<div class="dlname">' + h(name) + '</div>' +
        '<div class="bar"><i></i></div>' +
        '<div class="dlstat" id="dlStat">正在连接…</div>' +
      '</div>' +
      '<button class="mini" data-act="dl-cancel">取消</button>';
  }

  function dlPaint(o) {
    var bar = $('dlbar');
    if (!bar) return;
    var d = Number(o.d) || 0, t = Number(o.t) || 0;
    var pct = t > 0 ? Math.min(100, Math.round(d / t * 100)) : 0;
    var i = bar.getElementsByTagName('i')[0];
    if (i) i.style.width = pct + '%';
    var st = $('dlStat');
    if (!st) return;
    if (o.st === 'done') {
      st.textContent = '已完成 · ' + A.fmtSize(o.d || t);
      return;
    }
    if (o.st === 'err') {
      st.textContent = '失败：' + (o.msg || '未知错误');
      return;
    }
    var txt = (t > 0 ? A.fmtSize(d) + ' / ' + A.fmtSize(t) : A.fmtSize(d)) + ' · ' + pct + '%';
    if (o.bps > 0) txt += ' · ' + A.fmtSize(o.bps) + '/s';
    if (o.th > 1) txt += ' · ' + o.th + ' 线程';
    if (o.msg) txt += ' · ' + o.msg;
    st.textContent = txt;
  }

  function dlHide(delay) {
    setTimeout(function () {
      var bar = $('dlbar');
      if (bar) bar.className = 'dlbar';
    }, delay || 1500);
  }

  /* 原生下载器的事件回调（api.js 的 __GH.onDl 转发过来） */
  window.__onDlEvent = function (ev) {
    if (!ev || (DL.id && ev.id !== DL.id)) return;
    dlPaint(ev);
    if (ev.st === 'done') {
      DL.id = '';
      if (S.tab === 'downloads') { loadDlTasks(); if ($('dlList')) $('dlList').innerHTML = dlRowsHtml(); }
      if (ev.apk) {
        if (cfg.autoInstall === false) {
          toast('下载完成，去下载中心点「安装」');
          dlHide(2000);
        } else {
          toast('下载完成，正在调起安装…');
          dlHide(1200);
          try { Native.dlOpen(ev.id, 'application/vnd.android.package-archive'); } catch (e) {}
        }
      } else {
        toast('下载完成：' + (ev.path || ev.n || ''));
        dlHide(2000);
      }
    } else if (ev.st === 'err') {
      DL.id = '';
      toast('下载失败：' + (ev.msg || '') + '，可在设置里换条线路再试');
      dlHide(2600);
    }
  };

  function downloadAsset(url, name, isApk) {
    var finalUrl = A.dlUrl(cfg, url);
    var m = A.pickDl(cfg);
    var line = (m && m.url) ? hostOf(m.url) : '直连 GitHub';
    if (!Native) { window.open(finalUrl); return; }

    if (cfg.wifiOnly && Native.netType) {
      var nt = '';
      try { nt = Native.netType(); } catch (e) { nt = ''; }
      if (nt && nt !== 'wifi') {
        toast('已开启「仅 Wi-Fi 下载」，当前是' + (nt === 'mobile' ? '移动网络' : '非 Wi-Fi') + '，可在设置里关掉');
        return;
      }
    }

    if (cfg.dlMode === 'system' && Native.download) {
      var sid = Native.download(finalUrl, name, isApk ? 'application/vnd.android.package-archive' : '', isApk ? '1' : '0');
      if (!sid || sid === '0') { toast('下载任务创建失败'); return; }
      toast('线路：' + line + ' · 系统下载');
      trackDownload(sid, name, isApk);
      return;
    }

    if (!Native.dlStart) { window.open(finalUrl); return; }
    var th = cfg.threads || 8;
    DL = { id: '', name: name, apk: !!isApk, kind: 'builtin' };
    dlBarShow(name);
    toast('线路：' + line + ' · ' + th + ' 线程');
    var id = Native.dlStart(finalUrl, name, isApk ? '1' : '0', String(th), url, (m && m.url) || '');
    if (Native.dlKeepAlive) { try { Native.dlKeepAlive(); } catch (e) {} }
    if (!id || id === '0') {
      $('dlbar').className = 'dlbar';
      toast('下载任务创建失败');
      return;
    }
    DL.id = id;
  }

  /* 兼容旧的系统下载轮询 */
  function trackDownload(id, name, isApk) {
    var bar = $('dlbar');
    if (!bar) return;
    bar.className = 'dlbar show';
    bar.innerHTML = '<div class="txt">' + h(name) + '</div><div class="bar"><i></i></div><div class="txt" style="max-width:52px" id="dlPct">0%</div>';
    var timer = setInterval(function () {
      var st = {};
      try { st = JSON.parse(Native.dlStatus(id) || '{}'); } catch (e) {}
      var pct = st.t > 0 ? Math.min(100, Math.round(st.d / st.t * 100)) : 0;
      var iEl = bar.getElementsByTagName('i')[0];
      if (iEl) iEl.style.width = pct + '%';
      var pEl = $('dlPct');
      if (pEl) pEl.textContent = pct + '%';
      if (st.s === 8) {
        clearInterval(timer);
        bar.className = 'dlbar';
        toast(isApk ? '下载完成，正在调起安装…' : '下载完成');
      } else if (st.s === 16) {
        clearInterval(timer);
        bar.className = 'dlbar';
        toast('下载失败，去设置里换个加速线路再试');
      }
    }, 900);
  }

  /* ---------------- 本机应用绑定 ---------------- */
  function appRowsHtml(filter) {
    var f = String(filter || '').toLowerCase();
    var html = '', n = 0;
    for (var i = 0; i < S.apps.length; i++) {
      var a = S.apps[i];
      if (f && (String(a.name) + ' ' + a.pkg).toLowerCase().indexOf(f) < 0) continue;
      n++;
      if (n > 150) break;
      html += '<div class="approw" data-act="pick-app" data-v="' + h(a.pkg) + '" data-n="' + h(a.name) + '" data-ver="' + h(a.ver) + '">' +
        '<div class="nm">' + h(a.name) + '<div class="pk">' + h(a.pkg) + ' · v' + h(a.ver) + '</div></div>' +
        '<button class="mini">绑定</button></div>';
    }
    if (!n) html += '<div class="empty">没有匹配的应用</div>';
    return html;
  }

  function openAppPicker(full) {
    if (!Native || !Native.listApps) { toast('该功能需要在本 App 内使用'); return; }
    S.pickerFull = full;
    try { S.apps = JSON.parse(Native.listApps() || '[]'); } catch (e) { S.apps = []; }
    $('pickerTitle').textContent = '绑定已装应用（共 ' + S.apps.length + ' 个）';
    $('pickerList').innerHTML = '<input id="appFilter" placeholder="搜索应用名或包名">' +
      '<div id="appRows">' + appRowsHtml('') + '</div>';
    $('picker').className = 'open';
    var inp = $('appFilter');
    if (inp) inp.oninput = function () { $('appRows').innerHTML = appRowsHtml(this.value); };
  }

  function closePicker() { $('picker').className = ''; }

  /* ---------------- 设置操作 ---------------- */
  function runTest() {
    toast('正在测速，请稍候…');
    var dots = 0;
    var tick = setInterval(function () { dots = (dots + 1) % 4; toast('正在测速' + new Array(dots + 1).join('.')); }, 900);
    A.testAll(cfg).then(function (res) {
      clearInterval(tick);
      cfg = A.cfg.load();
      var best = res.dl && res.dl.length ? res.dl[0] : null;
      toast(best ? ('最快线路：' + hostOf(best.url) + ' ' + (best.spd || 0) + 'KB/s') : '测速完成，暂无可用线路');
      render();
      refreshStatus();
    }).catch(function () {
      clearInterval(tick);
      toast('测速失败');
    });
  }

  function applyAlarm() {
    if (Native && Native.setAlarm) {
      try { Native.setAlarm(cfg.interval || 0); } catch (e) {}
    }
  }

  /* ---------------- GitHub 登录 ---------------- */
  function accountCard() {
    if (cfg.token && cfg.user) {
      var u = cfg.user;
      var rate = cfg.rate ? (' · 额度 ' + cfg.rate.remaining + '/' + cfg.rate.limit) : '';
      return '<div class="card"><div class="row">' + av(u.avatar_url, u.login) +
        '<div style="flex:1;min-width:0"><div class="name">' + h(u.name || u.login) + '</div>' +
        '<div class="meta"><span>@' + h(u.login) + '</span><span>' + h(rate.replace(' · ', '')) + '</span></div></div></div>' +
        '<div class="btns"><button class="btn sm" data-act="rate-refresh">刷新额度</button>' +
        '<span style="flex:1"></span><button class="btn sm ghost" data-act="logout">退出登录</button></div></div>';
    }
    return '<div class="card">' +
      '<div style="font-size:12px;color:#8b98a6;line-height:1.7">登录后接口额度从 60 次/小时提到 5000 次/小时，监控项多也不会被限流。</div>' +
      '<div class="addrow" style="margin-top:9px"><input id="token" type="password" placeholder="粘贴 Personal Access Token" value="">' +
      '<button class="btn sm primary" data-act="token-save">登录</button></div>' +
      '<div class="btns" style="margin-top:8px">' +
      '<button class="btn sm" data-act="device-login">设备码登录（OAuth）</button>' +
      '<button class="btn sm ghost" data-act="token-help">怎么获取 Token</button></div>' +
      '<div class="hint" style="margin-top:8px">Token 只存在本机，不会上传任何服务器。</div></div>';
  }

  function copyText(t) {
    var ok = false;
    try {
      var ta = document.createElement('textarea');
      ta.value = t;
      ta.style.position = 'fixed';
      ta.style.top = '-1000px';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      ta.setSelectionRange(0, t.length);
      ok = document.execCommand('copy');
      document.body.removeChild(ta);
    } catch (e) { ok = false; }
    return ok;
  }

  function finishLogin(token, fromDevice) {
    if (!token) return;
    toast('正在校验账号…');
    A.verifyToken(token, cfg).then(function (r) {
      if (r.ok && r.user) {
        cfg.token = token;
        cfg.user = r.user;
        A.cfg.save(cfg);
        A.clearCache();
        if (S.dev) { clearTimeout(S.devTimer); S.dev = null; S.devErr = ''; }
        if ($('picker').className === 'open') closePicker();
        render();
        toast('登录成功：@' + r.user.login);
        refreshRate();
      } else if (r.code === 401) {
        S.devErr = 'Token 无效或已过期';
        if (S.dev) renderDevice();
        toast('Token 无效或已过期');
      } else {
        toast('校验失败：网络或接口镜像不可用');
      }
    });
  }

  function refreshRate() {
    if (!cfg.token) return;
    A.getRate(cfg).then(function (rate) {
      if (!rate) return;
      cfg.rate = { remaining: rate.remaining, limit: rate.limit, reset: rate.reset };
      A.cfg.save(cfg);
      if (S.tab === 'settings') render();
    });
  }

  function logout() {
    cfg.token = '';
    cfg.user = null;
    cfg.rate = null;
    A.cfg.save(cfg);
    A.clearCache();
    render();
    toast('已退出登录');
  }

  function startDeviceLogin() {
    $('pickerTitle').textContent = 'GitHub 设备码登录';
    $('picker').className = 'open';
    S.dev = null;
    S.devErr = '';
    renderDevice();
  }

  function renderDevice() {
    var list = $('pickerList');
    if (!S.dev) {
      list.innerHTML =
        '<div class="hint" style="margin:0 0 10px">设备码登录需要在 GitHub 上建一个 OAuth App 拿 Client ID（一次性，之后一直复用）：<br>' +
        'GitHub → Settings → Developer settings → OAuth Apps → <b>New OAuth App</b>，Homepage 与回调地址随便填；创建后在应用设置里勾选 <b>Enable Device Flow</b>，再把 <b>Client ID</b> 复制过来。</div>' +
        '<div class="addrow"><input id="clientId" placeholder="OAuth App 的 Client ID" value="' + h(cfg.clientId || '') + '">' +
        '<button class="btn sm primary" data-act="device-start">获取设备码</button></div>' +
        '<div class="btns" style="margin-top:10px"><button class="btn sm" data-act="device-create">去创建 OAuth App</button>' +
        '<button class="btn ghost sm" data-act="token-help">改用 Token</button></div>' +
        (S.devErr ? '<div class="hint" style="color:#f85149">' + h(S.devErr) + '</div>' : '');
      return;
    }
    var d = S.dev;
    list.innerHTML =
      '<div style="text-align:center;padding:4px 0 2px"><div class="devcode">' + h(d.user_code) + '</div>' +
      '<div class="hint" style="text-align:center;margin:0">在 GitHub 页面输入这串代码并点 Authorize</div></div>' +
      '<div class="btns" style="margin-top:12px"><button class="btn primary" style="flex:1" data-act="device-open">复制代码并打开 GitHub</button></div>' +
      '<div class="hint" id="devStatus" style="margin-top:10px;text-align:center">' +
      (S.devErr ? '<span style="color:#f85149">' + h(S.devErr) + '</span>' : '等待授权中，完成后自动登录…') + '</div>' +
      '<div class="btns" style="margin-top:6px"><button class="btn ghost sm" data-act="device-cancel" style="flex:1">取消登录</button></div>';
  }

  function pollDevice(interval) {
    clearTimeout(S.devTimer);
    if (!S.dev) return;
    S.devTimer = setTimeout(function () {
      A.devicePoll(cfg.clientId, S.dev.device_code).then(function (r) {
        if (r.access_token) { finishLogin(r.access_token, true); return; }
        if (r.error === 'authorization_pending') { pollDevice(interval); return; }
        if (r.error === 'slow_down') { pollDevice(interval + 5); return; }
        if (r.error === 'expired_token') { S.devErr = '设备码已过期，请重新获取'; renderDevice(); return; }
        if (r.error === 'access_denied') { S.devErr = '你取消了授权'; renderDevice(); return; }
        S.devErr = r.error_description || r.error || '授权失败';
        renderDevice();
      }).catch(function (e) {
        S.devErr = e.message || '请求失败';
        renderDevice();
      });
    }, Math.max(5, interval) * 1000);
  }

  /* ---------------- 事件分发 ---------------- */
  function handle(act, el) {
    var v = el.getAttribute('data-v') || '';
    if (act === 'noop') return;
    if (act === 'tab') { S.tab = v; render(); window.scrollTo(0, 0); return; }
    if (act === 'disc') { S.disc = v; render(); return; }
    if (act === 'disc-reload') { loadDisc(); return; }
    if (act === 'search') { doSearch(); return; }
    if (act === 'hist') { S.q = v; S.tab = 'search'; doSearch(); return; }
    if (act === 'more') { loadMore(); return; }
    if (act === 'open') { openRepo(v); return; }
    if (act === 'watch-add') { addWatch(v); return; }
    if (act === 'watch-del') { delWatch(v); return; }
    if (act === 'check') { toast('检查中…'); checkOne(v, false); return; }
    if (act === 'check-all') { checkAll(false); return; }
    if (act === 'detail-close') { closeDetail(); return; }
    if (act === 'detail-more') {
      if (S.detail) { Native && Native.openUrl ? Native.openUrl('https://github.com/' + S.detail) : window.open('https://github.com/' + S.detail); }
      return;
    }
    if (act === 'open-ext') {
      if (Native && Native.openUrl) Native.openUrl(v); else window.open(v);
      return;
    }
    if (act === 'open-ext-fixed') {
      var u = 'https://github.com/' + S.detail;
      if (Native && Native.openUrl) Native.openUrl(u); else window.open(u);
      return;
    }
    if (act === 'dl') {
      downloadAsset(el.getAttribute('data-u'), el.getAttribute('data-n'), el.getAttribute('data-apk') === '1');
      return;
    }
    if (act === 'dl-cancel') {
      if (DL.id && Native && Native.dlCancel) { try { Native.dlCancel(DL.id); } catch (e) {} }
      DL.id = '';
      var bar = $('dlbar');
      if (bar) bar.className = 'dlbar';
      toast('已取消下载');
      return;
    }
    if (act === 'dl-mode') {
      cfg.dlMode = v === 'system' ? 'system' : 'builtin';
      A.cfg.save(cfg);
      render();
      return;
    }
    if (act === 'dl-threads') {
      cfg.threads = parseInt(v, 10) || 8;
      A.cfg.save(cfg);
      render();
      return;
    }
    if (act === 'dl-refresh') { loadDlTasks(); render(); return; }
    if (act === 'dl-pause') {
      if (Native && Native.dlPause) Native.dlPause(v);
      toast('已暂停，可随时继续');
      setTimeout(function () { loadDlTasks(); render(); }, 300);
      return;
    }
    if (act === 'dl-resume') {
      if (Native && Native.dlResume) Native.dlResume(v);
      if (Native && Native.dlKeepAlive) Native.dlKeepAlive();
      toast('继续下载');
      setTimeout(function () { loadDlTasks(); render(); }, 400);
      return;
    }
    if (act === 'dl-all') {
      if (Native && Native.dlResumeAll) { Native.dlResumeAll(); toast('已继续全部任务'); }
      setTimeout(function () { loadDlTasks(); render(); }, 500);
      return;
    }
    if (act === 'dl-keep') {
      if (Native && Native.dlKeepAlive) { Native.dlKeepAlive(); toast('已开启前台保活'); }
      else toast('该功能需要在本 App 内使用');
      return;
    }
    if (act === 'dl-del') {
      if (Native && Native.dlRemove) Native.dlRemove(v);
      toast('已删除任务和文件');
      setTimeout(function () { loadDlTasks(); render(); }, 300);
      return;
    }
    if (act === 'dl-open') {
      if (Native && Native.dlOpen) Native.dlOpen(v, '');
      return;
    }
    if (act === 'dl-clear') {
      if (Native && Native.dlClearDone) { Native.dlClearDone(); toast('已清空已完成的任务'); }
      setTimeout(function () { loadDlTasks(); render(); }, 300);
      return;
    }
    if (act === 'dl-line') {
      var t = null, list = S.dltasks || [];
      for (var k = 0; k < list.length; k++) if (list[k].id === v) t = list[k];
      if (!t || !Native || !Native.dlRestart) { toast('找不到该任务'); return; }
      var opts = cfg.dl.filter(function (m) { return m.on !== false && m.url; });
      var cur = t.line || '';
      var idx = -1;
      for (var j = 0; j < opts.length; j++) if (opts[j].url === cur) idx = j;
      var nxt = opts[(idx + 1) % (opts.length + 1)];
      var prefix = (idx + 1 >= opts.length + 1) ? '' : (nxt ? nxt.url : '');
      var src = t.src || '';
      if (!src) { toast('这个任务没有原始地址，删除后重下吧'); return; }
      var full = prefix ? (prefix.replace(/\/+$/, '') + '/' + src) : src;
      Native.dlRestart(t.id, full, prefix);
      toast('已换到：' + (prefix ? hostOf(prefix) : '直连') + '（从 0 重新下载）');
      setTimeout(function () { loadDlTasks(); render(); }, 400);
      return;
    }
    if (act === 'dl-maxtasks') {
      cfg.maxTasks = parseInt(v, 10) || 1;
      A.cfg.save(cfg);
      if (Native && Native.dlSetMax) Native.dlSetMax(cfg.maxTasks);
      render();
      return;
    }
    if (act === 'battery-guide') {
      if (Native && Native.batteryGuide) Native.batteryGuide();
      else toast('请到系统设置里给本应用关闭电池优化');
      return;
    }
    if (act === 'save-repo') {
      var inp = $('repoInput');
      var val = inp ? inp.value.trim() : '';
      var p = A.parseRepoInput ? A.parseRepoInput(val) : null;
      if (!p) { toast('格式不对，填 owner/repo'); return; }
      cfg.repoFull = p.owner + '/' + p.repo;
      A.cfg.save(cfg);
      S.selfRel = null;
      S.selfMsg = '';
      toast('软件仓库已设为 ' + cfg.repoFull);
      render();
      return;
    }
    if (act === 'open-self') {
      if (Native && Native.openUrl) Native.openUrl('https://github.com/' + cfg.repoFull);
      else window.open('https://github.com/' + cfg.repoFull);
      return;
    }
    if (act === 'backup-export') { backupExport(); return; }
    if (act === 'backup-share') { backupShare(); return; }
    if (act === 'backup-import') {
      if (Native && Native.backupImport) Native.backupImport();
      else toast('导入需要在 App 内操作');
      return;
    }
    if (act === 'self-check') { selfCheck(); return; }
    if (act === 'rel-toggle') { S.releasesAll = !S.releasesAll; renderSheet(); return; }
    if (act === 'load-readme') {
      if (!S.detail) return;
      var box = $('readmeBox');
      if (box) box.innerHTML = '加载中…';
      A.getReadme(cfg, S.detail).then(function (txt) {
        S.readme = txt || '（该项目没有 README 或读取失败）';
        renderSheet();
      });
      return;
    }
    if (act === 'notes-more') {
      var n = $('relNotes');
      if (n) n.className = n.className.indexOf('more') >= 0 ? 'md notes' : 'md notes more';
      return;
    }
    if (act === 'bind-app') { openAppPicker(v); return; }
    if (act === 'pick-app') {
      var w = findWatch(S.pickerFull);
      if (w) {
        w.pkg = v;
        w.appName = el.getAttribute('data-n');
        w.localVer = el.getAttribute('data-ver');
        saveWatch();
        toast('已绑定：' + w.appName + ' v' + w.localVer);
      }
      closePicker();
      render();
      if ($('sheet').className === 'open') renderSheet();
      return;
    }
    if (act === 'mirror-test') { runTest(); return; }
    if (act === 'mirror-toggle') {
      var k = el.getAttribute('data-k'), i = parseInt(el.getAttribute('data-i'), 10);
      cfg[k][i].on = cfg[k][i].on === false;
      A.cfg.save(cfg);
      render();
      return;
    }
    if (act === 'mirror-del') {
      var k2 = el.getAttribute('data-k'), i2 = parseInt(el.getAttribute('data-i'), 10);
      cfg[k2].splice(i2, 1);
      A.cfg.save(cfg);
      render();
      return;
    }
    if (act === 'mirror-pick') {
      cfg.dlPick = (cfg.dlPick === v) ? '' : v;
      A.cfg.save(cfg);
      toast(cfg.dlPick ? ('固定线路：' + hostOf(v)) : '已改为自动选择最快线路');
      render();
      return;
    }
    if (act === 'add-mirror') {
      var kind = el.getAttribute('data-k');
      var input = $(kind === 'api' ? 'addApi' : 'addDl');
      var url = input ? String(input.value || '').trim() : '';
      if (!url) { toast('先填地址'); return; }
      if (!/^https?:\/\//i.test(url)) { toast('地址要以 https:// 开头'); return; }
      cfg[kind].push({ url: url, on: true, ms: 0, spd: 0 });
      A.cfg.save(cfg);
      toast('已添加，点测速验证可用性');
      render();
      return;
    }
    if (act === 'toggle') {
      var key = el.getAttribute('data-k');
      cfg[key] = !cfg[key];
      A.cfg.save(cfg);
      if (key === 'officialOnly') { /* 立即按新规则重算 */ }
      render();
      return;
    }
    if (act === 'interval') {
      cfg.interval = parseInt(v, 10) || 0;
      A.cfg.save(cfg);
      applyAlarm();
      toast(cfg.interval ? ('每 ' + cfg.interval + ' 小时后台检查一次') : '已关闭后台检查');
      render();
      return;
    }
    if (act === 'token-save') {
      var t = $('token');
      var tv = t ? String(t.value || '').trim() : '';
      if (!tv) { toast('先粘贴 Token'); return; }
      finishLogin(tv);
      return;
    }
    if (act === 'token-help') {
      var tu = 'https://github.com/settings/tokens/new?scopes=read:user&description=GHRadar';
      if (Native && Native.openUrl) Native.openUrl(tu); else window.open(tu);
      toast('勾选 read:user 后生成，把 Token 粘回来即可');
      return;
    }
    if (act === 'device-create') {
      var cu = 'https://github.com/settings/applications/new';
      if (Native && Native.openUrl) Native.openUrl(cu); else window.open(cu);
      return;
    }
    if (act === 'device-login') { startDeviceLogin(); return; }
    if (act === 'device-start') {
      var ci = $('clientId');
      var cid = ci ? String(ci.value || '').trim() : '';
      if (!cid) { toast('先填 Client ID'); return; }
      cfg.clientId = cid;
      A.cfg.save(cfg);
      $('pickerList').innerHTML = '<div class="empty" style="margin:24px">正在申请设备码…</div>';
      A.deviceStart(cid).then(function (d) {
        S.dev = d;
        S.devErr = '';
        renderDevice();
        pollDevice(d.interval || 5);
      }).catch(function (e) {
        S.dev = null;
        S.devErr = '申请失败：' + (e.message || '网络不可用');
        renderDevice();
      });
      return;
    }
    if (act === 'device-open') {
      if (!S.dev) return;
      var ok = copyText(S.dev.user_code);
      var vurl = S.dev.verification_uri || 'https://github.com/login/device';
      if (Native && Native.openUrl) Native.openUrl(vurl); else window.open(vurl);
      toast(ok ? '代码已复制，粘贴到 GitHub 页面即可' : '代码：' + S.dev.user_code);
      return;
    }
    if (act === 'device-cancel') {
      clearTimeout(S.devTimer);
      S.dev = null;
      S.devErr = '';
      closePicker();
      return;
    }
    if (act === 'logout') { logout(); return; }
    if (act === 'rate-refresh') { toast('正在查询额度…'); refreshRate(); return; }
    if (act === 'clear-cache') { A.clearCache(); toast('接口缓存已清空'); return; }
    if (act === 'clear-watch') {
      if (!watch.length) { toast('本来就是空的'); return; }
      watch = [];
      saveWatch();
      render();
      toast('监控列表已清空');
      return;
    }
    if (act === 'topic') { S.q = 'topic:' + v; S.tab = 'search'; doSearch(); return; }
    if (act === 'picker-close') { closePicker(); return; }
  }

  /* ---------------- 启动 ---------------- */
  function mergeBg() {
    if (!Native || !Native.loadBg) return;
    var bg = {};
    try { bg = JSON.parse(Native.loadBg() || '{}'); } catch (e) { return; }
    var keys = Object.keys(bg);
    var hit = false;
    for (var i = 0; i < keys.length; i++) {
      var w = findWatch(keys[i]);
      if (w && bg[keys[i]] && bg[keys[i]] !== w.latest && bg[keys[i]] !== w.tag) {
        w.latest = bg[keys[i]];
        w.hasUpdate = true;
        w.checkAt = Date.now();
        hit = true;
      }
    }
    if (hit) saveWatch();
    if (keys.length) { try { Native.clearBg(); } catch (e) {} }
  }

  function boot() {
    if (Native) {
      try { if (Native.dlSetMax) Native.dlSetMax(cfg.maxTasks || 1); } catch (e) {}
      try { if (Native.pkgVersion) S.appVer = Native.pkgVersion('com.jy.ghwatch'); } catch (e) {}
      try { if (Native.dlDir) S.dlDir = Native.dlDir(); } catch (e) {}
    }
    mergeBg();
    applyAlarm();
    render();
    refreshStatus();

    if (cfg.token && !cfg.user) {
      A.verifyToken(cfg.token, cfg).then(function (r) {
        if (r.ok && r.user) {
          cfg.user = r.user;
          A.cfg.save(cfg);
          render();
          refreshRate();
        }
      });
    } else if (cfg.token && cfg.user) {
      setTimeout(refreshRate, 1500);
    }

    var tested = A.readJSON('gh_tested_at', 0);
    if (!tested || Date.now() - tested > 12 * 3600 * 1000) {
      setTimeout(function () {
        A.testAll(cfg).then(function () {
          cfg = A.cfg.load();
          A.writeJSON('gh_tested_at', Date.now());
          refreshStatus();
          if (S.tab === 'settings') render();
        }).catch(function () {});
      }, 800);
    }

    var lastAll = A.readJSON('gh_last_all', 0);
    if (watch.length && cfg.interval > 0 && (!lastAll || Date.now() - lastAll > cfg.interval * 3600 * 1000)) {
      setTimeout(function () {
        checkAll(true);
        A.writeJSON('gh_last_all', Date.now());
      }, 2600);
    }
  }

  window.__ghBack = function () {
    if ($('picker').className === 'open') { closePicker(); return true; }
    if ($('sheet').className === 'open') { closeDetail(); return true; }
    return false;
  };

  document.addEventListener('click', function (e) {
    var el = e.target;
    while (el && el !== document.body && !(el.getAttribute && el.getAttribute('data-act'))) {
      el = el.parentNode;
    }
    if (!el || el === document.body) return;
    var act = el.getAttribute('data-act');
    if (act === 'noop') return;
    e.preventDefault();
    handle(act, el);
  }, false);

  document.addEventListener('input', function (e) {
    if (e.target && e.target.id === 'q') S.q = e.target.value;
  }, false);

  document.addEventListener('keydown', function (e) {
    if (e.keyCode === 13 && e.target && e.target.id === 'q') {
      e.preventDefault();
      doSearch();
      e.target.blur();
    }
  }, false);

  boot();
})();
