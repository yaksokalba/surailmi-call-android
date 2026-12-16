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
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread

/** 구글 푸시(FCM): 앱이 꺼져 있거나 화면이 잠겨도 호출이 오면 폰을 깨움. 서버와 항상 연결해 둘 필요가 없음 */
object Fcm {
    private val http = OkHttpClient.Builder()
        .connectTimeout(10, TimeUnit.SECONDS)
        .readTimeout(15, TimeUnit.SECONDS)
        .build()

    private fun ready(c: Context): Boolean = try {
        FirebaseApp.getApps(c).isNotEmpty() || FirebaseApp.initializeApp(c) != null
    } catch (e: Exception) {
        false
    }

    /** 서버에 요청 보내고 결과(JSON)를 돌려줌. 실패하면 null. 반드시 백그라운드 스레드에서 호출 */
    fun postSync(body: JSONObject): JSONObject? {
        return try {
            val req = Request.Builder()
                .url("https://${Config.HOST}/functions/v1/shop")
                .header("apikey", Config.KEY)
                .header("Authorization", "Bearer ${Config.KEY}")
                .post(body.toString().toRequestBody("application/json".toMediaType()))
                .build()
            http.newCall(req).execute().use { r ->
                val txt = r.body?.string() ?: "{}"
                if (!r.isSuccessful) null else JSONObject(txt)
            }
        } catch (e: Exception) {
            null
        }
    }

    /** 이 폰의 푸시 주소를 서버에 등록 (출근 표시). 앱을 열 때마다 다시 불러서 시간을 갱신함 */
    fun register(c: Context) {
        val app = c.applicationContext
        val code = Prefs.code(app)
        if (code.isEmpty()) return
        if (!ready(app)) {
            Status.text = "푸시 준비 안 됨 (앱 설정 파일 없음)"
            return
        }
        if (Status.text == "중지됨" || Status.text.isEmpty()) Status.text = "푸시 등록 중…"
        try {
            FirebaseMessaging.getInstance().token
                .addOnSuccessListener { token ->
                    if (token.isNullOrEmpty()) return@addOnSuccessListener
                    Prefs.setToken(app, token)
                    thread {
                        val r = postSync(
                            JSONObject().put("action", "subscribe_fcm").put("code", code)
                                .put("name", Prefs.name(app).take(12)).put("token", token)
                        )
                        Status.text = if (r != null && Prefs.enabled(app)) "푸시 연결됨 – 호출을 기다리는 중"
                        else if (Prefs.enabled(app)) "푸시 등록 실패 – 인터넷을 확인해주세요" else "중지됨"
                        Status.ver++
                    }
                }
                .addOnFailureListener {
                    Status.text = "푸시 등록 실패 – 인터넷을 확인해주세요"
                    Status.ver++
                }
        } catch (e: Exception) {
        }
    }

    /** "중지"를 누르면 서버에서도 이 폰의 푸시 주소를 지움 (카운터 직원 목록에서도 사라짐) */
    fun unregister(c: Context) {
        val app = c.applicationContext
        val code = Prefs.code(app)
        val token = Prefs.token(app)
        if (code.isEmpty() || token.isEmpty()) return
        thread {
            postSync(JSONObject().put("action", "unsubscribe_fcm").put("code", code).put("token", token))
        }
    }

    /** "제가 갈게요": 서버가 먼저 누른 사람을 정함. 결과: 내가 먼저면 "", 졌으면 이긴 사람 이름, 실패하면 null */
    fun sendAck(c: Context, id: String, table: Int, unit: String, custom: Boolean): String? {
        val app = c.applicationContext
        val name = Prefs.name(app).ifEmpty { "직원" }.take(12)
        val r = postSync(
            JSONObject().put("action", "ack").put("code", Prefs.code(app)).put("id", id)
                .put("by", name).put("cid", Prefs.token(app)).put("table", table)
                .put("unit", unit).put("custom", custom)
        ) ?: return null
        CcAlarmService.stopCall(app, id)   // 내가 눌렀으니 이 폰 알람도 끔
        return if (r.optBoolean("won", false)) "" else r.optString("by", "직원").ifEmpty { "직원" }
    }
}

class HeyBellFcm : FirebaseMessagingService() {
    override fun onNewToken(token: String) {
        Prefs.setToken(this, token)
        if (Prefs.enabled(this)) Fcm.register(this)
    }

    override fun onMessageReceived(m: RemoteMessage) {
        if (!Prefs.enabled(this) || Prefs.code(this).isEmpty()) return
        val d = m.data
        val type = d["type"] ?: return
        if (type == "kick") {   // 사장님이 카운터에서 내보냄: 알림을 끊고 중지 상태로
            Prefs.setEnabled(this, false)
            Status.text = "중지됨 (사장님이 내보냈습니다)"
            stopService(Intent(this, CallService::class.java))
            return
        }
        // 콜센터(AI 전화) 문자: 투숙객 요청은 확인할 때까지 울림, 나머지는 한 번
        val ccId = d["id"] ?: ""
        when (type) {
            "cc_req" -> {
                try {
                    ContextCompat.startForegroundService(this, Intent(this, CcAlarmService::class.java)
                        .setAction(CcAlarmService.START).putExtra("id", ccId).putExtra("text", d["text"] ?: ""))
                } catch (e: Exception) { CcNotes.info(this, ccId, d["text"] ?: "") }
                CcNotes.changed++; return
            }
            "cc_sms" -> { CcSms.handle(this, ccId); return }
            "cc_info" -> { CcNotes.info(this, ccId, d["text"] ?: ""); CcNotes.changed++; return }
            "cc_ack" -> {
                try {
                    startService(Intent(this, CcAlarmService::class.java).setAction(CcAlarmService.STOP)
                        .putExtra("id", ccId).putExtra("by", d["by"] ?: ""))
                } catch (e: Exception) {}
                CcNotes.changed++; return
            }
        }
        val i = Intent(this, CallService::class.java)
            .putExtra("id", d["id"] ?: return)
            .putExtra("table", (d["table"] ?: "0").toIntOrNull() ?: 0)
            .putExtra("unit", d["unit"] ?: "")
            .putExtra("custom", d["custom"] == "1")
        when (type) {
            "call" -> i.setAction(CallService.ACTION_FCM)
                .putExtra("text", d["text"] ?: "")
                .putExtra("say", d["say"] ?: "")
                .putExtra("trs", d["trs"] ?: "")
                .putExtra("lbl", d["lbl"] ?: "")
                .putExtra("to", d["to"] ?: "")
            "ack" -> i.setAction(CallService.ACTION_FCM_ACK)
                .putExtra("by", d["by"] ?: "")
            "msg" -> i.setAction(CallService.ACTION_FCM_MSG)
                .putExtra("by", d["by"] ?: "")
                .putExtra("text", d["text"] ?: "")
                .putExtra("lang", d["lang"] ?: "ko")
                .putExtra("ko", d["ko"] ?: "")
            else -> return
        }
        if (type == "call" && Prefs.code(this) in Config.LOUD_SHOPS) {   // 프리메라: 확인할 때까지 소리·진동
            val tb = (d["table"] ?: "0").toIntOrNull() ?: 0
            val label = d["lbl"].orEmpty().ifEmpty { if (tb > 0) "$tb${d["unit"] ?: ""}" else "" }
            val txt = (label + " " + (d["text"] ?: "")).trim().ifEmpty { Config.CALL_TEXT }
            try {
                ContextCompat.startForegroundService(this, Intent(this, CcAlarmService::class.java)
                    .setAction(CcAlarmService.START).putExtra("id", "call:" + (d["id"] ?: ""))
                    .putExtra("text", txt).putExtra("table", tb).putExtra("unit", d["unit"] ?: "")
                    .putExtra("custom", d["custom"] == "1"))
            } catch (e: Exception) {}
        }
        if (type == "ack") CcAlarmService.stopCall(this, d["id"] ?: "")
        try {
            ContextCompat.startForegroundService(this, i)
        } catch (e: Exception) {
        }
    }
}
