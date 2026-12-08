# Zorid 產品脈絡

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Zorid 是供個人使用者和 AI agent 共用的知識庫。使用者透過圖形介面閱讀筆記、整理資料、找回來源。Agent 使用 CLI，透過相同的公開 API 查詢與編輯工作區資料。

## Product Purpose

先保存手上的筆記、文件或資料，再隨工作需要補上屬性、關聯與集合。使用者應能回到原始資料，並用可重複執行的檢視找回相關物件。

## Capabilities and Constraints

- Object 是內容與結構化資料的共同基礎。每個 Object 都能擁有正文，也能獨立於集合存在。
- Property 可以引用其他 Object。Object 可以屬於多個集合，View 保存查詢及顯示設定，也可以嵌入正文。
- 正文支援離線編輯及重新連線後合併。使用者與 agent 各自以自己的身分操作。
- Web 與 CLI 是目前的主要入口。Electron 桌面端及 Capacitor 手機與 iPad 端屬於後續整合範圍，進度見 [IMPLEMENTATION.md](IMPLEMENTATION.md)。
