# Zorid 系統架構

## 一筆資料從哪裡進來

拖入 PDF 時，Zorid 建立 File Object 並保存原檔。使用者立刻能引用它，背景工作完成後可以搜尋到頁面中的文字。若在 PDF 旁寫筆記，正文屬於同一個 Object。Agent 透過與使用者相同的公開介面查詢、引用或編輯這些資料，操作記錄保留實際身分。

```mermaid
flowchart TD
  UI["Web / 桌面 / 手機 / iPad · React + Lexical"]
  A["Agent"] --> CLI["zorid CLI"]
  EXT["Automation / miniapp"]
  API["Go · Object、Query、檔案與正文操作 API"]
  SY["Bun · Yjs 更新校驗、快照與 block 操作"]
  PG["PostgreSQL"]
  F["原檔儲存"]
  W["背景 worker"]
  UI --> API
  CLI --> API
  EXT --> API
  API <-->|校驗、合併或依 blockId 編輯| SY
  API --> PG
  API --> F
  W --> PG
  W --> F
```

Go 驗證所有 client 的 workspace 權限，將正文增量和操作收據寫入 PostgreSQL。瀏覽器的 Lexical 編輯器直接綁定 Y.Doc，透過已授權的 HTTP API 提交增量，依序號輪詢其他端的更新。Bun 執行與瀏覽器共用節點定義的 Yjs helper，處理內容驗證、快照及 agent 的 block 操作。IndexedDB 保存已載入的正文與待送更新，正式版的 service worker 快取離線啟動所需的程式檔。

## 五種 client

| Client | 主要操作與平台整合 |
|---|---|
| Web | 瀏覽器直接開啟 Object 連結、編輯正文與檢視集合。 |
| 桌面 | Electron 承載共享前端，支援檔案拖放與桌面鍵盤操作。 |
| 手機 | Capacitor 承載共享前端，提供單欄導覽、分享匯入與離線續寫。 |
| iPad | 共用 Capacitor 與編輯模型，獨立驗收大螢幕導覽、觸控選取及外接鍵盤；手寫編輯預留給 iPad。 |
| CLI | Agent 以自己的身分執行 `zorid`，透過同一公開 API 查詢與修改知識庫。 |

CLI 提供非互動操作，依憑證與指定 workspace 執行命令。成功時可輸出 JSON 至 stdout，失敗時回傳非零退出碼及 stderr 錯誤資訊。後續依 API 進度提供欄位、Query、檔案和 block 操作。Go API 保留實際 agent 身分並執行授權、衝突檢查與重試去重。

## Object 模型

- **Object** 有穩定 ID、workspace、標題、系統 kind 和建立／修改資訊。kind 決定主要呈現方式，例如 document、file、collection、view。每種 kind 都能擁有正文。沒有集合或自訂欄位的 Object 也能獨立存在。
- **Property** 由 workspace 定義。系統產生穩定 ID，記錄顯示名、值類型與單值／多值。名稱可重複、可更改。Object 可以直接填值。引用也是 Property，可指向其他 Object，必要時附 block ID 或檔案版本與頁碼。
- **Collection** 是 Object，可保存預設欄位和呈現順序。成員資格以多值引用 Property 表達。一個 Object 可屬於零至多個 Collections，因此任務、同學等使用者定義的分類可組合。移除成員資格只移除該引用。需要替一段關係記錄角色、期間等資料時，可以建立帶有兩端引用的 Object。
- **Query 和 View**。Query 是包含來源、篩選、排序及分頁的結構化查詢。View 是保存 Query 與顯示設定的 Object，可以單獨打開或嵌入正文。手動加入集合與符合查詢各有獨立語意。
- **Block** 是正文內可定位的巢狀內容。應用產生並序列化 block ID，移動子樹保留 ID，複製產生新 ID。引用帶有 Object ID 與 block ID。PDF、View 與 miniapp 的嵌入節點保存目標引用。

例如小林先有「班級＝資工二甲」，日後才加入「同學」及「專案夥伴」。任務 Object 透過負責人欄位指向小林。查詢「負責人為小林且狀態為進行中」即可產生任務列表。班級、完成狀態與成員資格各有明確的寫入位置。

## 持久化與查詢

| 資料 | 建議的第一版存法 |
|---|---|
| Object 與純量屬性 | PostgreSQL objects，以 workspace 和 Object ID 定位。純量值存在 JSONB，以 Property ID 作 key。Go 依欄位定義驗證型別與基數。 |
| 欄位與引用 | property_definitions 與 object_references。引用列保存 workspace、來源、Property ID、目標與必要的定位資訊。對兩端建立索引，以同 workspace 的外鍵限制跨空間引用。集合成員沿用同一份引用資料。 |
| 集合與 View 設定 | 保存版本化設定，內含 Property ID、Query 或顯示欄位。查詢編譯器驗證欄位與運算子，產生參數化 SQL。對常用欄位的排序和篩選依查詢計畫建立索引。 |
| 正文 | 每個 Object 按需建立一份 Y.Doc。PostgreSQL 保存可重建文件的二進位更新與快照；持久化更新後才確認已保存。壓縮快照時保留其後的新更新。 |
| 檔案 | file_versions 存版本 ID、媒體型別、大小、完整性摘要和儲存 key。原始 bytes 放在相容 S3 的物件儲存。未知格式先支援保存與下載，各格式再加入預覽、抽取或編輯。 |
| 搜尋與來源 | 背景工作從正文與檔案版本產生按 block 或頁碼定位的搜尋資料。4.3 同時檢索中英文全文與段落 embedding，合併兩份排名並按來源位置去重。兩條檢索路徑均受 workspace 授權限制，向量記錄模型版本。衍生索引可重建。 |

來源引用作為 Lexical 的 `source` 區塊，跟著筆記的 Yjs 正文同步。引用保存 `workspaceId`、`objectId`，以及可選的定位資訊。指向 PDF 某一頁時，保存 `versionId` 與從 1 起算的 `page`。指向正文時，保存 `blockId`，因此移動區塊後仍可定位。只保存 Object ID 的檔案嵌入會在開啟時讀取當前版本。同一份原稿可以嵌入多份筆記，刪除嵌入只會更新那一份正文。

複製的連結只含位置資訊。開啟來源時，Web 以目前使用者的身分向原 workspace 取得物件，再讀取指定版本或正文。Agent 使用相同的公開 API 寫入引用，詳見 [CLI 說明](cli/README.md)。

## API、同步與權限

人、agent、miniapp 使用同一份公開 API 契約，依身分取得 workspace 權限。Go 在每次查詢、寫入、上下載和共編連線時核對授權。批次操作於同一交易提交，重試可用操作 ID 去重。檔案完成上傳並通過校驗後才發布版本；在同一交易排入索引工作，允許重試。

結構化資料使用 Object API，支援建立欄位、按欄位更新、建立引用、執行 Query 與讀寫 View。離線端快取已載入物件並排隊保存欄位操作。重新上線時按操作 ID 送出，依該欄位的原始版本偵測競爭；同欄位衝突保留雙方值供處理。

正文在本機保存 Yjs 更新，重新連線後增量同步。編輯器輸入及 API 的 block 操作都作用於同一份活躍文件。Go 將已授權的 block 操作交給共編服務套用並記錄提交者。Agent 修改既有段落時可帶內容前置條件，避免對過期文字做整段取代。跨 Object 搬移涉及兩份文件，先提供可驗證的複製與引用，再設計跨文件移動語意。

## Agents、排程與 miniapps

Agent 可取得 workspace 欄位定義與可用操作，自行建立類型所需的 Collection、操作 Object，以及保存 View。排程記錄觸發時間、執行身分、重試與執行結果。需要 script 的工作取得隔離的暫存目錄，下載指定版本後把產物經 API 寫回，記錄來源與執行 ID。

Miniapp 以自己的執行個體 ID 保存狀態，透過授權 API 存取共用資料。白板記錄布局和教材引用；番茄鐘把專注紀錄寫成可查詢的 Object。自訂程式在隔離環境中執行，按執行個體限制存取。iPad 筆跡可作為獨立檔案格式，正文用 block 引用它，其他裝置可先支援預覽。

## 驗收與復原

每筆寫入可追到 actor 和 workspace。測試涵蓋跨 workspace 存取、agent 與人同時修改、離線重連、巢狀節點 ID、檔案版本引用，以及中文輸入。備份涵蓋 PostgreSQL 與檔案原件；還原演練需能重新開啟正文、下載指定版本並從來源重建搜尋索引。
