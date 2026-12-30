package com.jy.ghwatch;

import android.content.Context;
import android.content.SharedPreferences;
import android.os.Handler;
import android.os.Looper;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * 下载中心：所有应用内下载任务的状态机 + 落盘持久化。
 * 支持 开始 / 暂停续传 / 换线路重下 / 删除 / 已完成文件管理。
 */
public class DlCenter {

    public interface Listener {
        /** 推给前端的事件 JSON（进度、状态变化） */
        void onEvent(JSONObject ev);
    }

    public static class Task {
        public String id = "";
        public String url = "";      // 实际下载地址（含镜像前缀）
        public String src = "";      // GitHub 原始地址
        public String line = "";     // 镜像前缀，空=直连
        public String name = "";     // 文件名
        public String state = "run"; // run / pause / done / err
        public String err = "";
        public boolean apk;
        public int threads = 8;
        public long total = -1;
        public long done = 0;
        public long ts = 0;
        public long[] seg = new long[0];

        transient File file;
    }

    private static final String PREFS = "ghr";
    private static final String KEY = "dl_tasks";

    private final Context ctx;
    private final Listener cb;
    private final ExecutorService pool = Executors.newFixedThreadPool(3);
    private final Handler ui = new Handler(Looper.getMainLooper());
    private final LinkedHashMap<String, Task> tasks = new LinkedHashMap<String, Task>();
    private final Map<String, Dl> running = new LinkedHashMap<String, Dl>();
    private int seq = 0;
    private int maxConcurrent = 1;

    /** 供前台服务读取的实时状态 */
    public static volatile int ACTIVE = 0;
    public static volatile String STATUS = "";

    public void setMaxConcurrent(int n) {
        maxConcurrent = Math.max(1, Math.min(3, n));
        pump();
    }

    public int maxConcurrent() { return maxConcurrent; }

    public DlCenter(Context c, Listener l) {
        this.ctx = c;
        this.cb = l;
        load();
    }

    /* ---------------- 目录与持久化 ---------------- */
    public File dir() {
        File d = ctx.getExternalFilesDir("downloads");
        if (d == null) d = new File(ctx.getFilesDir(), "downloads");
        if (!d.exists()) d.mkdirs();
        return d;
    }

    private File partFile(Task t) { return new File(dir(), t.name + ".part"); }
    private File finalFile(Task t) { return new File(dir(), t.name); }

    private SharedPreferences prefs() {
        return ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    private void load() {
        try {
            String s = prefs().getString(KEY, "");
            if (s == null || s.length() == 0) return;
            JSONArray a = new JSONArray(s);
            for (int i = 0; i < a.length(); i++) {
                JSONObject o = a.getJSONObject(i);
                Task t = new Task();
                t.id = o.optString("id");
                t.url = o.optString("url");
                t.src = o.optString("src");
                t.line = o.optString("line");
                t.name = o.optString("name");
                t.state = o.optString("state", "pause");
                t.err = o.optString("err");
                t.apk = o.optBoolean("apk");
                t.threads = o.optInt("threads", 8);
                t.total = o.optLong("total", -1);
                t.done = o.optLong("done", 0);
                t.ts = o.optLong("ts", 0);
                JSONArray sg = o.optJSONArray("seg");
                if (sg != null) {
                    t.seg = new long[sg.length()];
                    for (int k = 0; k < sg.length(); k++) t.seg[k] = sg.optLong(k);
                }
                // 上次被杀掉的进程，任务一律回到“已暂停”
                if ("run".equals(t.state)) t.state = "pause";
                tasks.put(t.id, t);
                try { seq = Math.max(seq, Integer.parseInt(t.id.replaceAll("\\D", ""))); } catch (Throwable ignore) {}
            }
        } catch (Throwable ignore) {}
    }

    private void save() {
        try {
            JSONArray a = new JSONArray();
            for (Task t : tasks.values()) {
                JSONObject o = new JSONObject();
                o.put("id", t.id);
                o.put("url", t.url);
                o.put("src", t.src);
                o.put("line", t.line);
                o.put("name", t.name);
                o.put("state", t.state);
                o.put("err", t.err == null ? "" : t.err);
                o.put("apk", t.apk);
                o.put("threads", t.threads);
                o.put("total", t.total);
                o.put("done", t.done);
                o.put("ts", t.ts);
                JSONArray sg = new JSONArray();
                if (t.seg != null) for (int i = 0; i < t.seg.length; i++) sg.put(t.seg[i]);
                o.put("seg", sg);
                a.put(o);
            }
            prefs().edit().putString(KEY, a.toString()).apply();
        } catch (Throwable ignore) {}
    }

    /* ---------------- 对外快照 ---------------- */
    public String snapshot() {
        JSONArray arr = new JSONArray();
        long now = System.currentTimeMillis();
        for (Task t : tasks.values()) {
            try {
                JSONObject o = new JSONObject();
                o.put("id", t.id);
                o.put("name", t.name);
                o.put("state", t.state);
                o.put("err", t.err == null ? "" : t.err);
                o.put("apk", t.apk);
                o.put("threads", t.threads);
                o.put("total", t.total);
                o.put("done", t.done);
                o.put("ts", t.ts);
                o.put("line", t.line);
                o.put("src", t.src);
                File f = finalFile(t);
                o.put("size", f.exists() ? f.length() : 0);
                o.put("exists", f.exists());
                o.put("path", f.getAbsolutePath());
                o.put("age", t.ts > 0 ? (now - t.ts) / 1000 : 0);
                arr.put(o);
            } catch (Throwable ignore) {}
        }
        return arr.toString();
    }

    public Task get(String id) { return tasks.get(id); }

    public File fileOf(String id) {
        Task t = tasks.get(id);
        if (t == null) return null;
        File f = finalFile(t);
        return f.exists() ? f : null;
    }

    /* ---------------- 任务操作 ---------------- */
    public String start(String url, String src, String line, String name, boolean apk, int threads) {
        try {
            // 同名任务已存在：直接复用
            for (Task t : tasks.values()) {
                if (t.name.equals(name) && ("run".equals(t.state) || "pause".equals(t.state))) {
                    if ("pause".equals(t.state)) resume(t.id);
                    return t.id;
                }
            }
            Task t = new Task();
            t.id = "t" + (++seq);
            t.url = url;
            t.src = src == null ? "" : src;
            t.line = line == null ? "" : line;
            t.name = MainActivity.cleanName(name);
            t.apk = apk;
            t.threads = Math.max(1, Math.min(16, threads));
            t.ts = System.currentTimeMillis();
            t.state = "run";
            tasks.put(t.id, t);
            if (running.size() >= maxConcurrent) t.state = "queue";
            save();
            if ("run".equals(t.state)) launch(t); else { refreshStat(); ev(t, "queue", 0, 0, "排队中"); }
            return t.id;
        } catch (Throwable e) {
            return "0";
        }
    }

    public void pause(String id) {
        Task t = tasks.get(id);
        if (t == null) return;
        Dl d = running.get(id);
        if (d != null) {
            d.pause();
            t.seg = d.segSnapshot();
            long sum = 0;
            for (long v : t.seg) sum += v;
            if (sum > 0) t.done = sum;
        }
        if (!"done".equals(t.state) && !"err".equals(t.state)) t.state = "pause";
        running.remove(id);
        save();
        refreshStat();
        pump();
        ev(t, "pause", 0, 0, "已暂停");
    }

    public void resume(String id) {
        Task t = tasks.get(id);
        if (t == null || running.containsKey(id)) return;
        if ("done".equals(t.state)) return;
        t.state = "run";
        t.err = "";
        save();
        launch(t);
    }

    /** 换线路：清掉断点，从头用新地址重下 */
    public void restart(String id, String url, String line) {
        Task t = tasks.get(id);
        if (t == null) return;
        Dl d = running.get(id);
        if (d != null) { d.cancel(); running.remove(id); }
        try { partFile(t).delete(); } catch (Throwable ignore) {}
        t.url = url;
        t.line = line == null ? "" : line;
        t.seg = new long[0];
        t.done = 0;
        t.total = -1;
        t.err = "";
        t.state = "run";
        save();
        launch(t);
    }

    public void remove(String id) {
        Task t = tasks.get(id);
        if (t == null) return;
        Dl d = running.remove(id);
        if (d != null) d.cancel();
        try { partFile(t).delete(); } catch (Throwable ignore) {}
        try { finalFile(t).delete(); } catch (Throwable ignore) {}
        tasks.remove(id);
        save();
    }

    public void removeAllDone() {
        List<String> ids = new ArrayList<String>();
        for (Task t : tasks.values()) if ("done".equals(t.state)) ids.add(t.id);
        for (String id : ids) remove(id);
    }

    /** 并发上限放开后，把排队中的任务拉起来 */
    private void pump() {
        while (running.size() < maxConcurrent) {
            Task next = null;
            for (Task t : tasks.values()) if ("queue".equals(t.state)) { next = t; break; }
            if (next == null) break;
            next.state = "run";
            launch(next);
        }
        refreshStat();
    }

    /** 统计运行中任务，供常驻通知使用 */
    private void refreshStat() {
        int act = 0;
        String head = "";
        long bestPct = -1;
        for (Task t : tasks.values()) {
            if (!"run".equals(t.state)) continue;
            act++;
            long pct = t.total > 0 ? (t.done * 100 / t.total) : 0;
            if (pct > bestPct) { bestPct = pct; head = t.name + "  " + pct + "%"; }
        }
        ACTIVE = act;
        STATUS = act == 0 ? "" : (head.length() > 0 ? head : "正在连接…");
    }

    /* ---------------- 执行 ---------------- */
    private void launch(final Task t) {
        final File part = partFile(t);
        final long[] segInit = t.seg != null && t.seg.length > 0 ? t.seg.clone() : null;
        Dl.Cb c = new Dl.Cb() {
            public void progress(long done, long total, long bps, int ths) {
                t.done = done;
                t.total = total;
                ev(t, "run", done, bps, "");
            }

            public void state(String msg) {
                ev(t, t.state, t.done, 0, msg == null ? "" : msg);
            }

            public void done(String path, long size) {
                // part -> 正式文件
                File fin = finalFile(t);
                try {
                    if (fin.exists()) fin.delete();
                    if (!part.renameTo(fin)) {
                        copy(part, fin);
                        part.delete();
                    }
                } catch (Throwable ignore) {}
                t.state = "done";
                t.done = size;
                t.total = size;
                t.seg = new long[0];
                running.remove(t.id);
                save();
                ev(t, "done", size, 0, "");
                refreshStat();
                pump();
            }

            public void error(String msg) {
                t.state = "err";
                t.err = msg == null ? "下载失败" : msg;
                running.remove(t.id);
                save();
                ev(t, "err", t.done, 0, t.err);
                refreshStat();
                pump();
            }
        };
        final Dl dl = new Dl(t.url, part, t.threads, c, segInit);
        running.put(t.id, dl);
        pool.execute(new Runnable() {
            public void run() {
                dl.run();
                // 用户暂停后 run 会正常返回
                if ("run".equals(t.state) && !running.containsKey(t.id)) {
                    // 既没 done 也没 error，多半是被暂停
                    t.seg = dl.segSnapshot();
                    long sum = 0;
                    for (long v : t.seg) sum += v;
                    if (sum > 0) t.done = sum;
                    t.state = "pause";
                    running.remove(t.id);
                    save();
                    ev(t, "pause", t.done, 0, "已暂停");
                }
            }
        });
    }

    private static void copy(File a, File b) {
        try {
            java.io.InputStream in = new java.io.FileInputStream(a);
            java.io.OutputStream out = new java.io.FileOutputStream(b);
            byte[] buf = new byte[64 * 1024];
            int r;
            while ((r = in.read(buf)) > 0) out.write(buf, 0, r);
            in.close();
            out.close();
        } catch (Throwable ignore) {}
    }

    /** 进度事件节流：500ms 一次已经由 Dl 控制，这里只负责卓上线程抛给前端 */
    private void ev(Task t, String st, long done, long bps, String msg) {
        try {
            JSONObject o = new JSONObject();
            o.put("id", t.id);
            o.put("st", st);
            o.put("d", done);
            o.put("t", t.total);
            o.put("bps", bps);
            o.put("th", t.threads);
            o.put("n", t.name);
            o.put("apk", t.apk ? 1 : 0);
            o.put("line", t.line == null ? "" : t.line);
            o.put("msg", msg == null ? "" : msg);
            refreshStat();
            cb.onEvent(o);
        } catch (Throwable ignore) {}
    }
}
