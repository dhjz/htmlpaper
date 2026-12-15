# Lumina Wall 投稿上传后端（Cloudflare Workers / Netlify Functions 双平台）

提供免密投稿（支持单个 `.html` 文件自动命名为 `index.html`，或 `.zip` 压缩包）接口，经过严格文件校验与 IP KV 限流后，自动通过 GitHub REST API 创建 Pull Request；PR 合并后由 `.github/workflows/sync-data.yml` 自动更新 `data.json`。

## 目录结构

- `src/core/`：完全平台无关的核心逻辑（配置、ZIP 校验、KV 限流、GitHub PR、HTTP 路由）
- `src/adapters/cloudflare.mjs`：Cloudflare Workers 入口（使用 `RATE_LIMIT_KV`）
- `src/adapters/netlify.mjs` & `netlify/functions/api.mjs`：Netlify Functions v2 入口（使用 Netlify Blobs）

---

## 环境变量配置

| 变量名 | 默认值 | 说明 |
| --- | --- | --- |
| `GITHUB_TOKEN` | 必填 Secret | GitHub Fine-grained PAT（仅需目标仓库 `Contents: Read & Write` + `Pull Requests: Read & Write`） |
| `GITHUB_OWNER` | 必填 | GitHub 用户名或组织名（如 `dhjz`） |
| `GITHUB_REPO` | 必填 | 仓库名（如 `htmlpaper`） |
| `GITHUB_BASE_BRANCH` | `main` | 目标基准分支（若仓库主分支为 `master` 请务必改为 `master`） |
| `PAPERS_PREFIX` | `papers` | 壁纸存放目录 |
| `ALLOWED_ORIGINS` | `*` | CORS 允许的前端域名（逗号分隔；同域一体部署可保持 `*` 或填站点域名） |
| `MAX_ZIP_BYTES` | `3145728` | 单包最大字节（默认 3MB） |
| `MAX_FILES` | `15` | 最多文件数 |
| `ALLOWED_EXTS` | `.html,.css,...` | 允许的纯前端静态文件后缀 |
| `RATE_LIMIT_PER_HOUR` | `5` | 全站每小时最多投稿次数（所有用户共享） |
| `RATE_LIMIT_PER_DAY` | `30` | 全站每天最多投稿次数（所有用户共享） |

---

## 部署到 Netlify（推荐方案 A：前端 + `/api` 同域一体部署）

仓库根目录已提供 [netlify.toml](../netlify.toml)，在 Netlify 关联仓库后按以下设置即可同时托管首页 `index.html` 与 `/api/*` 上传函数（同域无跨域问题）：

1. **Build settings**：
   - **Branch to deploy**：`master`（或你的默认分支）
   - **Base directory**：**留空**
   - **Build command**：`npm --prefix worker install`
   - **Publish directory**：`.`
   - **Functions directory**：`worker/netlify/functions`
2. **Environment variables**（Site configuration → Environment variables）填入：`GITHUB_TOKEN`、`GITHUB_OWNER`、`GITHUB_REPO`、`GITHUB_BASE_BRANCH`（如 `master`）。
3. 前端 [static/index.js](../static/index.js) 默认已设置 `DEFAULT_UPLOAD_API = '/api'`：
   - 在 Netlify 站点访问时，`/api/health` 探测通过后顶栏自动显示「投稿壁纸」按钮。
   - 若同时开启了 GitHub Pages（无 `/api` 后端），`/api/health` 探测失败会自动隐藏「投稿壁纸」按钮。

### 方案 B：Netlify 仅部署纯后端 API（前后端分离）

若前端只放 GitHub Pages、Netlify 仅作为上传后端：
- **Base directory**：`worker`
- **Build command**：留空
- **Publish directory**：`.`
- **Functions directory**：`netlify/functions`
- 并在前端 `static/index.js` 将 `DEFAULT_UPLOAD_API` 改为 `https://<site-name>.netlify.app/api`。

---

## 部署到 Cloudflare Workers（前后端分离）

```bash
cd worker
npm install
npx wrangler kv namespace create RATE_LIMIT_KV
# 将返回的 id 填入 wrangler.toml，同时修改 GITHUB_OWNER / GITHUB_REPO / GITHUB_BASE_BRANCH / ALLOWED_ORIGINS
npx wrangler secret put GITHUB_TOKEN
npx wrangler deploy
```

部署后在前端 `static/index.js` 将 `DEFAULT_UPLOAD_API` 改为 `https://<worker-name>.<subdomain>.workers.dev/api` 即可。
