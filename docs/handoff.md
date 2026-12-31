# 交接文件（handoff）

更新日期：2026-11-13

## 1. 專案名稱與進度階段

- 專案：元智大學校園巡邏系統（網頁版 App）
- 階段：**正式環境已上線（試行前），等待總務處與資服處確認事項**
- 試用網址：https://johnnyweb-art.github.io/yzu-patrol/ （管理後台加 `admin.html`）
- 程式庫：https://github.com/johnnyweb-art/yzu-patrol

## 2. 已確認的關鍵決策

| 決策 | 推理依據 |
|------|----------|
| 第一版做網頁版 App，不上架 App Store | 省去上架審核與開發者帳號；相機、定位、生物辨識網頁皆可使用 |
| 防代巡採五層驗證，不只靠 QR Code | QR 可被翻拍；需搭配 GPS 圍欄、伺服器時間、即時拍照、身分確認 |
| 到點確認維持 QR Code | 成本最低、維護簡單；替代方案留待第二階段 |
| 巡邏員自行註冊，只有管理者可核准（註冊與換機） | 免除逐一建帳號；由管理者把關防止外人或代巡（2026-11 確認） |
| 日常以掃臉一次完成登入、報到、開始巡邏 | 降低操作負擔；臉部辨識結果由伺服器驗證 |
| 巡查紀錄不可修改或刪除；錯誤場次以「作廢」處理 | 作為稽核證據；作廢保留紀錄與原因，只排除於報表統計（2026-11-11） |
| 暫不串接 LINE 推播；緊急異常仍以電話或既有 LINE 群組通報 | 使用者評估 LINE 官方帳號申請與維運較複雜（2026-11-12）；系統負責記錄與追蹤 |
| 日報表每天 23:59 寄出當天紀錄 | 使用者指定；跨午夜巡邏的紀錄只計入發生當天 |
| 不需排班；依「大門／側門」崗位自動帶入巡邏範圍 | 總務處意見（10/28） |
| 巡邏點掃 QR 即自動記錄 GPS 與時間，不需拍照、勾選 | 巡邏員年長、不熟手機，操作越少越好 |
| 有未巡點時無法送出，去不了的點一鍵標記「無法巡邏」 | 使用者指定；兼顧完整性與現場例外 |
| 交接事項只做提醒，不需勾選 | 總務處意見 |

## 2-1. 正式環境建置進度（2026-11-11）

- Supabase 組織「元智校園智慧巡邏」、專案 `yzu-partol`（專案代碼 `bpvrvbybmulgjkvqtsqr`，區域 Singapore，免費方案）已由 Johnny 建立。
- 已確認只有一個專案，無重複。
- 2026-11-11 已完成（由 Claude 以 Management API 執行）：`schema.sql`、`seed.sql`（6 個示意據點）、Storage bucket `patrol-photos`（不公開）與存取規則、部署 admin（驗證 JWT）／passkey、daily-report（`--no-verify-jwt`）、設定 WEBAUTHN_RP_ID、WEBAUTHN_ORIGINS、LOGIN_EMAIL_DOMAIN、關閉公開註冊、`js/config.js` 填入專案 URL 與 anon key（網站已切換正式模式）。
- 已建立第一位管理者 YZP001 陳懷傑（臨時密碼已交付，需首次登入後變更）。
- 已設定 REPORT_CRON_SECRET 並啟用 `cron.sql` 排程（每 5 分鐘，逾時 30 秒），實測回應正常。
- 已設定 RESEND_API_KEY；2026-11-11 手動測試日報表寄到 Johnny 的 Gmail（Resend 註冊信箱），收信正常。收件人暫設為該 Gmail；2026-11-11 已開啟每日 23:59 自動寄送。
- 尚未完成：資訊處於 Resend 驗證學校網域後設定 REPORT_FROM，收件人改回學校信箱並加入其他收件人。
- 2026-11-11 依總務處提案補充異常事件欄位：發現時間、通報時間、權責單位、覆核分類（資料庫已更新，舊資料欄位為空）；統計分析新增「提案成效指標」。權責單位選項 `RESPONSIBLE_UNITS` 為暫定值。
- 2026-11-11 新增管理者帳號 YZP002 謝國男（臨時密碼已交 Johnny 轉交）；清除 YZP001 測試巡邏資料（1 場、軌跡 2 點）。
- 2026-11-11 新增「巡邏場次作廢」：僅管理者、須填原因、不可恢復；作廢場次保留但不列入日報表、統計與成效指標（含其所屬異常回報；SOS 不排除）。函式 `void_patrol`。
- 2026-11-13 等待事項（依總務處進度再調整）：
  1. 資服處確認資料存放地區（新加坡／東京／校內）與寄件網域驗證；驗證後加入謝組長與兩位學校信箱為日報表收件人（目前只寄 johnnyweb@gmail.com）。
  2. 總務處提供大門、側門實際路線與據點，以及值班室、校安中心電話（`SOS_PHONES`）。
  3. 確認權責單位清單（`RESPONSIBLE_UNITS`）、警衛使用個人或公務手機、系統簡稱（建議「校園巡邏通報系統」）。
  4. 提案表修訂版已交 Johnny（含聯絡資料，未放入程式庫）。
- 日報表寄件改為可用 Gmail（2026-12-31 部署 daily-report 第 10 版）：設定 Edge Function Secrets `GMAIL_USER`、`GMAIL_APP_PASSWORD` 後自動改用 Gmail 寄出，未設定時仍用 Resend。以謝隊長 knshieh@gmail.com 作為寄件帳號，應用程式密碼已存入 Secrets，2026-12-31 測試寄送兩位收件人皆成功；謝隊長若更改 Google 密碼需重建應用程式密碼；收件人已設為 johnnyweb@gmail.com、knshieh@gmail.com。
- 2026-12-31 發布「巡邏點收集」頁面 https://johnnyweb-art.github.io/yzu-patrol/collect.html （`collect.html`、`js/collect.js`）：現場拍照、定位、填名稱，送出產出 Excel（前 7 欄同資料填寫範本，內嵌照片）。資料只存手機瀏覽器，不寫入正式資料庫；正式環境 6 個虛擬點保留，待收集資料確認後再替換。
- 已知問題：`handle_new_user` 觸發時 app_metadata 尚未寫入，直接在 Supabase 後台新增的帳號會被建成 guard；經 admin 伺服器功能建立則正常。

## 3. 未完成事項與下一步

| 優先序 | 事項 | 負責 |
|--------|------|------|
| 1 | iPhone 實機測試：註冊、核准、掃臉報到、拍照、定位 | Johnny |
| 2 | 總務處提供大門、側門的巡邏範圍與據點位置 | 總務處 |
| 3 | 確認 Supabase 帳號由誰申請、寄件信箱網域 | 資訊處 |
| 4 | 建置正式環境：資料庫、三個伺服器功能、排程（見 README） | Claude 協助 |
| 5 | 現場標定據點座標、列印張貼 QR 標籤 | 總務處 |
| 6 | 個資告知範本送法務審閱 | 總務處 |
| 7 | 選 1 條路線試行 1–2 週，調整 GPS 範圍半徑 | 保全 |

## 4. 需延續的工作假設

1. 巡邏員以步行巡邏（兩點最快速度每秒 2.5 公尺）。
2. 謝國男老師為總務處警衛隊組長，與 Johnny 共同開發；系統測試完成後由 Johnny 移交，謝組長擔任總務處的系統管理者（「管理者」角色）。警衛中帶班者對應「班長」角色。（2026-11-11 確認）
3. 一天以 00:00 起算，日報表 23:59 寄出。
4. 掃臉報到沿用上次的路線與天候。
5. 示範據點名稱與座標為示意資料，正式上線前需替換。
6. 寄信服務預設 Resend；學校若有自有郵件伺服器可替換。

## 5. 已使用檔案清單

| 類別 | 檔案 |
|------|------|
| 巡邏員手機端 | `index.html`、`js/guard.js`、`js/camera.js`、`js/webauthn.js`、`js/biometric.js` |
| 管理後台 | `admin.html`、`js/admin.js` |
| 共用程式 | `js/config.js`（部署設定）、`js/api.js`、`js/backend-demo.js`、`js/backend-supabase.js`、`js/rules.js`、`js/report.js`、`js/util.js`、`js/idb.js` |
| 資料庫 | `supabase/schema.sql`、`supabase/seed.sql`、`supabase/cron.sql` |
| 伺服器功能 | `supabase/functions/admin`、`supabase/functions/passkey`、`supabase/functions/daily-report`、`supabase/functions/_shared` |
| 文件 | `README.md`、`docs/對話紀錄.md`、`docs/handoff.md`、`docs/初版設計規格書.html`、`docs/需補充資料清單.md`、`docs/資料填寫範本.xlsx`、`docs/已知限制.md`、`docs/個資告知範本.md` |
| 外部元件 | `vendor/`（QR 掃描、QR 產生、地圖、Excel、臉部辨識） |
