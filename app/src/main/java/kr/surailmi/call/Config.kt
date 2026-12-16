package kr.surailmi.call

import android.content.Context

/** 수라일미 전용 Supabase 프로젝트 설정 (공개 키라서 앱에 들어 있어도 안전) */
object Config {
    const val HOST = "gddlzjcoavndcrjfbpcb.supabase.co"
    const val KEY =
        "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImdkZGx6amNvYXZuZGNyamZicGNiIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTYyMjU3MDgsImV4cCI6MjExMTgwMTcwOH0.kjmINqdLWaxFYYrq-1AA-t0bnDotKNoLdAfBaEOTBr8"
    /** 호출(카트 손님 등)을 확인할 때까지 계속 울리는 가게. 수라일미 등 나머지는 기존 동작 */
    val LOUD_SHOPS = setOf("stayprimera1")
    const val CALL_TEXT = "치워주세요"   // 신호에 문구가 없을 때 기본값
}

/** 폰에 저장되는 설정 */
object Prefs {
    private fun sp(c: Context) = c.getSharedPreferences("cfg", Context.MODE_PRIVATE)

    fun code(c: Context): String = sp(c).getString("code", "") ?: ""
    fun name(c: Context): String = sp(c).getString("name", "") ?: ""
    fun enabled(c: Context): Boolean = sp(c).getBoolean("enabled", false)
    fun token(c: Context): String = sp(c).getString("fcm_token", "") ?: ""
    fun setToken(c: Context, t: String) { sp(c).edit().putString("fcm_token", t).apply() }
    fun earBtn(c: Context): Boolean = sp(c).getBoolean("ear_btn", true)
    fun setEarBtn(c: Context, v: Boolean) { sp(c).edit().putBoolean("ear_btn", v).apply() }
    fun lang(c: Context): String = sp(c).getString("lang", "ko") ?: "ko"
    fun setLang(c: Context, v: String) { sp(c).edit().putString("lang", v).apply() }
    fun batteryAsked(c: Context): Boolean = sp(c).getBoolean("battery_asked", false)

    fun save(c: Context, code: String, name: String) {
        sp(c).edit().putString("code", code).putString("name", name).apply()
    }

    fun setEnabled(c: Context, v: Boolean) {
        sp(c).edit().putBoolean("enabled", v).apply()
    }

    fun setBatteryAsked(c: Context) {
        sp(c).edit().putBoolean("battery_asked", true).apply()
    }
}

/** 서비스 상태를 화면에 보여주기 위한 값 */
object Status {
    @Volatile var text: String = "중지됨"
    @Volatile var ttsOk: Boolean = true
    @Volatile var ver: Int = 0
    @Volatile var keyText: String = ""   // 점검용: 마지막으로 받은 이어폰 버튼
    @Volatile var keyCount: Int = 0

    fun noteKey(name: String) {
        val f = java.text.SimpleDateFormat("HH:mm:ss", java.util.Locale.KOREA).format(java.util.Date())
        keyCount++
        keyText = "$name ($f, 총 ${keyCount}회)"
    }
    val calls = java.util.concurrent.CopyOnWriteArrayList<CallItem>()

    fun addCall(c: CallItem) {
        calls.add(0, c)
        while (calls.size > 30) calls.removeAt(calls.size - 1)
        ver++
    }

    fun setBy(id: String, by: String) {
        for (c in calls) if (c.id == id) c.by = by
        ver++
    }
}

/** 앱 화면에 보여줄 받은 호출 한 건 */
class CallItem(val id: String, val table: Int, val line: String, val ts: Long) {
    @Volatile var by: String = ""
    @Volatile var unit: String = ""
    @Volatile var custom: Boolean = false
}
