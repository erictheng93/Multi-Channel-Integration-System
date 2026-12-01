#  文档结构说明

本文档说明 `docs/` 的目录结构、新文档应放在哪里，以及文档何时移入 `history/`。每个现行文档的清单与一句话说明见 [`docs/INDEX.md`](../INDEX.md)。

##  文档目录结构

```
docs/
├── INDEX.md                    # 文档总索引（唯一的顶层导航）
├── CONTRIBUTING.md             # 文档贡献指南
├── CURRENT_STATUS.md           # 系统现况快照
├── PROJECT_OVERVIEW.md         # 功能总览（功能的单一事实来源）
├── UIUX-Design-System.md       # 前端设计系统（所有 UI 工作必须遵循）
├── WORKSPACE_BOUNDARIES.md     # root 与 frontend 两个 Bun package 的边界
├── MASTER_USER_FLOW.html       # 四种角色的一页式流程图（浏览器直接打开）
│
├── adr/                        # 架构决策记录（0001-0004）
├── architecture/               # 系统架构
│   ├── INDEX.md
│   ├── DURABLE_OBJECTS.md      # 9 个 Durable Object 与 WebSocket 路径
│   ├── SCHEMA.md               # 由正式库生成（bun run db:doc:schema），不可手改
│   ├── ROUTE_REGISTRATION_ORDER.md
│   ├── REALTIME_PRESENCE.md
│   ├── HARDCODING_BEST_PRACTICES.md
│   └── database/
│       ├── MIGRATION_CHANGELOG.md
│       └── seeds/update-admin.sql
├── claude/                     # 给 Claude Code 的详细参考（CLAUDE.md 的延伸）
│   ├── INDEX.md
│   ├── ENVIRONMENT_CONFIG.md
│   ├── ROUTE_REGISTRATION.md
│   ├── TEAM_MANAGEMENT.md
│   └── TESTING.md
├── development/                # 开发者文档
│   ├── INDEX.md
│   ├── BROADCAST_PHASE2_MULTI_TAG_SPEC.md
│   ├── components/             # EmptyState、FileUpload、LoadingSpinner、Login
│   ├── frontend/               # OPTIMISTIC_UI_UPDATE_GUIDE.md
│   └── tools/                  # ROUTE_CONFLICT_DETECTOR.md
├── guides/                     # 操作与设置指南
│   ├── INDEX.md
│   ├── DEPLOYMENT.md
│   ├── CUSTOMER_COLLECTION_GUIDE.md
│   ├── DELAYED_MESSAGING_GUIDE.md
│   ├── KV_BEST_PRACTICES.md
│   ├── LIFF_SETUP_GUIDE.md
│   ├── R2_CUSTOM_DOMAIN_SETUP.md
│   ├── features/               # DELAYED_MESSAGE_FEATURE.md
│   └── troubleshooting/        # debug-line-webhook.md、ROUTE_ERROR_VISUALIZATION_GUIDE.md
├── modules/                    # 每个 src/modules/<name>/ 一份模块手册（21 份）+ INDEX.md
├── operations/                 # 运维手册
│   ├── API_METRICS_SETUP.md
│   ├── BACKUP_AND_RESTORE.md
│   └── BACKUP_MECHANISM.md
├── reference/                  # 参考文档
│   ├── INDEX.md
│   ├── DOCUMENTATION_STRUCTURE.md   # 本文件
│   ├── FUNCTIONAL_SPEC.md / FUNCTIONAL_SPEC_TW.md
│   ├── api/                    # ROUTE_TABLE.md、API_REFERENCE.md、TAG_API_REFERENCE.md
│   ├── specifications/         # ENTERPRISE_ROLES_SYSTEM.md、RBAC_DESIGN.md
│   └── standards/              # BRD、BRD_TW、FRS_TW、SRS_TW、NAMING_CONVENTIONS、PATH_ALIAS_GUIDE、MODULE_EXPORT_STANDARD
├── specs/                      # 进行中的功能规格（蝦皮聊聊 Phase 1 与申请草稿）
│
├── history/                    # 归档：已完成或已失效的文档，不再维护
│   ├── INDEX.md
│   ├── analytics/ api/ architecture/ audits/ claude/ deployment/ fixes/ frontend/
│   ├── guides/ implementation/ message-search/ migration/ modules/ proposals/
│   └── reference/ refactoring/ reports/ specs/ testing/ tools/
├── audits/                     # 一次性审计记录（DO 成本审计、issue-62、issue-86）
├── refactor/                   # Rust 后端重写的决策与需求草稿
└── superpowers/                # 功能设计（specs/）与实作计划（plans/）的工作记录
```

`history/`、`audits/`、`refactor/`、`superpowers/` 是归档或工作记录，不保证与目前代码一致，不要据此实作。

##  新文档放在哪里

| 内容 | 目录 |
|------|------|
| 某个后端模块做什么、端点、UI 入口 | `modules/<模块名>.md`（并加入 `modules/INDEX.md`） |
| 跨模块的系统设计、数据流、Durable Objects | `architecture/` |
| 有取舍、难以反悔的决策 | `adr/NNNN-<主题>.md` |
| 部署、设置、操作步骤 | `guides/`；排错放 `guides/troubleshooting/` |
| 正式环境的运维手册（备份、监控 secrets） | `operations/` |
| 端点、规格、编码标准 | `reference/`（端点是否存在以 `reference/api/ROUTE_TABLE.md` 为准） |
| 前端组件、开发工具、开发模式 | `development/` |
| 尚未实作的功能规格 | `specs/` 或 `development/` |
| Claude Code 专用的延伸说明 | `claude/` |

新增或移动文档后，更新所在目录的 `INDEX.md` 与 [`docs/INDEX.md`](../INDEX.md)。

##  何时移入 `history/`

符合任一条件就用 `git mv` 移到 `history/` 下对应的子目录（保留文件名，不改写内容）：

- 描述的功能、端点或模块已不存在。
- 是某个时间点的报告、计划、分析或完成记录，而不是持续维护的说明。
- 与另一份现行文档重复：保留较好的一份，把其中仍正确的独有内容合并进去，再移走另一份。

移动后修正所有现行文档中指向它的链接：有现行替代文档就改指向替代文档；只有明确在谈历史时才指向 `history/` 中的新路径；否则删除链接。`history/` 中的文件不再编辑。

##  文档命名规范

- **大写命名**: 重要的文档和报告使用全大写 + 下划线（例如：`DEPLOYMENT.md`）
- **小写命名**: 一般性文档和指南使用小写 + 连字符（例如：`debug-line-webhook.md`）；模块手册使用模块目录名（例如：`modules/customer-conversations.md`）
- **描述性名称**: 文件名应该清楚地描述文档内容
- **版本标记**: 如有需要，在文件名中包含版本或日期

##  文档维护

- **以代码为准**: 文档中的端点、命令、文件路径与数量都要能在代码中找到；无法确认的说法应删除。
- **功能变更时同步更新**: 修改代码的同一个 PR 中更新相关模块手册与索引。
- **自动生成的文档不手改**: `architecture/SCHEMA.md` 由 `bun run db:doc:schema` 生成。

---

*最后更新: 2026-12-01*
