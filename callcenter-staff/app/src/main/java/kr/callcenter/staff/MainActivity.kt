package kr.callcenter.staff

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.graphics.Typeface
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.provider.Settings
import android.text.InputType
import android.view.Gravity
import android.view.View
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import com.google.firebase.FirebaseApp
import com.google.firebase.messaging.FirebaseMessaging
import org.json.JSONArray
import java.text.SimpleDateFormat
import java.util.Locale
import java.util.TimeZone
import kotlin.concurrent.thread

/** 직원용 콜센터 앱: 처음 한 번 매장 코드와 이름을 넣고, 이후엔 받은 문자 목록과 '확인' 버튼만 */
class MainActivity : Activity() {
    private val ui = Handler(Looper.getMainLooper())
    private lateinit var root: LinearLayout
    private lateinit var status: TextView
    private lateinit var list: LinearLayout
    private var seen = -1
    private val poll = object : Runnable {
        override fun run() {
            if (seen != Notes.changed) { seen = Notes.changed; load() }
            ui.postDelayed(this, 1500)
        }
    }
    private var lastLoad = 0L

    private fun dp(v: Int) = (v * resources.displayMetrics.density).toInt()

    override fun onCreate(b: Bundle?) {
        super.onCreate(b)
        Notes.channels(this)
        if (Build.VERSION.SDK_INT >= 33 &&
            checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 1)
        build()
    }

    override fun onResume() {
        super.onResume()
        if (Prefs.code(this).isNotEmpty()) { connect(); load() }
        ui.post(poll)
    }

    override fun onPause() {
        ui.removeCallbacks(poll)
        super.onPause()
    }

    private fun build() {
        val sv = ScrollView(this)
        root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(16), dp(20), dp(16), dp(24))
        }
        sv.addView(root)
        setContentView(sv)

        root.addView(TextView(this).apply { text = "콜센터"; textSize = 24f; setTypeface(null, Typeface.BOLD) })
        status = TextView(this).apply { textSize = 14f; setTextColor(Color.DKGRAY); setPadding(0, dp(4), 0, dp(12)) }
        root.addView(status)

        if (Prefs.code(this).isEmpty()) setupForm() else mainView()
    }

    private fun setupForm() {
        root.addView(TextView(this).apply { text = "처음 한 번만 입력해요. 헤이콜과 같은 매장 코드를 쓰세요."; textSize = 14f })
        val code = EditText(this).apply { hint = "매장 코드 (예: stayprimera1)"; inputType = InputType.TYPE_CLASS_TEXT }
        val name = EditText(this).apply { hint = "내 이름 (확인한 사람으로 표시돼요)"; inputType = InputType.TYPE_CLASS_TEXT }
        root.addView(code); root.addView(name)
        root.addView(Button(this).apply {
            text = "시작하기"
            setOnClickListener {
                val c = code.text.toString().trim().lowercase(Locale.ROOT)
                val n = name.text.toString().trim().take(12)
                if (c.isEmpty() || n.isEmpty()) { status.text = "매장 코드와 이름을 모두 넣어 주세요."; return@setOnClickListener }
                Prefs.save(this@MainActivity, c, n)
                root.removeAllViews(); build(); connect(); load()
            }
        })
    }

    private fun mainView() {
        root.addView(TextView(this).apply {
            text = "${Prefs.name(this@MainActivity)} · ${Prefs.code(this@MainActivity)}"
            textSize = 13f; setTextColor(Color.GRAY)
        })
        val row = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
        row.addView(Button(this).apply { text = "새로고침"; setOnClickListener { load(true) } })
        row.addView(Button(this).apply { text = "배터리 예외"; setOnClickListener { askBattery() } })
        row.addView(Button(this).apply {
            text = "설정 변경"
            setOnClickListener { Prefs.save(this@MainActivity, "", ""); root.removeAllViews(); build() }
        })
        root.addView(row)
        list = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(0, dp(8), 0, 0) }
        root.addView(list)
    }

    private fun connect() {
        val ok = try { FirebaseApp.getApps(this).isNotEmpty() || FirebaseApp.initializeApp(this) != null } catch (e: Exception) { false }
        if (!ok) { status.text = "푸시 준비 안 됨: 앱에 Firebase 설정 파일이 아직 없어요."; return }
        status.text = "연결 중…"
        try {
            FirebaseMessaging.getInstance().token.addOnSuccessListener { t ->
                if (t.isNullOrEmpty()) return@addOnSuccessListener
                Prefs.setToken(this, t)
                thread {
                    val r = Api.register(this, t)
                    ui.post {
                        status.text = if (r) "연결됨 · 문자를 기다리는 중" else "등록 실패 · 매장 코드나 인터넷을 확인해 주세요"
                        load(true)
                    }
                }
            }.addOnFailureListener { status.text = "푸시 등록 실패 · 인터넷을 확인해 주세요" }
        } catch (e: Exception) { status.text = "푸시 등록 실패" }
    }

    private fun load(force: Boolean = false) {
        if (!::list.isInitialized || Prefs.token(this).isEmpty() || Prefs.code(this).isEmpty()) return
        val now = System.currentTimeMillis()
        if (!force && now - lastLoad < 1000) return
        lastLoad = now
        thread {
            val r = Api.inbox(this)
            ui.post {
                if (r == null) { status.text = "인터넷 연결을 확인해 주세요"; return@post }
                if (r.has("_fail")) { status.text = "아직 등록되지 않은 폰이에요 · 잠시 후 다시 시도"; return@post }
                show(r.optJSONArray("msgs") ?: JSONArray())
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
                    text = "확인"; gravity = Gravity.CENTER
                    setOnClickListener { v ->
                        v.isEnabled = false
                        Ack.send(applicationContext, id) { ui.post { load(true) } }
                    }
                })
            }
            list.addView(card)
        }
    }

    private fun askBattery() {
        try {
            val pm = getSystemService(PowerManager::class.java)
            if (pm.isIgnoringBatteryOptimizations(packageName)) { status.text = "이미 배터리 예외로 설정돼 있어요."; return }
            startActivity(Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:$packageName")))
        } catch (e: Exception) {}
    }

}
