package kr.surailmi.call

import android.Manifest
import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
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
import android.widget.Toast
import androidx.core.content.ContextCompat
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/** 직원용 화면: 매장 코드·이름, 시작/중지, 받은 호출 목록과 "제가 갈게요" */
class MainActivity : Activity() {

    private val BG = Color.parseColor("#17171a")
    private val CARD = Color.parseColor("#23232a")
    private val LINE = Color.parseColor("#34343c")
    private val INPUT = Color.parseColor("#202026")
    private val TXT = Color.parseColor("#f2f2f4")
    private val SUB = Color.parseColor("#9a9aa3")
    private val AMBER = Color.parseColor("#f5a623")
    private val GREEN = Color.parseColor("#3ecf6e")
    private val RED = Color.parseColor("#d9534f")

    private val h = Handler(Looper.getMainLooper())
    private lateinit var codeBox: EditText
    private lateinit var nameBox: EditText
    private lateinit var statusView: TextView
    private lateinit var keyView: TextView
    private lateinit var toggle: Button
    private lateinit var dot: View
    private lateinit var callsBox: LinearLayout
    private var shownVer = -1
    private var dpv = 1f

    private fun dp(v: Int) = (v * dpv).toInt()

    private lateinit var langBtn: Button
    private lateinit var accBtn: Button
    private fun notifAccess(): Boolean =
        (Settings.Secure.getString(contentResolver, "enabled_notification_listeners") ?: "").contains(packageName)
    private fun accLabel() = if (notifAccess()) "이어폰 안정화: 켜짐 ✔" else "이어폰 안정화 (알림 접근 허용)"
    private lateinit var trNote: TextView
    private fun langLabel() = "내 언어 / Language: " + Tr.label(Prefs.lang(this))

    private fun earLabel() = if (Prefs.earBtn(this)) "이어폰 버튼: 켜짐" else "이어폰 버튼: 꺼짐"

    // 이어폰 버튼(응답·말하기)을 쓰려면 앱 화면에서 서비스를 켜 둬야 함
    private fun startLocal(action: String = CallService.ACTION_START) {
        if (!Prefs.enabled(this)) return
        try {
            ContextCompat.startForegroundService(this, Intent(this, CallService::class.java).setAction(action))
        } catch (e: Exception) {
        }
    }

    private fun rounded(fill: Int, radius: Int, stroke: Int = 0): GradientDrawable =
        GradientDrawable().apply {
            setColor(fill)
            cornerRadius = dp(radius).toFloat()
            if (stroke != 0) setStroke(dp(1), stroke)
        }

    private val tick = object : Runnable {
        override fun run() {
            refresh()
            h.postDelayed(this, 1000)
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        dpv = resources.displayMetrics.density
        window.statusBarColor = BG
        window.navigationBarColor = BG

        val page = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(BG)
        }

        // 머리글: 연결 상태 점 + 제목
        val header = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(16), dp(14), dp(16), dp(14))
        }
        dot = View(this).apply {
            background = rounded(RED, 6)
            layoutParams = LinearLayout.LayoutParams(dp(12), dp(12)).apply { rightMargin = dp(10) }
        }
        header.addView(dot)
        header.addView(TextView(this).apply {
            text = "Hey Bell (직원용)"
            textSize = 18f
            setTextColor(TXT)
            setTypeface(typeface, Typeface.BOLD)
        })
        page.addView(header)
        page.addView(View(this).apply {
            setBackgroundColor(LINE)
            layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, dp(1))
        })

        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(16), dp(8), dp(16), dp(28))
        }

        fun label(t: String): TextView = TextView(this).apply {
            text = t
            textSize = 14f
            setTextColor(Color.parseColor("#b8b8c0"))
            setPadding(0, dp(16), 0, dp(6))
        }

        fun edit(hint: String, value: String): EditText = EditText(this).apply {
            this.hint = hint
            setHintTextColor(Color.parseColor("#6d6d76"))
            setTextColor(Color.WHITE)
            setText(value)
            textSize = 18f
            background = rounded(INPUT, 12, Color.parseColor("#3a3a42"))
            setPadding(dp(14), dp(14), dp(14), dp(14))
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
            setSingleLine(true)
        }

        fun button(t: String, fill: Int, color: Int, onClick: () -> Unit): Button = Button(this).apply {
            text = t
            isAllCaps = false
            textSize = 17f
            setTypeface(typeface, Typeface.BOLD)
            setTextColor(color)
            background = rounded(fill, 14)
            stateListAnimator = null
            setOnClickListener { onClick() }
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                dp(56)
            ).apply { topMargin = dp(12) }
        }

        root.addView(label("매장 코드"))
        codeBox = edit("사장님이 정한 매장 코드", Prefs.code(this))
        root.addView(codeBox)

        root.addView(label("내 이름 (카운터에 표시됩니다)"))
        nameBox = edit("예: 이모", Prefs.name(this))
        root.addView(nameBox)

        statusView = TextView(this).apply {
            textSize = 15f
            setTextColor(SUB)
            setPadding(0, dp(18), 0, dp(2))
        }
        root.addView(statusView)
        keyView = TextView(this).apply {
            textSize = 13f
            setTextColor(SUB)
            setPadding(0, dp(2), 0, dp(6))
        }
        root.addView(keyView)

        toggle = button("시작", AMBER, Color.parseColor("#1b1b1f")) {
            if (Prefs.enabled(this)) stopListening() else begin()
        }
        root.addView(toggle)

        root.addView(button("콜센터 문자함", Color.parseColor("#2e2e36"), TXT) {
            startActivity(Intent(this, CcActivity::class.java))
        })

        root.addView(button("소리 테스트", Color.parseColor("#2e2e36"), TXT) {
            if (Prefs.enabled(this)) {
                ContextCompat.startForegroundService(
                    this,
                    Intent(this, CallService::class.java).setAction(CallService.ACTION_TEST)
                )
            } else {
                Toast.makeText(this, "먼저 시작을 눌러주세요", Toast.LENGTH_SHORT).show()
            }
        })

        root.addView(button("말하기 (무전: 카운터 + 다른 직원)", Color.parseColor("#2e2e36"), TXT) {
            if (!Prefs.enabled(this)) {
                Toast.makeText(this, "먼저 시작을 눌러주세요", Toast.LENGTH_SHORT).show()
            } else if (!CallService.micGranted(this)) {
                needMic()
            } else {
                startLocal(CallService.ACTION_VOICE)
            }
        })

        langBtn = button(langLabel(), Color.parseColor("#2e2e36"), TXT) {}
        langBtn.setOnClickListener {
            val i = (Tr.LANGS.indexOf(Prefs.lang(this)) + 1) % Tr.LANGS.size
            val l = Tr.LANGS[i]
            Prefs.setLang(this, l)
            langBtn.text = langLabel()
            if (l == "ko") {
                trNote.text = ""
            } else {
                trNote.text = "번역 준비 중… 와이파이에서 하세요 (약 30MB)"
                Tr.download(l) { ok ->
                    trNote.text = if (ok) "✔ 번역 준비 완료 (인터넷 없이도 번역됩니다)"
                    else "⚠ 번역 준비 실패. 와이파이 연결 후 언어를 다시 선택하세요. 번역이 안 되면 한국어 원문으로 전달됩니다."
                }
                Toast.makeText(this, "음성(TTS)·음성 인식에서 해당 언어가 설치돼 있어야 합니다", Toast.LENGTH_LONG).show()
            }
            if (Prefs.enabled(this)) {
                stopService(Intent(this, CallService::class.java))
                if (Prefs.earBtn(this) && CallService.micGranted(this)) startLocal()
            }
        }
        root.addView(langBtn)
        trNote = TextView(this).apply {
            textSize = 12f
            setTextColor(SUB)
            setPadding(dp(4), dp(4), 0, dp(4))
        }
        root.addView(trNote)

        root.addView(button("목소리 바꾸기", Color.parseColor("#2e2e36"), TXT) {
            Toast.makeText(this, "엔진은 Google, 언어는 한국어로 두고 마음에 드는 목소리를 고르세요", Toast.LENGTH_LONG).show()
            try {
                startActivity(Intent("com.android.settings.TTS_SETTINGS"))
            } catch (e: Exception) {
                try {
                    startActivity(Intent(Settings.ACTION_SETTINGS))
                } catch (e2: Exception) {
                }
            }
        })

        root.addView(button(earLabel(), Color.parseColor("#2e2e36"), TXT) {}.also { b ->
            b.setOnClickListener {
                val on = !Prefs.earBtn(this)
                Prefs.setEarBtn(this, on)
                b.text = earLabel()
                if (on) needMic() else stopService(Intent(this, CallService::class.java))
            }
        })

        root.addView(button("배터리 제한 해제 (꼭 해주세요)", Color.parseColor("#2e2e36"), TXT) { askBattery() })

        accBtn = button(accLabel(), Color.parseColor("#2e2e36"), TXT) {}
        accBtn.setOnClickListener {
            if (notifAccess()) {
                Toast.makeText(this, "이미 허용되어 있습니다", Toast.LENGTH_SHORT).show()
            } else {
                Toast.makeText(this, "목록에서 Hey Bell을 켜 주세요 (알림 내용은 읽지 않습니다)", Toast.LENGTH_LONG).show()
                try {
                    startActivity(Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS))
                } catch (e: Exception) {
                }
            }
        }
        root.addView(accBtn)

        root.addView(TextView(this).apply {
            text = "받은 호출"
            textSize = 16f
            setTextColor(TXT)
            setTypeface(typeface, Typeface.BOLD)
            setPadding(0, dp(28), 0, dp(8))
        })
        callsBox = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        root.addView(callsBox)

        root.addView(TextView(this).apply {
            text = "• 시작을 누르면 앱을 닫거나 화면이 꺼져 있어도 호출이 옵니다 (구글 푸시).\n" +
                "• 호출이 오면 이어폰으로 음성이 나오고, 여기와 알림창에 \"제가 갈게요\"가 나타납니다.\n" +
                "• 이어폰 버튼이 켜져 있으면, 호출 뒤 1분 안에 이어폰을 한 번 톡 하면 \"제가 갈게요\"가 됩니다. 소리 테스트로 미리 확인해 보세요.\n" +
                "• 이어폰을 두 번 톡 하면 \"삑\" 소리 뒤에 말한 내용이 카운터 화면과 다른 직원 이어폰으로 전달됩니다 (무전). 보내지면 짧은 소리가 납니다.\n" +
                "• 음악을 틀면 이어폰 버튼은 음악 앱으로 갑니다. 폰을 다시 켜면 앱을 한 번 열어 주세요.\n" +
                "• 먼저 누른 사람 이름이 카운터와 다른 직원 폰에 표시됩니다.\n" +
                "• 갤럭시: 설정 > 배터리 > 백그라운드 사용 제한에서 이 앱을 제한 목록에서 빼주세요."
            textSize = 13f
            setTextColor(SUB)
            setPadding(0, dp(24), 0, 0)
        })

        page.addView(ScrollView(this).apply {
            isFillViewport = true
            addView(root)
        }, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f))
        setContentView(page)
    }

    private fun drawCalls() {
        callsBox.removeAllViews()
        val list = Status.calls.toList()
        if (list.isEmpty()) {
            callsBox.addView(TextView(this).apply {
                text = "아직 받은 호출이 없습니다."
                textSize = 14f
                setTextColor(SUB)
                setPadding(0, dp(4), 0, dp(4))
            })
            return
        }
        val fmt = SimpleDateFormat("HH:mm", Locale.KOREA)
        for (c in list) {
            val card = LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL
                background = rounded(CARD, 14, LINE)
                setPadding(dp(14), dp(12), dp(14), dp(12))
                layoutParams = LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.MATCH_PARENT,
                    LinearLayout.LayoutParams.WRAP_CONTENT
                ).apply { bottomMargin = dp(10) }
            }
            card.addView(TextView(this).apply {
                text = c.line
                textSize = 18f
                setTextColor(TXT)
                setTypeface(typeface, Typeface.BOLD)
            })
            card.addView(TextView(this).apply {
                text = fmt.format(Date(c.ts))
                textSize = 12f
                setTextColor(SUB)
                setPadding(0, dp(2), 0, 0)
            })
            val by = c.by
            if (by.isEmpty()) {
                card.addView(Button(this).apply {
                    text = "제가 갈게요"
                    isAllCaps = false
                    textSize = 16f
                    setTypeface(typeface, Typeface.BOLD)
                    setTextColor(Color.parseColor("#1b1b1f"))
                    background = rounded(AMBER, 12)
                    stateListAnimator = null
                    layoutParams = LinearLayout.LayoutParams(
                        LinearLayout.LayoutParams.MATCH_PARENT,
                        dp(48)
                    ).apply { topMargin = dp(10) }
                    setOnClickListener { claim(c) }
                })
            } else {
                card.addView(TextView(this).apply {
                    text = "✓ $by 님이 갑니다"
                    textSize = 15f
                    setTextColor(GREEN)
                    setTypeface(typeface, Typeface.BOLD)
                    setPadding(0, dp(8), 0, 0)
                })
            }
            callsBox.addView(card)
        }
    }

    private fun claim(c: CallItem) {
        if (!Prefs.enabled(this)) {
            Toast.makeText(this, "먼저 시작을 눌러주세요", Toast.LENGTH_SHORT).show()
            return
        }
        Thread {
            val r = Fcm.sendAck(this, c.id, c.table, c.unit, c.custom)
            runOnUiThread {
                if (r == null) {
                    Toast.makeText(this, "전송 실패 – 다시 눌러주세요", Toast.LENGTH_SHORT).show()
                } else {
                    Status.setBy(c.id, if (r.isEmpty()) Prefs.name(this).ifEmpty { "직원" } else r)
                    (getSystemService(Context.NOTIFICATION_SERVICE) as android.app.NotificationManager).cancel(1000 + c.table)
                }
            }
        }.start()
    }

    override fun onResume() {
        super.onResume()
        if (Prefs.enabled(this)) {
            Fcm.register(this)   // 앱을 열 때마다 출근 표시 갱신
            if (Prefs.earBtn(this) && CallService.micGranted(this)) startLocal()
        }
        h.post(tick)
    }

    override fun onPause() {
        h.removeCallbacks(tick)
        super.onPause()
    }

    private fun refresh() {
        accBtn.text = accLabel()
        val on = Prefs.enabled(this)
        toggle.text = if (on) "중지" else "시작"
        val sb = StringBuilder()
        sb.append("상태: ").append(if (on) Status.text else "중지됨")
        if (on && !Status.ttsOk) {
            sb.append("\n⚠ 선택한 언어의 음성이 없습니다. 폰 설정 > 텍스트 음성 변환에서 해당 언어를 설치하세요.")
        }
        if (on && Build.VERSION.SDK_INT >= 33 &&
            checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) {
            sb.append("\n⚠ 알림 권한이 꺼져 있습니다. 폰 설정에서 이 앱의 알림을 허용해주세요.")
        }
        statusView.text = sb.toString()
        keyView.text = "🎧 마지막 이어폰 신호: " + (if (Status.keyText.isEmpty()) "아직 없음 (이어폰을 톡 해 보세요)" else Status.keyText)
        (dot.background as? GradientDrawable)?.setColor(
            if (on && Status.text.startsWith("푸시 연결됨")) GREEN else RED
        )
        if (shownVer != Status.ver) {
            shownVer = Status.ver
            drawCalls()
        }
    }

    private fun begin() {
        val c = codeBox.text.toString().trim()
        if (c.length < 4) {
            Toast.makeText(this, "매장 코드를 4글자 이상 입력해주세요", Toast.LENGTH_SHORT).show()
            return
        }
        Prefs.save(this, c, nameBox.text.toString().trim())
        Prefs.setEnabled(this, true)
        val want = ArrayList<String>()
        if (Build.VERSION.SDK_INT >= 33 &&
            checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) want.add(Manifest.permission.POST_NOTIFICATIONS)
        if (Prefs.earBtn(this) && !CallService.micGranted(this)) want.add(Manifest.permission.RECORD_AUDIO)
        if (checkSelfPermission(Manifest.permission.SEND_SMS) != PackageManager.PERMISSION_GRANTED) want.add(Manifest.permission.SEND_SMS)
        if (checkSelfPermission(Manifest.permission.READ_PHONE_STATE) != PackageManager.PERMISSION_GRANTED) want.add(Manifest.permission.READ_PHONE_STATE)
        if (checkSelfPermission(Manifest.permission.RECEIVE_SMS) != PackageManager.PERMISSION_GRANTED) want.add(Manifest.permission.RECEIVE_SMS)
        if (want.isNotEmpty()) {
            requestPermissions(want.toTypedArray(), 1)
            return
        }
        launchService()
    }

    override fun onRequestPermissionsResult(
        requestCode: Int,
        permissions: Array<out String>,
        grantResults: IntArray
    ) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode == 2) {
            if (CallService.micGranted(this)) startLocal()
            else Toast.makeText(this, "마이크 권한이 있어야 말하기를 쓸 수 있습니다", Toast.LENGTH_SHORT).show()
            return
        }
        if (Prefs.enabled(this)) launchService()
    }

    private fun needMic() {
        if (CallService.micGranted(this)) {
            startLocal()
        } else {
            requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), 2)
        }
    }

    private fun launchService() {
        Fcm.register(this)   // 구글 푸시 주소 등록 (앱이 꺼져도 호출이 오게)
        if (Prefs.earBtn(this) && CallService.micGranted(this)) startLocal()
        if (!Prefs.batteryAsked(this)) {
            Prefs.setBatteryAsked(this)
            askBattery()
        }
        refresh()
    }

    private fun stopListening() {
        Fcm.unregister(this)   // 중지하면 푸시도 끊음
        Prefs.setEnabled(this, false)
        Status.text = "중지됨"
        stopService(Intent(this, CallService::class.java))
        refresh()
    }

    private fun askBattery() {
        val pm = getSystemService(Context.POWER_SERVICE) as PowerManager
        if (pm.isIgnoringBatteryOptimizations(packageName)) {
            Toast.makeText(this, "이미 배터리 제한이 해제되어 있습니다", Toast.LENGTH_SHORT).show()
            return
        }
        try {
            startActivity(
                Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS)
                    .setData(Uri.parse("package:$packageName"))
            )
        } catch (e: Exception) {
            try {
                startActivity(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS))
            } catch (e2: Exception) {
            }
        }
    }
}
