package kr.surailmi.call

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.provider.Telephony
import java.security.MessageDigest
import kotlin.concurrent.thread

/** 예약폰으로 온 은행 입금 문자를 읽어 금액·이름만 서버로 보낸다 (서버가 입금 대기 예약과 맞춰 자동 확정) */
class CcSmsReceiver : BroadcastReceiver() {
    override fun onReceive(c: Context, i: Intent) {
        if (i.action != Telephony.Sms.Intents.SMS_RECEIVED_ACTION) return
        val msgs = try { Telephony.Sms.Intents.getMessagesFromIntent(i) } catch (e: Exception) { null } ?: return
        if (msgs.isEmpty()) return
        val body = msgs.joinToString("") { it.messageBody ?: "" }
        val dep = DepositParser.parse(body) ?: return
        if (Prefs.code(c).isEmpty() || Prefs.token(c).isEmpty()) return
        val id = MessageDigest.getInstance("SHA-256").digest(body.toByteArray()).joinToString("") { "%02x".format(it) }.take(32)
        val app = c.applicationContext
        val pr = goAsync()
        thread {
            try { for (n in 1..3) { if (CcApi.deposit(app, id, dep.amount, dep.names)) break; Thread.sleep(3000L * n) } }
            finally { pr.finish() }
        }
    }
}
