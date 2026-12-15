import { unzipSync } from 'fflate';

const IGNORED_BASENAMES = new Set(['.ds_store', 'thumbs.db', 'desktop.ini']);

export class ValidationError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = 'ValidationError';
    this.status = status;
  }
}

function isIgnoredEntry(rawPath) {
  if (!rawPath || rawPath.endsWith('/')) return true;
  const clean = rawPath.replace(/\\/g, '/');
  const parts = clean.split('/').filter(Boolean);
  if (parts.length === 0) return true;
  if (parts[0] === '__MACOSX') return true;
  const base = parts[parts.length - 1].toLowerCase();
  return base.startsWith('.') || IGNORED_BASENAMES.has(base);
}

function assertSafePath(relPath) {
  if (!relPath || relPath.startsWith('/') || relPath.includes('\\') || relPath.includes('\0')) {
    throw new ValidationError(`检测到非法文件路径: ${relPath}`);
  }
  const segs = relPath.split('/');
  for (const seg of segs) {
    if (!seg || seg === '.' || seg === '..') {
      throw new ValidationError(`文件路径包含危险片段: ${relPath}`);
    }
  }
}

function getExtension(relPath) {
  const base = relPath.split('/').pop() || '';
  const idx = base.lastIndexOf('.');
  return idx >= 0 ? base.slice(idx).toLowerCase() : '';
}

export function extractHtmlMetaFromText(htmlText) {
  const result = { title: '', desc: '', tags: [] };
  const titleMatch = htmlText.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  if (titleMatch && titleMatch[1]) {
    result.title = titleMatch[1].replace(/\s+/g, ' ').trim();
  }

  const metaTags = htmlText.matchAll(/<meta\s+([^>]*?)>/gi);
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
      result.tags = val.split(/[,，、]/).map((s) => s.trim()).filter(Boolean);
    }
  }
  return result;
}

export function sanitizeSlug(rawSlug) {
  const normalized = String(rawSlug || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);

  if (/^[a-z0-9][a-z0-9-]{1,47}$/.test(normalized)) {
    return normalized;
  }
  return '';
}

function isZipMagic(bytes) {
  return bytes.length >= 2 && bytes[0] === 0x50 && bytes[1] === 0x4b;
}

function isSingleHtmlFile(bytes, fileName = '', mimeType = '') {
  if (isZipMagic(bytes)) return false;
  const lowerName = String(fileName).trim().toLowerCase();
  const lowerMime = String(mimeType).trim().toLowerCase();
  return lowerName.endsWith('.html') || lowerName.endsWith('.htm') || lowerMime.includes('text/html');
}

function finalizeUploadEntries({ entries, indexEntry, existingMetaEntry, detectedSlugSource, totalBytes, formMeta }) {
  const indexHtmlText = new TextDecoder('utf-8', { fatal: false }).decode(indexEntry.bytes);
  const htmlMeta = extractHtmlMetaFromText(indexHtmlText);

  let existingMeta = {};
  if (existingMetaEntry) {
    try {
      existingMeta = JSON.parse(new TextDecoder().decode(existingMetaEntry.bytes)) || {};
    } catch {
      throw new ValidationError('压缩包内的 meta.json 不是合法的 JSON 格式');
    }
  }

  const finalTags = Array.isArray(formMeta.tags) && formMeta.tags.length > 0
    ? formMeta.tags.slice(0, 6)
    : Array.isArray(existingMeta.tags) && existingMeta.tags.length > 0
      ? existingMeta.tags.slice(0, 6)
      : htmlMeta.tags.length > 0
        ? htmlMeta.tags.slice(0, 6)
        : ['社区投稿'];

  const finalName = (formMeta.name || existingMeta.name || htmlMeta.title || '').trim().slice(0, 60);
  const finalDesc = (formMeta.desc || existingMeta.desc || htmlMeta.desc || '').trim().slice(0, 200);
  const finalAuthor = (formMeta.author || existingMeta.author || 'Community').trim().slice(0, 40);

  let slug = sanitizeSlug(formMeta.slug || detectedSlugSource);
  if (!slug) {
    const rand = Math.random().toString(36).slice(2, 6);
    slug = `wall-${Date.now().toString(36)}-${rand}`;
  }

  // 若表单补充了元信息或原包没有 meta.json 且表单有填写，则生成规范的 meta.json
  const shouldWriteMeta =
    Boolean(formMeta.name || formMeta.desc || (formMeta.tags && formMeta.tags.length > 0)) &&
    !existingMetaEntry;

  if (shouldWriteMeta) {
    const metaPayload = {
      name: finalName || slug,
      desc: finalDesc || '社区投稿 HTML 动态壁纸。',
      tags: finalTags,
      author: finalAuthor,
    };
    entries.push({
      path: 'meta.json',
      bytes: new TextEncoder().encode(JSON.stringify(metaPayload, null, 2) + '\n'),
    });
  }

  return {
    slug,
    name: finalName || slug,
    desc: finalDesc,
    tags: finalTags,
    files: entries,
    totalBytes,
  };
}

/**
 * 解析并严格校验上传的壁纸文件（支持单 HTML 文件自动命名为 index.html，或标准 ZIP 压缩包）
 */
export function parseAndValidateUpload(fileBytes, config, formMeta = {}) {
  if (!(fileBytes instanceof Uint8Array) || fileBytes.byteLength === 0) {
    throw new ValidationError('未检测到有效的文件内容');
  }
  if (fileBytes.byteLength > config.maxZipBytes) {
    const mb = (config.maxZipBytes / (1024 * 1024)).toFixed(1);
    throw new ValidationError(`文件体积超过限制（最大允许 ${mb} MB）`, 413);
  }

  const fileName = String(formMeta.fileName || '');
  if (isSingleHtmlFile(fileBytes, fileName, formMeta.mimeType)) {
    const htmlEntry = { path: 'index.html', bytes: fileBytes };
    const baseName = fileName.replace(/\.(html?)$/i, '');
    return finalizeUploadEntries({
      entries: [htmlEntry],
      indexEntry: htmlEntry,
      existingMetaEntry: null,
      detectedSlugSource: baseName,
      totalBytes: fileBytes.byteLength,
      formMeta,
    });
  }

  let unzipped;
  try {
    unzipped = unzipSync(fileBytes);
  } catch {
    throw new ValidationError('文件不是有效的 ZIP 压缩包或 HTML 文件');
  }

  let entries = [];
  for (const [rawPath, bytes] of Object.entries(unzipped)) {
    if (isIgnoredEntry(rawPath)) continue;
    const cleanPath = rawPath.replace(/\\/g, '/').replace(/^\.\//, '');
    assertSafePath(cleanPath);
    entries.push({ path: cleanPath, bytes });
  }

  if (entries.length === 0) {
    throw new ValidationError('压缩包内未包含有效静态文件');
  }

  // 若根目录无 index.html 且所有文件均位于同一顶层目录内，则自动剥离该顶层目录
  const hasRootIndex = entries.some((e) => e.path.toLowerCase() === 'index.html');
  let detectedRootFolder = '';
  if (!hasRootIndex) {
    const firstSegs = new Set(entries.map((e) => e.path.split('/')[0]));
    if (firstSegs.size === 1) {
      const topDir = Array.from(firstSegs)[0];
      const prefix = `${topDir}/`;
      if (entries.every((e) => e.path.startsWith(prefix))) {
        detectedRootFolder = topDir;
        entries = entries.map((e) => ({
          path: e.path.slice(prefix.length),
          bytes: e.bytes,
        }));
      }
    }
  }

  if (entries.length > config.maxFiles) {
    throw new ValidationError(`压缩包内文件数量超过限制（最多允许 ${config.maxFiles} 个文件）`);
  }

  const allowedSet = new Set(config.allowedExts.map((ext) => ext.toLowerCase()));
  let totalUnzippedBytes = 0;
  let indexEntry = null;
  let existingMetaEntry = null;

  for (const entry of entries) {
    totalUnzippedBytes += entry.bytes.byteLength;
    if (totalUnzippedBytes > config.maxUnzippedBytes) {
      const maxMb = (config.maxUnzippedBytes / (1024 * 1024)).toFixed(1);
      throw new ValidationError(`解压后总大小超过安全上限（${maxMb} MB）`, 413);
    }

    const ext = getExtension(entry.path);
    if (!ext || !allowedSet.has(ext)) {
      throw new ValidationError(`不允许的文件类型 "${entry.path}"，仅支持纯前端静态资源`);
    }

    if (entry.path === 'index.html') {
      indexEntry = entry;
    } else if (entry.path.toLowerCase() === 'index.html') {
      throw new ValidationError('入口文件名必须为小写 index.html');
    } else if (entry.path === 'meta.json') {
      existingMetaEntry = entry;
    }
  }

  if (!indexEntry) {
    throw new ValidationError('壁纸目录必须包含入口文件 index.html');
  }

  return finalizeUploadEntries({
    entries,
    indexEntry,
    existingMetaEntry,
    detectedSlugSource: detectedRootFolder,
    totalBytes: totalUnzippedBytes,
    formMeta,
  });
}

export function parseAndValidateZip(zipBytes, config, formMeta = {}) {
  return parseAndValidateUpload(zipBytes, config, formMeta);
}
