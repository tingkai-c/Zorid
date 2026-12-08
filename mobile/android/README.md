# Android

使用 Java 21、Android SDK Platform 35 和 Build Tools 35.0.0。從儲存庫根目錄執行以下指令，同步並建置測試 APK。

```sh
KLAC_MOBILE_URL=https://klac.example.com bun run --cwd mobile sync android
cd mobile/android
./gradlew :app:assembleDebug
```

APK 位於 `app/build/outputs/apk/debug/app-debug.apk`。可用 Android Studio 或 `adb install` 安裝。

本機測試可用 `adb reverse tcp:4173 tcp:4173` 將裝置的 loopback 接到電腦上的 Web 服務，並在同步時設定 `KLAC_MOBILE_URL=http://localhost:4173`。Web 服務需同時代理 `/v1` 到測試 API。用系統 Files 應用程式選取下載的 PDF 並分享至 Klac。登入並確認工作空間後，從同一工作空間的 Web 檔案庫下載原始版本。
