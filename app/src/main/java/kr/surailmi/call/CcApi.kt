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
