# Signal Atlas 青蓝界面（Lexen）v1

日期：2026-12-11。状态：**独立入口 · 28/28 页面全量迁移完成**。
范围：新应用 `apps/web-lexen`。原 `apps/web` 的六套壳保持不变；本文记录新界面的设计语言、壳层、覆盖范围与验证，选型细则仍以[组件选型与样式契约](ui-component-contract-v1.md)为准。

## 1. 这一版是什么

参考件 `mczp-lexen-agent`（美才直聘法律工作台）的设计语言，从零重写一版界面：**淡蓝网格画布 + 藏青骨架 + 青绿点缀 + 64px 图标栏 + 区域子导航卡 + 20/26px 大圆角**。

- 不是第七套 `data-ui` 主题：新代码、新入口、新 CSS，互不覆盖。
- 不复制参考件的类名、页面级 CSS 或 DOM；只取 token、几何和组件模式。
- 数据、权限、会话、命令全部沿用现有工作区（同一控制面、同一 Cookie），不建第二套数据。

决策依据（本轮已确认）：大刀阔斧重做；导航用「图标栏 + 区域子导航卡」；品牌色「藏青主 + 青绿只做点缀」；旧壳目标收敛到三套（**尚未执行**，见 §9）。

## 2. 启动

```text
pnpm dev
  5176  现有界面（蓝灰 / 信标 / 左栏 / 顶栏 / 经典）
  5177  青蓝界面（本应用，web 端口 + 1）
```

- `scripts/review.mjs` 在开发模式启动第二个 Vite 入口；生产审查构建仍只产出原入口。
- 新入口通过自己的 Vite `/api` 代理访问控制面：同源请求、沿用 `signal_session` Cookie，不需要新增 CORS origin。
- 单独运行：`pnpm --filter @ai-gateway/web-lexen dev`，默认代理 `http://127.0.0.1:4001`，可用 `VITE_CONTROL_PLANE_PROXY_TARGET` 覆盖。

## 3. 设计语言

| 维度 | 取值 | 来源 |
| --- | --- | --- |
| 画布 | `#f7faff` + 64px 细网格（径向遮罩）+ 右上青绿 / 左上藏青光晕 | 参考件 `.is-home .view` |
| 主色 | 藏青 `#14336e` / 蓝 `#2a5cd6` / 蓝 hover `#2b6ef5` / 青绿 `#05d8c5` | 参考件 `:root` |
| 语义色 | 成功 `#1a9a63`、提醒 `#b3760a`、危险 `#d63b3b`，各配浅底 | 参考件 `--ok/--warn/--bad` |
| 文字 | 正文 14px、说明 12.5px、微文案 11.5px；页标题 26px/800，hero 标题 25px/800 | 参考件 `page-title` / `hero-title` |
| 圆角 | 控件 10、卡片 20、hero 26、弹窗 18 | 参考件 `--r-s/--r/--r-l` + 卡片 20 |
| 阴影 | 卡片 `0 8px 24px -0 -6%`、浮层 `0 22px 56px`、主按钮蓝色投影 | 参考件 `--shadow-card/pop/btn` |
| 数字 | 金额 / 计数 / 时间用等宽字体 + `tabular-nums` | 参考件 `--mono` 用法 |
| 动效 | 卡片 hover 抬升 3px、箭头位移 3px、0.15–0.2s `cubic-bezier(.2,.8,.3,1)` | 参考件 hover |

新增语义 token：`--teal-soft`、`--r-hero`、`--shadow-raise`、`--ease`。强调色只在 `tokens.css` 出现一次，组件层不写字面色值。

## 4. 壳层

```text
┌────┬──────────────────────────────────────────────────────────────┐
│ 标 │ ⌂ 区域 / 页面   企业胶囊        运营空间│个人空间  搜索 通知 用户 │ 56px
├────┼──────────────┬───────────────────────────────────────────────┤
│ 工 │ ▍运行与排查   │ ● 运营空间                          2026.12.11 │
│ 作 │   调用记录 ← │ ▢ 调用记录                                    │
│ 量 │   费用核对    │ 每次已结束调用的结果、用量与计费依据。  刷新记录 │
│ 人 │   运行监控    │ ┌ 筛选 ─────────────────────────────────────┐ │
│ 模 │   安全围栏    │ ├ 统计条（4 格分隔线）─────────────────────┤ │
│ 运 │   视频任务    │ └ 表格卡 ──────────────────────────────────┘ │
│ 企 │              │                                               │
└────┴──────────────┴───────────────────────────────────────────────┘
```

- **图标栏 64px**（≤900px 58，≤560px 54）：六个运营区域 / 三个个人区域；hover / 聚焦显示中文 tooltip；有权限待办时显示 17px 完整圆标。条形常驻，不做抽屉；空间切换、通知与用户菜单统一放在顶栏，不重复出现。
- **顶部区域子标签条**：多页区域在页面正文顶部渲染紧凑横向子标签条（当前项藏青高亮 + 提醒角标），替代早期的 208px 左侧竖卡，释放 230px+ 水平宽度并消除审批/成员/可用模型页的 4 列挤压；`PageBody` 保留最近访问的 12 个页面实例（`hidden` 切换），同一会话内切页不丢筛选与草稿。
- **顶栏**：去重面包屑（区域与页面同名时不重复）+ 企业胶囊 + 空间分段（移动窄屏折入用户菜单）+ 搜索（Ctrl K）+ 通知 + 用户菜单（切换空间 / 打开旧版 / 退出）。
- **命令面板**：跨两个空间搜索全部已实现页面（运营 21 页 + 个人 13 入口），含搜索头、`ESC` 键帽与底部键盘提示条。

## 5. 全量已迁移页面（28 / 28）

| 区域 | 页面 | 核心能力 | 状态 |
| --- | --- | --- | --- |
| 入口 | 登录 / 初始化 | 参考件式左文案 + 右表单卡；密码默认遮蔽（`PasswordInput`）；初始化口令与管理员字段 | 可用 |
| 运营工作台 | 运营工作台 | 深墨 hero（动态对齐首个待办 + 待处理合计 + 唯一主动作 + 3 行侧栏 KV）、4 格统计条、待办行、常用动作卡 | 可用 |
| 用量 | 用量驾驶舱 | 时间预设高亮 + 自定义 `DateField`、组织 / 模型 / 用途筛选、5 格 `StatStrip`、每日确认金额柱（0/1/N 天自适应）、`ShareBar` 占比、模型与人员 Top 8、CSV 导出 | 可用 |
| 用量 | 使用排行 | 4 维度（人员 / 项目 / 应用 / 组织）× 3 指标（已确认费用 / 请求数 / 总 Token）完整排行与 CSV 导出 | 可用 |
| 人员与额度 | 为人员开通 | 三步（选人员 / 选方案 / 确认），`PersonPicker` 多选与不可选原因、步骤 2 内联新建方案、`sessionStorage` 草稿恢复 / 重置、影响预览 + 逐人回执 | 可用 |
| 人员与额度 | 开通方案 | 垂直方案卡（模型池 / 每人额度 / 周期 / 有效期 / 版本）、`EditorDialog`（模型池联动重置模型、`MultiSelect`、取消预览保留草稿） | 可用 |
| 人员与额度 | 申请与审批 | 待我处理 / 我发起的 / 已结束 / 全部、自动选中首条、发起申请（`approval.submit`）、批准 / 修正执行参数（`approval.repair`）/ 重试执行 / 撤回（`approval.withdraw`）/ 驳回 / 关闭、中文处理记录 | 可用 |
| 人员与额度 | 项目 | 项目列表与搜索 / 状态筛选、新建与编辑项目（`project.save`）、成员管理、预算追加 / 延期 / 回收与成员配额分配、详情侧栏 | 可用 |
| 人员与额度 | 应用 | 应用列表与详情（记账 / 独立额度模式）、新建与编辑（`application.save`）、追加额度 / 切换模式、近期活动与密钥联动 | 可用 |
| 人员与额度 | 组织与成员 | 组织列表 + 成员表（含完整组织路径）、新建 / 编辑成员（外部人员 `PersonField scope="sponsor"` 担保人、角色 `MultiSelect`、有效期 `DateField`、密码 `PasswordInput`）、组织编辑 | 可用 |
| 模型 | 模型登记 | 逻辑模型目录、能力筛选、新建 / 编辑 / 启停模型定义（`save.definition`） | 可用 |
| 模型 | 供应商 | 供应商列表、默认服务地址与协议说明、新建 / 编辑供应商（`save.provider`）与托管上游凭据管理（`save.credential`） | 可用 |
| 模型 | 模型服务 | 上游服务接入、多模型映射、计费与上游成本单价配置（`save.service` / `pricing.update`）、在线连接验证（`verifyService`）与验证历史弹窗 | 可用 |
| 模型 | 模型池 | 池列表与池内服务条目、保存模型池（`save.pool`）、内置路由模拟器（`simulatePool` 展示选中服务、候选排序与排除原因） | 可用 |
| 模型 | 容量与保护 | 企业默认限流与单次输出保护（`settings.update`）、共享容量池增改（`save.shared-capacity`）与实时水位快照 | 可用 |
| 运行与排查 | 调用记录 | 时间预设 + 自定义 `DateField mode="datetime"`、可折叠「更多筛选」、统计条、游标分页、结论条 + 3 组下钻详情 | 可用 |
| 运行与排查 | 费用核对 | 待核对调用队列（`billableState=pending_review`）+ 完整人工核对闭环（`usage.reconcile` 确认原价 / 调价 / 免费，带权限校验、预览与草稿保留） | 可用 |
| 运行与排查 | 运行监控 | 实时健康快照、一键立即检查（`checkMonitoring`）、告警与通知投递状态、监控阈值与通知渠道配置（`monitor.update`） | 可用 |
| 运行与排查 | 安全围栏 | 企业输入安全策略（关闭 / 仅记录 / 拦截，预置规则 + 自定义禁用词）、规则试测（`trialSafety`）、不含正文的安全命中事件查询与分页 | 可用 |
| 运行与排查 | 视频任务中心 | 异步视频任务列表（状态 / 模型筛选）、实时刷新、单任务详情与下载 / 复制 | 可用 |
| 企业设置 | 企业设置 | 企业名称、默认模型池、美元结算汇率、数据保留策略（`retention.update`）与手动清理（`retention.cleanup`）、操作审计查询弹窗（`queryAudit`） | 可用 |
| 企业设置 / 个人 | 密钥与接入 | 运营 / 个人双空间数据隔离、签发（用途联动项目 / 应用 / 套餐 `MultiSelect` / `DateField`）、一次性密钥回执、停用 / 恢复 / 危险态吊销、工具与 API 接入指引（Claude Code / Codex CLI / Python / curl） | 可用 |
| 个人空间 | 开始使用 / 在线使用 / 可用模型 / 我的额度 / 通知 | 个人首页（0 模型零矛盾态）、在线流式对话与准入五态小票、可用模型双栏键盘选择、我的额度构成带与一键发起申请、通知单条与全部已读 | 可用 |
| 个人空间 | 多模态工作台 / 在线 Agent / 视频任务中心 | 文生图 / 图生图 / 语音识别与合成 / 视频生成提交；内置多步工具调用 Agent 工作台（流式推理与工具调用记录）；个人视频任务中心 | 可用 |

旧的 `Migrating.tsx` 兜底页保留为动态未迁移提示组件（当前 28/28 页面全部进入 `IMPLEMENTED`，已无未迁移路由）。

## 6. 与组件契约的关系

沿用：一个任务区域一个主按钮；状态用「圆点 + 文字 + 浅底」；统计用分隔线条；表格承载结构化记录；空 / 加载 / 错误 / 无权限状态；弹窗焦点循环与 Escape；深色 hero 内唯一动作反白描边。

本批新增、需要后续并入契约的组合：

1. `RailNav`（图标栏 + tooltip + 角标）与 `AreaNav`（区域子导航卡）。
2. `PageHead` 的 44px 渐变标题瓦片。
3. `StatStrip` 的「图标点 + 26px 等宽数字 + 口径」单元格皮肤（仍是分隔条，不是图标卡）。
4. `TaskHero` 的深墨渐变版式（沿用契约 3.16 的直接子元素约束）。

本批补齐并已投入使用：

- `DateField`：自绘月历（日历图标、周一开头、上下月、方向键 / PageUp / PageDown / Enter / Escape、`mode="date" | "datetime"` 24 小时时间选择、独立清空按钮、视口边界自动翻转 `.is-up/.is-right`、焦点回到触发器），没有原生 `<input type="date">` 或 `<input type="datetime-local">`。
- `MultiSelect`：chips + 搜索 + 全选 / 清空 + 独立清空按钮 + 视口翻转 + 键盘上下 / Enter，没有 `<select multiple>`。
- `useEscapeLayer` 全局顶层栈：嵌套弹窗（如 `Modal` 内打开 `DateField` / `MultiSelect` / `PersonPicker`）按 Escape 仅关闭最顶层浮层，不会穿透关闭外层模态框。
- `PersonPicker`：搜索 / 组织 / 包含下级 / 全选当前页 / 分页加载更多 / 已选侧栏 / 不可选原因 / 有效期展示，只调用 `/people/query` 与 `/people/organizations`。
- `EditorDialog`：`Field` 类型化表单（text / number / textarea / select / date / datetime / multiple / person / password / choice），必填校验、内联错误、字段联动（`fields` 可为 `values => FieldSpec[]` + `onChange`）、`submitTone: 'primary' | 'danger'`。
- 命令闭环：`POST /preview` → 影响预览弹窗（通用 impact 渲染：标题 / 将要写入 / 不会改变 / 表格）→ `POST /commands`（带 `previewToken`）→ 刷新快照 + Toast。预览期间通过 `previewing` 状态隐藏表单弹窗并在取消预览时完整保留草稿，避免双弹窗且不丢失用户输入。
- `ShareBar`（契约 3.18）与 `StatStrip`（支持 3/4/5 列）：全站统一占比条与分隔统计条，无页面私造样式。
- 在线使用的准入小票仍按契约 3.23 的「可调用 / 不可调用 / 等待预估 / 结果未确认 / 已结算」五态实现。

## 7. 验证

| 检查 | 结果 |
| --- | --- |
| `pnpm --filter @ai-gateway/web-lexen typecheck` | 通过（0 错误） |
| `pnpm --filter @ai-gateway/web-lexen build` | 通过；CSS 68.28 kB（gzip 13.37），JS 641.54 kB（gzip 179.58） |
| `pnpm --filter @ai-gateway/web typecheck` & `build` | 通过（原界面未改、零回归） |
| 双入口启动 | 内存审查 `REVIEW_DATA_PLANE=direct` 5183 + 5184；持久审查库恢复后 `pnpm dev` 为 5176 + 5177 |
| 全路由 1440 走查 | 运营 21 页 + 个人 11 页共 32 条路由全部 `migrating: false`、`scrollWidth === innerWidth`（1440）、运营每页 `.btn-primary <= 1` |
| 390 移动端走查 | `ops/overview`、`ops/plans`、`ops/keys`、`ops/projects`、`ops/models`、`me/home`、`me/keys` 全部 `scrollWidth === innerWidth`（390），无横向溢出 |
| 关键回归验证 | `plans` 卡片垂直排布（`bodyTop >= headBottom`）、`usage` 20px 圆角且无 `billableState=confirmed` 原始枚举、`approvals` 自动选中首条、`me/home` 0 模型无矛盾态与侧栏铃铛去重 |
| 键盘与嵌套浮层 | 成员编辑器内打开 `DateField`：选日期写入 `2026-12-11` → 点击清空按钮置空 `""` → 再次打开按一次 `Escape` 仅关闭日历面板（外层模态框保持打开）→ 再按一次 `Escape` 关闭模态框 |
| 在线调用与网关代理 | 经 Vite `/v1` 同源代理，报价 → 流式回复 → 小票「已结算」回填实际费用与差额，请求编号可在调用记录查到 |
| 控制台 | 全程 32 路由 + 交互走查无未捕获异常（`exceptions: []`） |

最新截图（`docs/product/screenshots/`）：`lexen-ops-{overview,plans,usage,leaderboard,keys,approvals,projects,applications,models,pools,settings,monitoring,safety}-1440.png`、`lexen-me-{home,multimodal,agent}-1440.png`、`lexen-{ops-plans,ops-keys,ops-projects,me-home}-390.png`。

## 8. 实现位置

| 内容 | 位置 |
| --- | --- |
| 应用骨架 / 路由 / 会话 / 壳层 | `apps/web-lexen/src/App.tsx`、`api.ts`、`nav.ts`、`ui.tsx`、`icons.tsx` |
| 设计 token / 基础 / 壳层 / 组件 / 页面样式 | `apps/web-lexen/src/styles/{tokens,base,shell,components,pages}.css` |
| 共享表单 | `apps/web-lexen/src/{date-field,multi-select,person-picker,editor,commands}.tsx` |
| 页面 | `apps/web-lexen/src/pages/{Login,Overview,Calls,PersonalHome,Online,Quota,AvailableModels,Notifications,Onboarding,Plans,Approvals,Members,Keys,Usage,Projects,Applications,Settings,Catalog,Providers,Models,Pools,Capacity,Monitoring,Safety,MediaTasks,Multimodal,Agent,Migrating}.tsx` |
| 启动第二入口 | `scripts/review.mjs`（开发模式，`web 端口 + 1`） |

## 9. 后续收口项

1. **旧壳收敛**：目标「新壳 + 蓝灰 + 经典」三套。本轮未动 `apps/web` 与旧切换器，避免同时改两处造成回归。
2. **自动化回归接入**：将无头 Chrome 全路由 + 溢出 + 嵌套 Escape + 表单预览断言并入仓库常驻 `check:lexen` 脚本，并将 `RailNav` / `AreaNav` / `AdmissionTicket` / `useEscapeLayer` 正式并入 [组件选型与样式契约](ui-component-contract-v1.md)。
3. **代码分包优化**：当前主包 JS 641.54 kB（gzip 179.58 kB），后续可按运营 / 个人空间或重页面（多模态 / Agent / 模型管理）做路由级 `React.lazy` 分包。

## 10. 已知问题

- **`pnpm dev` 当前依赖持久审查库**：持久审查库（`122.51.72.174:5432`）此前出现连接被对端终止情况。本次未删除状态文件、未重建 schema、未创建并行工作区；走查使用内存审查（`scripts/review.mjs --dev --prebuilt` + `REVIEW_DATA_PLANE=direct`），审查库恢复后 `pnpm dev` 会照常使用原工作区。
- 走查数据来自内存审查工作区，不是持久审查库。
- 种子数据只有 1 个可用模型、1 个额度批次，所以可用模型的键盘切换、额度带多段配色只验证了单行 / 单段结构；多模型、多批次需在演示数据下补走查。
- 在线使用发送时把客户端请求编号写入 `x-request-id`，网关据此返回同一编号，结算后才能按编号回填实际费用；不写该头时网关会另生成编号，小票只能保留预占。
- 参考件的插画 / 品牌图形未复制，hero 与登录页使用网格 + 光晕 + 文字构图。
