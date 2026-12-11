package kr.surailmi.call

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/** 폰을 껐다 켜면 푸시 주소를 다시 등록 (호출은 구글 푸시로 오므로 앱을 따로 띄울 필요 없음) */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action == Intent.ACTION_BOOT_COMPLETED &&
            Prefs.enabled(context) && Prefs.code(context).isNotEmpty()
        ) {
            Fcm.register(context)
        }
    }
}
