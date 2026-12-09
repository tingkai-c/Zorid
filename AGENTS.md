# Zorid 開發工具

- **Codex** 使用 Astra 擔任主 agent，適合獨立並行的工作交給 Sol subagent。模型設定見 [.codex/config.toml](.codex/config.toml)。
- **GitHub** 用 `gh` CLI 管理 repo、issue 和 [Zorid GitHub Project](https://github.com/users/tingkai-c/projects/2)。依 [IMPLEMENTATION.md](IMPLEMENTATION.md) 的驗收條件更新看板，在 issue 記錄實測結果。
- **Monorepo** 從 repo 根目錄用 `bun install --frozen-lockfile` 安裝 TypeScript 工作區依賴，用 Bun 執行腳本和建置。編輯器使用 Lexical，正文共編使用 Yjs。Go backend 負責 PostgreSQL 存取，供 agent 使用的 Go CLI 與圖形 client 共用公開 API。目錄分工與啟動方式見 [README.md](README.md)。

## 使用者資料遷移

Zorid 目前是 alpha。開發與驗收以新帳號、新工作空間為基準，略過舊版使用者資料遷移。從第一個 stable 版本起，後續升級若改變使用者資料格式或歸屬，須提供遷移流程並驗證原有資料仍可存取。

## 設計與實測

- **共用控制項** 按鈕使用 [Base UI Button 的 Zorid 包裝元件](web/src/ui/button.tsx)，圖示從 `lucide-react` 匯入。純圖示按鈕要提供可辨識的名稱。
- **介面設計** 變更版面、互動或視覺樣式前使用 `$impeccable`，從 repo 根目錄載入 [PRODUCT.md](PRODUCT.md) 和 [DESIGN.md](DESIGN.md)。新工作樹先執行 `bun run setup:impeccable`，再重新載入 Codex。
- **互動參考** 對照其他編輯器時，用 [REA 的 reverse-engineer-anything skill](https://github.com/morluto/rea/tree/main/.agents/skills/reverse-engineer-anything) 擷取公開範例或官方操作影片，再用 Playwright 比對浮層位置、焦點與進退場。
- **Web** 用 `bun run build:web` 建置正式版，再用 Playwright 操作變更涉及的流程。檢查游標、hover、鍵盤焦點、選單、動畫與減少動態偏好；編輯器變更也要檢查中文組字、選取與復原。截取桌面及窄螢幕的實際畫面，打開圖片檢查。完整跨端測試為 `bun run --cwd e2e test`，資料庫、憑證與截圖設定見 [e2e/README.md](e2e/README.md)。
- **Android** 用 Orca 的 `orca-emulator-android` 工具和 Android SDK／ADB 操作模擬器。驗證跨裝置共編時，開兩台獨立 AVD，用不同測試身分開啟同一份文件，檢查兩端編輯結果並截圖。
- **iPad** 用 Playwright WebKit 的 iPad profile 檢查瀏覽器行為。原生觸控、游標和中文組字在 iPad WKWebView 實測，回報時標明執行環境。[iPad 測試說明](e2e/ipad/README.md)
- **Apple 簽名** 在這台開發機進行 iOS、iPadOS 或 macOS 簽名時，到 `~/Certificates/` 查找簽名所需材料。版本庫只記錄目錄位置，憑證、私鑰與密碼留在本機。
- **桌面** 在 Electron client 可執行時，啟動 app，用 Playwright 操作實際視窗並截圖。桌面與 Capacitor 手機、iPad 的整合時程見 [IMPLEMENTATION.md](IMPLEMENTATION.md)。
