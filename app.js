/* ============================================================
   app.js  –  현장사진 주소표시 앱 (메인 로직)

   흐름:
   1) 사진 선택(카메라 / 갤러리)
   2) GPS 좌표 획득 (Geolocation API)
   3) 좌표 → 주소 변환 (OpenStreetMap Nominatim)
   4) Canvas 에 이미지 + 하단 오버레이 합성
   5) Web Share API(iOS) 또는 다운로드로 저장

   ※ HTTPS 필수: Geolocation API 는 반드시 HTTPS 환경에서 동작합니다.
      → GitHub Pages / Netlify 등 무료 HTTPS 호스팅을 이용하세요.
   ============================================================ */

'use strict';

/* ────────────────────────────────────
   전역 상태
   ──────────────────────────────────── */
let g_photo    = null;   // 원본 Image 객체
let g_location = null;   // { lat, lon, accuracy }
let g_address  = null;   // 변환된 주소 문자열
let g_datetime = null;   // 촬영 시각 Date 객체

/* ────────────────────────────────────
   DOM 참조 (initDOM 에서 한꺼번에 초기화)
   ──────────────────────────────────── */
const el = {};

/* ============================================================
   앱 시작점
   ============================================================ */
document.addEventListener('DOMContentLoaded', () => {
  initDOM();
  bindEvents();
  registerSW();
});

/* ────────────────────────────────────
   DOM 요소 한 번에 수집
   ──────────────────────────────────── */
function initDOM() {
  el.status        = document.getElementById('status');
  el.captureSection= document.getElementById('captureSection');
  el.previewSection= document.getElementById('previewSection');
  el.captureBtn    = document.getElementById('captureBtn');
  el.galleryBtn    = document.getElementById('galleryBtn');
  el.cameraInput   = document.getElementById('cameraInput');
  el.galleryInput  = document.getElementById('galleryInput');
  el.canvas        = document.getElementById('photoCanvas');
  el.saveBtn       = document.getElementById('saveBtn');
  el.retakeBtn     = document.getElementById('retakeBtn');
  el.loadingOverlay= document.getElementById('loadingOverlay');
  el.loadingText   = document.getElementById('loadingText');
  el.infoDate      = document.getElementById('infoDate');
  el.infoAddress   = document.getElementById('infoAddress');
  el.infoCoords    = document.getElementById('infoCoords');
}

/* ────────────────────────────────────
   이벤트 리스너 등록
   ──────────────────────────────────── */
function bindEvents() {
  // 버튼 → hidden input 클릭 위임
  el.captureBtn.addEventListener('click', () => el.cameraInput.click());
  el.galleryBtn.addEventListener('click', () => el.galleryInput.click());

  // 파일 선택됐을 때 동일 핸들러로 처리
  el.cameraInput.addEventListener('change', onPhotoSelected);
  el.galleryInput.addEventListener('change', onPhotoSelected);

  el.saveBtn.addEventListener('click', onSave);
  el.retakeBtn.addEventListener('click', resetApp);
}

/* ============================================================
   사진 선택 처리  (카메라 / 갤러리 공통)
   ============================================================ */
async function onPhotoSelected(e) {
  const file = e.target.files[0];
  if (!file) return;

  // 같은 파일을 다시 선택할 수 있도록 value 초기화
  e.target.value = '';

  showLoading('사진 불러오는 중...');
  setStatus('info', '📍 위치 정보를 가져오는 중...');

  try {
    // 사진 로딩과 위치 조회를 동시에 시작 (Promise.allSettled 로 하나 실패해도 계속)
    const [imgResult, locResult] = await Promise.allSettled([
      loadImage(file),
      fetchLocation()
    ]);

    /* 이미지 로딩 실패는 치명적 오류 */
    if (imgResult.status === 'rejected') {
      throw new Error('사진을 불러오지 못했습니다: ' + imgResult.reason.message);
    }

    g_photo    = imgResult.value;
    g_datetime = new Date();

    /* 위치 실패는 비치명적 → 오버레이에 좌표/주소 없이 표시 */
    if (locResult.status === 'fulfilled') {
      g_location = locResult.value.coords;
      g_address  = locResult.value.address;   // 주소 변환 실패 시 null
    } else {
      g_location = null;
      g_address  = null;
      console.warn('[위치 오류]', locResult.reason?.message);
    }

    // Canvas 에 합성
    showLoading('사진에 정보를 넣는 중...');
    renderCanvas(g_photo, g_datetime, g_location, g_address);

    // 화면 아래 정보 박스 업데이트
    updateInfoBox(g_datetime, g_location, g_address);

    // 미리보기 섹션 표시
    showPreview();
    setStatus('success', '✅ 완료! 저장/공유 버튼을 눌러 사진을 저장하세요.');

  } catch (err) {
    console.error('[onPhotoSelected]', err);
    setStatus('error', '❌ 오류: ' + err.message);
  } finally {
    hideLoading();
  }
}

/* ============================================================
   이미지 로딩  (File → HTMLImageElement)
   ============================================================ */
function loadImage(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (e) => {
      const img = new Image();
      img.onload  = () => resolve(img);
      img.onerror = () => reject(new Error('이미지 디코딩 실패'));
      img.src = e.target.result;
    };
    reader.onerror = () => reject(new Error('파일 읽기 실패'));
    reader.readAsDataURL(file);
  });
}

/* ============================================================
   위치 정보  (GPS 좌표 + 주소 변환)
   ============================================================ */

/**
 * GPS 좌표를 얻고 → 주소로 변환해 반환
 * 주소 변환만 실패해도 좌표는 반환함
 */
async function fetchLocation() {
  const coords = await getGPS();

  let address = null;
  try {
    showLoading('주소를 확인하는 중...');
    address = await reverseGeocode(coords.lat, coords.lon);
  } catch (err) {
    // 주소 변환 실패 → 좌표만 표시
    console.warn('[역지오코딩 실패]', err.message);
  }

  return { coords, address };
}

/**
 * Geolocation API 로 현재 GPS 좌표 반환
 * @returns {Promise<{lat:number, lon:number, accuracy:number}>}
 */
function getGPS() {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) {
      reject(new Error('이 기기는 위치 서비스를 지원하지 않습니다.'));
      return;
    }

    navigator.geolocation.getCurrentPosition(
      (pos) => resolve({
        lat:      pos.coords.latitude,
        lon:      pos.coords.longitude,
        accuracy: pos.coords.accuracy   // 정확도 (미터)
      }),
      (err) => {
        // 오류 코드별 한국어 안내
        const msgs = {
          1: '위치 권한이 거부되었습니다.\nSafari 설정 → 개인 정보 보호 → 위치 서비스에서 허용해 주세요.',
          2: '현재 위치를 가져올 수 없습니다. GPS 신호를 확인해 주세요.',
          3: 'GPS 신호 대기 시간이 초과되었습니다.'
        };
        reject(new Error(msgs[err.code] || '위치 정보 오류'));
      },
      {
        enableHighAccuracy: true,   // GPS 하드웨어 사용 요청
        timeout:           15000,   // 15초 대기
        maximumAge:        30000    // 30초 이내 캐시된 위치 허용
      }
    );
  });
}

/**
 * OpenStreetMap Nominatim 역지오코딩
 * @param {number} lat
 * @param {number} lon
 * @returns {Promise<string>} 한국어 주소 문자열
 */
async function reverseGeocode(lat, lon) {
  // accept-language=ko → 한국어 응답 요청
  const url =
    `https://nominatim.openstreetmap.org/reverse` +
    `?format=json&lat=${lat}&lon=${lon}&zoom=18&addressdetails=1&accept-language=ko`;

  const res = await fetch(url, {
    // Nominatim 이용 정책: User-Agent 필수
    headers: { 'User-Agent': 'FieldPhotoApp/1.0 (personal)' }
  });

  if (!res.ok) throw new Error(`Nominatim HTTP ${res.status}`);

  const data = await res.json();
  if (data.error) throw new Error(data.error);

  return formatAddress(data);
}

/**
 * Nominatim 응답 → 읽기 좋은 한국 주소로 조합
 * @param {object} data  Nominatim JSON 응답
 * @returns {string}
 */
function formatAddress(data) {
  // display_name 끝의 ", 대한민국" 또는 "대한민국, " 제거
  if (data.display_name) {
    return data.display_name
      .replace(/,?\s*대한민국\s*$/, '')
      .replace(/^대한민국,?\s*/, '')
      .trim();
  }

  // Fallback: 주소 구성 요소를 직접 조합
  const a = data.address || {};
  return [
    a.state, a.city || a.county, a.suburb || a.quarter,
    a.road,  a.house_number
  ].filter(Boolean).join(' ') || `${data.lat}, ${data.lon}`;
}

/* ============================================================
   Canvas 합성  (사진 + 하단 오버레이)
   ============================================================ */

/**
 * Canvas 에 이미지를 그리고 하단에 정보 오버레이를 합성
 */
function renderCanvas(img, datetime, coords, address) {
  const canvas = el.canvas;
  const ctx    = canvas.getContext('2d');

  // 원본 해상도 그대로 (iPhone 사진 = 4032×3024 등)
  canvas.width  = img.naturalWidth;
  canvas.height = img.naturalHeight;

  // 1) 원본 이미지 그리기
  ctx.drawImage(img, 0, 0);

  // 2) 하단 오버레이 그리기
  drawOverlay(ctx, canvas, datetime, coords, address);
}

/**
 * 사진 하단에 반투명 검정 박스 + 흰 글씨 오버레이를 그림
 *
 * @param {CanvasRenderingContext2D} ctx
 * @param {HTMLCanvasElement} canvas
 * @param {Date}    datetime
 * @param {{lat,lon}|null} coords
 * @param {string|null}    address
 */
function drawOverlay(ctx, canvas, datetime, coords, address) {
  const W = canvas.width;
  const H = canvas.height;

  /* 폰트 크기 = 이미지 폭 ÷ 50 (최소 26, 최대 90 px)
     → 아이폰 사진(4032px) 기준 약 80px → 화면엔 작아 보여도 저장 이미지엔 선명 */
  const fontSize  = Math.max(26, Math.min(90, Math.floor(W / 50)));
  const lineH     = Math.floor(fontSize * 1.65);   // 줄 간격
  const pad       = Math.floor(fontSize * 1.0);    // 박스 내부 여백

  // 폰트 미리 설정 (measureText 에도 적용)
  const fontStr = `${fontSize}px "Helvetica Neue", "Apple SD Gothic Neo", Arial, sans-serif`;
  ctx.font = fontStr;

  /* 표시할 텍스트 줄 목록 구성
     긴 주소는 wrapText() 로 자동 줄바꿈 */
  const maxTxtW = W - pad * 2;
  const lines   = [];

  lines.push(`촬영일시  ${formatDatetime(datetime)}`);

  if (address) {
    const wrapped = wrapText(ctx, `주    소  ${address}`, maxTxtW);
    lines.push(...wrapped);
  }

  if (coords) {
    lines.push(
      `좌    표  위도 ${coords.lat.toFixed(6)}°  /  경도 ${coords.lon.toFixed(6)}°`
    );
  } else {
    lines.push('좌    표  위치 정보 없음');
  }

  // ── 반투명 검정 박스 ──
  const boxH = pad * 2 + lines.length * lineH;
  const boxY = H - boxH;

  ctx.fillStyle = 'rgba(0, 0, 0, 0.72)';
  ctx.fillRect(0, boxY, W, boxH);

  // 박스 상단에 황금색 구분선 (두께 = fontSize × 0.08)
  const lineThick = Math.max(3, Math.floor(fontSize * 0.08));
  ctx.fillStyle   = 'rgba(255, 200, 50, 0.92)';
  ctx.fillRect(0, boxY, W, lineThick);

  // ── 흰 글씨 ──
  ctx.fillStyle    = '#ffffff';
  ctx.font         = fontStr;
  ctx.textBaseline = 'top';

  lines.forEach((text, i) => {
    ctx.fillText(text, pad, boxY + pad + i * lineH);
  });
}

/**
 * Canvas 텍스트 자동 줄바꿈
 * 단어 단위로 끊어 maxWidth 이내로 여러 줄 반환
 *
 * @param {CanvasRenderingContext2D} ctx
 * @param {string} text
 * @param {number} maxWidth
 * @returns {string[]}
 */
function wrapText(ctx, text, maxWidth) {
  // 이미 한 줄에 들어오면 그대로 반환
  if (ctx.measureText(text).width <= maxWidth) return [text];

  // 공백 단위로 분리해 순서대로 붙임
  const words  = text.split(' ');
  const result = [];
  let   cur    = '';

  for (const word of words) {
    const trial = cur ? cur + ' ' + word : word;
    if (ctx.measureText(trial).width > maxWidth && cur) {
      result.push(cur);
      cur = word;
    } else {
      cur = trial;
    }
  }
  if (cur) result.push(cur);

  return result;
}

/* ============================================================
   저장 / 공유
   ============================================================ */
async function onSave() {
  const canvas = el.canvas;
  if (!canvas.width) {
    setStatus('warning', '⚠️ 먼저 사진을 촬영해 주세요.');
    return;
  }

  const filename = `현장사진_${filenameDate(new Date())}.jpg`;

  /* ── 방법 1: Web Share API (iOS 15+ Safari 권장) ─────────────
     파일을 공유 시트(사진 앱에 저장, AirDrop 등)로 전달           */
  if (navigator.canShare) {
    try {
      const blob = await toBlob(canvas, 'image/jpeg', 0.95);
      const file = new File([blob], filename, { type: 'image/jpeg' });

      if (navigator.canShare({ files: [file] })) {
        await navigator.share({ files: [file], title: '현장 사진' });
        setStatus('success', '✅ 사진을 공유했습니다!');
        return;
      }
    } catch (err) {
      if (err.name === 'AbortError') return;  // 사용자가 공유 취소
      console.warn('[Web Share 실패]', err);
      // 아래 Fallback 으로 계속
    }
  }

  /* ── 방법 2: <a download> (데스크탑 Chrome/Edge) ─────────── */
  try {
    const dataURL = canvas.toDataURL('image/jpeg', 0.95);
    const a       = document.createElement('a');
    a.href        = dataURL;
    a.download    = filename;
    a.click();
    return;
  } catch (_) { /* iOS Safari 는 a.download 무시 → 방법 3 사용 */ }

  /* ── 방법 3: 새 탭에서 열기 (iOS 구버전 Fallback) ─────────
     새 탭이 열리면 사진을 길게 눌러 "사진에 저장" 을 선택하세요 */
  const dataURL = canvas.toDataURL('image/jpeg', 0.95);
  const win     = window.open();
  if (win) {
    win.document.write(`<img src="${dataURL}" style="max-width:100%">`);
    setStatus('info', '💡 새 탭의 사진을 길게 눌러 [사진에 저장]을 선택하세요.');
  } else {
    setStatus('error', '❌ 팝업이 차단되었습니다. Safari 설정에서 팝업을 허용해 주세요.');
  }
}

/** Canvas → Blob (Promise 기반) */
function toBlob(canvas, type, quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => blob ? resolve(blob) : reject(new Error('Blob 생성 실패')),
      type,
      quality
    );
  });
}

/* ============================================================
   UI 헬퍼
   ============================================================ */

/** 정보 박스(HTML 텍스트) 업데이트 */
function updateInfoBox(datetime, coords, address) {
  el.infoDate.textContent = formatDatetime(datetime);

  if (address) {
    el.infoAddress.textContent = address;
  } else if (coords) {
    el.infoAddress.textContent = '주소 변환 실패 — 좌표만 표시됩니다';
  } else {
    el.infoAddress.textContent = '위치 정보 없음';
  }

  el.infoCoords.textContent = coords
    ? `${coords.lat.toFixed(6)}°,  ${coords.lon.toFixed(6)}°`
    : '없음';
}

/** 로딩 오버레이 표시 */
function showLoading(text) {
  el.loadingText.textContent = text || '처리 중...';
  el.loadingOverlay.classList.remove('hidden');
}

/** 로딩 오버레이 숨기기 */
function hideLoading() {
  el.loadingOverlay.classList.add('hidden');
}

/** 미리보기 섹션으로 전환 */
function showPreview() {
  el.captureSection.classList.add('hidden');
  el.previewSection.classList.remove('hidden');
  // 화면 상단으로 스크롤
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

/**
 * 상태 메시지 설정
 * @param {'info'|'success'|'error'|'warning'} type
 * @param {string} message
 */
function setStatus(type, message) {
  el.status.textContent = message;
  el.status.className   = `status status--${type}`;
}

/** 앱을 초기 상태(촬영 화면)로 리셋 */
function resetApp() {
  // 캔버스 지우기
  const ctx = el.canvas.getContext('2d');
  ctx.clearRect(0, 0, el.canvas.width, el.canvas.height);
  el.canvas.width  = 0;
  el.canvas.height = 0;

  // 전역 상태 초기화
  g_photo    = null;
  g_location = null;
  g_address  = null;
  g_datetime = null;

  // UI 전환
  el.previewSection.classList.add('hidden');
  el.captureSection.classList.remove('hidden');
  setStatus('info', '카메라 버튼을 눌러 사진을 촬영하세요');
}

/* ============================================================
   날짜 포맷
   ============================================================ */

/** 오버레이 / 정보 박스 표시용 포맷  →  2024년 06월 15일 (토) 14:30:25 */
function formatDatetime(date) {
  const dow   = ['일','월','화','수','목','금','토'][date.getDay()];
  const Y     = date.getFullYear();
  const M     = pad2(date.getMonth() + 1);
  const D     = pad2(date.getDate());
  const h     = pad2(date.getHours());
  const m     = pad2(date.getMinutes());
  const s     = pad2(date.getSeconds());
  return `${Y}년 ${M}월 ${D}일 (${dow}) ${h}:${m}:${s}`;
}

/** 파일명용 포맷 (특수문자 없이)  →  20240615_143025 */
function filenameDate(date) {
  return [
    date.getFullYear(),
    pad2(date.getMonth() + 1),
    pad2(date.getDate()),
    '_',
    pad2(date.getHours()),
    pad2(date.getMinutes()),
    pad2(date.getSeconds())
  ].join('');
}

/** 숫자를 2자리 문자열로 */
function pad2(n) { return String(n).padStart(2, '0'); }

/* ============================================================
   서비스 워커 등록  (PWA 오프라인 지원)
   ============================================================ */
function registerSW() {
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js')
        .then(() => console.log('[SW] 등록 완료'))
        .catch((e) => console.warn('[SW] 등록 실패:', e));
    });
  }
}
