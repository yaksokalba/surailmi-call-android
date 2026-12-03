package kr.surailmi.call

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import androidx.core.content.ContextCompat

/** 폰을 껐다 켜도 자동으로 호출 대기를 다시 시작 */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action == Intent.ACTION_BOOT_COMPLETED &&
            Prefs.enabled(context) && Prefs.code(context).isNotEmpty()
        ) {
            try {
                val i = Intent(context, CallService::class.java).setAction(CallService.ACTION_START)
                ContextCompat.startForegroundService(context, i)
            } catch (e: Exception) {
                // 시스템이 막으면 앱을 직접 열어 시작해야 함
            }
        }
    }
}
