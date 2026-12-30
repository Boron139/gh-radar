/* 数据层：HTTP 桥、镜像测速、GitHub 接口封装 */
(function (global) {
  'use strict';

  var Native = global.GHB || null;
  var pending = {};
  var seq = 0;

  global.__GH = {
    onHttp: function (res) {
      var p = pending[res.id];
      if (!p) return;
      delete pending[res.id];
      if (!res.code) { p.reject(new Error(res.err || '网络不可达')); return; }
      p.resolve(res);
    },
    onBackup: function (text, err) {
      try { if (global.__onBackupEvent) global.__onBackupEvent(text, err); } catch (e) {}
    },
    onDl: function (ev) {
      try { if (global.__onDlEvent) global.__onDlEvent(ev); } catch (e) {}
    }
  };

  function nativeGet(url, opt) {
    return new Promise(function (resolve, reject) {
      var id = 'r' + (++seq);
      pending[id] = { resolve: resolve, reject: reject };
      try {
        Native.http(id, url, opt.token || '', opt.etag || '');
      } catch (e) {
        delete pending[id];
        reject(e);
        return;
      }
      setTimeout(function () {
        if (pending[id]) { delete pending[id]; reject(new Error('请求超时')); }
      }, (opt.timeout || 18000) + 4000);
    });
  }

  function fetchGet(url, opt) {
    var t0 = Date.now();
    var headers = { 'Accept': 'application/vnd.github+json' };
    if (opt.token) headers['Authorization'] = 'Bearer ' + opt.token;
    if (opt.etag) headers['If-None-Match'] = opt.etag;
    return fetch(url, { headers: headers, method: 'GET' }).then(function (r) {
      return r.text().then(function (body) {
        var live = '';
        // 浏览器环境读不到 ETag（CORS 暴露头限制），忽略即可
        return { code: r.status, body: body, etag: live, ms: Date.now() - t0, bytes: body.length };
      });
    });
  }

  function http(url, opt) {
    opt = opt || {};
    if (Native && Native.http) return nativeGet(url, opt);
    return fetchGet(url, opt);
  }

  function nativePost(url, body, ctype, opt) {
    return new Promise(function (resolve, reject) {
      var id = 'p' + (++seq);
      pending[id] = { resolve: resolve, reject: reject };
      try {
        Native.post(id, url, body, ctype || 'application/x-www-form-urlencoded');
      } catch (e) {
        delete pending[id];
        reject(e);
        return;
      }
      setTimeout(function () {
        if (pending[id]) { delete pending[id]; reject(new Error('请求超时')); }
      }, ((opt && opt.timeout) || 18000) + 4000);
    });
  }

  function httpPost(url, body, ctype, opt) {
    opt = opt || {};
    if (Native && Native.post) return nativePost(url, body, ctype, opt);
    return fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': ctype || 'application/x-www-form-urlencoded',
        'Accept': 'application/json'
      },
      body: body
    }).then(function (r) {
      return r.text().then(function (t) {
        return { code: r.status, body: t, ms: 0, bytes: t.length };
      });
    });
  }

  /* 校验 Token：直连失败时依次试镜像，401 视为 Token 无效 */
  function verifyToken(token, cfg) {
    var bases = ['https://api.github.com'];
    var list = (cfg && cfg.api) || [];
    for (var i = 0; i < list.length; i++) {
      var u = (list[i].url || '').replace(/\/+$/, '');
      if (u && bases.indexOf(u) < 0) bases.push(u);
    }
    var idx = 0;
    function attempt() {
      if (idx >= bases.length) return Promise.resolve({ ok: false, code: 0 });
      var base = bases[idx++];
      return http(base + '/user', { token: token, timeout: 12000 }).then(function (r) {
        if (r.code === 200) {
          var d = null;
          try { d = JSON.parse(r.body); } catch (e) {}
          return { ok: !!d, user: d, code: 200 };
        }
        if (r.code === 401) return { ok: false, code: 401 };
        return attempt();
      }).catch(function () { return attempt(); });
    }
    return attempt();
  }

  function getRate(cfg) {
    return http('https://api.github.com/rate_limit', { token: cfg.token || '', timeout: 12000 })
      .then(function (r) {
        var d = null;
        try { d = JSON.parse(r.body); } catch (e) {}
        return d && d.rate ? d.rate : null;
      }).catch(function () { return null; });
  }

  /* ---- OAuth 设备码登录 ---- */
  function deviceStart(clientId) {
    return httpPost('https://github.com/login/device/code',
      'client_id=' + encodeURIComponent(clientId) + '&scope=' + encodeURIComponent('read:user'),
      'application/x-www-form-urlencoded; charset=utf-8')
      .then(function (r) {
        var d = null;
        try { d = JSON.parse(r.body); } catch (e) {}
        if (!d) throw new Error('GitHub 返回异常（HTTP ' + r.code + '）');
        if (d.error) {
          if (d.error === 'Not Found') throw new Error('Client ID 不对，或该 OAuth App 没勾选 Enable Device Flow');
          throw new Error(d.error_description || d.error);
        }
        if (!d.device_code) throw new Error('没有拿到设备码');
        return d;
      });
  }

  function devicePoll(clientId, deviceCode) {
    return httpPost('https://github.com/login/oauth/access_token',
      'client_id=' + encodeURIComponent(clientId) +
      '&device_code=' + encodeURIComponent(deviceCode) +
      '&grant_type=' + encodeURIComponent('urn:ietf:params:oauth:grant-type:device_code'),
      'application/x-www-form-urlencoded; charset=utf-8')
      .then(function (r) {
        var d = null;
        try { d = JSON.parse(r.body); } catch (e) {}
        if (!d) throw new Error('GitHub 返回异常（HTTP ' + r.code + '）');
        return d;
      });
  }

  /* ---------------- 存储 ---------------- */
  function readJSON(key, def) {
    try {
      var v = localStorage.getItem(key);
      return v ? JSON.parse(v) : def;
    } catch (e) { return def; }
  }
  function writeJSON(key, val) {
    try { localStorage.setItem(key, JSON.stringify(val)); } catch (e) {}
  }

  /* ---------------- 默认配置 ---------------- */
  var DEFAULT_CFG = {
    token: '',
    clientId: '',
    user: null,
    rate: null,
    interval: 6,
    notify: true,
    officialOnly: true,
    dlMode: 'builtin',     // builtin=应用内多线程下载（默认）；system=系统 DownloadManager
    threads: 8,            // 内置下载的并发线程数
    maxTasks: 1,           // 同时进行的下载任务数（其余排队）
    wifiOnly: false,       // 仅 Wi-Fi 下载
    autoInstall: true,     // 下载完自动拉起安装器
    repoFull: 'Boron139/gh-radar',  // 本 App 自己的仓库，用于手动检查更新
    dlPick: '',            // 手动指定的下载线路，空=自动选最快
    api: [
      { url: 'https://api.github.com', on: true, ms: 0 },
      { url: 'https://api.kkgithub.com', on: true, ms: 0 },
      { url: 'https://api.gitmirror.com', on: true, ms: 0 }
    ],
    dl: [
      { url: 'https://gh-proxy.com/', on: true, ms: 0, spd: 0 },
      { url: 'https://ghfast.top/', on: true, ms: 0, spd: 0 },
      { url: 'https://ghproxy.net/', on: true, ms: 0, spd: 0 },
      { url: 'https://gh.llkk.cc/', on: true, ms: 0, spd: 0 },
      { url: 'https://github.moeyy.xyz/', on: true, ms: 0, spd: 0 },
      { url: '', on: true, ms: 0, spd: 0 }
    ]
  };

  function loadCfg() {
    var cfg = readJSON('gh_cfg', null);
    if (!cfg || !cfg.api) cfg = JSON.parse(JSON.stringify(DEFAULT_CFG));
    return normalizeCfg(cfg);
  }

  /** 兼容旧版本字段，把缺的默认值补齐 */
  function normalizeCfg(cfg) {
    // 兼容旧版本字段
    if (!cfg.dl || !cfg.dl.length) cfg.dl = JSON.parse(JSON.stringify(DEFAULT_CFG.dl));
    if (typeof cfg.interval !== 'number') cfg.interval = 6;
    if (typeof cfg.dlPick !== 'string') cfg.dlPick = '';
    if (cfg.dlMode !== 'system') cfg.dlMode = 'builtin';
    if (typeof cfg.threads !== 'number' || cfg.threads < 1) cfg.threads = 8;
    if (typeof cfg.maxTasks !== 'number') cfg.maxTasks = 1;
    if (typeof cfg.wifiOnly !== 'boolean') cfg.wifiOnly = false;
    if (typeof cfg.autoInstall !== 'boolean') cfg.autoInstall = true;
    if (!cfg.repoFull) cfg.repoFull = 'Boron139/gh-radar';
    return cfg;
  }

  function mergeCfg(raw) {
    var base = JSON.parse(JSON.stringify(DEFAULT_CFG));
    if (raw && typeof raw === 'object') {
      for (var k in raw) if (Object.prototype.hasOwnProperty.call(raw, k)) base[k] = raw[k];
    }
    return normalizeCfg(base);
  }

  function saveCfg(cfg) {
    writeJSON('gh_cfg', cfg);
    if (Native && Native.saveCfg) {
      try {
        Native.saveCfg(JSON.stringify({
          token: cfg.token || '',
          interval: cfg.interval,
          api: cfg.api.filter(function (a) { return a.on; }).map(function (a) { return a.url; })
        }));
      } catch (e) {}
    }
  }

  /* ---------------- 测速 ---------------- */
  var TEST_RAW = 'https://raw.githubusercontent.com/cli/cli/trunk/README.md';

  function pingUrl(url, opt) {
    var t0 = Date.now();
    return http(url, opt || {}).then(function (r) {
      return { ok: r.code >= 200 && r.code < 400 || r.code === 304, ms: r.ms || (Date.now() - t0), bytes: r.bytes || 0, code: r.code };
    }).catch(function () {
      return { ok: false, ms: 0, bytes: 0, code: 0 };
    });
  }

  function testApiMirror(base) {
    var b = base.replace(/\/+$/, '');
    return pingUrl(b + '/rate_limit', { timeout: 9000 }).then(function (r) {
      // 403/401 也说明镜像活着（只是限额），按可用处理但稍慢
      var alive = r.code === 200 || r.code === 403 || r.code === 401 || r.code === 304;
      return { url: base, ok: alive, ms: r.ok ? r.ms : (alive ? r.ms + 900 : 0), code: r.code };
    });
  }

  function testDlMirror(prefix) {
    var target = (prefix ? prefix.replace(/\/+$/, '') + '/' : '') + TEST_RAW;
    return pingUrl(target, { timeout: 14000 }).then(function (r) {
      var spd = (r.ok && r.bytes > 0 && r.ms > 0) ? Math.round(r.bytes / r.ms) : 0; // KB/s
      return { url: prefix, ok: r.ok, ms: r.ms, spd: spd, code: r.code };
    });
  }

  function testAll(cfg) {
    var apiJobs = cfg.api.map(function (m) {
      return testApiMirror(m.url).then(function (r) { m.ok = r.ok; m.ms = r.ok ? r.ms : 0; return r; });
    });
    var dlJobs = cfg.dl.map(function (m) {
      return testDlMirror(m.url).then(function (r) { m.ok = r.ok; m.ms = r.ok ? r.ms : r.ms; m.spd = r.spd; return r; });
    });
    return Promise.all(apiJobs.concat(dlJobs)).then(function () {
      // 排序：api 按延迟，dl 按速度
      var apiOk = cfg.api.filter(function (m) { return m.ok && m.on; });
      apiOk.sort(function (a, b) { return a.ms - b.ms; });
      var dlOk = cfg.dl.filter(function (m) { return m.ok && m.on; });
      dlOk.sort(function (a, b) { return (b.spd - a.spd) || (a.ms - b.ms); });
      saveCfg(cfg);
      return { api: apiOk, dl: dlOk };
    });
  }

  /* ---------------- GitHub 接口 ---------------- */
  var cache = readJSON('gh_cache', {});
  var health = readJSON('gh_health', null); // [{url, ms}]

  function apiBases(cfg) {
    var list = (health && health.length) ? health : cfg.api.filter(function (m) { return m.on; });
    var out = [];
    list.forEach(function (m) {
      var u = (m.url || '').replace(/\/+$/, '');
      if (u) out.push(u);
    });
    // 兜底直连
    if (out.indexOf('https://api.github.com') < 0) out.push('https://api.github.com');
    return out;
  }

  function cacheKey(path) { return 'c|' + path; }

  function apiGet(cfg, path, opt) {
    opt = opt || {};
    var bases = apiBases(cfg);
    var ck = cacheKey(path);
    var hit = cache[ck];
    var ttl = opt.ttl || 0;
    if (hit && ttl && Date.now() - hit.t < ttl) {
      try { return Promise.resolve({ code: 200, body: hit.body, etag: hit.etag, ms: 0, cached: true }); } catch (e) {}
    }

    var i = 0;
    var lastErr = null;

    function attempt() {
      if (i >= bases.length) {
        return Promise.reject(lastErr || new Error('所有镜像均不可用'));
      }
      var base = bases[i++];
      var url = base + path;
      var etag = (hit && hit.etag) || '';
      return http(url, { token: cfg.token, etag: etag, timeout: opt.timeout })
        .then(function (r) {
          if (r.code === 304 && hit) {
            hit.t = Date.now();
            return { code: 200, body: hit.body, etag: hit.etag, ms: r.ms, cached: true };
          }
          if (r.code === 200) {
            if (!opt.nocache) {
              cache[ck] = { body: r.body, etag: r.etag || '', t: Date.now() };
              trimCache();
            }
            markHealth(base, r.ms);
            return r;
          }
          if (r.code === 404) {
            var e = new Error('404'); e.code = 404; e.body = r.body;
            throw e;
          }
          if (r.code === 403 || r.code === 401) {
            var e2 = new Error('限额或鉴权失败(HTTP ' + r.code + ')');
            e2.code = r.code; e2.body = r.body;
            lastErr = e2;
            return attempt();   // 换镜像再试
          }
          lastErr = new Error('HTTP ' + r.code);
          return attempt();
        })
        .catch(function (e) {
          if (e && e.code === 404) throw e;
          lastErr = e;
          return attempt();
        });
    }
    return attempt();
  }

  function markHealth(base, ms) {
    health = health || [];
    var found = false;
    for (var i = 0; i < health.length; i++) {
      if (health[i].url === base) { health[i].ms = ms; found = true; break; }
    }
    if (!found) health.push({ url: base, ms: ms });
    writeJSON('gh_health', health);
  }

  function trimCache() {
    var keys = Object.keys(cache);
    if (keys.length <= 160) return;
    keys.sort(function (a, b) { return (cache[a].t || 0) - (cache[b].t || 0); });
    for (var i = 0; i < keys.length - 120; i++) delete cache[keys[i]];
    writeJSON('gh_cache', cache);
  }

  function syncCache() { writeJSON('gh_cache', cache); }

  function json(r) {
    try { return JSON.parse(r.body); } catch (e) { return null; }
  }

  function search(cfg, q, sort, order, page) {
    var p = '/search/repositories?q=' + encodeURIComponent(q) +
      '&sort=' + (sort || 'stars') + '&order=' + (order || 'desc') + '&per_page=20' +
      (page && page > 1 ? '&page=' + page : '');
    return apiGet(cfg, p, { ttl: 3 * 60 * 1000, nocache: true }).then(json);
  }

  function searchRepos(cfg, q, page) {
    return search(cfg, q, 'stars', 'desc', page);
  }

  function b64utf8(b64) {
    try {
      var bin = atob(String(b64).replace(/\s/g, ''));
      var bytes = new Uint8Array(bin.length);
      for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      if (typeof TextDecoder !== 'undefined') return new TextDecoder('utf-8').decode(bytes);
      return decodeURIComponent(escape(bin));
    } catch (e) { return ''; }
  }

  function getReadme(cfg, full) {
    return apiGet(cfg, '/repos/' + full + '/readme', { ttl: 30 * 60 * 1000, nocache: true }).then(function (r) {
      var d = json(r);
      if (!d || !d.content) return '';
      return b64utf8(d.content);
    }).catch(function () { return ''; });
  }

  function getRepo(cfg, full) {
    return apiGet(cfg, '/repos/' + full, { ttl: 10 * 60 * 1000 }).then(json);
  }

  function getReleases(cfg, full, per) {
    return apiGet(cfg, '/repos/' + full + '/releases?per_page=' + (per || 10), { ttl: 90 * 1000 }).then(function (r) {
      var a = json(r);
      return Array.isArray(a) ? a : [];
    });
  }

  /* ---------------- 反代/镜像拼装 ---------------- */
  function pickDl(cfg) {
    if (cfg.dlPick) {
      for (var i = 0; i < cfg.dl.length; i++) if (cfg.dl[i].url === cfg.dlPick) return cfg.dl[i];
    }
    var ok = cfg.dl.filter(function (m) { return m.on && m.ok !== false; });
    ok.sort(function (a, b) { return (b.spd || 0) - (a.spd || 0) || (a.ms || 9e9) - (b.ms || 9e9); });
    return ok[0] || cfg.dl[0] || { url: '' };
  }

  function dlUrl(cfg, assetUrl) {
    var m = pickDl(cfg);
    if (!m || !m.url) return assetUrl;
    return m.url.replace(/\/+$/, '') + '/' + assetUrl;
  }

  /* ---------------- 解析输入 ---------------- */
  function parseRepoInput(raw) {
    var s = String(raw || '').trim();
    if (!s) return null;
    var m = s.match(/^git@[\w.\-]+:([\w.\-]+)\/([\w.\-]+?)(\.git)?$/i);
    if (m) return { owner: m[1], repo: m[2] };
    s = s.replace(/^https?:\/\//i, '').replace(/[?#].*$/, '');
    var parts = s.split('/').filter(Boolean).map(function (p) { return p.replace(/\.git$/i, ''); });
    if (parts.length < 2) return null;
    var host = (parts[0] || '').toLowerCase();
    var known = /(github\.com|kkgithub\.com|gitmirror\.com|ghproxy|bgithub\.xyz|fastgit|whtrys|moeyy|llkk|gh-proxy|githubusercontent)/;
    if (!known.test(host)) {
      // 纯 owner/repo 写法（不带域名）
      if (parts.length === 2 && /^[\w.\-]+$/.test(parts[0]) && /^[\w.\-]+$/.test(parts[1])) {
        return { owner: parts[0], repo: parts[1] };
      }
      return null;
    }
    var rest = parts.slice(1).filter(function (p) { return p !== 'https:' && p !== 'http:'; });
    if (rest[0] && /^(github\.com|raw\.githubusercontent\.com)$/i.test(rest[0])) rest = rest.slice(1);
    var owner = rest[0], repo = rest[1];
    if (!owner || !repo) return null;
    if (!/^[\w.\-]+$/.test(owner) || !/^[\w.\-]+$/.test(repo)) return null;
    return { owner: owner, repo: repo };
  }

  /* ---------------- 工具 ---------------- */
  function fmtNum(n) {
    n = Number(n) || 0;
    if (n >= 10000) return (n / 1000).toFixed(1).replace(/\.0$/, '') + 'k';
    if (n >= 1000) return (n / 1000).toFixed(1).replace(/\.0$/, '') + 'k';
    return String(n);
  }

  function fmtSize(b) {
    b = Number(b) || 0;
    if (b >= 1073741824) return (b / 1073741824).toFixed(2) + ' GB';
    if (b >= 1048576) return (b / 1048576).toFixed(1) + ' MB';
    if (b >= 1024) return Math.round(b / 1024) + ' KB';
    return b + ' B';
  }

  function ago(iso) {
    if (!iso) return '';
    var t = Date.parse(iso);
    if (!t) return '';
    var d = Date.now() - t;
    if (d < 60000) return '刚刚';
    if (d < 3600000) return Math.floor(d / 60000) + ' 分钟前';
    if (d < 86400000) return Math.floor(d / 3600000) + ' 小时前';
    if (d < 2592000000) return Math.floor(d / 86400000) + ' 天前';
    var dt = new Date(t);
    return (dt.getMonth() + 1) + '月' + dt.getDate() + '日';
  }

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  /* 版本比较：a 是否比 b 新 */
  function isNewer(a, b) {
    if (!a) return false;
    if (!b) return true;
    var pa = String(a).replace(/^[vV]/, '').split(/[.\-_+\s]/);
    var pb = String(b).replace(/^[vV]/, '').split(/[.\-_+\s]/);
    var n = Math.max(pa.length, pb.length);
    for (var i = 0; i < n; i++) {
      var x = pa[i] || '0', y = pb[i] || '0';
      var nx = parseInt(x, 10), ny = parseInt(y, 10);
      var xIsNum = !isNaN(nx) && /^\d+$/.test(x);
      var yIsNum = !isNaN(ny) && /^\d+$/.test(y);
      if (xIsNum && yIsNum) {
        if (nx !== ny) return nx > ny;
      } else if (xIsNum !== yIsNum) {
        return xIsNum; // 正式版 > 预发布
      } else {
        if (x !== y) return x > y;
      }
    }
    return false;
  }

  global.API = {
    hasNative: !!Native,
    cfg: { load: loadCfg, save: saveCfg, DEFAULT: DEFAULT_CFG },
    http: http,
    httpPost: httpPost,
    verifyToken: verifyToken,
    getRate: getRate,
    deviceStart: deviceStart,
    devicePoll: devicePoll,
    testAll: testAll,
    testApiMirror: testApiMirror,
    testDlMirror: testDlMirror,
    searchRepos: searchRepos,
    search: search,
    getReadme: getReadme,
    b64utf8: b64utf8,
    getRepo: getRepo,
    getReleases: getReleases,
    apiGet: apiGet,
    pickDl: pickDl,
    dlUrl: dlUrl,
    parseRepoInput: parseRepoInput,
    mergeCfg: mergeCfg,
    fmtNum: fmtNum,
    fmtSize: fmtSize,
    ago: ago,
    esc: esc,
    isNewer: isNewer,
    syncCache: syncCache,
    clearCache: function () {
      cache = {};
      writeJSON('gh_cache', cache);
      health = null;
      writeJSON('gh_health', null);
    },
    readJSON: readJSON,
    writeJSON: writeJSON
  };
})(window);
