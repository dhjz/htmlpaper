(() => {
  'use strict';

  const { createApp, ref, reactive, computed, watch, onMounted, onBeforeUnmount, nextTick } = Vue;

  // 部署后端 Worker 后可在此填入默认接口 Base URL（Netlify 同域一体部署使用 '/api'）
  const DEFAULT_UPLOAD_API = '/api';

  function getSavedApiBase() {
    try {
      return localStorage.getItem('lumina-upload-api') || DEFAULT_UPLOAD_API;
    } catch {
      return DEFAULT_UPLOAD_API;
    }
  }

  createApp({
    setup() {
      const allWallpapers = ref([]);
      const totalCount = ref(0);
      const loading = ref(true);
      const loadError = ref('');

      const theme = ref(
        document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light'
      );
      const searchQuery = ref('');
      const searchFocused = ref(false);
      const searchInput = ref(null);
      const activeTag = ref('ALL');
      const pageSize = ref(6);
      const currentPage = ref(1);

      const gridEl = ref(null);
      const visibleFrames = ref({});
      const loadedFrames = ref({});

      const previewItem = ref(null);
      const previewOverlay = ref(null);
      const isNativeFullscreen = ref(false);
      const hudHidden = ref(false);
      const hudPinned = ref(false);
      let hudTimer = null;

      const downloadingPath = ref('');
      const downloadProgress = ref(0);

      // 投稿上传状态
      const uploadAvailable = ref(false);
      const uploadModalOpen = ref(false);
      const uploadDragging = ref(false);
      const uploadFile = ref(null);
      const uploadZipSummary = ref('');
      const uploading = ref(false);
      const uploadError = ref('');
      const uploadResult = ref(null);
      const uploadApiBase = ref(getSavedApiBase());
      const uploadLimits = ref({
        maxZipBytes: 3 * 1024 * 1024,
        maxFiles: 15,
        allowedExts: ['.html', '.css', '.js', '.json', '.svg', '.png', '.jpg', '.jpeg', '.webp', '.gif', '.ico', '.woff', '.woff2'],
      });
      const uploadForm = reactive({
        name: '',
        slug: '',
        desc: '',
        tagsText: '',
      });
      const uploadLimitMb = computed(() =>
        (uploadLimits.value.maxZipBytes / (1024 * 1024)).toFixed(1).replace(/\.0$/, '')
      );
      const toast = ref({ visible: false, message: '', type: 'info' });
      let toastTimer = null;
      let observer = null;

      function showToast(message, type = 'info', duration = 2800) {
        clearTimeout(toastTimer);
        toast.value = { visible: true, message, type };
        toastTimer = setTimeout(() => {
          toast.value.visible = false;
        }, duration);
      }

      function setTheme(next) {
        theme.value = next;
        document.documentElement.setAttribute('data-theme', next);
        try {
          localStorage.setItem('lumina-theme', next);
        } catch (_) {}
      }

      function getWallpaperUrl(item) {
        return `papers/${encodeURIComponent(item.path)}/index.html`;
      }

      function formatSize(bytes) {
        if (!bytes || bytes <= 0) return '轻量';
        if (bytes < 1024) return `${bytes} B`;
        if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
        return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
      }

      const availableTags = computed(() => {
        const set = new Set();
        for (const item of allWallpapers.value) {
          if (Array.isArray(item.tags)) {
            for (const t of item.tags) set.add(t);
          }
        }
        return Array.from(set);
      });

      const filteredWallpapers = computed(() => {
        const q = searchQuery.value.trim().toLowerCase();
        return allWallpapers.value.filter((item) => {
          const matchTag =
            activeTag.value === 'ALL' ||
            (Array.isArray(item.tags) && item.tags.includes(activeTag.value));
          if (!matchTag) return false;
          if (!q) return true;
          const haystack = [
            item.name,
            item.path,
            item.desc,
            ...(Array.isArray(item.tags) ? item.tags : []),
          ]
            .join(' ')
            .toLowerCase();
          return haystack.includes(q);
        });
      });

      const totalPages = computed(() =>
        Math.max(1, Math.ceil(filteredWallpapers.value.length / pageSize.value))
      );

      const pagedWallpapers = computed(() => {
        const start = (currentPage.value - 1) * pageSize.value;
        return filteredWallpapers.value.slice(start, start + pageSize.value);
      });

      const pageRangeStart = computed(() =>
        filteredWallpapers.value.length === 0 ? 0 : (currentPage.value - 1) * pageSize.value + 1
      );

      const pageRangeEnd = computed(() =>
        Math.min(currentPage.value * pageSize.value, filteredWallpapers.value.length)
      );

      const paginationItems = computed(() => {
        const total = totalPages.value;
        const cur = currentPage.value;
        if (total <= 7) {
          return Array.from({ length: total }, (_, i) => i + 1);
        }
        const items = [1];
        if (cur > 3) items.push('...');
        const start = Math.max(2, cur - 1);
        const end = Math.min(total - 1, cur + 1);
        for (let i = start; i <= end; i++) items.push(i);
        if (cur < total - 2) items.push('...');
        items.push(total);
        return items;
      });

      const previewIndex = computed(() => {
        if (!previewItem.value) return -1;
        return filteredWallpapers.value.findIndex((w) => w.path === previewItem.value.path);
      });

      function setupObserver() {
        if (observer) {
          observer.disconnect();
        }
        if (!gridEl.value) return;

        observer = new IntersectionObserver(
          (entries) => {
            const nextVisible = { ...visibleFrames.value };
            const nextLoaded = { ...loadedFrames.value };
            let changed = false;

            for (const entry of entries) {
              const slug = entry.target.getAttribute('data-path');
              if (!slug) continue;
              if (entry.isIntersecting) {
                if (!nextVisible[slug]) {
                  nextVisible[slug] = true;
                  changed = true;
                }
              } else if (nextVisible[slug]) {
                // 移出视口缓冲区后释放 iframe，避免多画布长期占用 GPU/CPU
                delete nextVisible[slug];
                delete nextLoaded[slug];
                changed = true;
              }
            }

            if (changed) {
              visibleFrames.value = nextVisible;
              loadedFrames.value = nextLoaded;
            }
          },
          { rootMargin: '240px 0px', threshold: 0.01 }
        );

        const cards = gridEl.value.querySelectorAll('.card[data-path]');
        cards.forEach((card) => observer.observe(card));
      }

      function onIframeLoad(slug) {
        loadedFrames.value = { ...loadedFrames.value, [slug]: true };
      }

      watch([pagedWallpapers, loading], async () => {
        const currentSlugs = new Set(pagedWallpapers.value.map((w) => w.path));
        const nextVisible = {};
        const nextLoaded = {};
        for (const slug of currentSlugs) {
          if (visibleFrames.value[slug]) nextVisible[slug] = true;
          if (loadedFrames.value[slug]) nextLoaded[slug] = true;
        }
        visibleFrames.value = nextVisible;
        loadedFrames.value = nextLoaded;
        await nextTick();
        setupObserver();
      });

      watch([searchQuery, activeTag, pageSize], () => {
        currentPage.value = 1;
      });

      function selectTag(tag) {
        activeTag.value = tag;
      }

      function resetFilters() {
        searchQuery.value = '';
        activeTag.value = 'ALL';
        currentPage.value = 1;
      }

      function goToPage(page) {
        if (page < 1 || page > totalPages.value || page === currentPage.value) return;
        currentPage.value = page;
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }

      // 全屏预览控制
      function wakeHud() {
        hudHidden.value = false;
        clearTimeout(hudTimer);
        if (!hudPinned.value && previewItem.value) {
          hudTimer = setTimeout(() => {
            hudHidden.value = true;
          }, 3200);
        }
      }

      async function openPreview(item) {
        previewItem.value = item;
        document.body.style.overflow = 'hidden';
        wakeHud();
        await nextTick();
        previewOverlay.value?.focus();
      }

      async function closePreview() {
        clearTimeout(hudTimer);
        if (document.fullscreenElement) {
          try {
            await document.exitFullscreen();
          } catch (_) {}
        }
        previewItem.value = null;
        hudHidden.value = false;
        hudPinned.value = false;
        document.body.style.overflow = '';
      }

      function stepPreview(delta) {
        const list = filteredWallpapers.value;
        if (list.length <= 1 || previewIndex.value === -1) return;
        const nextIdx = (previewIndex.value + delta + list.length) % list.length;
        previewItem.value = list[nextIdx];
        wakeHud();
      }

      async function toggleNativeFullscreen() {
        const el = previewOverlay.value;
        if (!el) return;
        try {
          if (!document.fullscreenElement) {
            await el.requestFullscreen();
          } else {
            await document.exitFullscreen();
          }
        } catch (err) {
          showToast('当前环境不支持原生全屏 API', 'error');
        }
        wakeHud();
      }

      function handleFullscreenChange() {
        isNativeFullscreen.value = Boolean(document.fullscreenElement);
      }

      function handleKeydown(e) {
        // 按 "/" 快捷聚焦搜索
        if (
          e.key === '/' &&
          !previewItem.value &&
          document.activeElement?.tagName !== 'INPUT' &&
          document.activeElement?.tagName !== 'TEXTAREA'
        ) {
          e.preventDefault();
          searchInput.value?.focus();
          return;
        }

        if (uploadModalOpen.value && e.key === 'Escape') {
          closeUploadModal();
          return;
        }

        if (!previewItem.value) return;
        if (e.key === 'Escape') {
          closePreview();
        } else if (e.key === 'ArrowLeft') {
          e.preventDefault();
          stepPreview(-1);
        } else if (e.key === 'ArrowRight') {
          e.preventDefault();
          stepPreview(1);
        } else if (e.key === 'f' || e.key === 'F') {
          e.preventDefault();
          toggleNativeFullscreen();
        }
      }

      // 当 data.json 未提供 files 清单时，自动解析 index.html 与 CSS 中的相对资源路径作为兜底
      function extractRelativeAssetsFromHtml(htmlText, baseDir) {
        const assets = new Set();
        const doc = new DOMParser().parseFromString(htmlText, 'text/html');
        const selectors = [
          ['script[src]', 'src'],
          ['link[href]', 'href'],
          ['img[src]', 'src'],
          ['source[src]', 'src'],
          ['video[src]', 'src'],
          ['video[poster]', 'poster'],
          ['audio[src]', 'src'],
        ];
        for (const [sel, attr] of selectors) {
          doc.querySelectorAll(sel).forEach((el) => {
            const raw = el.getAttribute(attr);
            const normalized = normalizeRelativeAsset(raw, baseDir);
            if (normalized) assets.add(normalized);
          });
        }
        return Array.from(assets);
      }

      function extractRelativeAssetsFromCss(cssText, cssRelPath) {
        const assets = new Set();
        const cssDir = cssRelPath.includes('/')
          ? cssRelPath.slice(0, cssRelPath.lastIndexOf('/') + 1)
          : '';
        const regex = /url\(\s*(['"]?)([^'")]+)\1\s*\)/gi;
        let m;
        while ((m = regex.exec(cssText)) !== null) {
          const normalized = normalizeRelativeAsset(m[2], cssDir);
          if (normalized) assets.add(normalized);
        }
        return Array.from(assets);
      }

      function normalizeRelativeAsset(raw, currentDir = '') {
        if (!raw) return null;
        const clean = raw.split('#')[0].split('?')[0].trim();
        if (
          !clean ||
          /^(https?:)?\/\//i.test(clean) ||
          clean.startsWith('data:') ||
          clean.startsWith('blob:') ||
          clean.startsWith('/')
        ) {
          return null;
        }
        const joined = currentDir + clean;
        const parts = [];
        for (const seg of joined.split('/')) {
          if (!seg || seg === '.') continue;
          if (seg === '..') {
            if (parts.length === 0) return null;
            parts.pop();
          } else {
            parts.push(seg);
          }
        }
        return parts.join('/');
      }

      async function resolveFilesFallback(baseUrl) {
        const indexRes = await fetch(`${baseUrl}/index.html`, { cache: 'no-cache' });
        if (!indexRes.ok) throw new Error('无法读取 index.html');
        const indexText = await indexRes.text();

        const fileMap = new Map();
        fileMap.set('index.html', new TextEncoder().encode(indexText).buffer);

        const discovered = extractRelativeAssetsFromHtml(indexText, '');
        const queue = [...discovered];
        const visited = new Set(['index.html']);

        while (queue.length > 0) {
          const relPath = queue.shift();
          if (!relPath || visited.has(relPath)) continue;
          visited.add(relPath);

          const res = await fetch(`${baseUrl}/${relPath}`);
          if (!res.ok) continue;

          if (relPath.toLowerCase().endsWith('.css')) {
            const cssText = await res.text();
            fileMap.set(relPath, new TextEncoder().encode(cssText).buffer);
            for (const nested of extractRelativeAssetsFromCss(cssText, relPath)) {
              if (!visited.has(nested)) queue.push(nested);
            }
          } else {
            fileMap.set(relPath, await res.arrayBuffer());
          }
        }
        return fileMap;
      }

      // 打包下载壁纸目录为 ZIP（压缩包根目录即包含 index.html 及所有静态资源）
      async function downloadWallpaper(item) {
        if (downloadingPath.value) return;
        if (typeof JSZip === 'undefined') {
          showToast('JSZip 未加载，无法打包下载', 'error');
          return;
        }

        downloadingPath.value = item.path;
        downloadProgress.value = 0;

        const baseUrl = `papers/${encodeURIComponent(item.path)}`;
        try {
          const zip = new JSZip();
          const hasManifest = Array.isArray(item.files) && item.files.length > 0;

          if (hasManifest) {
            const total = item.files.length;
            let done = 0;
            showToast(`正在打包「${item.name}」(${total} 个文件)…`);

            await Promise.all(
              item.files.map(async (relPath) => {
                const safeUrl = `${baseUrl}/${relPath
                  .split('/')
                  .map((s) => encodeURIComponent(s))
                  .join('/')}`;
                const res = await fetch(safeUrl, { cache: 'no-cache' });
                if (!res.ok) {
                  throw new Error(`资源获取失败: ${relPath}`);
                }
                const buf = await res.arrayBuffer();
                zip.file(relPath, buf);
                done += 1;
                downloadProgress.value = Math.round((done / total) * 80);
              })
            );
          } else {
            showToast(`正在解析「${item.name}」资源并打包…`);
            const fileMap = await resolveFilesFallback(baseUrl);
            for (const [relPath, buf] of fileMap.entries()) {
              zip.file(relPath, buf);
            }
            downloadProgress.value = 80;
          }

          const blob = await zip.generateAsync(
            { type: 'blob', compression: 'DEFLATE', compressionOptions: { level: 6 } },
            (meta) => {
              downloadProgress.value = 80 + Math.round((meta.percent || 0) * 0.2);
            }
          );

          const url = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = url;
          a.download = `${item.path}.zip`;
          document.body.appendChild(a);
          a.click();
          a.remove();
          setTimeout(() => URL.revokeObjectURL(url), 4000);

          showToast(`已开始下载 ${item.path}.zip`);
        } catch (err) {
          console.error(err);
          showToast(err?.message || '打包下载失败，请检查静态资源路径', 'error', 3600);
        } finally {
          downloadingPath.value = '';
          downloadProgress.value = 0;
        }
      }

      function normalizeApiEndpoint(base, suffix) {
        const clean = String(base || '').trim().replace(/\/+$/, '');
        if (!clean) return '';
        if (clean.endsWith('/upload') || clean.endsWith('/health')) {
          return clean.replace(/\/(upload|health)$/, suffix);
        }
        return `${clean}${suffix}`;
      }

      function saveUploadApiBase() {
        try {
          localStorage.setItem('lumina-upload-api', uploadApiBase.value.trim());
        } catch (_) {}
        syncUploadLimits();
      }

      async function syncUploadLimits() {
        const endpoint = normalizeApiEndpoint(uploadApiBase.value, '/health');
        if (!endpoint) {
          uploadAvailable.value = false;
          return;
        }
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 4000);
        try {
          const res = await fetch(endpoint, { signal: controller.signal, cache: 'no-cache' });
          if (!res.ok) {
            uploadAvailable.value = false;
            return;
          }
          const data = await res.json();
          if (data?.ok) {
            uploadAvailable.value = true;
            if (data.limits) {
              uploadLimits.value = {
                ...uploadLimits.value,
                ...data.limits,
              };
            }
          } else {
            uploadAvailable.value = false;
          }
        } catch (_) {
          uploadAvailable.value = false;
        } finally {
          clearTimeout(timer);
        }
      }

      function resetUploadForm() {
        uploadFile.value = null;
        uploadZipSummary.value = '';
        uploadError.value = '';
        uploadResult.value = null;
        uploadForm.name = '';
        uploadForm.slug = '';
        uploadForm.desc = '';
        uploadForm.tagsText = '';
      }

      function openUploadModal() {
        uploadModalOpen.value = true;
        document.body.style.overflow = 'hidden';
        syncUploadLimits();
      }

      function closeUploadModal() {
        uploadModalOpen.value = false;
        uploadDragging.value = false;
        if (!previewItem.value) {
          document.body.style.overflow = '';
        }
      }

      function toggleUploadTag(tag) {
        const current = uploadForm.tagsText
          .split(/[,，、]/)
          .map((s) => s.trim())
          .filter(Boolean);
        if (current.includes(tag)) {
          uploadForm.tagsText = current.filter((t) => t !== tag).join(', ');
        } else {
          uploadForm.tagsText = [...current, tag].slice(0, 6).join(', ');
        }
      }

      function sanitizeClientSlug(raw) {
        return String(raw || '')
          .trim()
          .toLowerCase()
          .replace(/[^a-z0-9-]+/g, '-')
          .replace(/^-+|-+$/g, '')
          .slice(0, 48);
      }

      function prefillUploadMetaFromHtml(htmlText, fallbackSlugSource) {
        const titleMatch = htmlText.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
        if (titleMatch?.[1] && !uploadForm.name) {
          uploadForm.name = titleMatch[1].replace(/\s+/g, ' ').trim().slice(0, 60);
        }

        const metaTags = htmlText.matchAll(/<meta\s+([^>]*?)>/gi);
        for (const m of metaTags) {
          const attrs = m[1];
          const nameMatch = attrs.match(/\bname\s*=\s*(['"])(.*?)\1/i);
          const contentMatch = attrs.match(/\bcontent\s*=\s*(['"])([\s\S]*?)\1/i);
          if (!nameMatch || !contentMatch) continue;
          const key = nameMatch[2].trim().toLowerCase();
          const val = contentMatch[2].replace(/\s+/g, ' ').trim();
          if (key === 'description' && val && !uploadForm.desc) {
            uploadForm.desc = val.slice(0, 200);
          } else if (key === 'keywords' && val && !uploadForm.tagsText) {
            const tags = val.split(/[,，、]/).map((s) => s.trim()).filter(Boolean).slice(0, 6);
            if (tags.length > 0) uploadForm.tagsText = tags.join(', ');
          }
        }

        if (!uploadForm.slug) {
          const baseSlug = sanitizeClientSlug(fallbackSlugSource);
          uploadForm.slug = baseSlug || `wall-${Date.now().toString(36)}`;
        }
      }

      async function inspectSelectedFile(file) {
        uploadError.value = '';
        uploadResult.value = null;
        uploadZipSummary.value = '';
        uploadFile.value = null;

        if (!file) return;
        const lowerName = file.name.toLowerCase();
        const isHtml = lowerName.endsWith('.html') || lowerName.endsWith('.htm');
        const isZip = lowerName.endsWith('.zip');
        if (!isHtml && !isZip) {
          uploadError.value = '请选择 .html / .htm 单文件或 .zip 压缩包';
          return;
        }
        if (file.size > uploadLimits.value.maxZipBytes) {
          uploadError.value = `文件超过 ${uploadLimitMb.value} MB 上限，请精简后再上传`;
          return;
        }

        if (isHtml) {
          try {
            const htmlText = await file.text();
            prefillUploadMetaFromHtml(htmlText, file.name.replace(/\.(html?)$/i, ''));
            uploadFile.value = file;
            uploadZipSummary.value = '单文件 HTML（入库自动命名为 index.html）';
          } catch (err) {
            console.error(err);
            uploadError.value = '无法读取该 HTML 文件';
          }
          return;
        }

        try {
          if (typeof JSZip === 'undefined') {
            uploadFile.value = file;
            uploadZipSummary.value = '待服务端解压校验';
            return;
          }

          const zip = await JSZip.loadAsync(file);
          const rawNames = Object.keys(zip.files).filter((name) => {
            const entry = zip.files[name];
            if (entry.dir) return false;
            const clean = name.replace(/\\/g, '/');
            if (clean.startsWith('__MACOSX/')) return false;
            const base = clean.split('/').pop()?.toLowerCase() || '';
            return base && !base.startsWith('.') && base !== 'thumbs.db' && base !== 'desktop.ini';
          });

          if (rawNames.length === 0) {
            uploadError.value = '压缩包内没有有效静态文件';
            return;
          }

          let normalizedNames = rawNames;
          let topDir = '';
          if (!rawNames.some((n) => n.toLowerCase() === 'index.html')) {
            const firstSegs = new Set(rawNames.map((n) => n.split('/')[0]));
            if (firstSegs.size === 1) {
              topDir = Array.from(firstSegs)[0];
              const prefix = `${topDir}/`;
              if (rawNames.every((n) => n.startsWith(prefix))) {
                normalizedNames = rawNames.map((n) => n.slice(prefix.length));
              }
            }
          }

          if (normalizedNames.length > uploadLimits.value.maxFiles) {
            uploadError.value = `文件数 (${normalizedNames.length}) 超过上限 (${uploadLimits.value.maxFiles})`;
            return;
          }

          const allowedSet = new Set(uploadLimits.value.allowedExts.map((e) => e.toLowerCase()));
          for (const n of normalizedNames) {
            const base = n.split('/').pop() || '';
            const dot = base.lastIndexOf('.');
            const ext = dot >= 0 ? base.slice(dot).toLowerCase() : '';
            if (!ext || !allowedSet.has(ext)) {
              uploadError.value = `包含不支持的文件类型：${n}`;
              return;
            }
          }

          const indexIdx = normalizedNames.indexOf('index.html');
          if (indexIdx === -1) {
            uploadError.value = '壁纸目录必须包含小写入口文件 index.html';
            return;
          }

          const htmlText = await zip.files[rawNames[indexIdx]].async('string');
          prefillUploadMetaFromHtml(htmlText, topDir || file.name.replace(/\.zip$/i, ''));

          uploadFile.value = file;
          uploadZipSummary.value = `已预检 ${normalizedNames.length} 个有效文件`;
        } catch (err) {
          console.error(err);
          uploadError.value = '无法读取该 ZIP 文件，请检查是否损坏';
        }
      }

      function handleUploadFileSelect(e) {
        const file = e.target.files?.[0];
        inspectSelectedFile(file);
        e.target.value = '';
      }

      function handleUploadDrop(e) {
        uploadDragging.value = false;
        const file = e.dataTransfer?.files?.[0];
        inspectSelectedFile(file);
      }

      function arrayBufferToBase64(buffer) {
        const bytes = new Uint8Array(buffer);
        const CHUNK_SIZE = 0x8000;
        let binary = '';
        for (let i = 0; i < bytes.length; i += CHUNK_SIZE) {
          binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK_SIZE));
        }
        return btoa(binary);
      }

      async function submitUpload() {
        uploadError.value = '';
        if (!uploadFile.value) {
          uploadError.value = '请先选择 HTML 文件或 ZIP 压缩包';
          return;
        }
        const endpoint = normalizeApiEndpoint(uploadApiBase.value, '/upload');
        if (!endpoint) {
          uploadError.value = '请先填写后端 Worker 上传接口地址';
          return;
        }
        const cleanSlug = sanitizeClientSlug(uploadForm.slug);
        if (!/^[a-z0-9][a-z0-9-]{1,47}$/.test(cleanSlug)) {
          uploadError.value = '目录标识 (slug) 需为 2~48 位小写字母、数字或连字符';
          return;
        }

        uploading.value = true;
        try {
          const buf = await uploadFile.value.arrayBuffer();
          const payload = {
            fileName: uploadFile.value.name,
            mimeType: uploadFile.value.type || '',
            fileBase64: arrayBufferToBase64(buf),
            slug: cleanSlug,
            name: uploadForm.name || '',
            desc: uploadForm.desc || '',
            tags: uploadForm.tagsText || '',
          };

          const res = await fetch(endpoint, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
            },
            body: JSON.stringify(payload),
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok || !data?.ok) {
            throw new Error(data?.error || `上传失败 (${res.status})`);
          }

          uploadResult.value = data.data;
          showToast(`投稿成功，已创建 PR #${data.data.prNumber}`);
        } catch (err) {
          console.error(err);
          uploadError.value = err?.message || '上传失败，请检查后端地址与网络';
        } finally {
          uploading.value = false;
        }
      }

      async function fetchWallpapers() {
        loading.value = true;
        loadError.value = '';
        try {
          const res = await fetch(`data.json?t=${Date.now()}`, { cache: 'no-cache' });
          if (!res.ok) {
            throw new Error(`HTTP ${res.status}`);
          }
          const data = await res.json();
          const list = Array.isArray(data?.list) ? data.list : [];
          allWallpapers.value = list.map((item) => ({
            name: item.name || item.path,
            path: item.path,
            desc: item.desc || '纯 HTML 动态桌面壁纸，支持无边框全屏预览与离线下载。',
            tags: Array.isArray(item.tags) && item.tags.length > 0 ? item.tags : ['动态壁纸'],
            files: Array.isArray(item.files) ? item.files : [],
            fileCount: item.fileCount || (Array.isArray(item.files) ? item.files.length : 1),
            totalSize: item.totalSize || 0,
          }));
          totalCount.value = data?.count ?? allWallpapers.value.length;
        } catch (err) {
          console.error(err);
          loadError.value = '请确认已通过本地服务器或静态托管访问，且根目录存在合法的 data.json。';
        } finally {
          loading.value = false;
        }
      }

      onMounted(() => {
        fetchWallpapers();
        syncUploadLimits();
        window.addEventListener('keydown', handleKeydown);
        document.addEventListener('fullscreenchange', handleFullscreenChange);
      });

      onBeforeUnmount(() => {
        if (observer) observer.disconnect();
        clearTimeout(hudTimer);
        clearTimeout(toastTimer);
        window.removeEventListener('keydown', handleKeydown);
        document.removeEventListener('fullscreenchange', handleFullscreenChange);
        document.body.style.overflow = '';
      });

      return {
        allWallpapers,
        totalCount,
        loading,
        loadError,
        theme,
        searchQuery,
        searchFocused,
        searchInput,
        activeTag,
        pageSize,
        currentPage,
        gridEl,
        visibleFrames,
        loadedFrames,
        availableTags,
        filteredWallpapers,
        totalPages,
        pagedWallpapers,
        pageRangeStart,
        pageRangeEnd,
        paginationItems,
        previewItem,
        previewOverlay,
        previewIndex,
        isNativeFullscreen,
        hudHidden,
        hudPinned,
        downloadingPath,
        downloadProgress,
        uploadAvailable,
        uploadModalOpen,
        uploadDragging,
        uploadFile,
        uploadZipSummary,
        uploading,
        uploadError,
        uploadResult,
        uploadApiBase,
        uploadLimits,
        uploadLimitMb,
        uploadForm,
        toast,
        setTheme,
        getWallpaperUrl,
        formatSize,
        selectTag,
        resetFilters,
        goToPage,
        onIframeLoad,
        openPreview,
        closePreview,
        stepPreview,
        toggleNativeFullscreen,
        wakeHud,
        downloadWallpaper,
        openUploadModal,
        closeUploadModal,
        resetUploadForm,
        saveUploadApiBase,
        toggleUploadTag,
        handleUploadFileSelect,
        handleUploadDrop,
        submitUpload,
        fetchWallpapers,
      };
    },
  }).mount('#app');
})();
