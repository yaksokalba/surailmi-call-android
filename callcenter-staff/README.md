# 콜센터 직원 앱

AI 전화(콜센터)가 통화 내용을 문자로 정리해 보내면 받는 직원용 앱.

- 투숙객 요청: 직원 한 명이라도 '확인'을 누를 때까지 진동·소리 반복 (최대 10분), 누가 확인했는지 모두에게 표시
- 예약 성사·문의: 한 번만 울림
- 헤이콜(Hey Bell)과 같은 Supabase 프로젝트, 같은 매장 코드 사용. 헤이콜 앱과는 별개 앱(패키지 kr.callcenter.staff)
- 푸시를 쓰려면 Firebase 프로젝트 hey-call 에 Android 앱(kr.callcenter.staff)을 추가하고 받은 google-services.json 을 `callcenter-staff/app/` 에 넣어야 함
- APK: GitHub Actions 'Build 콜센터 직원 앱' 결과의 callcenter-staff-apk
