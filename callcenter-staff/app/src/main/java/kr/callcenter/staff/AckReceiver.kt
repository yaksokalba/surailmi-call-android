package kr.callcenter.staff

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import kotlin.concurrent.thread

/** 알림의 '확인' 버튼: 내 폰은 바로 조용히, 서버에 알려서 다른 직원 폰도 멈춤 */
class AckReceiver : BroadcastReceiver() {
    override fun onReceive(c: Context, i: Intent) {
        val id = i.getStringExtra("id") ?: return
        Ack.send(c.applicationContext, id)
    }
}

object Ack {
    fun send(c: Context, id: String, after: ((String?) -> Unit)? = null) {
        val me = Prefs.name(c).ifEmpty { "직원" }
        try { c.startService(Intent(c, AlarmService::class.java).setAction(AlarmService.STOP).putExtra("id", id).putExtra("by", me)) } catch (e: Exception) {}
        thread {
            val r = Api.ack(c, id)
            // 다른 사람이 먼저 눌렀으면 그 사람 이름으로 표시
            if (r != null && r.isNotEmpty() && r != me) {
                try { c.startService(Intent(c, AlarmService::class.java).setAction(AlarmService.STOP).putExtra("id", id).putExtra("by", r)) } catch (e: Exception) {}
            }
            Notes.changed++
            after?.invoke(r)
        }
    }
}
