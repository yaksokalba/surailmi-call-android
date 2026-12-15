package kr.callcenter.staff

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.media.RingtoneManager
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import kotlin.concurrent.thread

/** 콜센터 문자 받기. 헤이콜 호출(call, msg 등)은 무시하고 cc_ 로 시작하는 것만 처리 */
class StaffFcm : FirebaseMessagingService() {
    override fun onNewToken(token: String) {
        Prefs.setToken(this, token)
        if (Prefs.code(this).isNotEmpty()) thread { Api.register(this, token) }
    }

    override fun onMessageReceived(m: RemoteMessage) {
        if (Prefs.code(this).isEmpty()) return
        val d = m.data
        val id = d["id"] ?: return
        when (d["type"]) {
            "cc_req" -> {   // 투숙객 요청: 누군가 확인할 때까지 계속 울림
                val i = Intent(this, AlarmService::class.java).setAction(AlarmService.START)
                    .putExtra("id", id).putExtra("text", d["text"] ?: "")
                try { ContextCompat.startForegroundService(this, i) } catch (e: Exception) {
                    Notes.info(this, id, d["text"] ?: "")   // 서비스 시작이 막히면 일반 알림이라도
                }
            }
            "cc_info" -> Notes.info(this, id, d["text"] ?: "")   // 예약 성사·문의: 한 번만
            "cc_ack" -> try {
                startService(Intent(this, AlarmService::class.java).setAction(AlarmService.STOP)
                    .putExtra("id", id).putExtra("by", d["by"] ?: ""))
            } catch (e: Exception) {}
        }
        Notes.changed++
    }
}

object Notes {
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
        c, 0, Intent(c, MainActivity::class.java),
        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
    )

    fun nid(id: String) = 2000 + (id.hashCode() and 0x7ffff)

    fun info(c: Context, id: String, text: String) {
        channels(c)
        val n = NotificationCompat.Builder(c, CH_INFO)
            .setSmallIcon(R.drawable.ic_stat)
            .setContentTitle("콜센터")
            .setContentText(text)
            .setStyle(NotificationCompat.BigTextStyle().bigText(text))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setAutoCancel(true)
            .setContentIntent(open(c))
            .build()
        try { c.getSystemService(NotificationManager::class.java).notify(nid(id), n) } catch (e: SecurityException) {}
    }
}
