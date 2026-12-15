import { parseAndValidateUpload, ValidationError } from './zip-guard.mjs';
import { checkRateLimit, consumeRateLimit, createMemoryRateLimitStore } from './rate-limit.mjs';
import { submitWallpaperPR, GitHubApiError } from './github.mjs';

function resolveCorsOrigin(request, config) {
  const reqOrigin = request.headers.get('Origin') || '';
  if (config.allowedOrigins === '*') {
    return '*';
  }
  const allowList = config.allowedOrigins
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  if (reqOrigin && allowList.includes(reqOrigin)) {
    return reqOrigin;
  }
  return '';
}

function makeCorsHeaders(allowedOrigin) {
  const headers = {
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
  if (allowedOrigin) {
    headers['Access-Control-Allow-Origin'] = allowedOrigin;
  }
  return headers;
}

function jsonResponse(body, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...extraHeaders,
    },
  });
}

function parseTagsField(raw) {
  if (!raw) return [];
  if (Array.isArray(raw)) {
    return raw.map((s) => String(s).trim()).filter(Boolean).slice(0, 6);
  }
  return String(raw)
    .split(/[,，、]/)
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 6);
}

function base64ToUint8(base64Str) {
  const clean = String(base64Str || '').replace(/^data:[^;]+;base64,/, '').replace(/\s+/g, '');
  if (!clean) return new Uint8Array(0);
  const binary = atob(clean);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/**
 * 平台无关的请求处理核心，适配 Cloudflare Workers 与 Netlify Functions
 */
export async function handleUploadRequest(request, { config, rateLimitStore, clientIp }) {
  const url = new URL(request.url);
  const reqOrigin = request.headers.get('Origin') || '';
  const contentLength = Number(request.headers.get('Content-Length') || '0');
  const allowedOrigin = resolveCorsOrigin(request, config);
  const corsHeaders = makeCorsHeaders(allowedOrigin);

  console.log(`[upload-worker] ${request.method} ${url.pathname} origin=${reqOrigin || '-'} cl=${contentLength} ip=${clientIp}`);

  if (request.method === 'OPTIONS') {
    if (config.allowedOrigins !== '*' && !allowedOrigin) {
      console.warn(`[upload-worker] 403 OPTIONS origin=${reqOrigin}`);
      return new Response(null, { status: 403 });
    }
    return new Response(null, { status: 204, headers: corsHeaders });
  }

  if (config.allowedOrigins !== '*' && reqOrigin && !allowedOrigin) {
    console.warn(`[upload-worker] 403 origin=${reqOrigin}`);
    return jsonResponse({ ok: false, error: '当前来源域名未在允许白名单内' }, 403, corsHeaders);
  }

  if (request.method === 'GET' && url.pathname.endsWith('/health')) {
    return jsonResponse(
      {
        ok: true,
        limits: {
          maxZipBytes: config.maxZipBytes,
          maxUnzippedBytes: config.maxUnzippedBytes,
          maxFiles: config.maxFiles,
          allowedExts: config.allowedExts,
          rateLimitPerHour: config.rateLimitPerHour,
          rateLimitPerDay: config.rateLimitPerDay,
        },
      },
      200,
      corsHeaders
    );
  }

  if (request.method !== 'POST' || !url.pathname.endsWith('/upload')) {
    console.warn(`[upload-worker] 404 method=${request.method} path=${url.pathname}`);
    return jsonResponse({ ok: false, error: 'Not Found' }, 404, corsHeaders);
  }

  // 1. Content-Length 快速前置拦截（兼容 Base64 JSON 传输的 ~1.37 倍膨胀）
  const maxRequestBytes = Math.ceil(config.maxZipBytes * 1.45) + 128 * 1024;
  if (contentLength > maxRequestBytes) {
    const mb = (config.maxZipBytes / (1024 * 1024)).toFixed(1);
    console.warn(`[upload-worker] 413 contentLength=${contentLength}`);
    return jsonResponse(
      { ok: false, error: `请求体过大，单包最大支持 ${mb} MB` },
      413,
      corsHeaders
    );
  }

  // 2. 全站全局频控预检（KV 记录，不针对单 IP）
  const store = rateLimitStore || createMemoryRateLimitStore();
  const limitStatus = await checkRateLimit(store, config);
  if (!limitStatus.allowed) {
    console.warn(`[upload-worker] 429 global rate-limited ip=${clientIp}`);
    return jsonResponse(
      { ok: false, error: limitStatus.reason },
      429,
      {
        ...corsHeaders,
        'Retry-After': String(limitStatus.retryAfterSeconds),
      }
    );
  }

  // 3. 解析请求体（优先支持 JSON Base64 以绕过无服务器平台 multipart 边界兼容问题，同时兼容 multipart/form-data）
  const contentType = (request.headers.get('Content-Type') || '').toLowerCase();
  let fileBuffer;
  let uploadMeta;

  if (contentType.includes('application/json')) {
    let body;
    try {
      body = await request.json();
    } catch (err) {
      console.warn('[upload-worker] 400 invalid JSON:', err?.message || err);
      return jsonResponse({ ok: false, error: 'JSON 请求体格式无效' }, 400, corsHeaders);
    }

    try {
      fileBuffer = base64ToUint8(body?.fileBase64);
    } catch {
      return jsonResponse({ ok: false, error: 'fileBase64 编码格式无效' }, 400, corsHeaders);
    }
    if (fileBuffer.byteLength === 0) {
      return jsonResponse({ ok: false, error: '缺少有效的文件内容 fileBase64' }, 400, corsHeaders);
    }

    uploadMeta = {
      fileName: body?.fileName || '',
      mimeType: body?.mimeType || '',
      slug: body?.slug,
      name: body?.name,
      desc: body?.desc,
      tags: parseTagsField(body?.tags),
      author: body?.author,
    };
  } else if (contentType.includes('multipart/form-data')) {
    let formData;
    try {
      formData = await request.formData();
    } catch (err) {
      console.warn('[upload-worker] 400 invalid formData:', err?.message || err);
      return jsonResponse({ ok: false, error: 'multipart/form-data 解析失败' }, 400, corsHeaders);
    }

    const file = formData.get('file');
    if (!file || typeof file.arrayBuffer !== 'function') {
      console.warn('[upload-worker] 400 missing file field');
      return jsonResponse({ ok: false, error: '缺少压缩包文件字段 file' }, 400, corsHeaders);
    }

    fileBuffer = new Uint8Array(await file.arrayBuffer());
    uploadMeta = {
      fileName: file.name || '',
      mimeType: file.type || '',
      slug: formData.get('slug'),
      name: formData.get('name'),
      desc: formData.get('desc'),
      tags: parseTagsField(formData.get('tags')),
      author: formData.get('author'),
    };
  } else {
    return jsonResponse(
      { ok: false, error: '请使用 application/json 或 multipart/form-data 上传壁纸' },
      400,
      corsHeaders
    );
  }

  try {
    const parsed = parseAndValidateUpload(fileBuffer, config, uploadMeta);

    console.log(`[upload-worker] validated slug=${parsed.slug} files=${parsed.files.length} bytes=${parsed.totalBytes}`);
    const afterQuota = await consumeRateLimit(store, config);
    const prResult = await submitWallpaperPR(config, {
      ...parsed,
      clientIp,
    });
    console.log(`[upload-worker] created PR #${prResult.prNumber} for ${parsed.slug}`);

    return jsonResponse(
      {
        ok: true,
        message: `投稿成功！已自动创建 Pull Request #${prResult.prNumber}`,
        data: {
          ...prResult,
          remainingHour: afterQuota.remainingHour,
          remainingDay: afterQuota.remainingDay,
        },
      },
      201,
      corsHeaders
    );
  } catch (err) {
    if (err instanceof ValidationError || err instanceof GitHubApiError) {
      console.warn(`[upload-worker] ${err.status} ${err.name}: ${err.message}`);
      return jsonResponse({ ok: false, error: err.message }, err.status, corsHeaders);
    }
    console.error('[upload-worker] 500 unexpected error:', err);
    return jsonResponse({ ok: false, error: '服务端处理失败，请稍后重试' }, 500, corsHeaders);
  }
}
