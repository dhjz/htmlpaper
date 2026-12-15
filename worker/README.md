# Lumina Wall 投稿上传后端（Cloudflare Workers / Netlify Functions 双平台）

提供免密投稿压缩包上传接口，经过严格文件校验与 IP KV 限流后，自动通过 GitHub REST API 创建 Pull Request；PR 合并后由 `.github/workflows/sync-data.yml` 自动更新 `data.json`。

## 目录结构

- `src/core/`：完全平台无关的核心逻辑（配置、ZIP 校验、KV 限流、GitHub PR、HTTP 路由）
- `src/adapters/cloudflare.mjs`：Cloudflare Workers 入口（使用 `RATE_LIMIT_KV`）
- `src/adapters/netlify.mjs` & `netlify/functions/api.mjs`：Netlify Functions v2 入口（使用 Netlify Blobs）

## 环境变量配置

| 变量名 | 默认值 | 说明 |
| --- | --- | --- |
| `GITHUB_TOKEN` | 必填 Secret | GitHub Fine-grained PAT（仅需目标仓库 `Contents: Read & Write` + `Pull Requests: Read & Write`） |
| `GITHUB_OWNER` | 必填 | GitHub 用户名或组织名 |
| `GITHUB_REPO` | 必填 | 仓库名（如 `htmlpaper`） |
| `GITHUB_BASE_BRANCH` | `main` | 目标主分支 |
| `PAPERS_PREFIX` | `papers` | 壁纸存放目录 |
| `ALLOWED_ORIGINS` | `*` | CORS 允许的前端域名（逗号分隔，生产建议填精确域名） |
| `MAX_ZIP_BYTES` | `3145728` | 单包最大字节（默认 3MB） |
| `MAX_FILES` | `15` | 最多文件数 |
| `ALLOWED_EXTS` | `.html,.css,...` | 允许的纯前端静态文件后缀 |
| `RATE_LIMIT_PER_HOUR` | `3` | 单 IP 每小时限制次数 |
| `RATE_LIMIT_PER_DAY` | `10` | 单 IP 每天限制次数 |

## 部署到 Cloudflare Workers

```bash
cd worker
npm install
npx wrangler kv namespace create RATE_LIMIT_KV
# 将返回的 id 填入 wrangler.toml，同时修改 GITHUB_OWNER / GITHUB_REPO / ALLOWED_ORIGINS
npx wrangler secret put GITHUB_TOKEN
npx wrangler deploy
```

部署后接口地址为：`https://<worker-name>.<subdomain>.workers.dev/api/upload`

## 部署到 Netlify Functions

1. 在 Netlify 新建站点并关联仓库，设置 **Base directory** 为 `worker`（或仅部署 `worker/` 目录）。
2. 在 Netlify Site Settings → Environment variables 中填入上述环境变量（含 `GITHUB_TOKEN`）。
3. 部署后接口地址为：`https://<site-name>.netlify.app/api/upload`

## 前端关联

在前端页面使用以下任一方式配置后端地址即可：
- 修改 `static/index.js` 顶部的 `DEFAULT_UPLOAD_API`（如 `https://xxx.workers.dev/api`）
- 或直接在前端「投稿壁纸」弹窗的「接口地址」设置框内填入并本地保存测试。
