package kr.surailmi.call

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.net.ConnectivityManager
import android.net.Network
import android.net.wifi.WifiManager
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import androidx.core.app.NotificationCompat
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONArray
import org.json.JSONObject
import java.util.Locale
import java.util.concurrent.TimeUnit

/**
 * 화면이 꺼져 있어도 계속 떠 있으면서 호출을 기다리는 서비스.
 * Supabase Realtime(웹소켓)에 접속해 있다가 "call" 신호가 오면
 * 알림 + 진동 + 한국어 음성("N번 테이블 치워주세요")으로 알려준다.
 */
class CallService : Service() {

    companion object {
        const val ACTION_START = "kr.surailmi.call.START"
        const val ACTION_ACK = "kr.surailmi.call.ACK"
        const val ACTION_TEST = "kr.surailmi.call.TEST"
        const val ACTION_FCM = "kr.surailmi.call.FCM"
        const val CH_LISTEN = "listen"
        const val CH_CALL = "call_v1"
        const val ID_FG = 1
    }

    private val handler = Handler(Looper.getMainLooper())
    private lateinit var client: OkHttpClient
    private var ws: WebSocket? = null
    private var running = false
    private var connected = false
    private var retry = 0
    private var ref = 1
    private var lastActivity = 0L
    private var topic = ""

    private var tts: TextToSpeech? = null
    private var ttsReady = false
    private val pendingSpeak = ArrayList<String>()
    private var speaking = 0
    private var focusReq: AudioFocusRequest? = null

    private var wake: PowerManager.WakeLock? = null
    private var wifi: WifiManager.WifiLock? = null
    private var netCb: ConnectivityManager.NetworkCallback? = null

    private val seen = LinkedHashSet<String>()
    private val notifOf = HashMap<String, Int>()
    private val tableOf = HashMap<String, Int>()
    private val unitOf = HashMap<String, String>()
    private val customOf = LinkedHashSet<String>()
    private val claimed = LinkedHashSet<String>()      // 이미 누군가 먼저 "제가 갈게요"를 누른 호출
    private val myCid = java.util.UUID.randomUUID().toString().take(8)

    private val reconnectRun = Runnable { connect() }

    private val watchdog = object : Runnable {
        override fun run() {
            if (!running) return
            val w = ws
            if (w == null) {
                connect()
            } else if (connected && SystemClock.elapsedRealtime() - lastActivity > 75000) {
                down()
            } else {
                val hb = JSONObject()
                    .put("topic", "phoenix")
                    .put("event", "heartbeat")
                    .put("payload", JSONObject())
                    .put("ref", nextRef())
                w.send(hb.toString())
            }
            handler.postDelayed(this, 25000)
        }
    }

    // ---------------------------------------------------------------- 생명주기

    override fun onCreate() {
        super.onCreate()
        client = OkHttpClient.Builder().readTimeout(0, TimeUnit.MILLISECONDS).build()
        createChannels()
        initTts()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        // startForegroundService로 시작된 서비스는 5초 안에 반드시 startForeground를 불러야 함
        startFg(Status.text)
        if (!Prefs.enabled(this) || Prefs.code(this).isEmpty()) {
            stopSelf()
            return START_NOT_STICKY
        }

        val act = intent?.action
        if (act == ACTION_ACK) {
            val id = intent?.getStringExtra("id") ?: ""
            val nid = intent?.getIntExtra("nid", 0) ?: 0
            if (id.isNotEmpty()) sendAck(id)
            if (nid != 0) nm().cancel(nid)
        } else if (act == ACTION_FCM) {
            // 구글 푸시로 도착한 호출 (실시간 연결로 이미 받은 호출이면 id가 같아서 무시됨)
            val o = JSONObject()
                .put("id", intent?.getStringExtra("id") ?: "")
                .put("table", intent?.getIntExtra("table", 0) ?: 0)
                .put("text", intent?.getStringExtra("text") ?: "")
                .put("unit", intent?.getStringExtra("unit") ?: "")
                .put("say", intent?.getStringExtra("say") ?: "")
                .put("custom", intent?.getBooleanExtra("custom", false) ?: false)
            onCall(o)
        } else if (act == ACTION_TEST) {
            announce("test-" + System.currentTimeMillis(), 1, Config.CALL_TEXT, "테이블")
        }

        if (!running) startListening()
        return START_STICKY
    }

    override fun onDestroy() {
        running = false
        connected = false
        handler.removeCallbacksAndMessages(null)
        ws?.cancel()
        ws = null
        try {
            netCb?.let {
                (getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager)
                    .unregisterNetworkCallback(it)
            }
        } catch (e: Exception) {
        }
        try {
            wake?.let { if (it.isHeld) it.release() }
        } catch (e: Exception) {
        }
        try {
            wifi?.let { if (it.isHeld) it.release() }
        } catch (e: Exception) {
        }
        tts?.shutdown()
        tts = null
        Status.text = "중지됨"
        super.onDestroy()
    }

    // ---------------------------------------------------------------- 알림 채널/상시 알림

    private fun nm() = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager

    private fun createChannels() {
        val m = nm()
        m.createNotificationChannel(
            NotificationChannel(CH_LISTEN, "호출 대기", NotificationManager.IMPORTANCE_LOW)
        )
        val c = NotificationChannel(CH_CALL, "Hey Bell 호출", NotificationManager.IMPORTANCE_HIGH)
        c.enableVibration(true)
        c.vibrationPattern = longArrayOf(0, 300, 150, 300)
        m.createNotificationChannel(c)
    }

    private fun ongoing(text: String): Notification {
        val pi = PendingIntent.getActivity(
            this, 0, Intent(this, MainActivity::class.java),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )
        return NotificationCompat.Builder(this, CH_LISTEN)
            .setSmallIcon(R.drawable.ic_stat)
            .setContentTitle("Hey Bell 호출 대기 중")
            .setContentText(text)
            .setOngoing(true)
            .setContentIntent(pi)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .build()
    }

    private fun startFg(text: String) {
        val n = ongoing(text)
        if (Build.VERSION.SDK_INT >= 34) {
            startForeground(ID_FG, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
        } else {
            startForeground(ID_FG, n)
        }
    }

    private fun updateFg(text: String) {
        Status.text = text
        nm().notify(ID_FG, ongoing(text))
    }

    // ---------------------------------------------------------------- 연결 유지

    private fun startListening() {
        running = true
        try {
            val pm = getSystemService(Context.POWER_SERVICE) as PowerManager
            wake = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "surailmi:call").apply {
                setReferenceCounted(false)
                acquire()
            }
        } catch (e: Exception) {
        }
        try {
            val wm = applicationContext.getSystemService(Context.WIFI_SERVICE) as WifiManager
            wifi = wm.createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "surailmi:wifi").apply {
                setReferenceCounted(false)
                acquire()
            }
        } catch (e: Exception) {
        }
        registerNet()
        connect()
        handler.postDelayed(watchdog, 25000)
    }

    private fun registerNet() {
        try {
            val cm = getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
            val cb = object : ConnectivityManager.NetworkCallback() {
                override fun onAvailable(network: Network) {
                    handler.post { if (running && !connected) connect() }
                }
            }
            cm.registerDefaultNetworkCallback(cb)
            netCb = cb
        } catch (e: Exception) {
        }
    }

    private fun nextRef(): String = (ref++).toString()

    private fun connect() {
        if (!running) return
        handler.removeCallbacks(reconnectRun)
        ws?.cancel()
        ws = null
        connected = false
        topic = "realtime:call:" + Prefs.code(this)
        updateFg("연결 중…")

        val url = "wss://${Config.HOST}/realtime/v1/websocket?apikey=${Config.KEY}&vsn=1.0.0"
        val listener = object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                handler.post { if (webSocket === ws) onOpened(webSocket) }
            }

            override fun onMessage(webSocket: WebSocket, text: String) {
                handler.post { if (webSocket === ws) onMsg(text) }
            }

            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                handler.post { if (webSocket === ws) down() }
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                handler.post { if (webSocket === ws) down() }
            }
        }
        ws = client.newWebSocket(Request.Builder().url(url).build(), listener)
    }

    private var tracked = false

    private fun onOpened(s: WebSocket) {
        tracked = false
        lastActivity = SystemClock.elapsedRealtime()
        val cfg = JSONObject()
            .put("broadcast", JSONObject().put("self", true))
            .put("presence", JSONObject().put("key", myCid).put("enabled", true))
            .put("postgres_changes", JSONArray())
        val payload = JSONObject().put("config", cfg).put("access_token", Config.KEY)
        val join = JSONObject()
            .put("topic", topic)
            .put("event", "phx_join")
            .put("payload", payload)
            .put("ref", nextRef())
        s.send(join.toString())
    }

    private fun onMsg(text: String) {
        lastActivity = SystemClock.elapsedRealtime()
        val o = try {
            JSONObject(text)
        } catch (e: Exception) {
            return
        }
        when (o.optString("event")) {
            "phx_reply" -> {
                if (o.optString("topic") == topic) {
                    val st = o.optJSONObject("payload")?.optString("status")
                    if (st == "ok") {
                        connected = true
                        retry = 0
                        if (!tracked) {
                            tracked = true
                            sendTrack()
                        }
                        updateFg("연결됨 – 호출을 기다리는 중")
                    } else {
                        updateFg("연결 거부됨 – 다시 시도 중")
                        down()
                    }
                }
            }
            "phx_error", "phx_close" -> {
                if (o.optString("topic") == topic) down()
            }
            "broadcast" -> {
                val p = o.optJSONObject("payload") ?: return
                val inner = p.optJSONObject("payload") ?: return
                when (p.optString("event")) {
                    "call" -> onCall(inner)
                    "ack" -> onAck(inner)
                }
            }
        }
    }

    private fun down() {
        connected = false
        ws?.cancel()
        ws = null
        if (!running) return
        updateFg("연결 끊김 – 다시 연결 중…")
        val delay = minOf(30000L, 1000L shl minOf(retry, 5))
        retry++
        handler.removeCallbacks(reconnectRun)
        handler.postDelayed(reconnectRun, delay)
    }

    // ---------------------------------------------------------------- 호출 처리

    private fun onCall(p: JSONObject) {
        val id = p.optString("id")
        val table = p.optInt("table", 0)
        if (id.isEmpty() || table < 1 || table > 99) return
        val to = p.optString("to")
        if (to.isNotEmpty() && to != myCid) return   // 다른 직원에게 지정된 호출은 듣지 않음
        if (!seen.add(id)) return
        if (seen.size > 100) {
            val it = seen.iterator()
            it.next()
            it.remove()
        }
        // 호출 문구는 카운터가 신호에 담아 보냄 (가게별로 다를 수 있음)
        val text = p.optString("text").trim().take(20).ifEmpty { Config.CALL_TEXT }
        val unit = p.optString("unit").trim().take(8).ifEmpty { "테이블" }
        val say = p.optString("say").trim().take(52)
        val custom = p.optBoolean("custom", false)
        announce(id, table, text, unit, say, custom)
    }

    private fun onAck(p: JSONObject) {
        val id = p.optString("id")
        if (id.isEmpty()) return
        if (!claimed.add(id)) return                  // 먼저 누른 사람만 인정, 나중 신호는 무시
        Status.setBy(id, p.optString("by").trim().take(12).ifEmpty { "직원" })
        if (claimed.size > 100) {
            val it = claimed.iterator()
            it.next()
            it.remove()
        }
        val nid = notifOf.remove(id)
        if (nid != null) nm().cancel(nid)

        val cid = p.optString("cid")
        if (cid.isNotEmpty() && cid == myCid) return  // 내가 먼저 눌렀으면 내 폰에선 말하지 않음
        val by = p.optString("by").trim().take(12).ifEmpty { "직원" }
        val table = p.optInt("table", 0).let { if (it > 0) it else (tableOf[id] ?: 0) }
        val unit = p.optString("unit").trim().take(8).ifEmpty { unitOf[id] ?: "테이블" }
        val custom = p.optBoolean("custom", false) || customOf.contains(id)
        // 다른 직원이 먼저 눌렀을 때만 음성 안내 (눌렀다가 진 사람도 들음)
        speak(
            if (table <= 0) "$by 갑니다"
            else if (custom) "$by ${table}번 갑니다"
            else "$by ${table}번 $unit 갑니다"
        )
    }

    // 카운터에 내 이름이 뜨도록 입장 신호(presence)를 보냄
    private fun sendTrack() {
        val name = Prefs.name(this).ifEmpty { "직원" }.take(12)
        val inner = JSONObject().put("cid", myCid).put("name", name).put("role", "staff")
        val p = JSONObject().put("type", "presence").put("event", "track").put("payload", inner)
        val msg = JSONObject()
            .put("topic", topic)
            .put("event", "presence")
            .put("payload", p)
            .put("ref", nextRef())
        ws?.send(msg.toString())
    }

    private fun sendAck(id: String) {
        val name = Prefs.name(this).ifEmpty { "직원" }
        val inner = JSONObject().put("id", id).put("by", name).put("cid", myCid)
        tableOf[id]?.let { inner.put("table", it) }
        unitOf[id]?.let { inner.put("unit", it) }
        if (customOf.contains(id)) inner.put("custom", true)
        val p = JSONObject().put("type", "broadcast").put("event", "ack").put("payload", inner)
        val msg = JSONObject()
            .put("topic", topic)
            .put("event", "broadcast")
            .put("payload", p)
            .put("ref", nextRef())
        ws?.send(msg.toString())
    }

    private fun announce(id: String, table: Int, text: String, unit: String, say: String = "", custom: Boolean = false) {
        val nid = 1000 + table
        notifOf[id] = nid
        tableOf[id] = table
        unitOf[id] = unit
        if (custom) customOf.add(id)
        if (customOf.size > 100) customOf.remove(customOf.first())
        val line = say.ifEmpty { "${table}번 ${unit} ${text}" }
        if (unitOf.size > 100) unitOf.remove(unitOf.keys.first())
        if (tableOf.size > 100) tableOf.remove(tableOf.keys.first())

        val open = PendingIntent.getActivity(
            this, 0, Intent(this, MainActivity::class.java),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )
        val ackIntent = Intent(this, CallService::class.java)
            .setAction(ACTION_ACK)
            .putExtra("id", id)
            .putExtra("nid", nid)
        val ack = PendingIntent.getService(
            this, nid, ackIntent,
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )
        val n = NotificationCompat.Builder(this, CH_CALL)
            .setSmallIcon(R.drawable.ic_stat)
            .setContentTitle(if (custom) "${table}번 호출" else "${table}번 ${unit}")
            .setContentText(if (custom) line else text)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .setAutoCancel(true)
            .setTimeoutAfter(120000)
            .setContentIntent(open)
            .addAction(0, "제가 갈게요", ack)
            .setWhen(System.currentTimeMillis())
            .build()
        nm().notify(nid, n)
        Status.addCall(CallItem(id, table, line, System.currentTimeMillis()))

        // 알림음이 먼저 울린 뒤 음성
        handler.postDelayed({ speak(line) }, 700)
    }

    // ---------------------------------------------------------------- 음성

    private fun initTts() {
        tts = TextToSpeech(applicationContext) { status ->
            handler.post {
                val t = tts
                if (status == TextToSpeech.SUCCESS && t != null) {
                    val r = t.setLanguage(Locale.KOREAN)
                    t.setSpeechRate(0.85f)   // 기본 속도의 0.85배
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

    private fun speak(text: String) {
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
        }
    }
}
