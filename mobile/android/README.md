# Android

使用 Java 21、Android SDK Platform 35 和 Build Tools 35.0.0。從儲存庫根目錄執行以下指令，同步並建置測試 APK。

```sh
ZORID_MOBILE_URL=https://zorid.example.com bun run --cwd mobile sync android
cd mobile/android
./gradlew :app:assembleDebug
```

APK 位於 `app/build/outputs/apk/debug/app-debug.apk`。可用 Android Studio 或 `adb install` 安裝。

本機測試可用 `adb reverse tcp:4173 tcp:4173` 將裝置的 loopback 接到電腦上的 Web 服務，並在同步時設定 `ZORID_MOBILE_URL=http://localhost:4173`。Web 服務需同時代理 `/v1` 到測試 API。用系統 Files 應用程式選取下載的 PDF 並分享至 Zorid。登入並確認工作空間後，從同一工作空間的 Web 檔案庫下載原始版本。

驗收 5.1 時，使用與桌面拖放相同的兩頁 PDF。將它複製到裝置的 `Download` 資料夾後，從 Files 長按檔案、選擇分享，再從系統分享面板選 Zorid。確認登入畫面顯示該檔名，選擇目的工作空間並按「匯入 PDF」。回到 Web 的同一工作空間，開啟剛匯入的檔案，按「下載原檔」，再用 `cmp original.pdf downloaded.pdf` 驗證下載內容與原件逐位元組相同。

搜尋驗收需啟動搜尋索引工作程序。待 PDF 的兩頁索引完成後，搜尋同時出現在兩頁的詞，開啟第二頁的結果。確認預覽顯示該頁內容，再按 Android 的返回鍵。搜尋結果應保留原關鍵字，並可從清單打開第一頁。
