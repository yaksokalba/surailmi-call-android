package kr.surailmi.call

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.Manifest
import android.content.pm.PackageManager
import android.media.AudioAttributes
import android.media.AudioDeviceInfo
import android.media.ToneGenerator
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import android.media.AudioFocusRequest
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioTrack
import android.media.session.MediaSession
import android.media.session.PlaybackState
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.view.KeyEvent
import androidx.core.app.NotificationCompat
import java.util.Locale
import kotlin.concurrent.thread

/**
 * 구글 푸시(FCM)가 호출을 가져오면 잠깐 떠서 알림 + 진동 + 한국어 음성으로 알려주고,
 * 할 일이 끝나면 스스로 꺼지는 서비스. Supabase에 계속 접속해 있지 않음.
 */
class CallService : Service() {

    companion object {
        const val ACTION_START = "kr.surailmi.call.START"
        const val ACTION_TEST = "kr.surailmi.call.TEST"
        const val ACTION_FCM = "kr.surailmi.call.FCM"          // 호출이 푸시로 도착
        const val ACTION_FCM_ACK = "kr.surailmi.call.FCM_ACK"  // 다른 직원이 "제가 갈게요"를 눌렀다는 푸시
        const val ACTION_VOICE = "kr.surailmi.call.VOICE"      // 앱 화면의 "말하기" 버튼
        const val ACTION_FCM_MSG = "kr.surailmi.call.FCM_MSG"  // 다른 직원이 말한 내용 (무전)
        private val msgSeen = LinkedHashSet<String>()
        const val CH_LISTEN = "listen"
        const val CH_CALL = "call_v1"
        const val ID_FG = 1
        private const val IDLE_MS = 20000L   // 할 일이 끝나고 이 시간이 지나면 서비스를 끔
        private const val ARM_MS = 60000L    // 호출 뒤 이 시간 동안 이어폰 버튼으로 "제가 갈게요"를 누를 수 있음

        // 서비스가 꺼졌다 켜져도 기억해야 하는 값
        private val seen = LinkedHashSet<String>()
        private val claimed = LinkedHashSet<String>()
        private val notifOf = HashMap<String, Int>()
        private val unitOf = HashMap<String, String>()
        private val customOf = LinkedHashSet<String>()

        // 앱 화면에서 켠 상태(마이크 사용 가능)로 서비스가 떠 있는지
        @Volatile var micFg = false

        fun micGranted(c: Context) =
            c.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED
    }

    private val handler = Handler(Looper.getMainLooper())
    private var tts: TextToSpeech? = null
    private var ttsReady = false
    private val pendingSpeak = ArrayList<String>()
    private var speaking = 0
    private var focusReq: AudioFocusRequest? = null
    private var wake: PowerManager.WakeLock? = null

    // 이어폰 버튼 응답: 가장 최근 호출 하나를 이어폰 버튼(재생/정지)으로 받음
    private var session: MediaSession? = null
    private var armId: String? = null
    private var armTable = 0
    private var armUnit = ""
    private var armCustom = false
    private var armNid = 0
    private var acking = false
    private var lastBtn = 0L
    private val disarmRun = Runnable { disarm() }

    private val stopRun = object : Runnable {
        override fun run() {
            if (speaking > 0 || pendingSpeak.isNotEmpty() || armId != null || acking || listening ||
                (micFg && Prefs.earBtn(this@CallService))
            ) {
                handler.postDelayed(this, 3000)   // 아직 말하는 중이면 조금 더 기다림
            } else {
                stopSelf()
            }
        }
    }

    // ---------------------------------------------------------------- 생명주기

    override fun onCreate() {
        super.onCreate()
        createChannels()
        initTts()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        // startForegroundService로 시작된 서비스는 5초 안에 반드시 startForeground를 불러야 함
        // 앱 화면에서 켠 경우(START/VOICE)만 마이크를 쓸 수 있게 시작함 (안드로이드 규칙)
        val act = intent?.action
        val fromApp = act == ACTION_START || act == ACTION_VOICE
        if (fromApp && Prefs.earBtn(this) && micGranted(this)) micFg = startFg(true)
        else startFg(micFg)
        if (!Prefs.enabled(this) || Prefs.code(this).isEmpty()) {
            stopSelf()
            return START_NOT_STICKY
        }
        if (micFg && Prefs.earBtn(this)) idleSession()
        try {
            if (wake == null) {
                val pm = getSystemService(Context.POWER_SERVICE) as PowerManager
                wake = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "heybell:call")
            }
            wake?.acquire(60000L)
        } catch (e: Exception) {
        }

        when (intent?.action) {
            ACTION_FCM -> {
                val o = org.json.JSONObject()
                    .put("id", intent.getStringExtra("id") ?: "")
                    .put("table", intent.getIntExtra("table", 0))
                    .put("text", intent.getStringExtra("text") ?: "")
                    .put("unit", intent.getStringExtra("unit") ?: "")
                    .put("say", intent.getStringExtra("say") ?: "")
                    .put("trs", intent.getStringExtra("trs") ?: "")
                    .put("lbl", intent.getStringExtra("lbl") ?: "")
                    .put("to", intent.getStringExtra("to") ?: "")
                    .put("custom", intent.getBooleanExtra("custom", false))
                onCall(o)
            }
            ACTION_FCM_ACK -> onAckPush(
                intent.getStringExtra("id") ?: "",
                intent.getStringExtra("by") ?: "",
                intent.getIntExtra("table", 0),
                intent.getStringExtra("unit") ?: "",
                intent.getBooleanExtra("custom", false)
            )
            ACTION_TEST -> {
                val lg = Prefs.lang(this)
                val tid = "test-" + System.currentTimeMillis()
                when (lg) {
                    "vi" -> announce(tid, 1, "Xin dọn bàn", "테이블", "Bàn số 1, xin dọn bàn", false, "Bàn")
                    "en" -> announce(tid, 1, "Please clear", "테이블", "Table 1, please clear the table", false, "Table")
                    else -> announce(tid, 1, Config.CALL_TEXT, "테이블")
                }
            }
            ACTION_VOICE -> startVoice()
            ACTION_FCM_MSG -> onMsgPush(
                intent.getStringExtra("id") ?: "",
                intent.getStringExtra("by") ?: "",
                intent.getStringExtra("text") ?: "",
                intent.getStringExtra("lang") ?: "ko",
                intent.getStringExtra("ko") ?: ""
            )
        }
        handler.removeCallbacks(stopRun)
        handler.postDelayed(stopRun, IDLE_MS)
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        micFg = false
        unwatchSessions()
        handler.removeCallbacks(idleRefresh)
        stopIdleLoop()
        try {
            endVoice()
        } catch (e: Exception) {
        }
        handler.removeCallbacksAndMessages(null)
        try {
            session?.isActive = false
            session?.release()
        } catch (e: Exception) {
        }
        session = null
        try {
            wake?.let { if (it.isHeld) it.release() }
        } catch (e: Exception) {
        }
        tts?.shutdown()
        tts = null
        super.onDestroy()
    }

    // ---------------------------------------------------------------- 알림 채널/잠깐 보이는 알림

    private fun nm() = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager

    private fun createChannels() {
        val m = nm()
        m.createNotificationChannel(
            NotificationChannel(CH_LISTEN, "호출 처리", NotificationManager.IMPORTANCE_LOW)
        )
        val c = NotificationChannel(CH_CALL, "Hey Bell 호출", NotificationManager.IMPORTANCE_HIGH)
        c.enableVibration(true)
        c.vibrationPattern = longArrayOf(0, 300, 150, 300)
        m.createNotificationChannel(c)
    }

    private fun ongoing(): Notification {
        val pi = PendingIntent.getActivity(
            this, 0, Intent(this, MainActivity::class.java),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )
        return NotificationCompat.Builder(this, CH_LISTEN)
            .setSmallIcon(R.drawable.ic_stat)
            .setContentTitle("Hey Bell")
            .setContentText(if (micFg) "대기 중 – 이어폰 두 번 톡: 말하기" else "호출을 알려드리는 중")
            .setOngoing(true)
            .setContentIntent(pi)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .build()
    }

    // 결과: 마이크를 쓸 수 있게 시작됐으면 true
    private fun startFg(mic: Boolean): Boolean {
        val n = ongoing()
        if (Build.VERSION.SDK_INT >= 34) {
            if (mic) {
                try {
                    startForeground(
                        ID_FG, n,
                        ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE or ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
                    )
                    return true
                } catch (e: Exception) {
                }
            }
            startForeground(ID_FG, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
            return false
        }
        startForeground(ID_FG, n)
        return mic
    }

    // ---------------------------------------------------------------- 호출 처리

    private fun onCall(p: org.json.JSONObject) {
        val id = p.optString("id")
        val table = p.optInt("table", 0)
        if (id.isEmpty() || table < 1 || table > 99) return
        if (!seen.add(id)) return
        if (seen.size > 100) {
            val it = seen.iterator()
            it.next()
            it.remove()
        }
        // 호출 문구는 서버가 만들어서 보냄 (가게별로 다를 수 있음)
        val text = p.optString("text").trim().take(40).ifEmpty { Config.CALL_TEXT }
        val unit = p.optString("unit").trim().take(8).ifEmpty { "테이블" }
        val say = p.optString("say").trim().take(80)
        val custom = p.optBoolean("custom", false)
        val lg = Prefs.lang(this)
        if (lg == "ko") {
            announce(id, table, text, unit, say, custom)
            return
        }
        // 외국인 직원: 사장님이 입력한 번역 문구가 있으면 그걸 쓰고, 없으면 폰에서 자동 번역
        val to = p.optString("to").trim().take(12)
        val lbl = p.optString("lbl").trim().take(40)
        var tt = ""
        var uu = ""
        try {
            val o = org.json.JSONObject(p.optString("trs").ifEmpty { "{}" }).optJSONObject(lg)
            if (o != null) { tt = o.optString("t").trim().take(80); uu = o.optString("u").trim().take(20) }
        } catch (e: Exception) {
        }
        val pre = if (to.isNotEmpty()) "$to, " else ""
        if (tt.isNotEmpty()) {
            val n = table
            val body = when {
                custom -> if (lg == "vi") "Số $n, $tt" else "Number $n, $tt"
                lbl.isNotEmpty() && uu.isEmpty() -> tt
                lg == "vi" -> "${uu.ifEmpty { "Bàn" }} số $n, $tt"
                else -> "${uu.ifEmpty { "Table" }} $n, $tt"
            }
            announce(id, table, tt, unit, pre + body, custom, uu)
        } else {
            val src = say.ifEmpty { "${table}번 $unit $text" }
            acking = true
            Tr.translate("ko", lg, src) { r ->
                acking = false
                announce(id, table, r ?: text, unit, r ?: src, custom, "", r == null)
            }
        }
    }

    // 다른 직원이 먼저 "제가 갈게요"를 눌렀다는 알림
    private fun onAckPush(id: String, byIn: String, tableIn: Int, unitIn: String, customIn: Boolean) {
        if (id.isEmpty()) return
        if (!claimed.add(id)) return                  // 먼저 누른 사람만 인정, 나중 신호는 무시
        if (claimed.size > 100) {
            val it = claimed.iterator()
            it.next()
            it.remove()
        }
        val by = byIn.trim().take(12).ifEmpty { "직원" }
        if (armId == id) disarm()
        Status.setBy(id, by)
        val nid = notifOf.remove(id)
        if (nid != null) nm().cancel(nid)
        val table = if (tableIn > 0) tableIn else 0
        val unit = unitIn.trim().take(8).ifEmpty { unitOf[id] ?: "테이블" }
        val custom = customIn || customOf.contains(id)
        val lg = Prefs.lang(this)
        if (lg != "ko") {
            val loc = unitLocOf[id] ?: ""
            speak(
                if (table <= 0) Tr.s(lg, "byGo", by)
                else Tr.s(lg, "byGoPlace", by, if (custom) "$table" else "$loc $table".trim())
            )
            return
        }
        speak(
            if (table <= 0) "$by 갑니다"
            else if (custom) "$by ${table}번 갑니다"
            else "$by ${table}번 $unit 갑니다"
        )
    }

    // 다른 직원이 말한 내용: 짧은 알림음 뒤에 "이름, 내용"으로 읽어 줌
    private fun onMsgPush(id: String, byIn: String, textIn: String, lang: String = "ko", koIn: String = "") {
        val text = textIn.trim().take(120)
        if (id.isEmpty() || text.isEmpty() || !msgSeen.add(id)) return
        if (msgSeen.size > 100) msgSeen.remove(msgSeen.first())
        val by = byIn.trim().take(12).ifEmpty { "직원" }
        val nid = 3000 + (msgSeen.size % 50)
        val open = PendingIntent.getActivity(
            this, 0, Intent(this, MainActivity::class.java),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )
        nm().notify(
            nid,
            NotificationCompat.Builder(this, CH_CALL)
                .setSmallIcon(R.drawable.ic_stat)
                .setContentTitle("$by 님")
                .setContentText(text)
                .setStyle(NotificationCompat.BigTextStyle().bigText(text))
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setAutoCancel(true)
                .setTimeoutAfter(300000)
                .setContentIntent(open)
                .build()
        )
        val my = Prefs.lang(this)
        val ko = koIn.trim().take(160)
        val korean = if (lang == "ko") text else ko
        when {
            lang == my -> handler.postDelayed({ speak("$by, $text", my) }, 700)
            my == "ko" -> handler.postDelayed({ speak("$by, ${ko.ifEmpty { text }}", if (ko.isEmpty()) lang else "ko") }, 700)
            korean.isEmpty() -> handler.postDelayed({ speak("$by, $text", lang) }, 700)
            else -> {
                acking = true
                Tr.translate("ko", my, korean) { r ->
                    acking = false
                    handler.postDelayed({
                        if (r != null) speak("$by, $r", my) else speak("$by, $korean", "ko")
                    }, 700)
                }
            }
        }
    }

    private fun announce(id: String, table: Int, text: String, unit: String, say: String = "", custom: Boolean = false, unitLoc: String = "", sayKo: Boolean = false) {
        val nid = 1000 + table
        notifOf[id] = nid
        unitOf[id] = unit
        unitLocOf[id] = unitLoc
        if (unitLocOf.size > 100) unitLocOf.remove(unitLocOf.keys.first())
        if (custom) customOf.add(id)
        if (customOf.size > 100) customOf.remove(customOf.first())
        if (unitOf.size > 100) unitOf.remove(unitOf.keys.first())
        val line = say.ifEmpty { "${table}번 ${unit} ${text}" }

        val open = PendingIntent.getActivity(
            this, 0, Intent(this, MainActivity::class.java),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )
        val ackIntent = Intent(this, AckReceiver::class.java)
            .putExtra("id", id)
            .putExtra("table", table)
            .putExtra("unit", unit)
            .putExtra("custom", custom)
            .putExtra("nid", nid)
        val ack = PendingIntent.getBroadcast(
            this, nid, ackIntent,
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )
        val n = NotificationCompat.Builder(this, CH_CALL)
            .setSmallIcon(R.drawable.ic_stat)
            .setContentTitle(
                if (Prefs.lang(this) != "ko") (if (custom || unitLoc.isEmpty()) "$table" else "$unitLoc $table")
                else if (custom) "${table}번 호출" else "${table}번 ${unit}"
            )
            .setContentText(if (custom || Prefs.lang(this) != "ko") line else text)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .setAutoCancel(true)
            .setTimeoutAfter(120000)
            .setContentIntent(open)
            .addAction(0, "제가 갈게요", ack)
            .setWhen(System.currentTimeMillis())
            .build()
        nm().notify(nid, n)
        val item = CallItem(id, table, line, System.currentTimeMillis())
        item.unit = unit
        item.custom = custom
        Status.addCall(item)

        // 알림음이 먼저 울린 뒤 음성
        handler.postDelayed({ speak(line, if (sayKo) "ko" else Prefs.lang(this)) }, 700)
        arm(id, table, unit, custom, nid)
    }

    // ---------------------------------------------------------------- 이어폰 버튼 응답

    private fun arm(id: String, table: Int, unit: String, custom: Boolean, nid: Int) {
        if (!Prefs.earBtn(this)) return
        armId = id
        armTable = table
        armUnit = unit
        armCustom = custom
        armNid = nid
        val s = session ?: makeSession().also { session = it }
        s.setPlaybackState(
            PlaybackState.Builder()
                .setActions(
                    PlaybackState.ACTION_PLAY or PlaybackState.ACTION_PAUSE or
                        PlaybackState.ACTION_PLAY_PAUSE or PlaybackState.ACTION_SKIP_TO_NEXT
                )
                .setState(PlaybackState.STATE_PLAYING, 0, 1f)
                .build()
        )
        s.isActive = true
        handler.removeCallbacks(disarmRun)
        handler.postDelayed(disarmRun, ARM_MS)
        playSilence()
    }

    // 정해진 시간이 지나거나 누군가 응답하면 이어폰 버튼을 음악 앱에 돌려줌
    private fun disarm() {
        armId = null
        handler.removeCallbacks(disarmRun)
        if (micFg && Prefs.earBtn(this)) {
            idleSession()   // 말하기(두 번 톡)를 위해 계속 받음
            return
        }
        try {
            session?.setPlaybackState(
                PlaybackState.Builder().setState(PlaybackState.STATE_STOPPED, 0, 0f).build()
            )
            session?.isActive = false
        } catch (e: Exception) {
        }
    }

    // 호출이 없을 때: 두 번 톡(다음 곡 버튼)으로 말하기만 받음
    private fun idleSession() {
        val s = session ?: makeSession().also { session = it }
        val first = !s.isActive
        s.setPlaybackState(
            PlaybackState.Builder()
                .setActions(
                    PlaybackState.ACTION_PLAY or PlaybackState.ACTION_PAUSE or
                        PlaybackState.ACTION_PLAY_PAUSE or PlaybackState.ACTION_SKIP_TO_NEXT
                )
                .setState(PlaybackState.STATE_PLAYING, 0, 1f)
                .build()
        )
        s.isActive = true
        if (first) playSilence()
        handler.removeCallbacks(idleRefresh)
        handler.postDelayed(idleRefresh, 10000)
        watchSessions()
        startIdleLoop()   // 대기 중에도 "재생 중"으로 있어야 이어폰 버튼이 계속 이 앱으로 옴
    }

    private var idleTrack: AudioTrack? = null

    // 대기 중에도 15초마다 "방금 소리를 낸 앱"처럼 다시 알려서, 호출 직후와 같은 버튼 우선순위를 유지함
    private val idleRefresh = object : Runnable {
        override fun run() {
            if (!(micFg && Prefs.earBtn(this@CallService))) return
            reassert()
            handler.postDelayed(this, 10000)
        }
    }

    private var lastReassert = 0L

    // 이어폰 버튼 우선권을 다시 가져옴 (대기 중에만)
    private fun reassert() {
        if (listening || armId != null || speaking > 0) return
        if (!(micFg && Prefs.earBtn(this))) return
        lastReassert = System.currentTimeMillis()
        try {
            val s = session
            if (s != null) {
                val acts = PlaybackState.ACTION_PLAY or PlaybackState.ACTION_PAUSE or
                    PlaybackState.ACTION_PLAY_PAUSE or PlaybackState.ACTION_SKIP_TO_NEXT
                s.setPlaybackState(PlaybackState.Builder().setActions(acts)
                    .setState(PlaybackState.STATE_PAUSED, 0, 0f).build())
                s.setPlaybackState(PlaybackState.Builder().setActions(acts)
                    .setState(PlaybackState.STATE_PLAYING, 0, 1f).build())
                s.isActive = true
            }
            playSilence()
        } catch (e: Exception) {
        }
    }

    // 알림 접근 권한이 있으면: 다른 앱이 미디어 1순위를 가져가는 순간 바로 되찾음
    private var sessionsListener: android.media.session.MediaSessionManager.OnActiveSessionsChangedListener? = null

    private fun watchSessions() {
        if (sessionsListener != null) return
        try {
            val msm = getSystemService(Context.MEDIA_SESSION_SERVICE) as android.media.session.MediaSessionManager
            val comp = android.content.ComponentName(this, HeyBellListener::class.java)
            val l = android.media.session.MediaSessionManager.OnActiveSessionsChangedListener { list ->
                val mine = session?.sessionToken
                val top = list?.firstOrNull()?.sessionToken
                if (mine != null && top != null && top != mine &&
                    System.currentTimeMillis() - lastReassert > 1500
                ) {
                    handler.postDelayed({ reassert() }, 300)
                }
            }
            msm.addOnActiveSessionsChangedListener(l, comp, handler)
            sessionsListener = l
        } catch (e: SecurityException) {
            // 알림 접근 권한이 없음: 10초마다 다시 가져오기만 동작함
        } catch (e: Exception) {
        }
    }

    private fun unwatchSessions() {
        val l = sessionsListener ?: return
        sessionsListener = null
        try {
            (getSystemService(Context.MEDIA_SESSION_SERVICE) as android.media.session.MediaSessionManager)
                .removeOnActiveSessionsChangedListener(l)
        } catch (e: Exception) {
        }
    }

    private fun startIdleLoop() {
        if (idleTrack != null || listening) return
        try {
            val rate = 16000
            val n = rate / 2
            val at = AudioTrack.Builder()
                .setAudioAttributes(
                    AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_MEDIA)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                        .build()
                )
                .setAudioFormat(
                    AudioFormat.Builder()
                        .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                        .setSampleRate(rate)
                        .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
                        .build()
                )
                .setBufferSizeInBytes(n * 2)
                .setTransferMode(AudioTrack.MODE_STATIC)
                .build()
            at.write(ShortArray(n), 0, n)
            at.setLoopPoints(0, n, -1)
            at.play()
            idleTrack = at
        } catch (e: Exception) {
            idleTrack = null
        }
    }

    private fun stopIdleLoop() {
        val at = idleTrack ?: return
        idleTrack = null
        try {
            at.stop()
        } catch (e: Exception) {
        }
        try {
            at.release()
        } catch (e: Exception) {
        }
    }

    private fun makeSession(): MediaSession {
        val s = MediaSession(this, "HeyBell")
        s.setCallback(object : MediaSession.Callback() {
            override fun onMediaButtonEvent(i: Intent): Boolean {
                val ev: KeyEvent? = if (Build.VERSION.SDK_INT >= 33) {
                    i.getParcelableExtra(Intent.EXTRA_KEY_EVENT, KeyEvent::class.java)
                } else {
                    @Suppress("DEPRECATION")
                    i.getParcelableExtra(Intent.EXTRA_KEY_EVENT)
                }
                if (ev == null) return false
                if (ev.action == KeyEvent.ACTION_DOWN && ev.repeatCount == 0) {
                    Status.noteKey(
                        when (ev.keyCode) {
                            KeyEvent.KEYCODE_HEADSETHOOK -> "한 번 톡 (HEADSETHOOK)"
                            KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE -> "한 번 톡 (재생/정지)"
                            KeyEvent.KEYCODE_MEDIA_PLAY -> "재생"
                            KeyEvent.KEYCODE_MEDIA_PAUSE -> "정지"
                            KeyEvent.KEYCODE_MEDIA_NEXT -> "두 번 톡 (다음 곡)"
                            else -> "기타 키 ${ev.keyCode}"
                        }
                    )
                }
                return when (ev.keyCode) {
                    KeyEvent.KEYCODE_HEADSETHOOK, KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE,
                    KeyEvent.KEYCODE_MEDIA_PLAY, KeyEvent.KEYCODE_MEDIA_PAUSE -> {
                        if (ev.action == KeyEvent.ACTION_DOWN && ev.repeatCount == 0) onEarButton()
                        true
                    }
                    KeyEvent.KEYCODE_MEDIA_NEXT -> {
                        if (ev.action == KeyEvent.ACTION_DOWN && ev.repeatCount == 0) onTalkButton()
                        true
                    }
                    else -> false
                }
            }

            override fun onPlay() { Status.noteKey("재생 (onPlay)"); onEarButton() }
            override fun onPause() { Status.noteKey("정지 (onPause)"); onEarButton() }
            override fun onSkipToNext() { Status.noteKey("다음 곡 (onSkipToNext)"); onTalkButton() }
        }, handler)
        return s
    }

    private fun onEarButton() {
        val now = System.currentTimeMillis()
        if (now - lastBtn < 800) return   // 한 번 누름이 두 번으로 들어오는 것 방지
        lastBtn = now
        val id = armId ?: return
        if (acking) return
        val table = armTable
        val unit = armUnit
        val custom = armCustom
        val nid = armNid
        val lg = Prefs.lang(this)
        val placeLoc = if (lg == "ko") (if (custom) "${table}번" else "${table}번 $unit") else (if (custom) "$table" else "${unitLocOf[id] ?: ""} $table".trim())
        if (id.startsWith("test-")) {          // 소리 테스트: 서버에 보내지 않음
            disarm()
            nm().cancel(nid)
            speak(Tr.s(Prefs.lang(this), "earOk"))
            return
        }
        acking = true
        val app = applicationContext
        thread {
            val r = Fcm.sendAck(app, id, table, unit, custom)
            handler.post {
                acking = false
                val me = Prefs.name(app).ifEmpty { "직원" }
                when {
                    r == null -> speak(Tr.s(Prefs.lang(this), "sendFailRetry"))
                    r.isEmpty() || r == me -> {
                        claimed.add(id)
                        Status.setBy(id, me)
                        nm().cancel(nid)
                        disarm()
                        speak(Tr.s(Prefs.lang(this), "going", placeLoc))
                    }
                    else -> {
                        claimed.add(id)
                        Status.setBy(id, r)
                        nm().cancel(nid)
                        disarm()
                        speak(Tr.s(Prefs.lang(this), "already", r))
                    }
                }
                handler.removeCallbacks(stopRun)
                handler.postDelayed(stopRun, IDLE_MS)
            }
        }
    }

    // ---------------------------------------------------------------- 말하기: 이어폰에 말하면 카운터 화면에 글자로

    private val unitLocOf = LinkedHashMap<String, String>()
    private var rec: SpeechRecognizer? = null
    private var listening = false
    private var lastTalk = 0L
    private var scoUsed = false
    private val voiceTimeout = Runnable {
        endVoice()
        speak(Tr.s(Prefs.lang(this), "noHear"))
    }

    private fun onTalkButton() {
        val now = System.currentTimeMillis()
        if (now - lastTalk < 1500) return
        lastTalk = now
        if (!Prefs.earBtn(this)) return
        startVoice()
    }

    private fun startVoice() {
        if (listening) return
        if (!micFg || !micGranted(this)) {
            speak(Tr.s(Prefs.lang(this), "needApp"))
            return
        }
        if (!SpeechRecognizer.isRecognitionAvailable(this)) {
            speak(Tr.s(Prefs.lang(this), "noStt"))
            return
        }
        try {
            tts?.stop()
        } catch (e: Exception) {
        }
        pendingSpeak.clear()
        while (speaking > 0) speechDone()
        listening = true
        stopIdleLoop()   // 말하는 동안은 무음 재생을 멈춤 (음성 인식에 방해되지 않게)
        try {
            wake?.acquire(40000L)
        } catch (e: Exception) {
        }
        handler.removeCallbacks(stopRun)
        handler.postDelayed(voiceTimeout, 25000)
        tone(ToneGenerator.TONE_PROP_BEEP, 150)       // "삑": 이제 말하세요
        handler.postDelayed({
            if (!listening) return@postDelayed
            scoOn()                                   // 블루투스 이어폰 마이크로 듣기
            handler.postDelayed({ if (listening) beginRec() }, if (scoUsed) 900L else 150L)
        }, 300)
    }

    private fun beginRec() {
        try {
            val r = SpeechRecognizer.createSpeechRecognizer(this)
            rec = r
            r.setRecognitionListener(object : RecognitionListener {
                override fun onReadyForSpeech(params: Bundle?) {}
                override fun onBeginningOfSpeech() {}
                override fun onRmsChanged(rmsdB: Float) {}
                override fun onBufferReceived(buffer: ByteArray?) {}
                override fun onEndOfSpeech() {}
                override fun onPartialResults(partialResults: Bundle?) {}
                override fun onEvent(eventType: Int, params: Bundle?) {}

                override fun onError(error: Int) {
                    if (!listening) return
                    endVoice()
                    if (error == SpeechRecognizer.ERROR_NO_MATCH || error == SpeechRecognizer.ERROR_SPEECH_TIMEOUT) {
                        speak(Tr.s(Prefs.lang(this@CallService), "noHear"))
                    } else if (error == SpeechRecognizer.ERROR_NETWORK || error == SpeechRecognizer.ERROR_NETWORK_TIMEOUT) {
                        speak(Tr.s(Prefs.lang(this@CallService), "net"))
                    } else {
                        speak(Tr.s(Prefs.lang(this@CallService), "sttFail"))
                    }
                }

                override fun onResults(results: Bundle?) {
                    if (!listening) return
                    val t = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
                        ?.firstOrNull()?.trim().orEmpty()
                    endVoice()
                    if (t.isEmpty()) speak(Tr.s(Prefs.lang(this@CallService), "noHear")) else sendMsg(t)
                }
            })
            val i = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
                .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                .putExtra(RecognizerIntent.EXTRA_LANGUAGE, Tr.sttTag(Prefs.lang(this@CallService)))
                .putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1)
                .putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, false)
                .putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, 1500L)
                .putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_POSSIBLY_COMPLETE_SILENCE_LENGTH_MILLIS, 1500L)
            r.startListening(i)
        } catch (e: Exception) {
            endVoice()
            speak(Tr.s(Prefs.lang(this), "sttFail"))
        }
    }

    private fun endVoice() {
        listening = false
        handler.removeCallbacks(voiceTimeout)
        try {
            rec?.cancel()
            rec?.destroy()
        } catch (e: Exception) {
        }
        rec = null
        scoOff()
        if (micFg && Prefs.earBtn(this)) {
            idleSession()
            handler.postDelayed({ reassert() }, 1500)   // 이어폰이 통화 모드에서 돌아온 뒤 다시 한 번
            handler.postDelayed({ reassert() }, 4000)
        }
        handler.removeCallbacks(stopRun)
        handler.postDelayed(stopRun, IDLE_MS)
    }

    private fun sendMsg(text: String) {
        val my = Prefs.lang(this)
        acking = true   // 보내는 동안 서비스가 꺼지지 않게
        if (my == "ko") { postMsg(text, "ko", ""); return }
        Tr.translate(my, "ko", text) { ko -> postMsg(text, my, ko ?: "") }   // 카운터는 한국어로 보여줌
    }

    private fun postMsg(text: String, lang: String, ko: String) {
        val app = applicationContext
        thread {
            val r = Fcm.postSync(
                org.json.JSONObject().put("action", "msg").put("code", Prefs.code(app))
                    .put("by", Prefs.name(app).ifEmpty { "직원" }.take(12)).put("text", text.take(120))
                    .put("lang", lang).put("ko", ko.take(160))
                    .put("cid", Prefs.token(app))
            )
            handler.post {
                acking = false
                if (r != null && r.optBoolean("ok", false)) {
                    tone(ToneGenerator.TONE_PROP_ACK, 300)   // 보냈다는 짧은 소리 (내용은 다시 읽지 않음)
                } else {
                    speak(Tr.s(Prefs.lang(this), "sendFail"))
                }
            }
        }
    }

    private fun tone(type: Int, ms: Int) {
        try {
            val g = ToneGenerator(AudioManager.STREAM_MUSIC, 90)
            g.startTone(type, ms)
            handler.postDelayed({ g.release() }, ms + 300L)
        } catch (e: Exception) {
        }
    }

    private fun scoOn() {
        val am = getSystemService(Context.AUDIO_SERVICE) as AudioManager
        try {
            if (Build.VERSION.SDK_INT >= 31) {
                val d = am.availableCommunicationDevices.firstOrNull { it.type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO }
                if (d != null) {
                    am.mode = AudioManager.MODE_IN_COMMUNICATION
                    scoUsed = am.setCommunicationDevice(d)
                    if (!scoUsed) am.mode = AudioManager.MODE_NORMAL
                }
            } else {
                val bt = am.getDevices(AudioManager.GET_DEVICES_OUTPUTS)
                    .any { it.type == AudioDeviceInfo.TYPE_BLUETOOTH_A2DP || it.type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO }
                @Suppress("DEPRECATION")
                if (bt && am.isBluetoothScoAvailableOffCall) {
                    am.mode = AudioManager.MODE_IN_COMMUNICATION
                    am.startBluetoothSco()
                    am.isBluetoothScoOn = true
                    scoUsed = true
                }
            }
        } catch (e: Exception) {
            scoUsed = false
        }
    }

    private fun scoOff() {
        if (!scoUsed) return
        scoUsed = false
        val am = getSystemService(Context.AUDIO_SERVICE) as AudioManager
        try {
            if (Build.VERSION.SDK_INT >= 31) {
                am.clearCommunicationDevice()
            } else {
                @Suppress("DEPRECATION")
                am.isBluetoothScoOn = false
                @Suppress("DEPRECATION")
                am.stopBluetoothSco()
            }
            am.mode = AudioManager.MODE_NORMAL
        } catch (e: Exception) {
        }
    }

    // 이어폰 버튼은 '마지막으로 소리를 낸 앱'으로 가므로, 들리지 않는 아주 짧은 소리를 냄
    private fun playSilence() {
        try {
            val rate = 16000
            val n = rate / 4
            val at = AudioTrack.Builder()
                .setAudioAttributes(
                    AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_MEDIA)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                        .build()
                )
                .setAudioFormat(
                    AudioFormat.Builder()
                        .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                        .setSampleRate(rate)
                        .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
                        .build()
                )
                .setBufferSizeInBytes(n * 2)
                .setTransferMode(AudioTrack.MODE_STATIC)
                .build()
            at.write(ShortArray(n), 0, n)
            at.play()
            handler.postDelayed({
                try {
                    at.stop()
                } catch (e: Exception) {
                }
                at.release()
            }, 700)
        } catch (e: Exception) {
        }
    }

    // ---------------------------------------------------------------- 음성

    private var ttsLang = "ko"

    private fun initTts() {
        tts = TextToSpeech(applicationContext) { status ->
            handler.post {
                val t = tts
                if (status == TextToSpeech.SUCCESS && t != null) {
                    ttsLang = Prefs.lang(this@CallService)
                    val r = t.setLanguage(Tr.locale(ttsLang))
                    pickVoice(t, ttsLang)
                    t.setSpeechRate(0.85f)   // 기본 속도의 0.85배
                    t.setPitch(1.0f)
                    Status.ttsOk = !(r == TextToSpeech.LANG_MISSING_DATA ||
                        r == TextToSpeech.LANG_NOT_SUPPORTED)
                    t.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
                        override fun onStart(utteranceId: String?) {}
                        override fun onDone(utteranceId: String?) {
                            handler.post { speechDone() }
                        }

                        @Suppress("OVERRIDE_DEPRECATION")
                        override fun onError(utteranceId: String?) {
                            handler.post { speechDone() }
                        }
                    })
                    ttsReady = true
                    val list = ArrayList(pendingSpeak)
                    pendingSpeak.clear()
                    list.forEach { speak(it) }
                } else {
                    Status.ttsOk = false
                }
            }
        }
    }

    // 폰에 있는 한국어 목소리 중 가장 자연스러운(품질 높은) 것을 고름. 같은 품질이면 인터넷이 필요 없는 것
    private fun pickVoice(t: TextToSpeech, lang: String) {
        try {
            val best = t.voices
                ?.filter {
                    it.locale.language == lang &&
                        !it.features.contains(TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED)
                }
                ?.maxWithOrNull(compareBy({ it.quality }, { if (it.isNetworkConnectionRequired) 0 else 1 }))
            if (best != null) t.voice = best
        } catch (e: Exception) {
        }
    }

    private fun speak(text: String, lang: String = Prefs.lang(this)) {
        if (listening) return
        val t = tts
        if (t == null || !ttsReady) {
            pendingSpeak.add(text)
            return
        }
        val attrs = AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_MEDIA)
            .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
            .build()
        t.setAudioAttributes(attrs)
        if (lang != ttsLang && speaking == 0) {
            ttsLang = lang
            try {
                t.setLanguage(Tr.locale(lang))
                pickVoice(t, lang)
            } catch (e: Exception) {
            }
        }
        if (speaking == 0) {
            // 음악을 듣던 중이면 잠깐 소리를 줄이고 음성을 들려줌
            val am = getSystemService(Context.AUDIO_SERVICE) as AudioManager
            val req = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK)
                .setAudioAttributes(attrs)
                .build()
            focusReq = req
            am.requestAudioFocus(req)
        }
        speaking++
        val r = t.speak(text, TextToSpeech.QUEUE_ADD, null, "u" + System.nanoTime())
        if (r != TextToSpeech.SUCCESS) speechDone()
    }

    private fun speechDone() {
        if (speaking > 0) speaking--
        if (speaking == 0) {
            focusReq?.let {
                (getSystemService(Context.AUDIO_SERVICE) as AudioManager).abandonAudioFocusRequest(it)
            }
            focusReq = null
            if (armId != null) playSilence()   // 음성이 끝난 뒤에도 이어폰 버튼이 이 앱으로 오게
        }
    }
}
