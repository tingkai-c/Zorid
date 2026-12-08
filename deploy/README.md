# 自架 Zorid 帳號服務

從 repo 根目錄啟動。首次設定時，在權限為 `0600` 的 `.env` 放入三個獨立隨機值，每個值可用 `openssl rand -hex 32` 產生：

```dotenv
ZORID_POSTGRES_PASSWORD=<資料庫密碼>
BETTER_AUTH_SECRET=<長期保留的 session 簽名密鑰>
ZORID_BOOTSTRAP_CODE=<首次註冊設定碼>
```

```sh
docker compose up -d --build web
```

開啟 **http://localhost:8088**，使用首次註冊設定碼建立 passkey。請在同一個網域登入和註冊。公開部署時將 `ZORID_PUBLIC_URL` 設為固定的 HTTPS origin，並用 TLS 反向代理將該網域導向 Web 容器。Web 同源提供登入介面、`/api/auth/*` 及 Go 的 `/v1/*`。容器間使用私有網路。若 PostgreSQL 密碼包含 URL 保留字元，請在 `ZORID_COMPOSE_DATABASE_URL` 設定正確編碼的 DSN。

首次註冊後保留 `BETTER_AUTH_SECRET`，備份 PostgreSQL。設定碼用途限於建立第一個帳號。首次登入會建立個人 workspace。若使用 passkey，請將它保存在可備份或同步的密碼管理器。更換初始設定碼無法復原已建立的帳號。

## 開放自行註冊

`ZORID_SIGNUP_MODE` 預設為 `private`，由設定碼或指定的 Google 帳號建立第一個帳號。在主機的 `.env` 設定 `ZORID_SIGNUP_MODE=self-service`，即可讓每位使用者建立自己的 passkey 帳號。若已設定 Google OAuth，使用已驗證電子郵件的 Google 帳號也可直接註冊。每個新帳號首次登入時會建立自己的 workspace。自行註冊模式不使用 `ZORID_BOOTSTRAP_CODE` 或 `ZORID_GOOGLE_OWNER_EMAIL`。

## 設定 Google 登入

在 Google Auth Platform 建立 **Web application** 類型的 OAuth 用戶端。在 Authorized redirect URIs 加入與 Zorid 公開網址完全相符的回呼網址，例如 `https://你的網域/api/auth/callback/google`。本機 Compose 的預設回呼網址為 `http://localhost:8088/api/auth/callback/google`。若 Google OAuth 應用程式處於測試模式，請將要使用的帳號加入測試使用者。[Google OAuth 設定說明](https://developers.google.com/identity/protocols/oauth2/web-server)

在同一份 `.env` 設定用戶端憑證。有需要時，填入可建立第一個帳號的 Gmail 或 Google Workspace 電子郵件。

```dotenv
GOOGLE_REDIRECT_URI=<選填，Google 登記的完整回呼網址，包含結尾斜線（如有）>
GOOGLE_CLIENT_ID=<OAuth 用戶端 ID>
GOOGLE_CLIENT_SECRET=<OAuth 用戶端密鑰>
ZORID_GOOGLE_OWNER_EMAIL=<選填，僅用於首次註冊>
```

執行 `docker compose up -d --build web` 套用設定。在尚未建立任何帳號時，指定的 Google 帳號可用「使用 Google 登入」建立第一個帳號。Google 和初始設定碼共用同一次註冊名額。若已使用 passkey 建立帳號，請先以 passkey 登入，再從已登入的介面連結你的 Google 帳號。連結後，兩種登入方式都會進入原有工作空間。

## CLI 與選用服務

```sh
zorid login
zorid object get --id <物件ID>
```

本機預設連到 Compose 的 `http://localhost:8088`。遠端部署可用 `ZORID_API_URL=https://你的網域 zorid login`。CLI 顯示連結與短碼。在信任的瀏覽器登入、核對短碼後確認授權，即可在終端機操作同一工作空間。可在另一台裝置完成確認，CLI 所用的服務網址必須能從該裝置連線。既有 agent 繼續使用各自的 workspace 憑證。

上述啟動指令只啟動帳號、API、Web 和資料庫。需要檔案服務與語意搜尋時，可執行 `docker compose up -d object-storage embedding`。

## 編輯器與 API 使用不同網域

若主機的 80 與 443 可由 Zorid 使用，在部署的 `.env` 設定兩個公開網址。以下網域可依部署替換。

```dotenv
ZORID_PUBLIC_URL=https://web.zorid.app
ZORID_PUBLIC_API_URL=https://api.zorid.app
```

在 Cloudflare 為這兩個子網域新增指向主機公網位址的 DNS 記錄。Caddy 需要能從外部收到憑證驗證請求。啟用 Cloudflare 代理時，該主機的 TLS 模式應使用 Full (strict)。在 `.env` 將 `ZORID_EDGE_TRUSTED_PROXIES` 設為以空格分隔的 Cloudflare IPv4 與 IPv6 CIDR，讓登入限流使用訪客 IP。定期依官方清單更新，直接由 Caddy 對外提供服務時可留空。[Cloudflare IP 清單](https://www.cloudflare.com/ips/)

啟動服務：

```sh
docker compose -f compose.yaml -f deploy/compose.edge.yaml up -d --build edge
```

編輯器網域提供網頁、登入回呼及同源的 `/v1/*`。API 網域只轉送 `/v1/*`。CLI 可在首次登入時指定兩者：

```sh
ZORID_API_URL=https://api.zorid.app ZORID_AUTH_URL=https://web.zorid.app zorid login
```

入口連接埠與綁定位址可分別透過 `ZORID_EDGE_HTTP_PORT`、`ZORID_EDGE_HTTPS_PORT`、`ZORID_EDGE_BIND` 調整。若主機已有 TLS 反向代理，將兩個網域整合到既有入口，依 [Caddy 路由](Caddyfile.edge) 分流即可。首頁網域可獨立部署。
