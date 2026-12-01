# TypeScript 路徑別名指南

後端（`src/`、`shared/`）以 `tsconfig.json` 的 `paths` 定義別名；前端另在 `frontend/vite.config.ts` 定義 `@`（`frontend/src`）與 `@shared`（根目錄 `shared/`）。

## 可用別名（後端，以 `tsconfig.json` 為準）

| 別名 | 對應路徑 |
|------|----------|
| `@/*` | `src/*` |
| `@modules/*` | `src/modules/*` |
| `@infrastructure/*` | `src/infrastructure/*` |
| `@auth/*`、`@conversations/*`、`@teams/*`、`@customer/*`、`@integrations/*`、`@messaging/*`、`@file-management/*`、`@activities/*`、`@notifications/*`、`@qrcode/*`、`@reports/*` | `src/modules/<名稱>/*` |
| `@shared/*` | `shared/*`（根目錄，不是 `src/shared`） |

新增別名時只改 `tsconfig.json`，不要在文件中維護另一份清單。

## 規則

- 同一模組內的近距離引用用相對路徑（`./`、`../`）。
- 跨模組或要往上三層以上（`../../../`）一律改用別名。
- 由 pre-commit 的 `bun scripts/check-import-paths.ts` 強制：只檢查暫存的 `.ts`/`.tsx`（排除 `.d.ts` 與 `scripts/`），出現三層以上 `../` 的 import 會讓提交失敗，並印出別名建議。

```typescript
// 正確
import { logger } from '@/utils/logger';
import { AuthService } from '@auth/services/auth';
import { helper } from './helper';

// 錯誤（會被 pre-commit 擋下）
import { logger } from '../../../utils/logger';
```

## 批次遷移

`scripts/migrate-to-path-aliases.ts` 可把相對路徑批次轉成別名，執行前先看其內建的別名對照表是否仍符合 `tsconfig.json`。

```bash
bunx tsx scripts/migrate-to-path-aliases.ts src/modules/your-module --dry-run
bunx tsx scripts/migrate-to-path-aliases.ts src/modules/your-module
```

## IDE

修改 `tsconfig.json` 後，在 VS Code 以「TypeScript: Restart TS Server」重新載入，別名才會生效。
