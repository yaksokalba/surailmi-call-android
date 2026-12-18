package kr.surailmi.call

/** 은행 입금 문자에서 입금액과 이름 후보만 뽑는다 (계좌번호·잔액·원문은 서버로 보내지 않음) */
object DepositParser {
    class Dep(val amount: Long, val names: List<String>)

    private val NEG = listOf("출금", "취소", "결제", "승인", "대출", "이자", "광고", "인증", "해지", "자동이체", "카드")
    private val STOP = setOf(
        "입금", "출금", "잔액", "입금액", "입금자", "입출금", "님", "원", "계좌", "번호", "은행", "이체", "전자금융", "거래", "타행", "당행",
        "신한", "국민", "농협", "우리", "하나", "기업", "카카오뱅크", "케이뱅크", "토스뱅크", "새마을", "우체국", "수협", "부산", "대구", "광주", "전북", "경남", "제주",
        "Web발신", "국외발신", "KB", "NH", "IBK", "SC", "web", "KEB", "발신"
    )
    private val AMT_AFTER = Regex("입금\\s*:?\\s*([0-9][0-9,]*)")
    private val AMT_BEFORE = Regex("([0-9][0-9,]*)\\s*원[을를]?\\s*입금")
    private val NUM_TOKEN = Regex("^(\\d{1,3}(,\\d{3})+|\\d{4,9})$")
    private val WORD = Regex("[가-힣A-Za-z]{2,12}")

    fun parse(text: String): Dep? {
        val t = text.replace('\n', ' ').replace('\r', ' ')
        if (!t.contains("입금")) return null
        if (NEG.any { t.contains(it) }) return null
        val head = t.substringBefore("잔액")
        var amtStr: String? = AMT_AFTER.find(head)?.groupValues?.get(1) ?: AMT_BEFORE.find(head)?.groupValues?.get(1)
        if (amtStr == null) {
            for (tok in head.split(Regex("\\s+"))) {
                val c = tok.removeSuffix("원")
                if (c.contains('*') || c.contains('-') || c.contains(':') || c.contains('/')) continue
                if (NUM_TOKEN.matches(c)) { amtStr = c; break }
            }
        }
        val amount = amtStr?.replace(",", "")?.toLongOrNull() ?: return null
        if (amount < 1000) return null
        val names = ArrayList<String>()
        for (m in WORD.findAll(t)) {
            var w = m.value
            if (w.endsWith("요") || w.endsWith("다")) continue
            for (suf in listOf("님이", "님께", "님")) if (w.length > suf.length + 1 && w.endsWith(suf)) { w = w.removeSuffix(suf); break }
            if (w == "원을" || w == "원이" || w.startsWith("입금")) continue
            if (STOP.any { it.equals(w, ignoreCase = true) }) continue
            if (STOP.any { w.startsWith(it) && it.length >= 2 && w.length - it.length <= 1 }) continue
            if (!names.contains(w)) names.add(w)
            if (names.size >= 8) break
        }
        return Dep(amount, names)
    }
}
