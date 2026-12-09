# Zorid Desktop

Electron 使用共用的 Web renderer。按下登入後，應用程式會在系統瀏覽器開啟裝置授權頁。用通行金鑰或 Google 登入並確認授權，桌面程式便會開啟工作空間。桌面程式使用系統提供的加密機制儲存登入工作階段。Linux 若沒有可用的系統金鑰圈，登入只保留到程式結束。

本機開發時，先依[部署說明](../deploy/README.md)啟動包含認證服務的本機環境，再從 repo 根目錄執行：

```sh
bun install --frozen-lockfile
ZORID_AUTH_ORIGIN=http://localhost:8088 ZORID_API_ORIGIN=http://localhost:8088 bun run dev:desktop
```

預設使用 `https://web.zorid.app` 進行認證，並連到 `https://api.zorid.app`。可用 `ZORID_AUTH_ORIGIN` 指定同時提供 Web 與認證路由的 origin，並用 `ZORID_API_ORIGIN` 指定 API 的 origin。遠端服務須使用 HTTPS，本機迴圈位址可使用 HTTP。

`bun run build:desktop` 會建置正式版 renderer，並將包含 Electron runtime 的應用程式放到 `desktop/dist/Zorid-<platform>-<arch>/`，終端會顯示執行檔路徑。正式版也支援上述環境變數。執行檔需和同一資料夾內的 runtime 檔案一起保留。

## macOS DMG 與簽名

在 macOS 從 repo 根目錄執行 `bun run build:desktop:dmg`。輸出為 `desktop/dist/Zorid-<version>-mac-<arch>.dmg`，架構依建置機器的 Bun 執行檔而定，Apple Silicon 使用 `arm64`，Intel 使用 `x64`。可以用 `ZORID_RELEASE_VERSION` 設定三段式版本號，預設採用 `desktop/package.json` 的版本。沒有簽名憑證時，建置會使用 ad-hoc 簽名供本機測試。

正式發佈使用 Developer ID Application 簽名與 Apple 公證。建置需要 Xcode，並從環境讀取下列五項資料。資料需同時提供。

- `ZORID_MAC_P12_BASE64` 為含私鑰的 Developer ID Application PKCS#12 檔案的 Base64。
- `ZORID_MAC_P12_PASSWORD` 為 PKCS#12 的匯出密碼。
- `ZORID_NOTARY_KEY_BASE64` 為 App Store Connect 團隊 API 私鑰 `.p8` 的 Base64。
- `ZORID_NOTARY_KEY_ID` 與 `ZORID_NOTARY_ISSUER_ID` 分別是該金鑰的 Key ID 與團隊的 Issuer ID。

本機簽名材料放在 `~/Certificates/`。建置會建立臨時鑰匙圈，簽署 app 及 DMG，提交 DMG 給 Apple 公證並附加公證票證，最後清除臨時檔案與鑰匙圈。 [Apple 的 macOS 發佈說明](https://developer.apple.com/documentation/xcode/packaging-mac-software-for-distribution)

安裝包包含 Go CLI，建置需要 Go 1.23 以上。Homebrew 或 Debian 安裝完成後可執行 `zorid --help`。Linux 桌面程式可從應用程式選單或 `zorid-desktop` 啟動。
