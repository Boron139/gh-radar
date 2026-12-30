package com.jy.ghwatch;

import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;
import android.os.Environment;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.util.ArrayList;
import java.util.List;

/**
 * 后台定时巡检：不打开 App 也能发现新版本并发系统通知。
 */
public class CheckReceiver extends BroadcastReceiver {

    @Override
    public void onReceive(final Context ctx, Intent intent) {
        String action = intent.getAction();
        if (Intent.ACTION_BOOT_COMPLETED.equals(action)) {
            reschedule(ctx);
            return;
        }
        final PendingResult pr = goAsync();
        new Thread(new Runnable() {
            public void run() {
                try {
                    check(ctx);
                } catch (Throwable ignore) {
                } finally {
                    pr.finish();
                }
            }
        }).start();
    }

    private void reschedule(Context ctx) {
        try {
            SharedPreferences sp = ctx.getSharedPreferences(MainActivity.PREFS, Context.MODE_PRIVATE);
            JSONObject cfg = new JSONObject(sp.getString("cfg", "{}"));
            int hours = cfg.optInt("interval", 6);
            if (hours <= 0) return;
            AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
            Intent it = new Intent(ctx, CheckReceiver.class);
            it.setAction("com.jy.ghwatch.CHECK");
            int flags = PendingIntent.FLAG_UPDATE_CURRENT;
            if (Build.VERSION.SDK_INT >= 23) flags |= PendingIntent.FLAG_IMMUTABLE;
            PendingIntent pi = PendingIntent.getBroadcast(ctx, 7, it, flags);
            long period = hours * 3600L * 1000L;
            am.setInexactRepeating(AlarmManager.RTC, System.currentTimeMillis() + period, period, pi);
        } catch (Throwable ignore) {}
    }

    private void check(Context ctx) {
        SharedPreferences sp = ctx.getSharedPreferences(MainActivity.PREFS, Context.MODE_PRIVATE);
        JSONArray watch;
        JSONObject cfg;
        try {
            watch = new JSONArray(sp.getString("watch", "[]"));
            cfg = new JSONObject(sp.getString("cfg", "{}"));
        } catch (Throwable e) {
            return;
        }

        String token = cfg.optString("token", "");
        List<String> bases = new ArrayList<String>();
        JSONArray api = cfg.optJSONArray("api");
        if (api != null) {
            for (int i = 0; i < api.length(); i++) {
                String u = api.optString(i, "");
                if (u.length() > 0) bases.add(u.endsWith("/") ? u.substring(0, u.length() - 1) : u);
            }
        }
        if (bases.isEmpty()) bases.add("https://api.github.com");

        JSONObject bg;
        try {
            bg = new JSONObject(sp.getString("bg", "{}"));
        } catch (Throwable e) {
            bg = new JSONObject();
        }

        int limit = Math.min(watch.length(), 20);
        int found = 0;
        for (int i = 0; i < limit; i++) {
            JSONObject it = watch.optJSONObject(i);
            if (it == null) continue;
            String full = it.optString("full", "");
            if (full.length() == 0) continue;
            String localTag = it.optString("tag", "");
            String latest = "";
            for (int b = 0; b < bases.size() && latest.length() == 0; b++) {
                String url = bases.get(b) + "/repos/" + full + "/releases?per_page=1";
                Net.Resp r = Net.get(url, token, null, 12000, 512 * 1024, null);
                if (r.code != 200 || r.body == null) continue;
                try {
                    JSONArray rel = new JSONArray(r.body);
                    if (rel.length() > 0) {
                        latest = rel.optJSONObject(0).optString("tag_name", "");
                    } else {
                        latest = "__none__";
                    }
                } catch (Throwable ignore) {}
            }
            if (latest.length() == 0 || "__none__".equals(latest)) continue;
            if (!latest.equals(localTag) && !latest.equals(bg.optString(full, ""))) {
                try {
                    bg.put(full, latest);
                } catch (Throwable ignore) {}
                notifyUpdate(ctx, it.optString("name", full), localTag, latest, full.hashCode() & 0x7fff);
                found++;
                if (found >= 5) break;
            }
        }

        sp.edit().putString("bg", bg.toString()).apply();

        // 顺带把结果落盘，方便排查
        try {
            File f = new File(ctx.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS), "last_check.txt");
            FileOutputStream fo = new FileOutputStream(f);
            fo.write((bg.toString() + "\n" + System.currentTimeMillis()).getBytes("UTF-8"));
            fo.close();
        } catch (Throwable ignore) {}
    }

    private void notifyUpdate(Context ctx, String name, String local, String latest, int id) {
        try {
            NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
            Notification.Builder b;
            if (Build.VERSION.SDK_INT >= 26) {
                NotificationChannel ch = new NotificationChannel(MainActivity.CHANNEL, "版本更新提醒",
                        NotificationManager.IMPORTANCE_DEFAULT);
                nm.createNotificationChannel(ch);
                b = new Notification.Builder(ctx, MainActivity.CHANNEL);
            } else {
                b = new Notification.Builder(ctx);
            }
            Intent it = new Intent(ctx, MainActivity.class);
            it.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
            int flags = PendingIntent.FLAG_UPDATE_CURRENT;
            if (Build.VERSION.SDK_INT >= 23) flags |= PendingIntent.FLAG_IMMUTABLE;
            PendingIntent pi = PendingIntent.getActivity(ctx, id, it, flags);
            b.setSmallIcon(R.drawable.icon)
                    .setContentTitle(name + " 有新版本")
                    .setContentText(local + " → " + latest)
                    .setAutoCancel(true)
                    .setContentIntent(pi);
            nm.notify(id, b.build());
        } catch (Throwable ignore) {}
    }
}
