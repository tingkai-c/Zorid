# Klac Desktop

Electron 使用共用的 Web renderer。先依[後端說明](../backend/README.md)啟動 Go API 並取得工作空間 ID 和存取權杖。從 repo 根目錄執行：

```sh
bun install --frozen-lockfile
KLAC_API_ORIGIN=http://localhost:8080 bun run dev:desktop
```

省略 `KLAC_API_ORIGIN` 時使用 `http://localhost:8080`。連到遠端 API 時請使用 HTTPS，並將環境變數設定為 API 的 origin，例如 `https://klac.example.org`。

`bun run build:desktop` 會建置正式版 renderer，並將包含 Electron runtime 的應用程式放到 `desktop/dist/Klac-<platform>-<arch>/`，終端會顯示執行檔路徑。啟動正式版時同樣可用 `KLAC_API_ORIGIN` 指定 API。執行檔需和同一資料夾內的 runtime 檔案一起保留。
