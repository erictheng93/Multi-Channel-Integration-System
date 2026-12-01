# Tags 模組 — 對話與客戶分類

> **位置**: `src/modules/tags/`  
> **角色**: 給對話與客戶貼標籤，方便篩選、聚類、統計。

---

## 1. 這個模組是什麼？

每個對話、每個客戶都可以貼上多個彩色標籤（如「VIP」「退貨」「待跟進」），方便後續搜尋、批次處理、報表分組。

## 2. 解決什麼問題？

| 場景 | Tags 模組做什麼 |
|---|---|
| 想標出「需要跟進」的對話 | 貼 `待跟進` 標籤 |
| 業務想知道本月有多少 VIP 來訊 | `GET /api/tags/:id/customers` 列出帶 VIP 的人 |
| 標籤名打錯字 | `PUT /api/tags/:id` 改名（顏色、描述也能改） |
| 想批次給 50 個對話加標籤 | `POST /api/conversations/bulk`（`add_tags`，conversations 模組） |
| 查看標籤使用情況 | `GET /api/tags/:id/stats` |

## 3. 主要功能

- **建立與管理**：名稱、顏色、描述；新建標籤一律為全域（`teamId = null`）
- **顏色標準化**：6 位 hex；3 位自動補成 6 位；無效預設藍 `#3B82F6`
- **多重指派**：對話與客戶都可貼多個標籤
- **使用統計**：`GET /api/tags/:id/stats`
- **軟刪除**：`isActive=false` 而非真刪

## 4. 操作介面入口

| 介面 | 用途 |
|---|---|
| `CustomerTags.vue` | 主入口 |
| `TagsList.vue` / `TagCard.vue` | 列表 |
| `TagFormModal.vue` | 建 / 編輯 |
| `TagsToolbar.vue` | 批次操作工具列 |
| `TagSelector.vue` | 對話 / 客戶頁面內的下拉指派 |
| `TagStatsModal.vue` / `TagStatsOverview.vue` / `TagStatsActivity.vue` | 統計 |

## 5. 主要 API 端點

全部需 JWT。建立、更新及刪除標籤定義僅限管理員。標籤列表由 customer 模組的 `GET /api/customers/tags/available` 提供。

| 方法 | 路徑 | 用途 |
|---|---|---|
| POST | `/api/tags` | 建立 |
| PUT / DELETE | `/api/tags/:id` | 更新 / 軟刪除 |
| GET | `/api/tags/:id/stats` | 使用統計 |
| GET | `/api/tags/:id/customers` | 帶此標籤的客戶（依客戶團隊範圍） |
| GET | `/api/tags/:id/conversations` | 帶此標籤的對話（依對話可見範圍） |

## 6. 涉及的 Durable Objects

**不直接使用 DO**。

## 7. 邊界案例與小細節

- **顏色僅接受 hex 格式**（`#RGB` / `#RRGGBB`）：其他格式（rgb / hsl）不支援
- **軟刪除便於稽核**：被刪標籤管理員仍可查；一般 UI 過濾掉
- **團隊範圍**：`team_id` 可空 → 全域標籤；新建標籤都是全域
- **每次操作寫 activity log**：建立 / 更新 / 刪除都經 `ActivityCapture` 留下稽核痕跡

## 8. 常見疑難

| 症狀 | 排查方向 |
|---|---|
| 顏色顯示錯誤 | 檢查是否傳了 3 位 hex（會自動補但要確認） |
| 標籤刪了還在用 | 軟刪除設計，要查 `isActive=false` |

---

**相關模組**：[conversations](./conversations.md)、[customer](./customer.md)
