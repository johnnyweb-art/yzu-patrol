// 巡邏點收集：到現場拍照、定位、填名稱，全部完成後產出 Excel 作為巡邏點基礎資料。
// 資料只存在這支手機的瀏覽器（IndexedDB），不會寫入正式系統的資料庫。
import { CONFIG } from './config.js';
import { $, $$, esc, toast, uid, dt, downloadBlob } from './util.js';

const MAX_PHOTOS = 6;          // 每點最多照片數（建議 3–4 張）
const SUGGEST_PHOTOS = 3;
const PHOTO_EDGE = 1280;       // 照片長邊像素
const GOOD_ACC = 20;           // 定位誤差在此公尺以內視為良好
const LOCATE_MAX_MS = 30000;   // 定位最長等待時間

// ---------- 儲存（獨立的 IndexedDB，不與巡邏系統共用） ----------
let dbp;
function db() {
  dbp ??= new Promise((res, rej) => {
    const r = indexedDB.open('yzu-collect', 1);
    r.onupgradeneeded = () => { r.result.createObjectStore('points', { keyPath: 'id' }); r.result.createObjectStore('photos'); };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  return dbp;
}
async function tx(store, mode, fn) {
  const d = await db();
  return new Promise((res, rej) => {
    const t = d.transaction(store, mode);
    const out = fn(t.objectStore(store));
    t.oncomplete = () => res(out?.result);
    t.onerror = () => rej(t.error);
  });
}
const store = {
  points: async () => ((await tx('points', 'readonly', s => s.getAll())) || []).sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
  getPoint: id => tx('points', 'readonly', s => s.get(id)),
  putPoint: p => tx('points', 'readwrite', s => s.put(p)),
  delPoint: id => tx('points', 'readwrite', s => s.delete(id)),
  getPhoto: id => tx('photos', 'readonly', s => s.get(id)),
  putPhoto: (id, blob) => tx('photos', 'readwrite', s => s.put(blob, id)),
  delPhoto: id => tx('photos', 'readwrite', s => s.delete(id)),
  clearAll: async () => { await tx('points', 'readwrite', s => s.clear()); await tx('photos', 'readwrite', s => s.clear()); },
};
navigator.storage?.persist?.().catch(() => {});

// ---------- 共用 ----------
const view = $('#view');
let cleanup = null;
function show(fn, arg) {
  try { cleanup?.(); } catch { /* 略過 */ }
  cleanup = null;
  window.scrollTo(0, 0);
  fn(arg).catch(e => { console.error(e); toast(e.message || '發生錯誤', 'bad'); });
}
const postLabel = id => CONFIG.POSTS.find(p => p.id === id)?.label || id || '未選崗位';
const missingOf = p => [
  !p.name?.trim() && '名稱',
  !p.photos?.length && '照片',
  p.lat == null && '定位',
].filter(Boolean);
const urls = new Set();
const blobUrl = b => { const u = URL.createObjectURL(b); urls.add(u); return u; };
const freeUrls = () => { urls.forEach(u => URL.revokeObjectURL(u)); urls.clear(); };

// 照片縮小為長邊 1280 的 JPEG，iPhone 的 HEIC 會由瀏覽器先轉成 JPEG
async function shrink(file) {
  let src;
  try { src = await createImageBitmap(file, { imageOrientation: 'from-image' }); }
  catch {
    src = await new Promise((res, rej) => { const im = new Image(); im.onload = () => res(im); im.onerror = () => rej(new Error('無法讀取照片')); im.src = URL.createObjectURL(file); });
  }
  const w = src.width, h = src.height, k = Math.min(1, PHOTO_EDGE / Math.max(w, h));
  const c = document.createElement('canvas');
  c.width = Math.round(w * k); c.height = Math.round(h * k);
  c.getContext('2d').drawImage(src, 0, 0, c.width, c.height);
  return new Promise((res, rej) => c.toBlob(b => b ? res(b) : rej(new Error('照片處理失敗')), 'image/jpeg', 0.75));
}

// ---------- 畫面：清單 ----------
async function listView() {
  freeUrls();
  const pts = await store.points();
  const done = pts.filter(p => !missingOf(p).length).length;
  view.innerHTML = `
    <div class="stack">
      <div class="card stack">
        <div><b style="font-size:20px">已收集 ${pts.length} 個巡邏點</b>
          <div class="small">完成 ${done} 個${pts.length - done ? `・未完成 ${pts.length - done} 個` : ''}。資料只存在這支手機，不會影響正式系統。</div></div>
        <button class="btn vest block big" id="add">＋ 新增巡邏點</button>
      </div>
      ${pts.length ? `<div class="stack">${pts.map((p, i) => {
        const miss = missingOf(p);
        return `<button class="card pt-item" data-id="${p.id}">
          <span><b>${i + 1}. ${esc(p.name || '（未命名）')}</b>
            <div class="small">${esc(postLabel(p.post))}・照片 ${p.photos.length} 張・${p.lat != null ? `已定位 ±${Math.round(p.acc)} 公尺` : '尚未定位'}</div></span>
          ${miss.length ? `<span class="chip warn">缺${miss.join('、')}</span>` : '<span class="chip ok">✓ 完成</span>'}
        </button>`;
      }).join('')}</div>` : '<p class="empty">還沒有巡邏點。到第一個巡邏點後，按「新增巡邏點」開始。</p>'}
      ${pts.length ? `<button class="btn block big" id="send">全部確認完成，送出（產出 Excel）</button>
        <details class="card small"><summary>清除資料</summary>
          <p>Excel 送出並確認無誤後，可以清除這支手機上的收集資料，重新開始。</p>
          <button class="btn bad block" id="clear">清除全部收集資料</button></details>` : ''}
    </div>`;
  $('#add').onclick = () => show(editView, null);
  $$('[data-id]').forEach(b => b.onclick = () => show(editView, b.dataset.id));
  $('#send')?.addEventListener('click', () => submit(pts));
  $('#clear')?.addEventListener('click', async e => {
    const b = e.currentTarget;
    if (b.dataset.armed !== '1') { b.dataset.armed = '1'; b.textContent = '再按一次確認清除（無法復原）'; return; }
    await store.clearAll(); toast('已清除'); show(listView);
  });
}

// ---------- 畫面：單一巡邏點 ----------
async function editView(id) {
  freeUrls();
  const p = (id && await store.getPoint(id)) || { id: uid(), name: '', post: CONFIG.POSTS[0]?.id || '', place: '', indoor: false, note: '', photos: [], lat: null, lng: null, acc: null, locAt: null, createdAt: new Date().toISOString() };
  const isNew = !id;
  let pending = null;   // 定位中尚未確認的位置
  let watch = null, timer = null, map = null, marker = null, circle = null;
  const stopWatch = () => { if (watch != null) navigator.geolocation.clearWatch(watch); watch = null; clearTimeout(timer); };
  cleanup = stopWatch;

  view.innerHTML = `
    <div class="stack">
      <h2 style="margin:0">${isNew ? '新增巡邏點' : '編輯巡邏點'}</h2>

      <section class="card stack">
        <b>① 拍照（建議 ${SUGGEST_PHOTOS}–4 張）</b>
        <div class="small">拍巡邏點本身與周邊環境，方便之後找到位置與張貼 QR 標籤。</div>
        <div class="thumbs" id="thumbs"></div>
        <label class="btn vest block big" id="shoot" style="text-align:center">📷 拍照
          <input type="file" accept="image/*" capture="environment" id="cam" hidden></label>
        <label class="btn ghost block" style="text-align:center">從相簿選擇
          <input type="file" accept="image/*" multiple id="pick" hidden></label>
      </section>

      <section class="card stack">
        <b>② 定位</b>
        <div class="small">站在巡邏點旁邊按「定位」，等誤差變小後按「確認這個位置」。室內訊號較差，可到門口定位。</div>
        <div id="gps" class="gps"></div>
        <div class="pt-map" id="map" hidden></div>
        <button class="btn vest block big" id="locate">📍 定位</button>
        <button class="btn block big" id="confirm" hidden>確認這個位置</button>
      </section>

      <section class="card stack">
        <b>③ 巡邏點資料</b>
        <label class="f">巡邏點名稱（必填，會印在 QR 標籤上）<input id="name" maxlength="40" value="${esc(p.name)}" placeholder="例：行政大樓正門"></label>
        <div><div class="small" style="margin-bottom:6px">崗位</div>
          <div class="choices">${CONFIG.POSTS.map(o => `<label class="choice sm"><input type="radio" name="post" value="${esc(o.id)}"${p.post === o.id ? ' checked' : ''}><span>${esc(o.label)}</span></label>`).join('')}</div></div>
        <label class="f">張貼位置說明（選填，讓巡邏員找得到）<input id="place" maxlength="80" value="${esc(p.place)}" placeholder="例：1 樓正門右側牆面"></label>
        <label style="display:flex;gap:10px;align-items:center"><input type="checkbox" id="indoor"${p.indoor ? ' checked' : ''} style="width:22px;height:22px"> 在室內（GPS 訊號差）</label>
        <label class="f">備註（選填）<textarea id="note" rows="2" maxlength="200">${esc(p.note)}</textarea></label>
      </section>

      <button class="btn vest block big" id="save">儲存這個巡邏點</button>
      <button class="btn ghost block" id="back">回到清單</button>
      ${isNew ? '' : '<button class="btn ghost block" id="del" style="color:var(--bad)">刪除這個巡邏點</button>'}
    </div>`;

  const collect = () => Object.assign(p, {
    name: $('#name').value.trim(), post: $('input[name=post]:checked')?.value || '', place: $('#place').value.trim(),
    indoor: $('#indoor').checked, note: $('#note').value.trim(),
  });

  // 照片
  const drawThumbs = async () => {
    const box = $('#thumbs');
    box.innerHTML = '';
    for (const [i, pid] of p.photos.entries()) {
      const b = await store.getPhoto(pid);
      if (!b) continue;
      box.insertAdjacentHTML('beforeend', `<figure><img src="${blobUrl(b)}" alt="第 ${i + 1} 張"><button type="button" data-del="${pid}" aria-label="刪除第 ${i + 1} 張">×</button></figure>`);
    }
    $('#shoot').firstChild.textContent = p.photos.length ? `📷 再拍一張（已 ${p.photos.length} 張）` : '📷 拍照';
    $('#shoot').hidden = p.photos.length >= MAX_PHOTOS;
  };
  const addFiles = async files => {
    for (const f of [...files]) {
      if (p.photos.length >= MAX_PHOTOS) { toast(`每個點最多 ${MAX_PHOTOS} 張`, 'bad'); break; }
      try { const b = await shrink(f); const pid = uid(); await store.putPhoto(pid, b); p.photos.push(pid); }
      catch (e) { toast(e.message, 'bad'); }
    }
    collect(); await store.putPoint(p);   // 拍完立即存檔，避免手機關閉時遺失
    await drawThumbs();
  };
  $('#cam').onchange = e => { addFiles(e.target.files); e.target.value = ''; };
  $('#pick').onchange = e => { addFiles(e.target.files); e.target.value = ''; };
  $('#thumbs').onclick = async e => {
    const pid = e.target.dataset?.del; if (!pid) return;
    p.photos = p.photos.filter(x => x !== pid); await store.delPhoto(pid); await store.putPoint(p); drawThumbs();
  };

  // 定位
  const showPos = (pos, confirmed) => {
    const accOk = pos.acc <= GOOD_ACC;
    $('#gps').innerHTML = `${confirmed ? '<span class="chip ok">✓ 位置已確認</span><br>' : ''}
      誤差 <b class="mono" style="color:var(${accOk ? '--ok' : '--warn'})">±${Math.round(pos.acc)}</b> 公尺${accOk ? '（良好）' : '（偏大，可稍等或換到空曠處）'}
      <div class="small mono">${pos.lat.toFixed(6)}, ${pos.lng.toFixed(6)}${pos.at ? `・${dt(pos.at)}` : ''}</div>`;
    const el = $('#map');
    if (!window.L) return;
    el.hidden = false;
    if (!map) {
      map = L.map(el, { zoomControl: false }).setView([pos.lat, pos.lng], 18);
      L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap' }).addTo(map);
      marker = L.circleMarker([pos.lat, pos.lng], { radius: 8, color: '#fff', weight: 2, fillColor: '#e8650c', fillOpacity: 1 }).addTo(map);
      circle = L.circle([pos.lat, pos.lng], { radius: pos.acc, color: '#e8650c', weight: 1, fillOpacity: .1 }).addTo(map);
      setTimeout(() => map.invalidateSize(), 150);
    } else {
      marker.setLatLng([pos.lat, pos.lng]); circle.setLatLng([pos.lat, pos.lng]).setRadius(pos.acc); map.setView([pos.lat, pos.lng]);
    }
  };
  if (p.lat != null) showPos({ lat: p.lat, lng: p.lng, acc: p.acc, at: p.locAt }, true);
  else $('#gps').innerHTML = '<span class="small">尚未定位</span>';
  $('#locate').textContent = p.lat != null ? '📍 重新定位' : '📍 定位';

  $('#locate').onclick = () => {
    if (!navigator.geolocation) return toast('這支手機的瀏覽器不支援定位', 'bad');
    stopWatch(); pending = null;
    $('#gps').innerHTML = '<span class="small">定位中，請稍候…（第一次會詢問是否允許定位，請按「允許」）</span>';
    $('#confirm').hidden = true;
    $('#locate').textContent = '定位中…';
    watch = navigator.geolocation.watchPosition(g => {
      const cur = { lat: g.coords.latitude, lng: g.coords.longitude, acc: g.coords.accuracy, at: new Date().toISOString() };
      if (!pending || cur.acc <= pending.acc) pending = cur;   // 保留誤差最小的一筆
      showPos(pending, false);
      $('#confirm').hidden = false;
      $('#locate').textContent = '📍 重新定位';
      if (pending.acc <= 5) stopWatch();
    }, err => {
      stopWatch();
      $('#locate').textContent = '📍 定位';
      $('#gps').innerHTML = `<span class="chip bad">${err.code === 1 ? '定位權限被拒絕：請到手機「設定」允許瀏覽器使用定位' : '無法取得定位，請到空曠處再試一次'}</span>`;
    }, { enableHighAccuracy: true, maximumAge: 0, timeout: LOCATE_MAX_MS });
    timer = setTimeout(stopWatch, LOCATE_MAX_MS);
  };
  $('#confirm').onclick = async () => {
    if (!pending) return;
    if (pending.acc > 50 && !confirm(`目前誤差 ±${Math.round(pending.acc)} 公尺偏大，仍要使用這個位置嗎？`)) return;
    stopWatch();
    Object.assign(p, { lat: pending.lat, lng: pending.lng, acc: pending.acc, locAt: pending.at });
    collect(); await store.putPoint(p);
    showPos({ lat: p.lat, lng: p.lng, acc: p.acc, at: p.locAt }, true);
    $('#confirm').hidden = true;
    toast('位置已確認');
  };

  // 儲存與刪除
  $('#save').onclick = async () => {
    collect();
    if (!p.name) { $('#name').focus(); return toast('請輸入巡邏點名稱', 'bad'); }
    const miss = missingOf(p);
    if (miss.length && !confirm(`這個點還缺：${miss.join('、')}。要先儲存、稍後再補嗎？`)) return;
    if (!miss.length && p.photos.length < SUGGEST_PHOTOS && !confirm(`目前只有 ${p.photos.length} 張照片（建議 ${SUGGEST_PHOTOS}–4 張），仍要儲存嗎？`)) return;
    await store.putPoint(p); toast('已儲存'); show(listView);
  };
  $('#back').onclick = async () => {
    collect();
    if (p.name || p.photos.length || p.lat != null) await store.putPoint(p);   // 有內容就保留，避免誤觸遺失
    show(listView);
  };
  $('#del')?.addEventListener('click', async e => {
    const b = e.currentTarget;
    if (b.dataset.armed !== '1') { b.dataset.armed = '1'; b.textContent = '再按一次確認刪除'; return; }
    for (const pid of p.photos) await store.delPhoto(pid);
    await store.delPoint(p.id); toast('已刪除'); show(listView);
  });

  await drawThumbs();
}

// ---------- 送出：產出 Excel ----------
function loadExcelJS() {
  if (window.ExcelJS) return Promise.resolve(window.ExcelJS);
  return new Promise((res, rej) => {
    const sc = document.createElement('script');
    sc.src = 'vendor/exceljs.min.js';
    sc.onload = () => res(window.ExcelJS);
    sc.onerror = () => rej(new Error('Excel 元件載入失敗，請檢查網路'));
    document.head.append(sc);
  });
}
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

export async function buildCollectWorkbook(ExcelJS, pts, getPhoto) {
  const wb = new ExcelJS.Workbook();
  wb.creator = '校園巡邏系統・巡邏點收集';
  const thin = { style: 'thin', color: { argb: 'FF999999' } };
  const border = { top: thin, left: thin, bottom: thin, right: thin };
  // 前 7 欄與 docs/資料填寫範本.xlsx「1_巡邏點清單」相同，之後可直接對照匯入
  const head = ['崗位（大門／側門）', '巡邏點名稱（印在標籤上）', '張貼位置說明（讓巡邏員找得到）', '是否在室內（GPS 訊號差）', '是否需要拍照', '順便看看的提醒（選填）', '備註',
    '序號', '緯度', '經度', '定位誤差(公尺)', '定位時間', '地圖', '照片數'];
  const maxPhotos = Math.max(1, ...pts.map(p => p.photos.length));
  const ws = wb.addWorksheet('1_巡邏點清單', { views: [{ state: 'frozen', ySplit: 1, xSplit: 2 }] });
  ws.addRow([...head, ...Array.from({ length: maxPhotos }, (_, i) => `照片 ${i + 1}`)]);
  ws.getRow(1).font = { bold: true };
  const widths = [12, 22, 26, 12, 10, 18, 22, 6, 12, 12, 10, 17, 10, 7];
  ws.columns.forEach((c, i) => { c.width = widths[i] ?? 24; });
  const IMG_W = 160, IMG_H = 120;
  for (const [i, p] of pts.entries()) {
    const r = ws.addRow([p.post || '', p.name, p.place || '', p.indoor ? '是' : '否', '', '', p.note || '',
      i + 1, p.lat != null ? +p.lat.toFixed(6) : '', p.lng != null ? +p.lng.toFixed(6) : '', p.acc != null ? Math.round(p.acc) : '',
      p.locAt ? dt(p.locAt) : '', p.lat != null ? { text: '開啟地圖', hyperlink: `https://www.google.com/maps?q=${p.lat},${p.lng}` } : '', p.photos.length]);
    r.height = IMG_H * 0.75 + 6;
    for (const [k, pid] of p.photos.entries()) {
      const b = await getPhoto(pid);
      if (!b) continue;
      const img = wb.addImage({ buffer: await b.arrayBuffer(), extension: 'jpeg' });
      ws.addImage(img, { tl: { col: head.length + k, row: r.number - 1 }, ext: { width: IMG_W, height: IMG_H }, editAs: 'oneCell' });
    }
  }
  ws.eachRow(row => row.eachCell({ includeEmpty: true }, c => { c.border = border; c.alignment = { vertical: 'top', wrapText: true }; }));
  const info = wb.addWorksheet('說明');
  [['產出時間', dt(new Date())], ['巡邏點數', `${pts.length} 個`],
    ['說明', '前 7 欄與「資料填寫範本」的巡邏點清單相同。「是否需要拍照」「順便看看的提醒」請總務處確認後補填。'],
    ['座標', '緯度、經度為現場定位結果（WGS84），可點「開啟地圖」確認位置；定位誤差越小越準確。'],
  ].forEach(r => info.addRow(r));
  info.getColumn(1).width = 12; info.getColumn(2).width = 80;
  info.eachRow(row => row.eachCell(c => { c.border = border; c.alignment = { vertical: 'top', wrapText: true }; }));
  info.getColumn(1).font = { bold: true };
  return wb;
}

async function submit(pts) {
  const bad = pts.map((p, i) => ({ i, p, miss: missingOf(p) })).filter(x => x.miss.length);
  if (bad.length) {
    const list = bad.map(x => `${x.i + 1}. ${x.p.name || '（未命名）'}：缺${x.miss.join('、')}`).join('\n');
    if (!confirm(`以下巡邏點尚未完成：\n${list}\n\n仍要產出 Excel 嗎？`)) return;
  }
  const btn = $('#send'); btn.disabled = true; btn.textContent = '產生 Excel 中…';
  try {
    const wb = await buildCollectWorkbook(await loadExcelJS(), pts, store.getPhoto);
    const name = `patrol-points_${today()}.xlsx`;
    const blob = new Blob([await wb.xlsx.writeBuffer()], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    const file = new File([blob], name, { type: blob.type });
    // 手機優先用分享（可直接傳到 Email、LINE 或存到檔案），不支援時改為下載
    if (navigator.canShare?.({ files: [file] })) {
      try { await navigator.share({ files: [file], title: '巡邏點收集資料' }); toast('已產出 Excel'); }
      catch (e) { if (e.name !== 'AbortError') downloadBlob(name, blob); }
    } else { downloadBlob(name, blob); toast('已下載 Excel'); }
  } catch (e) { toast(e.message, 'bad'); }
  btn.disabled = false; btn.textContent = '全部確認完成，送出（產出 Excel）';
}

if (!window.__COLLECT_TEST__) show(listView);
