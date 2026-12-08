# iOS 與 iPadOS

iPhone 與 iPad 共用此 Capacitor 工程。依 [Mobile 設定](../README.md) 建置前端及設定 `ZORID_MOBILE_URL`，再從儲存庫根目錄執行：

```sh
bun run --cwd mobile sync ios
open mobile/ios/App/App.xcodeproj
```

在 Xcode 選擇 `App` scheme 和 iPhone 或 iPad 模擬器。實機建置時，為 `App` 與 `PDFShareExtension` 選擇同一個 Apple Developer Team，並讓兩個 target 的 provisioning profile 都包含 `group.dev.klac.mobile`。

從「檔案」開啟單一 PDF，選擇「分享」與「Zorid」。分享面板關閉後開啟 Zorid，登入目的工作空間並確認匯入。用瀏覽器從檔案庫下載該檔案，比對兩份 PDF 的 SHA-256。iOS 的邊緣滑動也可回到上一個搜尋結果頁面。

私有 CI 的 [iOS PDF share verification](../../.github/workflows/ios-pdf-share.yml) 在 iPhone 17（iOS 26.2）模擬器建置 App 與分享延伸功能，從系統分享面板送出與桌面驗收相同的兩頁 PDF，並比對 App Group 中的原始位元組。測試也驗證 WebView 能完整讀取和移除多區塊 PDF。工作空間上傳與 Web 下載依上段在裝置上驗收。[模擬器實測紀錄](https://github.com/tingkai-c/Zorid/actions/runs/48146217601)
