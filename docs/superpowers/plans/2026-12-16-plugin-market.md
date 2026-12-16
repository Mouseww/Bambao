# Bambao 插件市场 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把设计稿 `docs/superpowers/specs/2026-12-16-plugin-market-design.md` 的第 1 块（市场本体）做出来：上传、分析、审核、安装、更新、撤回。

**Architecture:** 一个纯函数分析器（包格式、规范化、能力判定、拦截 / 提示规则）放在 Bambao 的 `packages/protocol`，Center 复制同一份。Center 存包、跑分析、人工审核，接口挂在 `/api/v1/market/plugins` 下，复用现有 `center.market` 代理。客户端 core 负责下载、核对哈希、本机复核分析、调用 `PluginHost.install`、记录已装版本、检查更新和撤回；web 在「Bambao 插件」页加「市场」「我发布的」两个标签。

**Tech Stack:** TypeScript, Fastify + Drizzle + Postgres (PGlite in tests), React + Tailwind, vitest.

**Scope cuts (v1):** AI 摘要不做（列留空，界面不显示）；举报复用 bot 市场的思路但只存不做管理端列表以外的流程。

---

## File map

Bambao (`D:/projects/Prometheus/Prometheus`):
- Create `packages/protocol/src/plugin-analysis.ts`: bundle types, `canonicalBundle`, `analyzePlugin`, `permissionDiff`, capability labels. Pure, no Node imports.
- Create `packages/protocol/test/plugin-analysis.test.ts`.
- Modify `packages/protocol/src/index.ts`: re-export; add `PluginMarket*` RPC types (`pluginMarket.install`, `pluginMarket.installed`, `pluginMarket.check`, `pluginMarket.bundleOf`).
- Create `packages/core/src/plugin-market.ts`: `PluginMarket` class (installed record in `<dataDir>/plugin-data/market/installed.json`, verify + install, local bundle for publishing, check result → stop revoked).
- Create `packages/core/test/plugin-market.test.ts`.
- Modify `packages/core/src/center.ts`: allow plugin paths (dots in versions) and open GETs for plugin list / detail / bundle.
- Modify `packages/core/src/host.ts`: wire RPCs, daily check.
- Create `apps/web/src/components/plugin-market/` (`api.ts`, `MarketTab.tsx`, `PluginDetail.tsx`, `InstallDialog.tsx`, `PublishDialog.tsx`, `MineTab.tsx`, `copy.ts`).
- Modify `apps/web/src/components/PluginsView.tsx`: tabs, version / update badges, 「发布到市场」.

Center (`D:/projects/Bambao-Center`):
- Create `apps/api/src/modules/plugins/analysis.ts` (copy of the Bambao file, header says so).
- Create `apps/api/src/modules/plugins/routes.ts` (user + admin routes).
- Modify `packages/db/src/schema.ts` + add `packages/db/drizzle/0012_plugin_market.sql` + journal entry.
- Modify `apps/api/src/app.ts` (register), `context.ts` (limiters).
- Create `apps/api/test/plugin-market.test.ts`.
- Modify `apps/web/src/admin/market.tsx` (plugin review tab), `admin/index.tsx` (audit labels).

## Tasks

### Task 1: Analyzer (Bambao protocol)
- [ ] Tests first: capability detection per row of the spec table; registrations (tool / command names); hosts from URL literals; block rules (undeclared capability, secret, non-literal import, eval / new Function); warn rules (env / ssh / config dir reads, long lines / base64 blobs, spawned command built from a template); manifest validation (name, semver, category, size limits); canonical string stable under file order; `permissionDiff` lists only added capabilities and hosts.
- [ ] Implement; run `npx vitest run packages/protocol/test/plugin-analysis.test.ts`.
- [ ] Commit.

### Task 2: Center storage and routes
- [ ] Schema: `market_plugins`, `market_plugin_versions`, `market_plugin_installs`, `market_plugin_reports`; migration 0012; journal.
- [ ] Copy analyzer; routes: list / detail / bundle / publish / new version / mine / installs / check / report; admin pending / approve / reject / revoke / hide. Reject publish on blocking findings, name taken, reserved built-in names, non-increasing semver, sha mismatch.
- [ ] Tests in `plugin-market.test.ts` (publish → pending not listed → approve → listed → bundle sha → new version → check shows update → revoke → check shows revoked; non-author cannot publish versions; blocked bundle refused).
- [ ] `pnpm -r typecheck`, `npx vitest run apps/api/test/plugin-market.test.ts`; commit.

### Task 3: Center admin page
- [ ] Plugin tab in `admin/market.tsx`: pending list with manifest, analysis findings, file tree + source; approve / reject with note; listed list with revoke version / hide.
- [ ] Commit.

### Task 4: Client core
- [ ] `center.ts` path rules; `PluginMarket` with injected `pluginHost`, `center`, `dataDir`, clock. Install verifies sha (node:crypto over `canonicalBundle`) and re-runs the analyzer; mismatch → `AppError`. Record installed; mark local edits by hashing files on disk. `check()` posts installed list; revoked → `pluginHost.setEnabled(id,false)` + notice.
- [ ] Tests with a fake host / center.
- [ ] Host RPC wiring + check on start and every 24h; commit.

### Task 5: Web UI
- [ ] Tabs in PluginsView; market grid with search / category; detail with permissions, findings, versions; install dialog; update dialog with added permissions; publish dialog (fields, auto permissions, blocking findings, consent checkbox); mine tab with states and reject notes.
- [ ] zh / en copy, `check-i18n`; typecheck; build; manual check in the dev page.
- [ ] Commit.

### Task 6: Verification
- [ ] Both repos typecheck and tests; end-to-end against a local Center (PGlite) if feasible: publish → approve → install → update → revoke.
- [ ] Commit, push both repos.
