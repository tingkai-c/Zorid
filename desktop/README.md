# Zorid Desktop

Electron 使用共用的 Web renderer。先依[後端說明](../backend/README.md)啟動 Go API 並取得工作空間 ID 和存取權杖。從 repo 根目錄執行：

```sh
bun install --frozen-lockfile
ZORID_API_ORIGIN=http://localhost:8080 bun run dev:desktop
```

省略 `ZORID_API_ORIGIN` 時使用 `http://localhost:8080`。連到遠端 API 時請使用 HTTPS，並將環境變數設定為 API 的 origin，例如 `https://zorid.example.org`。

`bun run build:desktop` 會建置正式版 renderer，並將包含 Electron runtime 的應用程式放到 `desktop/dist/Zorid-<platform>-<arch>/`，終端會顯示執行檔路徑。啟動正式版時同樣可用 `ZORID_API_ORIGIN` 指定 API。執行檔需和同一資料夾內的 runtime 檔案一起保留。

## macOS DMG 與簽名

在 macOS 從 repo 根目錄執行 `bun run build:desktop:dmg`。輸出為 `desktop/dist/Zorid-<version>-mac-<arch>.dmg`，架構依建置機器的 Bun 執行檔而定，Apple Silicon 使用 `arm64`，Intel 使用 `x64`。可以用 `ZORID_RELEASE_VERSION` 設定三段式版本號，預設採用 `desktop/package.json` 的版本。沒有簽名憑證時，建置會使用 ad-hoc 簽名供本機測試。

正式發佈使用 Developer ID Application 簽名與 Apple 公證。建置需要 Xcode，並從環境讀取下列五項資料。資料需同時提供。

- `ZORID_MAC_P12_BASE64` 為含私鑰的 Developer ID Application PKCS#12 檔案的 Base64。
- `ZORID_MAC_P12_PASSWORD` 為 PKCS#12 的匯出密碼。
- `ZORID_NOTARY_KEY_BASE64` 為 App Store Connect 團隊 API 私鑰 `.p8` 的 Base64。
- `ZORID_NOTARY_KEY_ID` 與 `ZORID_NOTARY_ISSUER_ID` 分別是該金鑰的 Key ID 與團隊的 Issuer ID。

本機簽名材料放在 `~/Certificates/`。建置會建立臨時鑰匙圈，簽署 app 及 DMG，提交 DMG 給 Apple 公證並附加公證票證，最後清除臨時檔案與鑰匙圈。 [Apple 的 macOS 發佈說明](https://developer.apple.com/documentation/xcode/packaging-mac-software-for-distribution)

安裝包包含 Go CLI，建置需要 Go 1.23 以上。Homebrew 或 Debian 安裝完成後可執行 `zorid --help`。Linux 桌面程式可從應用程式選單或 `zorid-desktop` 啟動。
