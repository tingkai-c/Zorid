# Zorid Mobile

手機與 iPad 使用 Capacitor 承載共用前端。iPhone 和 iPad 共用 [iOS 工程](ios/)，Android 使用[獨立工程](android/)。

先從儲存庫根目錄執行 `bun install --frozen-lockfile` 與 `bun run build:web`。預設網站是 `https://web.zorid.app`。自架時可設定 `ZORID_MOBILE_URL` 為同時提供網頁、登入服務及 `/v1` API 的 origin，再同步並建置對應平台。裝置會透過 WebView 連到該站。正式站使用 HTTPS。

在裝置的分享面板把單一 PDF 分享給 Zorid。開啟 Zorid，登入目的工作空間後確認匯入。應用程式保留尚未匯入的 PDF，直到匯入成功或手動取消。上限為 32 MiB。

開啟 App 並選擇登入，在系統瀏覽器用 Google 或通行金鑰完成驗證。核對 App 和瀏覽器顯示的短碼並授權後，返回 Zorid 即可開啟同一個工作區。
