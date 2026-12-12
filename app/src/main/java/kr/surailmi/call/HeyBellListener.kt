package kr.surailmi.call

import android.service.notification.NotificationListenerService

/**
 * 알림 접근 권한을 받기 위한 빈 서비스. 이 권한이 있으면 다른 앱이 미디어(이어폰 버튼)를 가져가는 순간을
 * CallService가 알아채고 바로 되찾을 수 있음. 알림 내용은 읽지 않음.
 */
class HeyBellListener : NotificationListenerService()
