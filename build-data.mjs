import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PAPERS_DIR = path.join(__dirname, 'papers');
const DATA_FILE = path.join(__dirname, 'data.json');

// 打包壁纸时不纳入 ZIP 的元信息或系统隐藏文件
const IGNORED_NAMES = new Set(['.DS_Store', 'Thumbs.db', 'desktop.ini', 'meta.json']);

/**
 * 递归收集目录内所有静态资源相对路径（统一使用 POSIX 斜杠）
 */
function collectFiles(rootDir, currentDir = rootDir) {
  const entries = fs.readdirSync(currentDir, { withFileTypes: true });
  const results = [];

  for (const entry of entries) {
    if (entry.name.startsWith('.') || IGNORED_NAMES.has(entry.name)) {
      continue;
    }
    const fullPath = path.join(currentDir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectFiles(rootDir, fullPath));
    } else if (entry.isFile()) {
      const relPath = path.relative(rootDir, fullPath).split(path.sep).join('/');
      const stat = fs.statSync(fullPath);
      results.push({ relPath, size: stat.size });
    }
  }

  return results;
}

/**
 * 从 index.html 中提取 <title>、description 与 keywords 元信息
 */
function extractHtmlMeta(indexHtmlPath) {
  const result = { title: '', desc: '', tags: null };
  try {
    const html = fs.readFileSync(indexHtmlPath, 'utf8');
    const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    if (titleMatch && titleMatch[1]) {
      result.title = titleMatch[1].replace(/\s+/g, ' ').trim();
    }

    const metaTags = html.matchAll(/<meta\s+([^>]*?)>/gi);
    for (const m of metaTags) {
      const attrs = m[1];
      const nameMatch = attrs.match(/\bname\s*=\s*(['"])(.*?)\1/i);
      const contentMatch = attrs.match(/\bcontent\s*=\s*(['"])([\s\S]*?)\1/i);
      if (!nameMatch || !contentMatch) continue;
      const key = nameMatch[2].trim().toLowerCase();
      const val = contentMatch[2].replace(/\s+/g, ' ').trim();
      if (key === 'description' && val) {
        result.desc = val;
      } else if (key === 'keywords' && val) {
        const parsedTags = val.split(/[,，、]/).map((s) => s.trim()).filter(Boolean);
        if (parsedTags.length > 0) result.tags = parsedTags;
      }
    }
  } catch {
    // 忽略读取异常
  }
  return result;
}

/**
 * 读取已有的 data.json（若格式合法）以保留手工补充的字段
 */
function loadExistingMap() {
  const map = new Map();
  if (!fs.existsSync(DATA_FILE)) return map;
  try {
    const raw = fs.readFileSync(DATA_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed?.list)) {
      for (const item of parsed.list) {
        if (item?.path) {
          map.set(item.path, item);
        }
      }
    }
  } catch {
    // 若原 data.json 存在语法错误，则忽略并重新生成标准 JSON
  }
  return map;
}

/**
 * 读取目录内可选的 meta.json
 */
function readMetaJson(dirPath) {
  const metaPath = path.join(dirPath, 'meta.json');
  if (!fs.existsSync(metaPath)) return {};
  try {
    return JSON.parse(fs.readFileSync(metaPath, 'utf8')) || {};
  } catch (err) {
    console.warn(`[warn] 解析 ${metaPath} 失败:`, err.message);
    return {};
  }
}

function main() {
  if (!fs.existsSync(PAPERS_DIR)) {
    fs.mkdirSync(PAPERS_DIR, { recursive: true });
  }

  const existingMap = loadExistingMap();
  const dirEntries = fs.readdirSync(PAPERS_DIR, { withFileTypes: true });
  const list = [];

  for (const entry of dirEntries) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;

    const slug = entry.name;
    const wallDir = path.join(PAPERS_DIR, slug);
    const indexPath = path.join(wallDir, 'index.html');

    // 壁纸目录必须包含 index.html
    if (!fs.existsSync(indexPath)) {
      console.warn(`[skip] ${slug} 缺少 index.html，已跳过`);
      continue;
    }

    const collected = collectFiles(wallDir);
    collected.sort((a, b) => {
      if (a.relPath === 'index.html') return -1;
      if (b.relPath === 'index.html') return 1;
      return a.relPath.localeCompare(b.relPath);
    });

    const files = collected.map((f) => f.relPath);
    const totalSize = collected.reduce((sum, f) => sum + f.size, 0);

    const meta = readMetaJson(wallDir);
    const prev = existingMap.get(slug) || {};
    const htmlMeta = extractHtmlMeta(indexPath);

    const name = meta.name || htmlMeta.title || prev.name || slug;
    const desc = meta.desc || htmlMeta.desc || prev.desc || '纯 HTML 动态桌面壁纸，支持无边框全屏预览与离线打包下载。';
    const tags = Array.isArray(meta.tags)
      ? meta.tags
      : Array.isArray(htmlMeta.tags)
        ? htmlMeta.tags
        : Array.isArray(prev.tags)
          ? prev.tags
          : ['动态壁纸'];
    const author = meta.author || prev.author || 'Lumina Studio';
    const order = typeof meta.order === 'number' ? meta.order : typeof prev.order === 'number' ? prev.order : 999;

    list.push({
      name,
      path: slug,
      desc,
      tags,
      author,
      order,
      files,
      fileCount: files.length,
      totalSize,
    });
  }

  // 按 order 升序，再按路径字母序排列
  list.sort((a, b) => a.order - b.order || a.path.localeCompare(b.path));

  const tagSet = new Set();
  for (const item of list) {
    for (const tag of item.tags) {
      tagSet.add(tag);
    }
  }

  const output = {
    count: list.length,
    updatedAt: new Date().toISOString(),
    tags: Array.from(tagSet),
    list: list.map(({ order: _order, ...rest }) => rest),
  };

  fs.writeFileSync(DATA_FILE, JSON.stringify(output, null, 2) + '\n', 'utf8');
  console.log(`[build-data] 已扫描 ${output.count} 个壁纸并写入 data.json`);
}

main();
