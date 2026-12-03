package kr.surailmi.call

import android.Manifest
import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.provider.Settings
import android.text.InputType
import android.view.View
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import androidx.core.content.ContextCompat

/** 직원용 설정 화면: 매장 코드·이름 입력, 시작/중지, 소리 테스트 */
class MainActivity : Activity() {

    private val h = Handler(Looper.getMainLooper())
    private lateinit var codeBox: EditText
    private lateinit var nameBox: EditText
    private lateinit var statusView: TextView
    private lateinit var toggle: Button

    private val tick = object : Runnable {
        override fun run() {
            refresh()
            h.postDelayed(this, 1000)
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val d = resources.displayMetrics.density
        fun dp(v: Int) = (v * d).toInt()

        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(20), dp(28), dp(20), dp(24))
        }

        fun label(t: String): TextView = TextView(this).apply {
            text = t
            textSize = 14f
            setPadding(0, dp(16), 0, dp(4))
        }

        fun edit(hint: String, value: String): EditText = EditText(this).apply {
            this.hint = hint
            setText(value)
            textSize = 18f
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
            setSingleLine(true)
        }

        fun button(t: String, onClick: () -> Unit): Button = Button(this).apply {
            text = t
            textSize = 17f
            setOnClickListener { onClick() }
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(12) }
        }

        root.addView(TextView(this).apply {
            text = "수라일미 호출 (직원용)"
            textSize = 24f
            setTypeface(typeface, android.graphics.Typeface.BOLD)
        })

        root.addView(label("매장 코드"))
        codeBox = edit("사장님이 정한 매장 코드", Prefs.code(this))
        root.addView(codeBox)

        root.addView(label("내 이름 (선택 – 카운터에 표시됩니다)"))
        nameBox = edit("예: 이모", Prefs.name(this))
        root.addView(nameBox)

        statusView = TextView(this).apply {
            textSize = 16f
            setPadding(0, dp(20), 0, dp(4))
        }
        root.addView(statusView)

        toggle = button("시작") {
            if (Prefs.enabled(this)) stopListening() else begin()
        }
        root.addView(toggle)

        root.addView(button("소리 테스트 (18번)") {
            if (Prefs.enabled(this)) {
                ContextCompat.startForegroundService(
                    this,
                    Intent(this, CallService::class.java).setAction(CallService.ACTION_TEST)
                )
            } else {
                Toast.makeText(this, "먼저 시작을 눌러주세요", Toast.LENGTH_SHORT).show()
            }
        })

        root.addView(button("배터리 제한 해제 (꼭 해주세요)") { askBattery() })

        root.addView(TextView(this).apply {
            text = "• 시작을 누르면 화면이 꺼져 있어도 호출을 기다립니다.\n" +
                "• 이어폰을 연결하면 \"N번 테이블 치워주세요\" 음성이 나옵니다.\n" +
                "• 알림창의 \"제가 갈게요\"를 누르면 카운터에 표시됩니다.\n" +
                "• 갤럭시: 설정 > 배터리 > 백그라운드 사용 제한에서 이 앱을 제한 목록에서 빼주세요."
            textSize = 13f
            setPadding(0, dp(24), 0, 0)
        })

        setContentView(ScrollView(this).apply { addView(root) })
    }

    override fun onResume() {
        super.onResume()
        h.post(tick)
    }

    override fun onPause() {
        h.removeCallbacks(tick)
        super.onPause()
    }

    private fun refresh() {
        val on = Prefs.enabled(this)
        toggle.text = if (on) "중지" else "시작"
        val sb = StringBuilder()
        sb.append("상태: ").append(if (on) Status.text else "중지됨")
        if (on && !Status.ttsOk) {
            sb.append("\n⚠ 한국어 음성이 없습니다. 폰 설정 > 텍스트 음성 변환에서 한국어를 설치하세요.")
        }
        if (on && Build.VERSION.SDK_INT >= 33 &&
            checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) {
            sb.append("\n⚠ 알림 권한이 꺼져 있습니다. 폰 설정에서 이 앱의 알림을 허용해주세요.")
        }
        statusView.text = sb.toString()
    }

    private fun begin() {
        val c = codeBox.text.toString().trim()
        if (c.length < 4) {
            Toast.makeText(this, "매장 코드를 4글자 이상 입력해주세요", Toast.LENGTH_SHORT).show()
            return
        }
        Prefs.save(this, c, nameBox.text.toString().trim())
        Prefs.setEnabled(this, true)
        if (Build.VERSION.SDK_INT >= 33 &&
            checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) {
            requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 1)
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
        if (Prefs.enabled(this)) launchService()
    }

    private fun launchService() {
        ContextCompat.startForegroundService(
            this,
            Intent(this, CallService::class.java).setAction(CallService.ACTION_START)
        )
        if (!Prefs.batteryAsked(this)) {
            Prefs.setBatteryAsked(this)
            askBattery()
        }
        refresh()
    }

    private fun stopListening() {
        Prefs.setEnabled(this, false)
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
