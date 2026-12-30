package com.jy.ghwatch;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;

/**
 * 下载保活：前台服务 + 唤醒锁。
 * 只要还有任务在跑就一直挂着一个常驻通知，进程不会被系统随手回收，息屏也能继续下。
 */
public class DlService extends Service {

    static final String CHANNEL = "ghr_download";
    static final int NID = 0x2D1;

    private PowerManager.WakeLock wake;
    private Handler ui;
    private Runnable ticker;

    @Override
    public void onCreate() {
        super.onCreate();
        ui = new Handler(Looper.getMainLooper());
        try {
            PowerManager pm = (PowerManager) getSystemService(POWER_SERVICE);
            wake = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "ghr:download");
            wake.setReferenceCounted(false);
            wake.acquire(3 * 60 * 60 * 1000L);   // 最长 3 小时，ticker 会续期
        } catch (Throwable ignore) {}
        createChannel();
    }

    private void createChannel() {
        if (Build.VERSION.SDK_INT < 26) return;
        try {
            NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
            NotificationChannel ch = new NotificationChannel(CHANNEL, "下载任务", NotificationManager.IMPORTANCE_LOW);
            ch.setDescription("下载进行中的常驻通知，用于保持后台不被清理");
            ch.setShowBadge(false);
            nm.createNotificationChannel(ch);
        } catch (Throwable ignore) {}
    }

    private Notification build(String text) {
        Notification.Builder b;
        if (Build.VERSION.SDK_INT >= 26) b = new Notification.Builder(this, CHANNEL);
        else b = new Notification.Builder(this);
        Intent it = new Intent(this, MainActivity.class);
        it.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= 23) flags |= PendingIntent.FLAG_IMMUTABLE;
        PendingIntent pi = PendingIntent.getActivity(this, 11, it, flags);
        b.setSmallIcon(R.drawable.icon)
                .setContentTitle("仓库雷达 · 下载中")
                .setContentText(text == null || text.length() == 0 ? "正在下载…" : text)
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .setShowWhen(false)
                .setContentIntent(pi)
                .setVisibility(Notification.VISIBILITY_PUBLIC);
        return b.build();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        try {
            if (Build.VERSION.SDK_INT >= 26) startForeground(NID, build(DlCenter.STATUS));
            else startForeground(NID, build(DlCenter.STATUS));
        } catch (Throwable ignore) {}

        if (ticker == null) {
            ticker = new Runnable() {
                public void run() {
                    try {
                        int act = DlCenter.ACTIVE;
                        if (act <= 0) {
                            stopSelf();
                            return;
                        }
                        NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
                        nm.notify(NID, build(DlCenter.STATUS));
                        if (wake != null && !wake.isHeld()) wake.acquire(3 * 60 * 60 * 1000L);
                    } catch (Throwable ignore) {}
                    ui.postDelayed(this, 2000);
                }
            };
            ui.postDelayed(ticker, 1500);
        }
        return START_STICKY;
    }

    @Override
    public void onDestroy() {
        try { if (ui != null && ticker != null) ui.removeCallbacks(ticker); } catch (Throwable ignore) {}
        try { if (wake != null && wake.isHeld()) wake.release(); } catch (Throwable ignore) {}
        try { stopForeground(true); } catch (Throwable ignore) {}
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) { return null; }
}
