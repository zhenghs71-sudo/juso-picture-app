/* ============================================================
   sw.js  –  서비스 워커 (PWA 오프라인 지원)

   캐시 전략: Cache-First (앱 파일) + Network-Only (외부 API)
   버전 올릴 때: CACHE_VER 문자열을 바꾸면 기존 캐시 자동 삭제
   ============================================================ */

const CACHE_VER  = 'field-photo-v1';
const APP_ASSETS = [
  './',
  './index.html',
  './style.css',
  './app.js',
  './manifest.json'
  // icon.png 는 있을 경우에만 캐시됨 (없어도 오류 없음)
];

/* ── 설치: 앱 파일 사전 캐시 ── */
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_VER).then((cache) =>
      // addAll 은 하나라도 실패하면 전체 실패 → 중요 파일만 포함
      cache.addAll(APP_ASSETS)
    )
  );
  // 구버전 SW 를 기다리지 않고 즉시 활성화
  self.skipWaiting();
});

/* ── 활성화: 구버전 캐시 정리 ── */
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((key) => key !== CACHE_VER) // 현재 버전 제외
          .map((key) => caches.delete(key))
      )
    )
  );
  // 새 SW 가 즉시 모든 탭 제어
  self.clients.claim();
});

/* ── 요청 처리 ── */
self.addEventListener('fetch', (event) => {
  const url = event.request.url;

  /* Nominatim API 등 외부 네트워크 요청은 SW 를 거치지 않음
     (오프라인 시 API 실패는 앱에서 처리) */
  if (
    url.includes('nominatim.openstreetmap.org') ||
    !url.startsWith(self.location.origin)
  ) {
    return; // 브라우저 기본 동작으로 위임
  }

  /* 앱 파일: 캐시 우선, 없으면 네트워크 → 캐시 업데이트 */
  event.respondWith(
    caches.match(event.request).then((cached) => {
      if (cached) return cached;

      return fetch(event.request).then((response) => {
        // 정상 응답만 캐시 저장 (오류 응답 제외)
        if (response && response.status === 200) {
          const toCache = response.clone();
          caches.open(CACHE_VER).then((cache) =>
            cache.put(event.request, toCache)
          );
        }
        return response;
      });
    })
  );
});
