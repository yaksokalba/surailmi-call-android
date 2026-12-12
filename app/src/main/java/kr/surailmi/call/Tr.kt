package kr.surailmi.call

import com.google.mlkit.nl.translate.TranslateLanguage
import com.google.mlkit.nl.translate.Translation
import com.google.mlkit.nl.translate.TranslatorOptions
import com.google.mlkit.common.model.DownloadConditions
import java.util.Locale

/** 직원 언어 목록, 번역(폰 안에서 처리), 앱 고정 문구 */
object Tr {
    val LANGS = listOf("ko", "vi", "en")
    fun label(l: String) = when (l) {
        "vi" -> "Tiếng Việt (베트남어)"
        "en" -> "English (영어)"
        else -> "한국어"
    }

    fun locale(l: String): Locale = when (l) {
        "vi" -> Locale("vi", "VN")
        "en" -> Locale.US
        else -> Locale.KOREA
    }

    fun sttTag(l: String) = when (l) {
        "vi" -> "vi-VN"
        "en" -> "en-US"
        else -> "ko-KR"
    }

    private fun mk(l: String) = when (l) {
        "vi" -> TranslateLanguage.VIETNAMESE
        "en" -> TranslateLanguage.ENGLISH
        else -> TranslateLanguage.KOREAN
    }

    /** 번역. 모델이 없거나 실패하면 null (인터넷 없이 폰 안에서 처리) */
    fun translate(from: String, to: String, text: String, cb: (String?) -> Unit) {
        if (from == to || text.isBlank()) { cb(text); return }
        try {
            val t = Translation.getClient(
                TranslatorOptions.Builder().setSourceLanguage(mk(from)).setTargetLanguage(mk(to)).build()
            )
            t.translate(text)
                .addOnSuccessListener { r -> t.close(); cb(r) }
                .addOnFailureListener { t.close(); cb(null) }
        } catch (e: Exception) {
            cb(null)
        }
    }

    /** 번역 모델 내려받기 (한국어 + 내 언어). 와이파이에서 하세요 (언어당 약 30MB) */
    fun download(lang: String, cb: (Boolean) -> Unit) {
        if (lang == "ko") { cb(true); return }
        var left = 2
        var ok = true
        fun one(a: String, b: String) {
            try {
                val t = Translation.getClient(
                    TranslatorOptions.Builder().setSourceLanguage(mk(a)).setTargetLanguage(mk(b)).build()
                )
                t.downloadModelIfNeeded(DownloadConditions.Builder().build())
                    .addOnSuccessListener { t.close(); if (--left == 0) cb(ok) }
                    .addOnFailureListener { t.close(); ok = false; if (--left == 0) cb(false) }
            } catch (e: Exception) {
                ok = false
                if (--left == 0) cb(false)
            }
        }
        one("ko", lang)
        one(lang, "ko")
    }

    private val S = mapOf(
        "earOk" to mapOf("ko" to "이어폰 버튼 확인됐습니다", "vi" to "Đã xác nhận nút tai nghe", "en" to "Earbud button confirmed"),
        "sendFailRetry" to mapOf("ko" to "전송 실패. 다시 눌러 주세요", "vi" to "Gửi thất bại. Hãy bấm lại", "en" to "Send failed. Press again"),
        "sendFail" to mapOf("ko" to "전송 실패", "vi" to "Gửi thất bại", "en" to "Send failed"),
        "going" to mapOf("ko" to "확인. %s 갑니다", "vi" to "Đã nhận. Tôi đi %s", "en" to "Got it. Going to %s"),
        "already" to mapOf("ko" to "%s 님이 이미 갑니다", "vi" to "%s đã đi rồi", "en" to "%s is already going"),
        "byGo" to mapOf("ko" to "%s 갑니다", "vi" to "%s đi", "en" to "%s is going"),
        "byGoPlace" to mapOf("ko" to "%s %s 갑니다", "vi" to "%s đi %s", "en" to "%s is going to %s"),
        "noHear" to mapOf("ko" to "못 알아들었어요. 다시 해 주세요", "vi" to "Không nghe rõ. Hãy nói lại", "en" to "Didn't catch that. Please say it again"),
        "net" to mapOf("ko" to "인터넷 연결을 확인해 주세요", "vi" to "Hãy kiểm tra kết nối mạng", "en" to "Check your internet connection"),
        "sttFail" to mapOf("ko" to "음성 인식에 실패했어요", "vi" to "Nhận dạng giọng nói thất bại", "en" to "Speech recognition failed"),
        "needApp" to mapOf("ko" to "말하기를 쓰려면 앱을 한 번 열어 주세요", "vi" to "Hãy mở ứng dụng một lần để dùng chức năng nói", "en" to "Open the app once to use talk"),
        "noStt" to mapOf("ko" to "이 폰에서는 음성 인식을 쓸 수 없습니다", "vi" to "Điện thoại này không hỗ trợ nhận dạng giọng nói", "en" to "Speech recognition isn't available on this phone"),
        "table" to mapOf("ko" to "번", "vi" to "số ", "en" to " "),
        "person" to mapOf("ko" to "님", "vi" to "", "en" to "")
    )

    fun s(lang: String, key: String, vararg a: Any): String {
        val m = S[key] ?: return key
        val f = m[lang] ?: m["ko"] ?: key
        return if (a.isEmpty()) f else String.format(f, *a)
    }
}
