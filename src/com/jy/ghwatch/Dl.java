package com.jy.ghwatch;

import java.io.File;
import java.io.InputStream;
import java.io.RandomAccessFile;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.concurrent.atomic.AtomicLong;

/**
 * 应用内多线程分段下载器（纯 Java，不依赖 Android API，便于在桌面 JVM 上回归测试）。
 *
 * 流程：先发一个 Range: bytes=0-0 的探测请求，看服务器是否返回 206 与总长度；
 * 支持分段就把文件切成 N 段并发拉取（RandomAccessFile 定位写入），
 * 不支持或长度未知则退化为单流顺序下载。
 */
public class Dl implements Runnable {

    public interface Cb {
        void progress(long done, long total, long bps, int threads);
        void state(String msg);
        void done(String path, long size);
        void error(String msg);
    }

    private static final int BUF = 64 * 1024;
    private static final String UA = "GHRadar/1.2 (Android)";

    private final String url;
    private final File target;
    private final int threads;
    private final Cb cb;

    private volatile boolean cancel;
    private volatile boolean wholeRetry;
    private volatile String failReason;
    private final AtomicLong done = new AtomicLong();
    private final List<HttpURLConnection> conns = Collections.synchronizedList(new ArrayList<HttpURLConnection>());

    private volatile long total = -1;
    /** 各分段已写入字节，用于暂停后续传 */
    private volatile long[] seg = new long[0];
    private final long[] segInit;

    public Dl(String url, File target, int threads, Cb cb) {
        this(url, target, threads, cb, null);
    }

    public Dl(String url, File target, int threads, Cb cb, long[] segInit) {
        this.url = url;
        this.target = target;
        this.threads = Math.max(1, Math.min(16, threads));
        this.cb = cb;
        this.segInit = segInit;
    }

    /** 暂停：停掉所有连接但保留已写入的分段，供续传 */
    public void pause() { cancel(); }

    /** 各分段已写入字节快照 */
    public long[] segSnapshot() { return seg.clone(); }

    public long size() { return total; }

    public void cancel() {
        cancel = true;
        synchronized (conns) {
            for (HttpURLConnection c : conns) {
                try { c.disconnect(); } catch (Throwable ignore) {}
            }
            conns.clear();
        }
    }

    public long total() { return total; }

    /** 阻塞执行，请在后台线程调用 */
    public void run() {
        try {
            doRun();
        } catch (Throwable e) {
            if (cancel) return;
            cb.error(msg(e));
        }
    }

    private void doRun() throws Exception {
        HttpURLConnection probe = open(url, "bytes=0-0");
        int code = probe.getResponseCode();
        boolean ranged = false;
        long len = -1;
        if (code == 206) {
            ranged = true;
            len = parseContentRangeTotal(probe.getHeaderField("Content-Range"));
            if (len <= 0) {
                String cl = probe.getHeaderField("Content-Length");
                len = cl == null ? -1 : Long.parseLong(cl.trim());
            }
        } else if (code == 200) {
            String cl = probe.getHeaderField("Content-Length");
            len = cl == null ? -1 : Long.parseLong(cl.trim());
        } else {
            drip(probe);
            throw new Exception("HTTP " + code);
        }
        drop(probe);
        if (cancel) return;
        total = len;

        if (len <= 0) {
            // 长度未知（分块传输），只能单流
            cb.state("长度未知，单流下载");
            single();
            finish();
            return;
        }

        int n = threads;
        if (!ranged) {
            cb.state("服务器不支持分段，单流下载");
            n = 1;
        }
        if (len < 256 * 1024) n = 1;
        if (n > 1) {
            segmented(len, n);
            if (wholeRetry) {
                if (cancel) return;
                cb.state("分段被拒，改为单流下载");
                single();
            }
        } else {
            single();
        }
        finish();
    }

    private void finish() throws Exception {
        if (cancel) {
            cb.state("已取消");
            return;
        }
        if (failReason != null) {
            throw new Exception(failReason);
        }
        long size = target.length();
        if (total > 0 && size != total) {
            throw new Exception("文件大小不一致（" + size + "/" + total + "）");
        }
        cb.done(target.getAbsolutePath(), size);
    }

    /* ---------------- 分段下载 ---------------- */
    private void segmented(final long len, int n) throws Exception {
        final long step = len / n;
        RandomAccessFile raf = new RandomAccessFile(target, "rw");
        raf.setLength(len);
        raf.close();
        done.set(0);

        seg = new long[n];
        long resumed = 0;
        if (segInit != null && segInit.length == n) {
            for (int k = 0; k < n; k++) {
                seg[k] = Math.max(0, Math.min(segInit[k], step + (k == n - 1 ? len % n : 0)));
                resumed += seg[k];
            }
        }
        done.set(resumed);

        List<Thread> ws = new ArrayList<Thread>();
        final List<String> errs = Collections.synchronizedList(new ArrayList<String>());
        for (int i = 0; i < n; i++) {
            final int idx = i;
            final long start = i * step;
            final long end = (i == n - 1) ? len - 1 : (start + step - 1);
            Thread t = new Thread(new Runnable() {
                public void run() {
                    try {
                        segment(idx, start, end);
                    } catch (Throwable e) {
                        if (!wholeRetry && !cancel) errs.add(msg(e));
                    }
                }
            }, "dl-" + i);
            ws.add(t);
            t.start();
        }
        ticker();
        for (Thread t : ws) t.join();

        if (cancel) return;
        if (!errs.isEmpty()) {
            failReason = errs.get(0);
        }
    }

    private void segment(int idx, long start, long end) throws Exception {
        long pos = start + (idx < seg.length ? seg[idx] : 0);
        int attempts = 0;
        RandomAccessFile f = new RandomAccessFile(target, "rw");
        try {
            f.seek(pos);
            while (pos <= end) {
                if (cancel || wholeRetry) return;
                if (attempts >= 3) throw new Exception("分段 " + start + "-" + end + " 多次重试失败");
                attempts++;
                HttpURLConnection c = null;
                try {
                    c = open(url, "bytes=" + pos + "-" + end);
                    int code = c.getResponseCode();
                    if (code == 200) {           // 服务器忽略 Range
                        wholeRetry = true;
                        drip(c);
                        return;
                    }
                    if (code != 206) { drip(c); throw new Exception("HTTP " + code); }
                    InputStream in = c.getInputStream();
                    byte[] buf = new byte[BUF];
                    int r;
                    while ((r = in.read(buf)) > 0) {
                        if (cancel || wholeRetry) return;
                        f.write(buf, 0, r);
                        pos += r;
                        if (idx < seg.length) seg[idx] += r;
                        done.addAndGet(r);
                        if (pos > end) break;
                    }
                    in.close();
                } catch (Exception e) {
                    if (cancel || wholeRetry) return;
                    if (attempts >= 3) throw e;
                } finally {
                    drop(c);
                }
            }
        } finally {
            try { f.close(); } catch (Throwable ignore) {}
        }
    }

    /* ---------------- 单流下载 ---------------- */
    private void single() throws Exception {
        done.set(0);
        int attempts = 0;
        while (true) {
            if (cancel) return;
            if (attempts >= 3) throw new Exception("下载多次重试失败");
            attempts++;
            HttpURLConnection c = null;
            RandomAccessFile f = null;
            try {
                c = open(url, null);
                int code = c.getResponseCode();
                if (code != 200 && code != 206) { drip(c); throw new Exception("HTTP " + code); }
                long known = total;
                String cl = c.getHeaderField("Content-Length");
                if (code == 200 && cl != null) {
                    try { known = Long.parseLong(cl.trim()); } catch (Throwable ignore) {}
                    total = known;
                }
                f = new RandomAccessFile(target, "rw");
                if (known > 0) f.setLength(known); else f.setLength(0);
                f.seek(0);
                InputStream in = c.getInputStream();
                byte[] buf = new byte[BUF];
                int r;
                ticker();
                while ((r = in.read(buf)) > 0) {
                    if (cancel) return;
                    f.write(buf, 0, r);
                    done.addAndGet(r);
                }
                in.close();
                if (known > 0 && f.length() != known) throw new Exception("未下载完整");
                return;
            } catch (Exception e) {
                if (cancel) return;
                if (attempts >= 3) {
                    if (failReason != null) throw new Exception(failReason);
                    throw e;
                }
                Thread.sleep(800L * attempts);
            } finally {
                if (f != null) try { f.close(); } catch (Throwable ignore) {}
                drop(c);
            }
        }
    }

    /* ---------------- 进度上报 ---------------- */
    private Thread tickerThread;

    private void ticker() {
        if (tickerThread != null && tickerThread.isAlive()) return;
        tickerThread = new Thread(new Runnable() {
            public void run() {
                long last = done.get(), lastT = System.currentTimeMillis();
                while (!cancel) {
                    try { Thread.sleep(500); } catch (Throwable ignore) { return; }
                    long d = done.get();
                    long now = System.currentTimeMillis();
                    long dt = Math.max(1, now - lastT);
                    long bps = (d - last) * 1000L / dt;
                    last = d; lastT = now;
                    cb.progress(d, total, bps, threads);
                    if (d >= total && total > 0) return;
                }
            }
        }, "dl-tick");
        tickerThread.setDaemon(true);
        tickerThread.start();
    }

    /* ---------------- 网络工具 ---------------- */
    private HttpURLConnection open(String u, String range) throws Exception {
        String cur = u;
        for (int i = 0; i < 6; i++) {
            if (cancel) throw new Exception("已取消");
            HttpURLConnection c = (HttpURLConnection) new URL(cur).openConnection();
            c.setInstanceFollowRedirects(false);
            c.setConnectTimeout(15000);
            c.setReadTimeout(25000);
            c.setRequestProperty("User-Agent", UA);
            c.setRequestProperty("Accept", "*/*");
            c.setRequestProperty("Accept-Encoding", "identity");
            if (range != null) c.setRequestProperty("Range", range);
            conns.add(c);
            int code = c.getResponseCode();
            if (code >= 300 && code < 400) {
                String loc = c.getHeaderField("Location");
                drop(c);
                if (loc == null) return c;
                cur = new URL(new URL(cur), loc).toString();
                continue;
            }
            return c;
        }
        throw new Exception("重定向次数过多");
    }

    private static long parseContentRangeTotal(String cr) {
        if (cr == null) return -1;
        int slash = cr.lastIndexOf('/');
        if (slash < 0) return -1;
        try {
            String t = cr.substring(slash + 1).trim();
            if ("*".equals(t)) return -1;
            return Long.parseLong(t);
        } catch (Throwable e) {
            return -1;
        }
    }

    private void drop(HttpURLConnection c) {
        if (c == null) return;
        conns.remove(c);
        try { c.disconnect(); } catch (Throwable ignore) {}
    }

    private static void drip(HttpURLConnection c) {
        try {
            InputStream in = c.getErrorStream();
            if (in != null) {
                byte[] b = new byte[2048];
                while (in.read(b) > 0) { }
                in.close();
            }
        } catch (Throwable ignore) {}
    }

    private static String msg(Throwable e) {
        String m = e.getMessage();
        if (m == null || m.length() == 0) m = e.getClass().getSimpleName();
        return m;
    }
}
