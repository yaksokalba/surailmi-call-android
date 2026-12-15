package kr.surailmi.call

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.media.RingtoneManager
import androidx.core.app.NotificationCompat

/** 콜센터 문자 알림 채널과 일반(한 번) 알림 */
object CcNotes {
    const val CH_REQ = "cc_req2"
    const val CH_INFO = "cc_info"
    @Volatile var changed = 0

    fun channels(c: Context) {
        val nm = c.getSystemService(NotificationManager::class.java)
        val req = NotificationChannel(CH_REQ, "투숙객 요청 (확인할 때까지)", NotificationManager.IMPORTANCE_HIGH)
        req.setSound(null, null)          // 소리·진동은 AlarmService 가 직접 반복
        req.enableVibration(false)
        req.setBypassDnd(true)
        nm.createNotificationChannel(req)
        val info = NotificationChannel(CH_INFO, "예약·문의 알림 (한 번)", NotificationManager.IMPORTANCE_HIGH)
        info.enableVibration(true)
        info.vibrationPattern = longArrayOf(0, 400, 200, 400)
        info.setSound(RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION),
            AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_NOTIFICATION).build())
        nm.createNotificationChannel(info)
    }

    fun open(c: Context): PendingIntent = PendingIntent.getActivity(
        c, 0, Intent(c, CcActivity::class.java),
        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
    )

    fun nid(id: String) = 5000 + (id.hashCode() and 0x7ffff)

    fun info(c: Context, id: String, text: String) {
        channels(c)
        val n = NotificationCompat.Builder(c, CH_INFO)
            .setSmallIcon(R.drawable.ic_stat)
            .setContentTitle("콜센터 알림")
            .setContentText(text)
            .setStyle(NotificationCompat.BigTextStyle().bigText(text))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setAutoCancel(true)
            .setContentIntent(open(c))
            .build()
        try { c.getSystemService(NotificationManager::class.java).notify(nid(id), n) } catch (e: SecurityException) {}
    }
}
