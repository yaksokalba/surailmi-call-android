/* 수라일미 호출 - 알림 수신용 서비스 워커 */
self.addEventListener('install', function(){ self.skipWaiting(); });
self.addEventListener('activate', function(e){ e.waitUntil(self.clients.claim()); });

self.addEventListener('push', function(e){
  var d = {};
  try{ d = e.data ? e.data.json() : {}; }catch(_){}
  var table = d.table;
  var title = d.title || '수라일미 호출';
  var body = d.body || (table ? table + '번 테이블 치워주세요' : '호출이 왔습니다');

  e.waitUntil((async function(){
    // 앱이 열려 있으면 음성 안내도 할 수 있게 전달 (실시간 연결이 끊긴 경우 대비)
    var list = await self.clients.matchAll({ type:'window', includeUncontrolled:true });
    list.forEach(function(c){ try{ c.postMessage({ type:'call', payload:d }); }catch(_){} });
    // iOS는 푸시마다 알림 표시가 필수라서 항상 표시
    await self.registration.showNotification(title, {
      body: body,
      tag: 'call-' + (d.id || Date.now()),
      renotify: true,
      requireInteraction: true,
      vibrate: [300, 150, 300],
      icon: 'icon-192.png',
      badge: 'icon-192.png',
      data: { url: './' }
    });
  })());
});

self.addEventListener('notificationclick', function(e){
  e.notification.close();
  e.waitUntil((async function(){
    var list = await self.clients.matchAll({ type:'window', includeUncontrolled:true });
    for(var i=0;i<list.length;i++){ if('focus' in list[i]) return list[i].focus(); }
    return self.clients.openWindow('./');
  })());
});
