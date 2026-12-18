package kr.surailmi.call

import android.content.Context
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import java.util.concurrent.TimeUnit

/** 콜센터(AI 전화) 서버 요청. 반드시 백그라운드 스레드에서 호출. 실패하면 null */
object CcApi {
    private val http = OkHttpClient.Builder()
        .connectTimeout(10, TimeUnit.SECONDS)
        .readTimeout(15, TimeUnit.SECONDS)
        .build()

    private fun post(body: JSONObject): JSONObject? = try {
        val req = Request.Builder()
            .url("https://${Config.HOST}/functions/v1/cc-api")
            .header("apikey", Config.KEY)
            .header("Authorization", "Bearer ${Config.KEY}")
            .post(body.toString().toRequestBody("application/json".toMediaType()))
            .build()
        http.newCall(req).execute().use { r ->
            val txt = r.body?.string() ?: "{}"
            val j = try { JSONObject(txt) } catch (e: Exception) { JSONObject() }
            if (!r.isSuccessful) j.put("_fail", r.code) else j
        }
    } catch (e: Exception) {
        null
    }

    /** 문자 발송을 내가 맡겠다고 가져옴. 내가 먼저면 (번호, 문구), 아니면 null */
    fun smsClaim(c: Context, id: String): Pair<String, String>? {
        val r = post(JSONObject().put("action", "staff_smsclaim").put("code", Prefs.code(c))
            .put("token", Prefs.token(c)).put("id", id))
        if (r == null || r.has("_fail") || !r.optBoolean("won", false)) return null
        return Pair(r.optString("to"), r.optString("text"))
    }

    fun smsDone(c: Context, id: String, ok: Boolean, err: String = "") {
        post(JSONObject().put("action", "staff_smsdone").put("code", Prefs.code(c))
            .put("token", Prefs.token(c)).put("id", id).put("ok", ok).put("err", err))
    }

    /** 입금 문자에서 뽑은 금액·이름을 서버로. 성공하면 true (이미 처리한 문자여도 true) */
    fun deposit(c: Context, id: String, amount: Long, names: List<String>): Boolean {
        val r = post(JSONObject().put("action", "staff_deposit").put("code", Prefs.code(c))
            .put("token", Prefs.token(c)).put("id", id).put("amount", amount).put("names", org.json.JSONArray(names)))
        return r != null && !r.has("_fail")
    }

    fun inbox(c: Context): JSONObject? =
        post(JSONObject().put("action", "staff_inbox").put("code", Prefs.code(c)).put("token", Prefs.token(c)))

    /** 확인 버튼. 결과: 내가 먼저면 "", 다른 사람이 먼저면 그 사람 이름, 실패하면 null */
    fun ack(c: Context, id: String): String? {
        val r = post(JSONObject().put("action", "staff_ack").put("code", Prefs.code(c))
            .put("token", Prefs.token(c)).put("id", id).put("by", Prefs.name(c).ifEmpty { "직원" }.take(12)))
        if (r == null || r.has("_fail")) return null
        return if (r.optBoolean("won", false)) "" else r.optString("by", "직원").ifEmpty { "직원" }
    }
}
