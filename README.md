# Klac

Klac 是供個人和 AI agent 共用的知識庫。使用者可以直接存下一份 PDF、一頁筆記或一筆聯絡人資料，之後再加上屬性、集合、引用與檢視。每個 Object 都能附上可離線編輯的正文。

本 repo 目前收錄系統設計與開發計畫。前端採用 React、TypeScript、Lexical 和 Yjs，套件管理、前端腳本與測試採用 Bun，Object API 採用 Go 與 PostgreSQL。提供 Web、桌面、手機、iPad 與 CLI 五種 client。Agent 透過 CLI 使用與圖形端相同的公開 API。

- [系統架構](ARCHITECTURE.md) 說明資料模型、同步、搜尋、檔案與擴充方式。
- [實作步驟](IMPLEMENTATION.md) 列出開發順序和各階段的驗收情境。
