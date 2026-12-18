package kr.surailmi.call

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.provider.Settings
import android.widget.Toast
import android.graphics.Color
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import org.json.JSONArray
import java.text.SimpleDateFormat
import java.util.Locale
import java.util.TimeZone
import kotlin.concurrent.thread

/** 콜센터 문자함: AI 전화가 정리해 보낸 문자 목록과 '확인' 버튼 */
class CcActivity : Activity() {
    private val ui = Handler(Looper.getMainLooper())
    private lateinit var status: TextView
    private lateinit var list: LinearLayout
    private lateinit var smsBtn: Button
    private var seen = -1
    private val poll = object : Runnable {
        override fun run() {
            if (seen != CcNotes.changed) { seen = CcNotes.changed; load() }
            ui.postDelayed(this, 1500)
        }
    }

    private fun dp(v: Int) = (v * resources.displayMetrics.density).toInt()

    override fun onCreate(b: Bundle?) {
        super.onCreate(b)
        CcNotes.channels(this)
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(16), dp(20), dp(16), dp(24))
            setBackgroundColor(Color.WHITE)
        }
        root.addView(TextView(this).apply { text = "콜센터 문자함"; textSize = 22f; setTextColor(Color.BLACK) })
        status = TextView(this).apply { textSize = 13f; setTextColor(Color.GRAY); setPadding(0, dp(4), 0, dp(8)) }
        root.addView(status)
        smsBtn = Button(this).apply {
            text = "⚠ 문자 권한 허용 (계좌 안내 발송·입금 문자 자동 확인에 필요)"
            setBackgroundColor(Color.parseColor("#F5A623")); setTextColor(Color.BLACK)
            setOnClickListener { requestPermissions(arrayOf(Manifest.permission.SEND_SMS, Manifest.permission.READ_PHONE_STATE, Manifest.permission.RECEIVE_SMS), 7) }
        }
        root.addView(smsBtn)
        root.addView(Button(this).apply { text = "새로고침"; setOnClickListener { load() } })
        list = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(0, dp(8), 0, 0) }
        root.addView(list)
        setContentView(ScrollView(this).apply { setBackgroundColor(Color.WHITE); addView(root) })
    }

    private fun smsOk() = checkSelfPermission(Manifest.permission.SEND_SMS) == PackageManager.PERMISSION_GRANTED &&
        checkSelfPermission(Manifest.permission.READ_PHONE_STATE) == PackageManager.PERMISSION_GRANTED &&
        checkSelfPermission(Manifest.permission.RECEIVE_SMS) == PackageManager.PERMISSION_GRANTED
    override fun onResume() { super.onResume(); smsBtn.visibility = if (smsOk()) android.view.View.GONE else android.view.View.VISIBLE; ui.post(poll) }
    override fun onRequestPermissionsResult(code: Int, perms: Array<out String>, res: IntArray) {
        super.onRequestPermissionsResult(code, perms, res)
        if (code != 7) return
        if (smsOk()) { smsBtn.visibility = android.view.View.GONE; Toast.makeText(this, "문자 보내기가 허용되었습니다", Toast.LENGTH_SHORT).show(); return }
        // 이미 거절했거나 설치 앱 제한으로 팝업이 안 뜨는 경우: 앱 정보 화면으로 안내
        Toast.makeText(this, "앱 정보 > 권한에서 SMS(문자)와 전화를 허용해 주세요. 허용이 회색이면 앱 정보 오른쪽 위 점 3개 > '제한된 설정 허용' 먼저", Toast.LENGTH_LONG).show()
        try { startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + packageName))) } catch (e: Exception) {}
    }
    override fun onPause() { ui.removeCallbacks(poll); super.onPause() }

    private fun load() {
        if (Prefs.code(this).isEmpty() || Prefs.token(this).isEmpty()) {
            status.text = "헤이콜 첫 화면에서 매장 코드를 넣고 '시작'을 먼저 눌러 주세요."; return
        }
        thread {
            val r = CcApi.inbox(this)
            ui.post {
                when {
                    r == null -> status.text = "인터넷 연결을 확인해 주세요"
                    r.has("_fail") -> status.text = "이 폰이 아직 매장에 등록되지 않았어요 · 헤이콜 '시작'을 눌러 주세요"
                    else -> { val roleTxt = when (r.optString("role")) { "reserve" -> "예약폰"; "guest" -> "투숙객폰"; else -> "투숙객폰(역할 미지정)" }
                    status.text = "${Prefs.name(this)} · $roleTxt"; show(r.optJSONArray("msgs") ?: JSONArray()) }
                }
            }
        }
    }

    private val inFmt = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss", Locale.ROOT).apply { timeZone = TimeZone.getTimeZone("UTC") }
    private val outFmt = SimpleDateFormat("M/d HH:mm", Locale.KOREA)
    private fun time(s: String): String = try { outFmt.format(inFmt.parse(s.take(19))!!) } catch (e: Exception) { "" }

    private fun show(a: JSONArray) {
        list.removeAllViews()
        if (a.length() == 0) {
            list.addView(TextView(this).apply { text = "받은 문자가 없어요."; setTextColor(Color.GRAY) }); return
        }
        for (k in 0 until a.length()) {
            val m = a.getJSONObject(k)
            val id = m.optString("id")
            val req = m.optString("kind") == "req"
            val by = if (m.isNull("acked_by")) "" else m.optString("acked_by")
            val card = LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL
                setPadding(dp(12), dp(10), dp(12), dp(10))
                setBackgroundColor(if (req && by.isEmpty()) Color.parseColor("#FFF1F0") else Color.parseColor("#F5F6F8"))
                layoutParams = LinearLayout.LayoutParams(-1, -2).apply { bottomMargin = dp(8) }
            }
            card.addView(TextView(this).apply {
                text = time(m.optString("created_at")) + (if (req) " · 투숙객 요청" else " · 알림")
                textSize = 12f; setTextColor(Color.GRAY)
            })
            card.addView(TextView(this).apply { text = m.optString("text"); textSize = 16f; setTextColor(Color.BLACK) })
            if (req) {
                if (by.isNotEmpty()) card.addView(TextView(this).apply {
                    text = "✔ $by 님 확인"; setTextColor(Color.parseColor("#15803D")); setPadding(0, dp(4), 0, 0)
                }) else card.addView(Button(this).apply {
                    text = "확인"
                    setOnClickListener { v ->
                        v.isEnabled = false
                        CcAck.send(applicationContext, id) { ui.post { load() } }
                    }
                })
            }
            list.addView(card)
        }
    }
}
