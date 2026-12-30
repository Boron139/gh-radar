package com.jy.ghwatch;

import android.app.Activity;
import android.app.AlarmManager;
import android.app.DownloadManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.BroadcastReceiver;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.view.KeyEvent;
import android.webkit.JavascriptInterface;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public class MainActivity extends Activity {

    static final String PREFS = "ghr";
    static final String CHANNEL = "ghr_watch";

    private WebView web;
    private final ExecutorService pool = Executors.newFixedThreadPool(4);
    private final Handler ui = new Handler(Looper.getMainLooper());
    private long apkDownloadId = -1L;
    private BroadcastReceiver dlReceiver;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        if (Build.VERSION.SDK_INT >= 33) {
            try {
                requestPermissions(new String[]{"android.permission.POST_NOTIFICATIONS"}, 1);
            } catch (Throwable ignore) {}
        }

        web = new WebView(this);
        web.setBackgroundColor(0xFF0A0E14);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(true);
        s.setAllowContentAccess(true);
        s.setAllowFileAccessFromFileURLs(true);
        s.setAllowUniversalAccessFromFileURLs(true);
        s.setJavaScriptCanOpenWindowsAutomatically(true);
        s.setLoadWithOverviewMode(true);
        s.setUseWideViewPort(true);
        s.setSupportZoom(false);
        s.setBuiltInZoomControls(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE);
        s.setCacheMode(WebSettings.LOAD_DEFAULT);
        s.setTextZoom(100);
        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, String url) {
                if (url != null && url.startsWith("http")) {
                    try {
                        startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url)));
                    } catch (Throwable ignore) {}
                    return true;
                }
                return false;
            }
        });
        web.addJavascriptInterface(new Bridge(), "GHB");
        setContentView(web);

        dlReceiver = new BroadcastReceiver() {
            @Override
            public void onReceive(Context ctx, Intent it) {
                try {
                    long id = it.getLongExtra(DownloadManager.EXTRA_DOWNLOAD_ID, -1L);
                    if (id != apkDownloadId || id < 0) return;
                    DownloadManager dm = (DownloadManager) getSystemService(Context.DOWNLOAD_SERVICE);
                    Uri uri = dm.getUriForDownloadedFile(id);
                    if (uri == null) return;
                    Intent i = new Intent(Intent.ACTION_VIEW);
                    i.setDataAndType(uri, "application/vnd.android.package-archive");
                    i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
                    startActivity(i);
                } catch (Throwable ignore) {}
            }
        };
        try {
            registerReceiver(dlReceiver, new IntentFilter(DownloadManager.ACTION_DOWNLOAD_COMPLETE));
        } catch (Throwable ignore) {}

        if (savedInstanceState == null) {
            web.loadUrl("file:///android_asset/index.html");
        } else {
            web.restoreState(savedInstanceState);
        }
    }

    @Override
    public boolean onKeyDown(int keyCode, KeyEvent event) {
        if (keyCode == KeyEvent.KEYCODE_BACK && web != null) {
            web.evaluateJavascript("(function(){try{return window.__ghBack?window.__ghBack():false}catch(e){return false}})()",
                    value -> {
                        if (!"true".equals(value)) {
                            if (web.canGoBack()) web.goBack();
                            else finish();
                        }
                    });
            return true;
        }
        return super.onKeyDown(keyCode, event);
    }

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        if (web != null) web.saveState(outState);
    }

    private void cb(final String js) {
        ui.post(new Runnable() {
            public void run() {
                try {
                    if (web != null) web.evaluateJavascript(js, null);
                } catch (Throwable ignore) {}
            }
        });
    }

    private static String safe(String s) {
        if (s == null) return "";
        return s.replace("\u2028", "\\u2028").replace("\u2029", "\\u2029");
    }

    private void postJson(String fn, String rid, Net.Resp r, boolean ping) {
        try {
            JSONObject o = new JSONObject();
            o.put("id", rid == null ? "" : rid);
            o.put("code", r.code);
            o.put("ms", r.ms);
            o.put("bytes", r.bytes);
            o.put("etag", r.etag == null ? "" : r.etag);
            o.put("err", r.err == null ? "" : r.err);
            if (!ping) o.put("body", r.body == null ? "" : r.body);
            if (ping) o.put("body", "");
            cb("window.__GH&&window.__GH." + fn + "(" + safe(o.toString()) + ");");
        } catch (Throwable ignore) {}
    }

    // ---------------- JS Bridge ----------------
    public class Bridge {

        @JavascriptInterface
        public void http(final String rid, final String url, final String token, final String etag) {
            pool.execute(new Runnable() {
                public void run() {
                    Net.Resp r = Net.get(url, token, etag, 18000, 6 * 1024 * 1024, null);
                    postJson("onHttp", rid, r, false);
                }
            });
        }

        @JavascriptInterface
        public void post(final String rid, final String url, final String body, final String ctype) {
            pool.execute(new Runnable() {
                public void run() {
                    Net.Resp r = Net.post(url, body, ctype, 18000);
                    postJson("onHttp", rid, r, false);
                }
            });
        }

        @JavascriptInterface
        public void ping(final String rid, final String url) {            pool.execute(new Runnable() {
                public void run() {
                    Net.Resp r = Net.get(url, null, null, 12000, 65536, "bytes=0-32767");
                    postJson("onHttp", rid, r, false);
                }
            });
        }

        @JavascriptInterface
        public String download(final String url, final String fileName, final String mime, final String apk) {
            try {
                String name = fileName == null ? "download.bin" : fileName;
                name = name.replaceAll("[\\\\/:*?\"<>|]", "_");
                if (name.length() > 90) {
                    String ext = "";
                    int dot = name.lastIndexOf('.');
                    if (dot > 0) ext = name.substring(dot);
                    name = name.substring(0, Math.min(60, name.length())) + ext;
                }
                DownloadManager dm = (DownloadManager) getSystemService(Context.DOWNLOAD_SERVICE);
                DownloadManager.Request rq = new DownloadManager.Request(Uri.parse(url));
                rq.setTitle("GitHub雷达 下载");
                rq.setDescription(name);
                rq.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
                rq.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, name);
                if (mime != null && mime.length() > 0) rq.setMimeType(mime);
                rq.addRequestHeader("User-Agent", "GHRadar/1.0 (Android)");
                rq.addRequestHeader("Accept", "*/*");
                long id = dm.enqueue(rq);
                if ("1".equals(apk)) apkDownloadId = id;
                return String.valueOf(id);
            } catch (Throwable e) {
                return "0";
            }
        }

        @JavascriptInterface
        public String dlStatus(final String id) {
            JSONObject o = new JSONObject();
            android.database.Cursor c = null;
            try {
                DownloadManager dm = (DownloadManager) getSystemService(Context.DOWNLOAD_SERVICE);
                DownloadManager.Query q = new DownloadManager.Query();
                q.setFilterById(Long.parseLong(id));
                c = dm.query(q);
                if (c != null && c.moveToFirst()) {
                    o.put("s", c.getInt(c.getColumnIndex(DownloadManager.COLUMN_STATUS)));
                    o.put("d", c.getLong(c.getColumnIndex(DownloadManager.COLUMN_BYTES_DOWNLOADED_SO_FAR)));
                    o.put("t", c.getLong(c.getColumnIndex(DownloadManager.COLUMN_TOTAL_SIZE_BYTES)));
                }
            } catch (Throwable ignore) {
            } finally {
                if (c != null) try { c.close(); } catch (Throwable ignore) {}
            }
            return o.toString();
        }

        @JavascriptInterface
        public void install(final String id) {
            ui.post(new Runnable() {
                public void run() {
                    try {
                        DownloadManager dm = (DownloadManager) getSystemService(Context.DOWNLOAD_SERVICE);
                        Uri uri = dm.getUriForDownloadedFile(Long.parseLong(id));
                        if (uri == null) { toast("文件还没下载完成"); return; }
                        Intent i = new Intent(Intent.ACTION_VIEW);
                        i.setDataAndType(uri, "application/vnd.android.package-archive");
                        i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
                        startActivity(i);
                    } catch (Throwable e) {
                        toast("无法调起安装器：" + e.getMessage());
                    }
                }
            });
        }

        /** 读取本机已安装应用的 包名 / 名称 / 版本，供“已装应用更新核对”使用 */
        @JavascriptInterface
        public String listApps() {
            JSONArray arr = new JSONArray();
            try {
                android.content.pm.PackageManager pm = getPackageManager();
                List<android.content.pm.ApplicationInfo> apps = pm.getInstalledApplications(0);
                for (int i = 0; i < apps.size(); i++) {
                    android.content.pm.ApplicationInfo ai = apps.get(i);
                    try {
                        String label = String.valueOf(pm.getApplicationLabel(ai));
                        android.content.pm.PackageInfo pi = pm.getPackageInfo(ai.packageName, 0);
                        JSONObject o = new JSONObject();
                        o.put("pkg", ai.packageName);
                        o.put("name", label);
                        o.put("ver", pi.versionName == null ? "" : pi.versionName);
                        arr.put(o);
                    } catch (Throwable ignore) {}
                }
            } catch (Throwable ignore) {}
            return arr.toString();
        }

        @JavascriptInterface
        public String pkgVersion(final String pkg) {
            try {
                android.content.pm.PackageInfo pi = getPackageManager().getPackageInfo(pkg, 0);
                return pi.versionName == null ? "" : pi.versionName;
            } catch (Throwable e) {
                return "";
            }
        }

        @JavascriptInterface
        public void notifyUpdate(final String title, final String text) {
            ui.post(new Runnable() {
                public void run() {
                    try {
                        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
                        Notification.Builder b;
                        if (Build.VERSION.SDK_INT >= 26) {
                            NotificationChannel ch = new NotificationChannel(CHANNEL, "版本更新提醒",
                                    NotificationManager.IMPORTANCE_DEFAULT);
                            ch.setDescription("监控的 GitHub 项目有新版本时提醒");
                            nm.createNotificationChannel(ch);
                            b = new Notification.Builder(MainActivity.this, CHANNEL);
                        } else {
                            b = new Notification.Builder(MainActivity.this);
                        }
                        Intent it = new Intent(MainActivity.this, MainActivity.class);
                        it.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
                        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
                        if (Build.VERSION.SDK_INT >= 23) flags |= PendingIntent.FLAG_IMMUTABLE;
                        PendingIntent pi = PendingIntent.getActivity(MainActivity.this, 9, it, flags);
                        b.setSmallIcon(R.drawable.icon)
                                .setContentTitle(title == null ? "发现新版本" : title)
                                .setContentText(text == null ? "" : text)
                                .setStyle(new Notification.BigTextStyle().bigText(text == null ? "" : text))
                                .setAutoCancel(true)
                                .setContentIntent(pi)
                                .setVisibility(Notification.VISIBILITY_PUBLIC);
                        nm.notify((int) (System.currentTimeMillis() % 1000000), b.build());
                    } catch (Throwable ignore) {}
                }
            });
        }

        @JavascriptInterface
        public void toast(final String msg) {
            ui.post(new Runnable() {
                public void run() {
                    try {
                        android.widget.Toast.makeText(MainActivity.this, msg, android.widget.Toast.LENGTH_SHORT).show();
                    } catch (Throwable ignore) {}
                }
            });
        }

        @JavascriptInterface
        public void openUrl(final String url) {
            ui.post(new Runnable() {
                public void run() {
                    try {
                        startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url)));
                    } catch (Throwable ignore) {}
                }
            });
        }

        @JavascriptInterface
        public void saveWatch(final String json) {
            prefs().edit().putString("watch", json == null ? "[]" : json).apply();
        }

        @JavascriptInterface
        public String loadWatch() {
            return prefs().getString("watch", "[]");
        }

        @JavascriptInterface
        public void saveCfg(final String json) {
            prefs().edit().putString("cfg", json == null ? "{}" : json).apply();
        }

        @JavascriptInterface
        public String loadCfg() {
            return prefs().getString("cfg", "{}");
        }

        @JavascriptInterface
        public String loadBg() {
            return prefs().getString("bg", "{}");
        }

        @JavascriptInterface
        public void clearBg() {
            prefs().edit().putString("bg", "{}").apply();
        }

        @JavascriptInterface
        public void setAlarm(final int hours) {
            ui.post(new Runnable() {
                public void run() {
                    AlarmManager am = (AlarmManager) getSystemService(Context.ALARM_SERVICE);
                    Intent it = new Intent(MainActivity.this, CheckReceiver.class);
                    it.setAction("com.jy.ghwatch.CHECK");
                    int flags = PendingIntent.FLAG_UPDATE_CURRENT;
                    if (Build.VERSION.SDK_INT >= 23) flags |= PendingIntent.FLAG_IMMUTABLE;
                    PendingIntent pi = PendingIntent.getBroadcast(MainActivity.this, 7, it, flags);
                    if (hours <= 0) {
                        am.cancel(pi);
                        return;
                    }
                    long period = hours * 3600L * 1000L;
                    am.setInexactRepeating(AlarmManager.RTC, System.currentTimeMillis() + period, period, pi);
                }
            });
        }

        @JavascriptInterface
        public String platform() {
            return "android";
        }

        @JavascriptInterface
        public String abi() {
            try {
                if (Build.SUPPORTED_ABIS != null && Build.SUPPORTED_ABIS.length > 0) {
                    return Build.SUPPORTED_ABIS[0];
                }
            } catch (Throwable ignore) {}
            return "";
        }
    }

    SharedPreferences prefs() {
        return getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }
}
