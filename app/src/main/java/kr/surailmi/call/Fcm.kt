package kr.surailmi.call

import android.content.Context
import android.content.Intent
import androidx.core.content.ContextCompat
import com.google.firebase.FirebaseApp
import com.google.firebase.messaging.FirebaseMessaging
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import kotlin.concurrent.thread

/** 구글 푸시(FCM): 앱이 꺼져 있거나 화면이 잠겨도 호출이 오면 폰을 깨움 */
object Fcm {
    private val http = OkHttpClient()

    private fun ready(c: Context): Boolean = try {
        FirebaseApp.getApps(c).isNotEmpty() || FirebaseApp.initializeApp(c) != null
    } catch (e: Exception) {
        false
    }

    private fun post(body: JSONObject) {
        thread {
            try {
                val req = Request.Builder()
                    .url("https://${Config.HOST}/functions/v1/shop")
                    .header("apikey", Config.KEY)
                    .header("Authorization", "Bearer ${Config.KEY}")
                    .post(body.toString().toRequestBody("application/json".toMediaType()))
                    .build()
                http.newCall(req).execute().close()
            } catch (e: Exception) {
            }
        }
    }

    /** 이 폰의 푸시 주소를 서버에 등록 (매장 코드와 내 이름과 함께) */
    fun register(c: Context) {
        val code = Prefs.code(c)
        if (code.isEmpty() || !ready(c)) return
        try {
            FirebaseMessaging.getInstance().token.addOnSuccessListener { token ->
                if (token.isNullOrEmpty()) return@addOnSuccessListener
                post(
                    JSONObject().put("action", "subscribe_fcm").put("code", code)
                        .put("name", Prefs.name(c).take(12)).put("token", token)
                )
            }
        } catch (e: Exception) {
        }
    }

    /** "중지"를 누르면 서버에서도 이 폰의 푸시 주소를 지움 */
    fun unregister(c: Context) {
        val code = Prefs.code(c)
        if (code.isEmpty() || !ready(c)) return
        try {
            FirebaseMessaging.getInstance().token.addOnSuccessListener { token ->
                if (token.isNullOrEmpty()) return@addOnSuccessListener
                post(JSONObject().put("action", "unsubscribe_fcm").put("code", code).put("token", token))
            }
        } catch (e: Exception) {
        }
    }
}

class HeyBellFcm : FirebaseMessagingService() {
    override fun onNewToken(token: String) {
        if (Prefs.enabled(this)) Fcm.register(this)
    }

    override fun onMessageReceived(m: RemoteMessage) {
        if (!Prefs.enabled(this) || Prefs.code(this).isEmpty()) return
        val d = m.data
        if (d["type"] != "call") return
        val i = Intent(this, CallService::class.java)
            .setAction(CallService.ACTION_FCM)
            .putExtra("id", d["id"] ?: return)
            .putExtra("table", (d["table"] ?: "0").toIntOrNull() ?: 0)
            .putExtra("text", d["text"] ?: "")
            .putExtra("unit", d["unit"] ?: "")
            .putExtra("say", d["say"] ?: "")
            .putExtra("custom", d["custom"] == "1")
        try {
            ContextCompat.startForegroundService(this, i)
        } catch (e: Exception) {
        }
    }
}
