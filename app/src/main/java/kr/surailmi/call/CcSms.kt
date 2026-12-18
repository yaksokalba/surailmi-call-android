package kr.surailmi.call

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.telephony.SmsManager
import android.telephony.SubscriptionManager
import kotlin.concurrent.thread

/** 콜센터 결제 안내 문자: 서버 신호를 받으면 이 폰의 문자 기능으로 손님께 보냄 (예약폰 역할인 폰만 신호를 받음) */
object CcSms {
    fun handle(c: Context, id: String) {
        if (id.isEmpty()) return
        val app = c.applicationContext
        thread {
            try {
                val job = CcApi.smsClaim(app, id) ?: return@thread      // 다른 예약폰이 먼저 가져갔거나 시간이 지남
                val (to, text) = job
                if (app.checkSelfPermission(Manifest.permission.SEND_SMS) != PackageManager.PERMISSION_GRANTED) {
                    CcApi.smsDone(app, id, false, "문자 보내기 권한 없음"); return@thread
                }
                if (app.checkSelfPermission(Manifest.permission.READ_PHONE_STATE) != PackageManager.PERMISSION_GRANTED) {
                    CcApi.smsDone(app, id, false, "전화 상태 권한 없음(콜센터 문자함 버튼으로 허용)"); return@thread
                }
                val num = to.filter { it.isDigit() || it == '+' }
                if (num.length < 9 || text.isBlank()) { CcApi.smsDone(app, id, false, "번호 또는 내용 오류"); return@thread }
                val subId = try { SubscriptionManager.getDefaultSmsSubscriptionId() } catch (_: Exception) { SubscriptionManager.INVALID_SUBSCRIPTION_ID }
                val sm: SmsManager = try {
                    if (subId != SubscriptionManager.INVALID_SUBSCRIPTION_ID) {
                        if (Build.VERSION.SDK_INT >= 31) app.getSystemService(SmsManager::class.java).createForSubscriptionId(subId)
                        else @Suppress("DEPRECATION") SmsManager.getSmsManagerForSubscriptionId(subId)
                    } else if (Build.VERSION.SDK_INT >= 31) app.getSystemService(SmsManager::class.java)
                    else @Suppress("DEPRECATION") SmsManager.getDefault()
                } catch (_: Exception) { @Suppress("DEPRECATION") SmsManager.getDefault() }
                val parts = sm.divideMessage(text)
                sm.sendMultipartTextMessage(num, null, parts, null, null)
                CcApi.smsDone(app, id, true)
            } catch (e: Exception) {
                try { CcApi.smsDone(app, id, false, (e.message ?: "발송 오류").take(40)) } catch (_: Exception) {}
            }
        }
    }
}
