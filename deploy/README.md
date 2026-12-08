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

首次註冊後保留 `BETTER_AUTH_SECRET`，備份 PostgreSQL。設定碼用途限於建立第一個帳號。首次登入會建立個人 workspace。瀏覽器或密碼管理器保管 passkey。此 alpha 版本以首次註冊的 passkey 登入；請將它保存在可備份或同步的密碼管理器。更換初始設定碼無法復原已建立的帳號。

```sh
zorid login
zorid object get --id <物件ID>
```

本機預設連到 Compose 的 `http://localhost:8088`。遠端部署可用 `ZORID_API_URL=https://你的網域 zorid login`。CLI 顯示連結與短碼。在信任的瀏覽器登入、核對短碼後確認授權，即可在終端機操作同一工作空間。可在另一台裝置完成確認，CLI 所用的服務網址必須能從該裝置連線。既有 agent 繼續使用各自的 workspace 憑證。

上述啟動指令只啟動帳號、API、Web 和資料庫。需要檔案服務與語意搜尋時，可執行 `docker compose up -d object-storage embedding`。
