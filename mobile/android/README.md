# Android

使用 Java 21、Android SDK Platform 35 和 Build Tools 35.0.0。從儲存庫根目錄執行以下指令，同步並建置測試 APK。

```sh
ZORID_MOBILE_URL=https://zorid.example.com bun run --cwd mobile sync android
cd mobile/android
./gradlew :app:assembleDebug
```

APK 位於 `app/build/outputs/apk/debug/app-debug.apk`。可用 Android Studio 或 `adb install` 安裝。

本機測試可用 `adb reverse tcp:4173 tcp:4173` 將裝置的 loopback 接到電腦上的 Web 服務，並在同步時設定 `ZORID_MOBILE_URL=http://localhost:4173`。Web 服務需代理 `/api/auth` 和 `/v1`，認證服務的公開網址也要設定為相同的 Web origin。

## 登入驗收

1. 在 Zorid 按「在瀏覽器登入」，確認 Android 開啟系統瀏覽器。使用通行金鑰或已啟用的 Google 登入，核對瀏覽器與 App 顯示的裝置代碼，再按「授權裝置」。
2. 在瀏覽器按「返回 Zorid 應用程式」，確認 App 載入同一工作空間。用 `adb shell am force-stop dev.klac.mobile` 結束 App，再從桌面開啟並確認工作空間仍可載入。
3. 在 App 登出後再重啟一次，確認顯示登入頁。另試一次拒絕授權，確認 App 顯示拒絕結果並可重新登入。

App 以 Android Keystore 的金鑰加密裝置工作階段。返回連結 `zorid://auth/complete` 只會將 App 帶到前景，App 透過授權輪詢取得工作階段。

自動驗收使用已安裝測試 APK、尚未登入的 Android 模擬器。先安裝 Playwright Chromium，啟動使用獨立測試資料庫且開啟自助註冊的服務。以下範例直接呼叫裝置上的返回連結，在測試主機的 Chromium 以虛擬通行金鑰登入和授權。

```sh
adb -s emulator-5554 reverse tcp:4173 tcp:4173
ZORID_WEB_URL=http://localhost:4173 ZORID_ANDROID_SERIAL=emulator-5554 \
  bun run --cwd e2e test:android-auth
```

設定 `ZORID_SCREENSHOT_DIR` 可保留驗收截圖。如果 ADB 使用其他路徑或伺服器連接埠，可設定 `ZORID_ANDROID_ADB` 和 `ZORID_ANDROID_ADB_PORT`。

## PDF 分享與搜尋

驗收 5.1 時，使用與桌面拖放相同的兩頁 PDF。將它複製到裝置的 `Download` 資料夾後，從 Files 長按檔案、選擇分享，再從系統分享面板選 Zorid。確認登入畫面顯示該檔名，選擇目的工作空間並按「匯入 PDF」。回到 Web 的同一工作空間，開啟剛匯入的檔案，按「下載原檔」，再用 `cmp original.pdf downloaded.pdf` 驗證下載內容與原件逐位元組相同。

搜尋驗收需啟動搜尋索引工作程序。待 PDF 的兩頁索引完成後，搜尋同時出現在兩頁的詞，開啟第二頁的結果。確認預覽顯示該頁內容，再按 Android 的返回鍵。搜尋結果應保留原關鍵字，並可從清單打開第一頁。
