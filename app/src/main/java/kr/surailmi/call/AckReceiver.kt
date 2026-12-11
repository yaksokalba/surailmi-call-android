package kr.surailmi.call

import android.app.NotificationManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import kotlin.concurrent.thread

/** 알림창의 "제가 갈게요" 버튼: 서버에 알리고 알림을 지움 (앱이 꺼져 있어도 동작) */
class AckReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val id = intent.getStringExtra("id") ?: return
        val table = intent.getIntExtra("table", 0)
        val unit = intent.getStringExtra("unit") ?: ""
        val custom = intent.getBooleanExtra("custom", false)
        val nid = intent.getIntExtra("nid", 0)
        val app = context.applicationContext
        val pr = goAsync()
        thread {
            try {
                val r = Fcm.sendAck(app, id, table, unit, custom)
                if (r != null) {
                    Status.setBy(id, if (r.isEmpty()) Prefs.name(app).ifEmpty { "직원" } else r)
                    if (nid != 0) (app.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager).cancel(nid)
                }
            } finally {
                pr.finish()
            }
        }
    }
}
