package kr.callcenter.staff

import android.content.Context
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import java.util.concurrent.TimeUnit

/** 헤이콜과 같은 Supabase 프로젝트 (공개 키라서 앱에 들어 있어도 안전) */
object Config {
    const val HOST = "gddlzjcoavndcrjfbpcb.supabase.co"
    const val KEY =
        "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImdkZGx6amNvYXZuZGNyamZicGNiIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTYyMjU3MDgsImV4cCI6MjExMTgwMTcwOH0.kjmINqdLWaxFYYrq-1AA-t0bnDotKNoLdAfBaEOTBr8"
}

/** 폰에 저장되는 설정 */
object Prefs {
    private fun sp(c: Context) = c.getSharedPreferences("cfg", Context.MODE_PRIVATE)
    fun code(c: Context): String = sp(c).getString("code", "") ?: ""
    fun name(c: Context): String = sp(c).getString("name", "") ?: ""
    fun token(c: Context): String = sp(c).getString("token", "") ?: ""
    fun setToken(c: Context, t: String) { sp(c).edit().putString("token", t).apply() }
    fun save(c: Context, code: String, name: String) {
        sp(c).edit().putString("code", code).putString("name", name).apply()
    }
}

/** 서버 요청. 반드시 백그라운드 스레드에서 호출. 실패하면 null */
object Api {
    private val http = OkHttpClient.Builder()
        .connectTimeout(10, TimeUnit.SECONDS)
        .readTimeout(15, TimeUnit.SECONDS)
        .build()

    fun post(fn: String, body: JSONObject): JSONObject? = try {
        val req = Request.Builder()
            .url("https://${Config.HOST}/functions/v1/$fn")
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

    /** 헤이콜과 같은 방식으로 이 폰의 푸시 주소를 매장에 등록 */
    fun register(c: Context, token: String): Boolean {
        val r = post("shop", JSONObject().put("action", "subscribe_fcm").put("code", Prefs.code(c))
            .put("name", Prefs.name(c).take(12)).put("token", token))
        return r != null && !r.has("_fail")
    }

    fun inbox(c: Context): JSONObject? =
        post("cc-api", JSONObject().put("action", "staff_inbox").put("code", Prefs.code(c)).put("token", Prefs.token(c)))

    /** 확인 버튼. 결과: 내가 먼저면 "", 다른 사람이 먼저면 그 사람 이름, 실패하면 null */
    fun ack(c: Context, id: String): String? {
        val r = post("cc-api", JSONObject().put("action", "staff_ack").put("code", Prefs.code(c))
            .put("token", Prefs.token(c)).put("id", id).put("by", Prefs.name(c).ifEmpty { "직원" }.take(12)))
        if (r == null || r.has("_fail")) return null
        return if (r.optBoolean("won", false)) "" else r.optString("by", "직원").ifEmpty { "직원" }
    }
}
