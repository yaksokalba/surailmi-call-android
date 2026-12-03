package kr.surailmi.call

import android.content.Context

/** 수라일미 전용 Supabase 프로젝트 설정 (공개 키라서 앱에 들어 있어도 안전) */
object Config {
    const val HOST = "gddlzjcoavndcrjfbpcb.supabase.co"
    const val KEY =
        "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImdkZGx6amNvYXZuZGNyamZicGNiIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTYyMjU3MDgsImV4cCI6MjExMTgwMTcwOH0.kjmINqdLWaxFYYrq-1AA-t0bnDotKNoLdAfBaEOTBr8"
    const val TABLE_COUNT = 18
    const val CALL_TEXT = "치워주세요"
}

/** 폰에 저장되는 설정 */
object Prefs {
    private fun sp(c: Context) = c.getSharedPreferences("cfg", Context.MODE_PRIVATE)

    fun code(c: Context): String = sp(c).getString("code", "") ?: ""
    fun name(c: Context): String = sp(c).getString("name", "") ?: ""
    fun enabled(c: Context): Boolean = sp(c).getBoolean("enabled", false)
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
}
