package com.jy.ghwatch;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;

/**
 * 极简 HTTP GET，供 WebView 桥与后台检查共用（绕开 WebView 的跨域限制）。
 */
public class Net {

    public static class Resp {
        public int code;
        public String body = "";
        public String etag = "";
        public long ms;
        public long bytes;
        public String err = "";
    }

    public static Resp get(String url, String token, String etag, int timeoutMs, int maxBytes, String range) {        Resp r = new Resp();
        long t0 = System.currentTimeMillis();
        HttpURLConnection c = null;
        try {
            c = (HttpURLConnection) new URL(url).openConnection();
            c.setConnectTimeout(timeoutMs);
            c.setReadTimeout(timeoutMs);
            c.setInstanceFollowRedirects(true);
            c.setRequestMethod("GET");
            c.setRequestProperty("User-Agent", "GHRadar/1.0 (Android)");
            c.setRequestProperty("Accept", "application/vnd.github+json");
            if (token != null && token.length() > 0) {
                c.setRequestProperty("Authorization", "Bearer " + token.trim());
            }
            if (etag != null && etag.length() > 0) {
                c.setRequestProperty("If-None-Match", etag);
            }
            if (range != null && range.length() > 0) {
                c.setRequestProperty("Range", range);
            }
            c.connect();
            r.code = c.getResponseCode();
            r.etag = c.getHeaderField("ETag");
            InputStream in = (r.code >= 400) ? c.getErrorStream() : c.getInputStream();
            if (in != null) {
                ByteArrayOutputStream bo = new ByteArrayOutputStream();
                byte[] buf = new byte[8192];
                int n;
                int total = 0;
                while ((n = in.read(buf)) > 0) {
                    bo.write(buf, 0, n);
                    total += n;
                    if (maxBytes > 0 && total >= maxBytes) break;
                }
                try { in.close(); } catch (Exception ignore) {}
                r.bytes = total;
                r.body = new String(bo.toByteArray(), "UTF-8");
            }
        } catch (Exception e) {
            r.code = 0;
            r.err = e.getClass().getSimpleName() + ": " + e.getMessage();
        } finally {
            if (c != null) c.disconnect();
        }
        r.ms = System.currentTimeMillis() - t0;
        return r;
    }

    /** 表单 POST（OAuth 设备码登录用），返回 JSON 文本 */
    public static Resp post(String url, String body, String contentType, int timeoutMs) {
        Resp r = new Resp();
        long t0 = System.currentTimeMillis();
        HttpURLConnection c = null;
        try {
            c = (HttpURLConnection) new URL(url).openConnection();
            c.setConnectTimeout(timeoutMs);
            c.setReadTimeout(timeoutMs);
            c.setInstanceFollowRedirects(true);
            c.setRequestMethod("POST");
            c.setDoOutput(true);
            c.setRequestProperty("User-Agent", "GHRadar/1.0 (Android)");
            c.setRequestProperty("Accept", "application/json");
            c.setRequestProperty("Content-Type", contentType == null ? "application/x-www-form-urlencoded" : contentType);
            byte[] payload = (body == null ? "" : body).getBytes("UTF-8");
            c.setFixedLengthStreamingMode(payload.length);
            java.io.OutputStream os = c.getOutputStream();
            os.write(payload);
            os.flush();
            os.close();
            r.code = c.getResponseCode();
            java.io.InputStream in = (r.code >= 400) ? c.getErrorStream() : c.getInputStream();
            if (in != null) {
                ByteArrayOutputStream bo = new ByteArrayOutputStream();
                byte[] buf = new byte[8192];
                int n;
                while ((n = in.read(buf)) > 0) bo.write(buf, 0, n);
                try { in.close(); } catch (Exception ignore) {}
                r.bytes = bo.size();
                r.body = new String(bo.toByteArray(), "UTF-8");
            }
        } catch (Exception e) {
            r.code = 0;
            r.err = e.getClass().getSimpleName() + ": " + e.getMessage();
        } finally {
            if (c != null) c.disconnect();
        }
        r.ms = System.currentTimeMillis() - t0;
        return r;
    }
}

