package kr.surailmi.call

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import kotlin.concurrent.thread

/** 알림의 '확인' 버튼: 내 폰은 바로 조용히, 서버에 알려서 다른 직원 폰도 멈춤 */
class CcAckReceiver : BroadcastReceiver() {
    override fun onReceive(c: Context, i: Intent) {
        val id = i.getStringExtra("id") ?: return
        CcAck.send(c.applicationContext, id)
    }
}

object CcAck {
    fun send(c: Context, id: String, after: ((String?) -> Unit)? = null) {
        val me = Prefs.name(c).ifEmpty { "직원" }
        val callMeta = CcAlarmService.callMeta[id]   // 알람을 끄기 전에 먼저 꺼내 둠
        try { c.startService(Intent(c, CcAlarmService::class.java).setAction(CcAlarmService.STOP).putExtra("id", id).putExtra("by", me)) } catch (e: Exception) {}
        if (id.startsWith("call:")) {   // 헤이콜 호출: 헤이콜 서버에 "제가 갈게요"
            val m = callMeta ?: Triple(0, "", false)
            thread {
                val r = Fcm.sendAck(c, id.removePrefix("call:"), m.first, m.second, m.third)
                CcNotes.changed++
                after?.invoke(r)
            }
            return
        }
        thread {
            val r = CcApi.ack(c, id)
            // 다른 사람이 먼저 눌렀으면 그 사람 이름으로 표시
            if (r != null && r.isNotEmpty() && r != me) {
                try { c.startService(Intent(c, CcAlarmService::class.java).setAction(CcAlarmService.STOP).putExtra("id", id).putExtra("by", r)) } catch (e: Exception) {}
            }
            CcNotes.changed++
            after?.invoke(r)
        }
    }
}
