# Zorid

開啟[網頁編輯器](https://web.zorid.app)，使用 Google 或建立通行金鑰即可進入個人工作區。自架登入服務與 `zorid login` 設定請見[部署說明](deploy/README.md)。

Zorid 是供個人和 AI agent 共用的知識庫。使用者可以直接存下一份 PDF、一頁筆記或一筆聯絡人資料，之後再加上屬性、集合、引用與檢視。每個 Object 都能附上可離線編輯的正文。

目前 Web 與 agent CLI 可建立物件、自訂欄位、設定引用、管理多個集合，並儲存與重新執行檢視。Web 使用 React、TypeScript 與 Bun，公開 API 使用 Go 與 PostgreSQL。正文採用 Lexical 和 Yjs，支援分欄、巢狀 block、表格、內嵌檢視以及離線合併。把單一檔案（上限 32 MiB）拖入工作空間，即可在「所有物件」開啟。PDF 直接進入閱讀畫面；其他格式可下載原檔。每次新匯入都建立獨立物件。正文可插入來源引用，連回指定檔案版本、PDF 頁碼或巢狀區塊。在 ⌘K（Windows／Linux 用 Ctrl+K）或 CLI 可用關鍵字和自然語言搜尋筆記與 PDF，直接開啟命中的區塊或頁面。Electron 桌面版共用同一個編輯器，可直接拖入 PDF。Agent 透過 CLI 使用與圖形端相同的公開 API。

工作區可以同時開啟筆記和 PDF。點分頁列的「＋」搜尋並開啟另一個物件，或按住 ⌘／Ctrl 點物件連結。拖曳分頁可以排序，每個分頁都有自己的上一頁與下一頁。

在正文輸入 `/` 可搜尋區塊。選取一段文字後，點留言按鈕或按 ⌘／Ctrl + Shift + M 建立註解；右上角的「留言」可開啟整頁討論。點標題上方的圖示可更換 emoji、Lucide 圖示或上傳圖片。

- [系統架構](ARCHITECTURE.md) 說明資料模型、同步、搜尋、檔案與擴充方式。
- [介面設計](DESIGN.md) 記錄 Web 與原生客戶端共用的極簡設計方向。
- [實作步驟](IMPLEMENTATION.md) 列出開發順序和各階段的驗收情境。

## Monorepo

| 目錄 | 職責 |
|---|---|
| [backend/](backend/) | Go API、PostgreSQL migration、workspace 與身分配置 |
| [core/](core/) | TypeScript 共用 Object 契約及 API client |
| [web/](web/) | React Web 入口 |
| [cli/](cli/) | Agent 使用的 Go CLI |
| [desktop/](desktop/) | Electron 主程序、共用 renderer 與本機桌面建置 |
| [mobile/ios/](mobile/ios/) · [mobile/android/](mobile/android/) | Capacitor 原生工程，iPhone 和 iPad 共用 iOS 工程 |
| [e2e/](e2e/) | 跨 Web、API、CLI 的驗收測試 |

## 啟動本機開發環境

使用 Go 1.23+、Bun 1.3.11 和 PostgreSQL 16。已有 PostgreSQL 可直接設定 `ZORID_DATABASE_URL`。用 Docker Compose 啟動本機資料庫時，請設定並保留同一個開發密碼。

```sh
export ZORID_POSTGRES_PASSWORD='klac-local-dev'
export ZORID_S3_ENDPOINT=http://127.0.0.1:8333
export ZORID_S3_BUCKET=klac-files
export ZORID_S3_ACCESS_KEY_ID=klac-local
export ZORID_S3_SECRET_ACCESS_KEY=klac-local-storage
docker compose up -d --build --wait postgres object-storage embedding
export ZORID_DATABASE_URL="postgres://klac:${ZORID_POSTGRES_PASSWORD}@127.0.0.1:5432/klac?sslmode=disable"
go run ./backend migrate
go run ./backend provision -workspace demo -actor me -kind user -role writer
go run ./backend provision -workspace demo -actor assistant -kind agent -role writer
ZORID_DOCUMENT_HELPER="$PWD/cli/document.ts" go run ./backend serve
```

PostgreSQL 保存物件、版本及筆記，原始檔案存於 S3 相容的 bucket。本機 Compose 使用 SeaweedFS 與獨立的持久化 volume。預設 Compose 專案名稱為 `klac`。若既有開發環境使用其他專案名稱，請沿用該名稱以存取原有的 volume。備份工作區時需同時保存資料庫與 bucket。

API 啟動時會一併執行搜尋索引工作。請在執行 Go backend 的主機安裝 Poppler 的 `pdftotext`。首次啟動 embedding 服務會下載固定版本的 multilingual E5 模型並保存於 volume，之後在本機推論。純影像的 PDF 需要先做 OCR 才有可搜尋文字。

共編 API 會呼叫 Bun 的 Yjs helper，先在 repo 根目錄執行 `bun install --frozen-lockfile`。兩次 provision 分別輸出使用者和 agent 的憑證。API 預設在 `127.0.0.1:8080` 監聽。在另一個終端從 repo 根目錄啟動 Web，使用 `demo` 和使用者 token 連線。CLI 使用 agent token，操作方式見 [CLI 說明](cli/README.md)。

```sh
bun install --frozen-lockfile
bun run dev:web
```

桌面端使用同一組工作空間與 API。從根目錄執行 `bun run dev:desktop` 即可開啟視窗，或使用 `bun run build:desktop` 產生包含 Electron runtime 的本機應用程式。[桌面啟動與打包說明](desktop/README.md)

## 驗證

```sh
go test ./backend/... ./cli/...
bun test ./core
bun run build:web
```

資料庫驗收的環境設定見 [backend 說明](backend/README.md)。瀏覽器跨端驗收見 [e2e 說明](e2e/README.md)。

## 安裝與更新桌面版

Mac 需先安裝 Homebrew，並用有 Zorid 私有 repo 讀取權限的 GitHub 帳號登入。第一次安裝請執行：

```sh
brew install gh
gh auth login --hostname github.com --git-protocol https
gh auth setup-git
brew tap tingkai-c/zorid https://github.com/tingkai-c/Zorid.git
if brew command trust >/dev/null 2>&1; then brew trust tingkai-c/zorid; fi
brew zorid-update
open -a Zorid
zorid --help
```

以前用 Homebrew 安裝 Klac 的使用者，先結束 Klac，再執行下列指令移除舊程式與 tap，然後依上方步驟安裝 Zorid。標準解除安裝會保留使用者資料，Zorid 首次開啟時會沿用原本的設定檔。

```sh
brew uninstall --cask tingkai-c/klac/klac
brew untap tingkai-c/klac
```

之後關閉 Zorid，再更新並重新開啟：

```sh
brew zorid-update
open -a Zorid
```

Apple Silicon 與 Intel 會各自下載對應的 DMG。Ubuntu／Debian amd64 使用者可從 [GitHub Releases](https://github.com/tingkai-c/Zorid/releases) 下載 `Zorid-linux-amd64.deb`，執行 `sudo apt install ./Zorid-linux-amd64.deb` 安裝或升級。桌面版連線到既有 Zorid API。

維護者在通過測試的 commit 建立並推送 `desktop-vX.Y.Z` 標籤即可發版。GitHub Actions 會建置 Linux 與兩種 Mac 安裝包、簽名與公證 macOS 版本、驗證 Homebrew 安裝，並將新版 cask 寫入預設分支。
