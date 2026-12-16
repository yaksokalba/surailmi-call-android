package kr.surailmi.call

import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.media.AudioAttributes
import android.media.MediaPlayer
import android.media.RingtoneManager
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import androidx.core.app.NotificationCompat

/** 투숙객 요청: 직원 중 한 명이라도 '확인'을 누를 때까지 진동과 소리를 반복. 10분이 지나면 안전을 위해 멈춤 */
class CcAlarmService : Service() {
    companion object {
        const val START = "kr.surailmi.call.CC_START"
        const val STOP = "kr.surailmi.call.CC_STOP"
        private const val FG_ID = 77
        private const val MAX_MS = 10 * 60 * 1000L
        /** 호출(헤이콜) 알람의 "제가 갈게요"에 필요한 값: 알람 id -> (테이블, 단위, 직접입력 여부) */
        val callMeta = java.util.concurrent.ConcurrentHashMap<String, Triple<Int, String, Boolean>>()
        fun stopCall(c: android.content.Context, realId: String) {
            if (realId.isEmpty()) return
            try { c.startService(Intent(c, CcAlarmService::class.java).setAction(STOP).putExtra("id", "call:$realId")) } catch (e: Exception) {}
        }
    }

    private val pending = LinkedHashMap<String, String>()   // id -> 문자
    private var player: MediaPlayer? = null
    private var wake: PowerManager.WakeLock? = null
    private val handler = Handler(Looper.getMainLooper())
    private val timeout = Runnable { pending.clear(); finish() }

    override fun onBind(i: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        CcNotes.channels(this)
        val id = intent?.getStringExtra("id") ?: ""
        when (intent?.action) {
            START -> {
                pending[id] = intent.getStringExtra("text") ?: ""
                if (id.startsWith("call:")) callMeta[id] = Triple(intent.getIntExtra("table", 0), intent.getStringExtra("unit") ?: "", intent.getBooleanExtra("custom", false))
                foreground()
                ring()
                handler.removeCallbacks(timeout)
                handler.postDelayed(timeout, MAX_MS)
            }
            STOP -> {
                val text = pending.remove(id)
                callMeta.remove(id)
                val by = intent.getStringExtra("by") ?: ""
                if (text != null || by.isNotEmpty()) done(id, text ?: "", by)
                if (pending.isEmpty()) finish() else foreground()
            }
            else -> if (pending.isEmpty()) finish()
        }
        CcNotes.changed++
        return START_NOT_STICKY
    }

    private fun foreground() {
        val (id, text) = pending.entries.last().let { it.key to it.value }
        val more = if (pending.size > 1) " 외 ${pending.size - 1}건" else ""
        val ack = PendingIntent.getBroadcast(
            this, CcNotes.nid(id), Intent(this, CcAckReceiver::class.java).putExtra("id", id),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )
        val n = NotificationCompat.Builder(this, CcNotes.CH_REQ)
            .setSmallIcon(R.drawable.ic_stat)
            .setContentTitle((if (id.startsWith("call:")) "호출" else "투숙객 요청") + more)
            .setContentText(text)
            .setStyle(NotificationCompat.BigTextStyle().bigText(text))
            .setPriority(NotificationCompat.PRIORITY_MAX)
            .setCategory(NotificationCompat.CATEGORY_ALARM)
            .setOngoing(true)
            .setContentIntent(CcNotes.open(this))
            .setFullScreenIntent(CcNotes.open(this), true)
            .addAction(0, "확인", ack)
            .build()
        if (Build.VERSION.SDK_INT >= 34) startForeground(FG_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
        else startForeground(FG_ID, n)
    }

    private fun ring() {
        if (player != null) return
        try {
            wake = getSystemService(PowerManager::class.java)
                .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "heybell:ccalarm").apply { acquire(MAX_MS) }
        } catch (e: Exception) {}
        vibrator()?.let { v ->
            try { v.vibrate(VibrationEffect.createWaveform(longArrayOf(0, 800, 500), 0)) } catch (e: Exception) {}
        }
        try {
            val uri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM)
                ?: RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION)
            player = MediaPlayer().apply {
                setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ALARM)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build())
                setDataSource(this@CcAlarmService, uri)
                isLooping = true
                prepare()
                start()
            }
        } catch (e: Exception) { player = null }
    }

    private fun vibrator(): Vibrator? = try {
        if (Build.VERSION.SDK_INT >= 31) getSystemService(VibratorManager::class.java).defaultVibrator
        else @Suppress("DEPRECATION") getSystemService(Vibrator::class.java)
    } catch (e: Exception) { null }

    private fun silence() {
        try { player?.stop(); player?.release() } catch (e: Exception) {}
        player = null
        try { vibrator()?.cancel() } catch (e: Exception) {}
        try { if (wake?.isHeld == true) wake?.release() } catch (e: Exception) {}
        wake = null
    }

    /** 확인된 요청은 조용한 알림으로 남겨 둠 (누가 확인했는지 표시) */
    private fun done(id: String, text: String, by: String) {
        if (text.isEmpty() || id.startsWith("call:")) return
        val n = NotificationCompat.Builder(this, CcNotes.CH_INFO)
            .setSmallIcon(R.drawable.ic_stat)
            .setContentTitle(if (by.isNotEmpty()) "$by 님 확인" else "확인됨")
            .setContentText(text)
            .setStyle(NotificationCompat.BigTextStyle().bigText(text))
            .setSilent(true)
            .setAutoCancel(true)
            .setContentIntent(CcNotes.open(this))
            .build()
        try { getSystemService(NotificationManager::class.java).notify(CcNotes.nid(id), n) } catch (e: SecurityException) {}
    }

    private fun finish() {
        handler.removeCallbacks(timeout)
        silence()
        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    override fun onDestroy() {
        silence()
        super.onDestroy()
    }
}
