# iOS 與 iPadOS

iPhone 與 iPad 共用此 Capacitor 工程。依 [Mobile 設定](../README.md) 建置前端及設定 `KLAC_MOBILE_URL`，再從儲存庫根目錄執行：

```sh
bun run --cwd mobile sync ios
open mobile/ios/App/App.xcodeproj
```

在 Xcode 選擇 `App` scheme 和 iPhone 或 iPad 模擬器。實機建置時，為 `App` 與 `PDFShareExtension` 選擇同一個 Apple Developer Team，並讓兩個 target 的 provisioning profile 都包含 `group.dev.klac.mobile`。

從「檔案」開啟單一 PDF，選擇「分享」與「Klac」。分享面板關閉後開啟 Klac，登入目的工作空間並確認匯入。用瀏覽器從檔案庫下載該檔案，比對兩份 PDF 的 SHA-256。iOS 的邊緣滑動也可回到上一個搜尋結果頁面。

私有 CI 的 [iOS PDF share verification](../../.github/workflows/ios-pdf-share.yml) 在 iPhone 模擬器建置 App 與分享延伸功能，並以測試頁面驗證 App Group 裡的多區塊 PDF 能由 WebView 完整讀取和移除。系統分享面板、工作空間上傳和 Web 下載的端對端流程依上段在裝置上驗收。
