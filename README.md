# Lumina Wall · HTML 动态壁纸画廊

一个纯静态、零构建、高定极简风格的 **HTML 动态壁纸展示与下载平台**。支持浅色/深色主题切换（默认苹果浅色风格）、无边框 `iframe` 实时画布预览、分页与标签检索、沉浸式全屏观赏，以及一键将壁纸目录打包为 ZIP 下载离线使用。

---

## 核心特性

- **极简高定 UI 与黑白模式切换**：默认浅色画廊风，支持右上角一键切换深色模式并持久化到 `localStorage`。
- **无边框 `iframe` 视口懒加载**：16:9 无边框实时渲染壁纸，通过 `IntersectionObserver` 动态挂载/释放视口外画布，兼顾流畅度与低占用。
- **分页、搜索与分类筛选**：支持 `6 / 9 / 12` 每页条数切换、`/` 快捷键关键词搜索及风格标签胶囊筛选。
- **沉浸式全屏预览 HUD**：底部磨砂悬浮操作栏静置 `3.2s` 自动隐藏，支持 `←` / `→` 切换壁纸、`F` 键浏览器原生全屏、`ESC` 退出及全屏内直接下载。
- **一键打包下载 ZIP**：前端通过 `JSZip` 将壁纸 `index.html` 及其关联静态资源打包至压缩包根目录（`*.zip`），解压即可直接打开或导入 Wallpaper Engine / Lively Wallpaper。
- **纯静态自动同步（GitHub Actions）**：往 `papers/` 目录新增壁纸推送到 `main` 分支后，工作流自动运行 `node build-data.mjs` 提取元信息并更新 `data.json`。
- **可选双平台投稿后端（Cloudflare / Netlify）**：支持免密上传**单个 HTML（自动命名为 `index.html`）或 `.zip` 压缩包**、IP KV 限流并自动创建 GitHub Pull Request；未部署或接口不可达时自动隐藏前端「投稿壁纸」按钮。

---

## 目录结构

```text
htmlpaper/
├── index.html                  # 主页面（Vue 3 + JSZip CDN，零构建）
├── static/
│   ├── index.css               # 浅色/深色主题与画廊样式
│   └── index.js                # 分页、懒加载、全屏 HUD、打包下载与投稿逻辑
├── papers/                     # 动态壁纸仓库（每个子目录对应一款壁纸）
│   ├── deep-space/             # 必须包含 index.html，可按需附带静态资源或 meta.json
│   └── ...
├── data.json                   # 壁纸索引清单（由 build-data.mjs 自动生成）
├── build-data.mjs              # 零依赖 Node.js 目录扫描脚本
├── .github/workflows/
│   └── sync-data.yml           # main 分支 papers/** 变更后自动更新 data.json
└── worker/                     # 可选后端（同时兼容 Cloudflare Workers 与 Netlify Functions）
    ├── src/core/               # 平台无关核心（ZIP 校验、KV 限流、GitHub PR、路由）
    ├── src/adapters/           # Cloudflare Workers / Netlify Functions 适配器
    ├── tests/worker.test.mjs   # 后端单元测试
    └── README.md               # 后端部署详细说明
```

---

## 快速开始（纯静态托管 / 本地运行）

由于页面通过 `fetch` 读取 `data.json` 与壁纸资源，请使用静态 HTTP 服务访问（不要直接 `file://` 双击打开）：

```bash
# 方式 1：Python
python -m http.server 8765

# 方式 2：Node.js
npx serve . -l 8765
```

浏览器访问 `http://localhost:8765/` 即可。

---

## 新增壁纸方式

在 `papers/` 下新建英文目录（例如 `papers/my-wallpaper/`），至少放入一个 `index.html`（推荐单文件内联 CSS/JS；若包含外部 `css/`、`js/`、图片等资源也会一并被扫描与打包）。

### 元信息识别优先级

运行 `node build-data.mjs` 时会按以下顺序提取壁纸信息（**不写 `meta.json` 也可正常识别**）：

1. **名称 (`name`)**：`meta.json` 的 `name` > `index.html` 的 `<title>` > 原 `data.json` > 目录名
2. **简介 (`desc`)**：`meta.json` 的 `desc` > `index.html` 的 `<meta name="description" content="...">` > 默认文案
3. **标签 (`tags`)**：`meta.json` 的 `tags` > `index.html` 的 `<meta name="keywords" content="标签1,标签2">` > `["动态壁纸"]`

可选 `meta.json` 示例：

```json
{
  "name": "北境极光 · 丝带",
  "desc": "北欧极夜山脊之上的动态极光绸缎。",
  "tags": ["极光流体", "自然微光"],
  "order": 2
}
```

### 更新 `data.json`

- **本地手动更新**：
  ```bash
  node build-data.mjs
  ```
- **GitHub 自动更新**：直接将新壁纸目录上传或 `git push` 到仓库 `main` 分支的 `papers/` 下，`.github/workflows/sync-data.yml` 会自动执行 `node build-data.mjs` 并提交 `data.json`（请确保仓库 `Settings → Actions → General → Workflow permissions` 开启读写权限）。

---

## 可选：开启社区投稿（Cloudflare Workers / Netlify Functions）

如果希望访客可在网页端上传 `.zip` 压缩包并自动向你的仓库提交 Pull Request（审核合并后自动上线），可单独部署 `worker/` 目录：

1. 详细环境变量、KV / Blobs 绑定及部署命令见 [worker/README.md](worker/README.md)。
2. 后端默认安全限额（均可通过环境变量调整）：
   - 单包体积上限：`3 MB`（解压总量上限 `12 MB`）
   - 最多文件数：`15` 个纯前端静态文件
   - 全站限流（所有用户共享）：每小时 `5` 次、每天 `30` 次
3. 部署完成后，将得到的接口地址填入 `static/index.js` 顶部的 `DEFAULT_UPLOAD_API`：
   ```js
   const DEFAULT_UPLOAD_API = 'https://your-worker.workers.dev/api';
   ```
   前端会在加载时自动探测 `/health`，仅当接口可用时才在顶栏显示「投稿壁纸」按钮。

### 后端单元测试

```bash
cd worker
npm install
npm test
```

---

## 在桌面壁纸软件中使用

1. 在画廊中点击任意壁纸卡片上的 **下载 ZIP**，获取 `<slug>.zip`。
2. 解压后得到独立目录（根目录即包含 `index.html`）。
3. 在 **Wallpaper Engine**（选择「打开本地壁纸 / 网页类型」）或 **Lively Wallpaper** 中直接导入该 `index.html` 即可。
