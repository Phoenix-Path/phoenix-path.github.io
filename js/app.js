'use strict';
/**
 * LocalBatch Vault v2.0.0 — Unified OOM-Safe Multi-Route Client-Side Workspace Controller
 *
 * Key v2.0 Engineering Upgrades:
 *   1. Queue-preserving multi-route navigation (`index.html` <-> `exif-cleaner.html` <-> `receipt-a4-pdf.html`
 *      and `en` <-> `zh-Hans`) via `history.pushState` + `<template id="alternate">`.
 *   2. Strict OOM memory protection: pre-decode binary dimension/bomb checks (<=24 MP, <=10,000 px, <=25 MB),
 *      sequential `1..N` decoding, immediate `ImageBitmap.close()` & `canvas.width = 0` cleanup,
 *      lightweight `180x180` thumbnails only in queue, and mid-batch `Cancel` button (`#btnCancelTask`).
 *   3. EXIF Orientation (1..8) upright auto-normalization + Dual-Mode Metadata Sanitization:
 *      - Deep Canvas Re-encode (upright pixels, obliterates EXIF/GPS/Serial/XMP/ICC/text chunks)
 *      - Lossless Byte-Stream Strip (zero pixel re-compression via `LBVExif.stripMetadataBytes`)
 *   4. Native ISO A4 (`595.28 x 841.89 pt`) vector-coordinate multi-XObject `%PDF-1.4` receipt imposition.
 *   5. Real-time Web Crypto `crypto.subtle.verify` ECDSA P-256 + SHA-256 check on BOTH startup AND every Pro export.
 */
(function () {
  var Config = globalThis.LBVConfig;
  var License = globalThis.LBVLicense;
  var ExifEngine = globalThis.LBVExif;
  var ZipBuilder = globalThis.LBVZip;
  var PdfBuilder = globalThis.LBVPdf;
  var Icons = globalThis.LBV_ICONS || {};
  var RouteHeads = globalThis.LBV_ROUTES || [[], []];
  var Demos = globalThis.LBV_DEMOS || [];

  var MODES = ['resize', 'clean', 'pdf'];
  var zh = document.documentElement.lang !== 'en';
  var currentTabEl = $('.tool-tabs [aria-current]');
  var mode = currentTabEl ? currentTabEl.dataset.mode : 'resize';

  var isPro = false;
  var activeTier = 'FREE';
  var busy = false;
  var cancelled = false;
  var pendingRouteRestore = false;

  var format = 'jpeg';
  var perPage = 2;
  var items = [];  // Array<{ file, info, thumbUrl, width, height }>
  var output = null; // { mode, files: Array<{ blob, url, name, width, height, afterReport? }>, bundleBlob, bundleUrl, bundleName }
  var pendingResumeAfterUnlock = null;

  function tr(en, cn) {
    return zh ? cn : en;
  }

  function makeEl(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  function makeIcon(name) {
    var svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', 'icon i-' + name);
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    var path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', Icons[name] || '');
    svg.appendChild(path);
    return svg;
  }

  function formatBytes(n) {
    if (!n || n <= 0) return '0.0 KB';
    if (n >= 1048576) return (n / 1048576).toFixed(2) + ' MB';
    return Math.max(0.1, n / 1024).toFixed(1) + ' KB';
  }

  function showNotice(msg, isSuccess) {
    var box = $('#noticeBox');
    if (!box) return;
    box.hidden = !msg;
    box.textContent = msg || '';
    box.classList.toggle('notice-ok', Boolean(isSuccess));
  }

  function errorText(code) {
    var table = {
      bad: ['Unsupported or damaged image file.', '图片格式不支持或文件已损坏。'],
      size: ['Each image must be 25 MB or smaller.', '单张图片大小不得超过 25 MB。'],
      animated: ['Animated images are not supported. Use still images.', '暂不支持动图，请使用静态图片。'],
      pixels: ['Exceeds 24 MP or 10,000 px single-side safety limit.', '超过 2400 万像素或单边 10000 像素内存安全上限。'],
      batch: ['Maximum 60 images and 180 MB per batch. Please split the batch.', '单批上限 60 张且总计不超过 180 MB，请分批处理。'],
      output: ['Output exceeds 120 MB memory safety ceiling. Reduce count or dimensions.', '输出总体积超过 120 MB 安全上限，请减少张数或尺寸。'],
      codec: ['Browser could not encode the selected image format.', '当前浏览器不支持编码所选格式。'],
      cancelled: ['Cancelled. Your queued files remain untouched.', '已中途取消，已选文件队列完好保留。'],
      mark: ['Please enter watermark text.', '请输入防盗水印文字内容。'],
      dimensions: ['Custom width and height must be integers from 1 to 4096.', '自定义宽高须为 1 至 4096 之间的整数。']
    };
    var pair = table[code] || table.bad;
    return tr(pair[0], pair[1]);
  }

  function checkCancel() {
    if (cancelled) throw new Error('cancelled');
  }

  // ===========================================================================
  // Real-Time Web Crypto ECDSA P-256 License Re-Verification
  // ===========================================================================
  async function revalidateStoredLicense() {
    var raw = '';
    try {
      raw = localStorage.getItem(Config.freemium.storageKey) || '';
    } catch (e) {}
    if (!raw) {
      isPro = false;
      activeTier = 'FREE';
      return false;
    }
    var res = await License.verifyLicenseToken(raw);
    if (res && res.valid) {
      isPro = true;
      activeTier = res.tier;
      return true;
    }
    // Reject tampered localStorage entries immediately
    isPro = false;
    activeTier = 'FREE';
    return false;
  }

  // ===========================================================================
  // OOM-Safe Sequential Image Decoder & Canvas Renderer
  // ===========================================================================
  function fitDimensions(srcW, srcH, boxW, boxH) {
    var ratio = Math.min(boxW / srcW, boxH / srcH);
    return [srcW * ratio, srcH * ratio];
  }

  function drawAntiTheftWatermark(ctx, w, h, text, style, opacity) {
    if (!text) return;
    ctx.save();
    ctx.globalAlpha = Math.max(0.08, Math.min(0.92, opacity));
    var fontSize = Math.max(16, Math.round(Math.min(w, h) * 0.042));
    ctx.font = '600 ' + fontSize + 'px -apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei", sans-serif';

    if (style === 'corner') {
      var pad = Math.round(fontSize * 0.85);
      var tw = Math.min(w * 0.8, ctx.measureText(text).width);
      var boxW = tw + pad * 1.5;
      var boxH = fontSize + pad * 0.85;
      var bx = w - boxW - pad;
      var by = h - boxH - pad;
      ctx.fillStyle = 'rgba(15, 23, 42, 0.68)';
      ctx.fillRect(bx, by, boxW, boxH);
      ctx.fillStyle = '#ffffff';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, bx + pad * 0.75, by + boxH / 2, w * 0.8);
    } else {
      ctx.translate(w / 2, h / 2);
      ctx.rotate((-30 * Math.PI) / 180);
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      var stepX = Math.max(210, ctx.measureText(text).width + fontSize * 3.2);
      var stepY = Math.max(125, fontSize * 4.2);
      var diag = Math.sqrt(w * w + h * h);
      for (var y = -diag; y <= diag; y += stepY) {
        for (var x = -diag; x <= diag; x += stepX) {
          ctx.fillStyle = 'rgba(255, 255, 255, 0.78)';
          ctx.fillText(text, x + 1.5, y + 1.5);
          ctx.fillStyle = 'rgba(15, 23, 42, 0.62)';
          ctx.fillText(text, x, y);
        }
      }
    }
    ctx.restore();
  }

  async function renderSingleItem(item, opts) {
    // Lossless byte-level strip path (Module B `lossless` mode when Orientation == 1)
    if (opts.mode === 'clean' && opts.cleanEngine === 'lossless') {
      var rawBytes = new Uint8Array(await item.file.arrayBuffer());
      var strippedBytes = ExifEngine.stripMetadataBytes(rawBytes);
      rawBytes = null;
      var afterRep = ExifEngine.inspectImageMetadata(strippedBytes);
      var mime = item.info.mime || 'image/jpeg';
      var outType = item.info.format === 'PNG' ? 'png' : (item.info.format === 'WEBP' ? 'webp' : 'jpeg');
      var losslessBlob = new Blob([strippedBytes], { type: mime });
      return {
        blob: losslessBlob,
        width: item.info.rawWidth,
        height: item.info.rawHeight,
        sourceWidth: item.width,
        sourceHeight: item.height,
        type: outType,
        afterReport: afterRep,
        losslessUsed: true,
        rawOrientationPreserved: item.info.orientation > 1 ? item.info.orientation : 1
      };
    }

    // Decode with native EXIF orientation (1..8) upright normalization
    var bitmap = await createImageBitmap(item.file, { imageOrientation: 'from-image' });
    var canvas = document.createElement('canvas');
    try {
      var bw = bitmap.width;
      var bh = bitmap.height;
      if (bw * bh !== item.info.rawWidth * item.info.rawHeight) {
        throw new Error('bad');
      }

      var targetW = opts.width;
      var targetH = opts.height;
      var outFmt = opts.type || 'jpeg';
      var quality = opts.quality;

      if (opts.mode === 'clean') {
        targetW = bw;
        targetH = bh;
        outFmt = opts.cleanFormat && opts.cleanFormat !== 'keep'
          ? opts.cleanFormat
          : (item.info.format === 'PNG' ? 'png' : (item.info.format === 'WEBP' ? 'webp' : 'jpeg'));
        quality = 0.94;
      } else if (opts.mode === 'thumb' || opts.mode === 'pdf') {
        var scaleDown = Math.min(1, opts.width / bw, opts.height / bh);
        targetW = Math.max(1, Math.round(bw * scaleDown));
        targetH = Math.max(1, Math.round(bh * scaleDown));
        outFmt = 'jpeg';
        quality = opts.mode === 'pdf' ? (opts.dpi === 300 ? 0.94 : 0.90) : 0.78;
      }

      canvas.width = targetW;
      canvas.height = targetH;
      var ctx = canvas.getContext('2d');

      if (opts.mode !== 'clean' || outFmt === 'jpeg') {
        ctx.fillStyle = opts.color || '#ffffff';
        ctx.fillRect(0, 0, targetW, targetH);
      }

      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';

      if (opts.mode === 'resize' && opts.fitMode === 'cover') {
        var coverRatio = Math.max(targetW / bw, targetH / bh);
        var cw = bw * coverRatio;
        var ch = bh * coverRatio;
        ctx.drawImage(bitmap, (targetW - cw) / 2, (targetH - ch) / 2, cw, ch);
      } else {
        var fitted = fitDimensions(bw, bh, targetW, targetH);
        ctx.drawImage(bitmap, (targetW - fitted[0]) / 2, (targetH - fitted[1]) / 2, fitted[0], fitted[1]);
      }

      if (opts.mode === 'resize' && opts.watermarkText) {
        drawAntiTheftWatermark(ctx, targetW, targetH, opts.watermarkText, opts.watermarkStyle, opts.watermarkOpacity);
      }

      var outMime = 'image/' + outFmt;
      var blob = await new Promise(function (resolve) {
        canvas.toBlob(resolve, outMime, outFmt === 'png' ? undefined : quality);
      });
      if (!blob || blob.type !== outMime) {
        throw new Error('codec');
      }

      var cleanReport = null;
      if (opts.mode === 'clean') {
        var checkBytes = new Uint8Array(await blob.arrayBuffer());
        cleanReport = ExifEngine.inspectImageMetadata(checkBytes);
        checkBytes = null;
      }

      return {
        blob: blob,
        width: targetW,
        height: targetH,
        sourceWidth: bw,
        sourceHeight: bh,
        type: outFmt,
        afterReport: cleanReport,
        losslessUsed: false
      };
    } finally {
      bitmap.close();
      canvas.width = 0;
      canvas.height = 0;
    }
  }

  // ===========================================================================
  // Memory Lifecycle & State Management
  // ===========================================================================
  function releaseOutputUrls() {
    if (!output) return;
    if (output.bundleUrl) URL.revokeObjectURL(output.bundleUrl);
    if (Array.isArray(output.files)) {
      for (var i = 0; i < output.files.length; i++) {
        if (output.files[i].url) URL.revokeObjectURL(output.files[i].url);
      }
    }
    output = null;
  }

  function invalidateOutput() {
    releaseOutputUrls();
    showNotice('');
    refreshUI();
  }

  function removeItemAt(index) {
    if (index < 0 || index >= items.length) return;
    URL.revokeObjectURL(items[index].thumbUrl);
    items.splice(index, 1);
    invalidateOutput();
  }

  function moveItem(index, delta) {
    var target = index + delta;
    if (target < 0 || target >= items.length) return;
    var moved = items.splice(index, 1)[0];
    items.splice(target, 0, moved);
    invalidateOutput();
  }

  function clearAllItems() {
    for (var i = 0; i < items.length; i++) {
      URL.revokeObjectURL(items[i].thumbUrl);
    }
    items.length = 0;
    invalidateOutput();
  }

  // ===========================================================================
  // Preview Modal (Original vs Processed Output)
  // ===========================================================================
  function openPreviewModal(item, converted) {
    var dialog = $('#previewDialog');
    var imgEl = $('#previewImg');
    var infoEl = $('#previewMeta');
    var tabBtns = $$('#compareTabs button');
    var origUrl = URL.createObjectURL(item.file);

    $('#compareTabs').hidden = !converted;

    function showSide(showProcessed) {
      imgEl.src = showProcessed ? converted.url : origUrl;
      var w = showProcessed ? converted.width : item.width;
      var h = showProcessed ? converted.height : item.height;
      var bytes = showProcessed ? converted.blob.size : item.file.size;
      var name = showProcessed ? converted.name : item.file.name;
      infoEl.textContent = name + ' · ' + w + ' × ' + h + ' px · ' + formatBytes(bytes);
      tabBtns.forEach(function (b, idx) {
        b.setAttribute('aria-pressed', String(Boolean(idx) === showProcessed));
      });
    }

    tabBtns.forEach(function (b, idx) {
      b.onclick = function () { showSide(Boolean(idx)); };
    });

    dialog.onclose = function () {
      imgEl.removeAttribute('src');
      URL.revokeObjectURL(origUrl);
      tabBtns.forEach(function (b) { b.onclick = null; });
      dialog.onclose = null;
    };

    showSide(Boolean(converted));
    dialog.showModal();
  }

  // ===========================================================================
  // Pro Paywall Modal & Activation
  // ===========================================================================
  function openProModal(reasonText, resumeFn) {
    pendingResumeAfterUnlock = typeof resumeFn === 'function' ? resumeFn : null;
    $('#proReason').textContent = reasonText || '';
    $('#proReason').hidden = !reasonText;
    $('#licenseError').textContent = '';
    $('#licenseInput').value = '';

    $('#btnDeactivateKey').hidden = !isPro;
    ['#licenseInput', 'label[for="licenseInput"]', '#btnActivateKey'].forEach(function (sel) {
      var el = $(sel);
      if (el) el.hidden = isPro;
    });

    var titleText = isPro
      ? tr('LocalBatch Vault Pro Active', 'LocalBatch Vault Pro 已永久激活')
      : tr('Unlock LocalBatch Vault Pro', '解锁 LocalBatch Vault Pro 永久版');
    $('#proDialogTitle').replaceChildren(makeIcon('spark'), document.createTextNode(' ' + titleText));

    var hasGlobalStore = /^https:\/\/.+/.test(Config.checkout.globalUrl || '');
    var hasCnStore = /^https:\/\/.+/.test(Config.checkout.cnUrl || '');
    var storeWrap = $('#checkoutLinksWrap');
    if (storeWrap) {
      storeWrap.hidden = isPro || (!hasGlobalStore && !hasCnStore);
      var gBtn = $('#linkStoreGlobal');
      var cBtn = $('#linkStoreCn');
      if (gBtn) {
        gBtn.hidden = !hasGlobalStore;
        if (hasGlobalStore) gBtn.href = Config.checkout.globalUrl;
      }
      if (cBtn) {
        cBtn.hidden = !hasCnStore;
        if (hasCnStore) cBtn.href = Config.checkout.cnUrl;
      }
    }

    $('#proDialog').showModal();
  }

  async function handleActivatePro() {
    var rawKey = ($('#licenseInput').value || '').trim();
    var verified = await License.verifyLicenseToken(rawKey);
    if (!verified || !verified.valid) {
      $('#licenseError').textContent = tr(
        'Invalid ECDSA P-256 license signature. Please paste the complete LBV2 key.',
        'ECDSA P-256 签名校验未通过，请确认粘贴了完整的 LBV2 激活码。'
      );
      return;
    }

    isPro = true;
    activeTier = verified.tier;
    var storageOk = true;
    try {
      localStorage.setItem(Config.freemium.storageKey, verified.token);
    } catch (e) {
      storageOk = false;
    }

    $('#proDialog').close();
    refreshUI();
    if (!storageOk) {
      showNotice(tr('Pro activated for this session (browser storage disabled).', '存储受限，Pro 已在当前会话激活。'), true);
    } else {
      showNotice(tr('Pro license verified via Web Crypto ECDSA P-256!', '已通过 Web Crypto ECDSA P-256 公钥验签解锁 Pro！'), true);
    }

    var resume = pendingResumeAfterUnlock;
    pendingResumeAfterUnlock = null;
    if (resume) resume();
  }

  // ===========================================================================
  // Task Runner with Inert Locking & Cancel Support
  // ===========================================================================
  function setProgressText(txt) {
    var span = $('#progressText');
    if (span) span.textContent = txt;
  }

  async function runExclusiveTask(workFn) {
    if (busy) return;
    busy = true;
    cancelled = false;
    releaseOutputUrls();
    showNotice('');
    refreshUI();

    var lockRegions = ['.settings-card', '#listActions', '#fileList', '#dropZone', '#btnLoadSamples', 'header', '.tool-tabs'];
    lockRegions.forEach(function (sel) {
      var node = $(sel);
      if (node) node.inert = true;
    });
    $('#progressBar').hidden = false;

    try {
      await workFn();
    } catch (err) {
      showNotice(errorText(err && err.message ? err.message : 'bad'));
    } finally {
      busy = false;
      lockRegions.forEach(function (sel) {
        var node = $(sel);
        if (node) node.inert = false;
      });
      $('#progressBar').hidden = true;
      refreshUI();
      if (pendingRouteRestore) {
        pendingRouteRestore = false;
        handlePopState();
      }
    }
  }

  function batchLimitReason() {
    return tr(
      'Free tier processes up to 5 images per batch. Remove extras down to 5 to continue free, or activate Pro (up to 60 images).',
      '免费版单批限 5 张图片。您可删减至 5 张继续免费使用，或输入激活码解锁 Pro（单批 60 张）。'
    );
  }

  // ===========================================================================
  // Sequential OOM-Safe File Ingestion
  // ===========================================================================
  async function addFiles(rawList) {
    var files = Array.prototype.slice.call(rawList || []);
    if (busy || !files.length) return;

    var limits = Config.safetyLimits;
    var totalBytes = items.reduce(function (sum, it) { return sum + it.file.size; }, 0) +
      files.reduce(function (sum, f) { return sum + (f.size || 0); }, 0);

    if (items.length + files.length > limits.maxFilesPerBatch || totalBytes > limits.maxTotalInputBytes) {
      showNotice(errorText('batch'));
      return;
    }

    var addOverLimit = false;
    await runExclusiveTask(async function () {
      await revalidateStoredLicense();
      checkCancel();
      var errors = [];
      for (var i = 0; i < files.length; i++) {
        checkCancel();
        var file = files[i];
        setProgressText(tr('Inspecting ', '正在安全校验 ') + (i + 1) + ' / ' + files.length);
        try {
          var info = await ExifEngine.validateAndInspectFile(file, limits);
          var thumb = await renderSingleItem({ file: file, info: info, width: info.width, height: info.height }, {
            mode: 'thumb',
            width: 180,
            height: 180
          });
          checkCancel();
          items.push({
            file: file,
            info: info,
            thumbUrl: URL.createObjectURL(thumb.blob),
            width: thumb.sourceWidth,
            height: thumb.sourceHeight
          });
        } catch (err) {
          if (err && err.message === 'cancelled') throw err;
          errors.push(file.name + ': ' + errorText(err && err.message));
        }
      }
      if (errors.length) {
        showNotice(errors.join('  |  '));
      }
      addOverLimit = !isPro && items.length > Config.freemium.maxFreeFilesPerBatch;
    });

    if (addOverLimit) {
      openProModal(batchLimitReason());
    }
  }

  // ===========================================================================
  // Batch Processing Execution (Resize / EXIF Clean / Receipt A4 PDF)
  // ===========================================================================
  function collectRunOptions() {
    if (mode === 'pdf') {
      var useBinding = $('#pdfBindingCheck').checked;
      var cutLines = $('#pdfCutLinesCheck').checked;
      var dpi = Number($('#pdfDpiSelect').value) === 300 ? 300 : 150;
      var grid = PdfBuilder.computeA4Grid(perPage, useBinding);
      var scaleFactor = dpi === 300 ? (300 / 72) : (165 / 72);
      return {
        mode: 'pdf',
        dpi: dpi,
        useBinding: useBinding,
        cutLines: cutLines,
        width: Math.round((grid.cw - 16) * scaleFactor),
        height: Math.round((grid.ch - 16) * scaleFactor)
      };
    }

    if (mode === 'clean') {
      return {
        mode: 'clean',
        cleanEngine: $('#cleanEngineSelect').value, // 'canvas' | 'lossless'
        cleanFormat: $('#cleanFormatSelect').value  // 'keep' | 'jpeg' | 'png' | 'webp'
      };
    }

    // mode === 'resize'
    var presetVal = $('#presetSelect').value;
    var w, h;
    if (presetVal === 'custom') {
      w = $('#inputWidth').valueAsNumber;
      h = $('#inputHeight').valueAsNumber;
    } else {
      var parts = presetVal.split(',').map(Number);
      w = parts[0];
      h = parts[1];
    }
    var maxDim = Config.safetyLimits.maxCanvasTargetPx;
    if (![w, h].every(function (n) { return Number.isInteger(n) && n >= 1 && n <= maxDim; })) {
      throw new Error('dimensions');
    }
    var wmEnabled = $('#watermarkCheck').checked;
    var wmText = wmEnabled ? ($('#watermarkText').value || '').trim() : '';
    if (wmEnabled && !wmText) {
      throw new Error('mark');
    }

    return {
      mode: 'resize',
      width: w,
      height: h,
      fitMode: $('#fitModeSelect').value,
      type: format,
      quality: Number($('#qualityRange').value) / 100,
      color: $('#padColorInput').value || '#ffffff',
      watermarkText: wmText,
      watermarkStyle: $('#watermarkStyle').value,
      watermarkOpacity: Number($('#watermarkOpacity').value) / 100
    };
  }

  async function executeBatch() {
    if (busy) return;
    if (!items.length) {
      $('#fileInput').click();
      return;
    }

    var paywallPrompt = null;

    await runExclusiveTask(async function () {
      setProgressText(tr('Preparing…', '正在准备…'));
      // Always re-verify ECDSA P-256 signature via Web Crypto right before running/exporting!
      await revalidateStoredLicense();
      checkCancel();

      if (!isPro) {
        if (items.length > Config.freemium.maxFreeFilesPerBatch) {
          paywallPrompt = batchLimitReason();
          return;
        }
        var pagesNeeded = Math.ceil(items.length / perPage);
        if (mode === 'pdf' && pagesNeeded > Config.freemium.maxFreeA4Pages) {
          paywallPrompt = tr(
            'Free tier exports single-page A4 PDFs. Switch layout to 4-Up or 6-Up to fit on 1 page for free, or activate Pro for multi-page PDFs.',
            '免费版支持单页 A4 PDF 导出。您可切换为“四拼”或“六拼”免费导出单页 PDF，或输入激活码解锁多页 PDF。'
          );
          return;
        }
        if (mode === 'resize' && $('#watermarkCheck').checked) {
          paywallPrompt = tr('Batch anti-theft text watermarks require LocalBatch Vault Pro.', '批量防盗文字水印为 Pro 专属功能，请先激活解锁。');
          return;
        }
      }

      var opts = collectRunOptions();
      var processed = [];
      var runningBytes = 0;
      var maxOut = Config.safetyLimits.maxTotalOutputBytes;

      for (var i = 0; i < items.length; i++) {
        checkCancel();
        setProgressText(tr('Processing ', '正在纯本地处理 ') + (i + 1) + ' / ' + items.length);
        var rendered = await renderSingleItem(items[i], opts);
        runningBytes += rendered.blob.size;
        if (runningBytes > maxOut) throw new Error('output');

        var baseStem = items[i].file.name.replace(/\.[^.]*$/, '').replace(/[^\p{L}\p{N}_-]+/gu, '_').slice(0, 64) || 'image';
        var ext = rendered.type === 'jpeg' ? 'jpg' : rendered.type;
        var prefix = String(i + 1).padStart(2, '0') + '-';
        rendered.name = mode === 'clean'
          ? (prefix + baseStem + '-clean.' + ext)
          : (prefix + baseStem + '.' + ext);
        processed.push(rendered);
      }

      checkCancel();
      setProgressText(tr('Packaging archive…', '正在封装导出文件…'));

      var bundleBlob;
      var bundleName;
      if (mode === 'pdf') {
        bundleBlob = PdfBuilder.composeReceiptPdfBlob(processed, {
          perPage: perPage,
          cutLines: opts.cutLines,
          bindingMargin: opts.useBinding
        });
        bundleName = 'LocalBatchVault-A4-Receipts-' + Math.ceil(processed.length / perPage) + 'p.pdf';
      } else {
        bundleBlob = await ZipBuilder.buildZipBlobFromBlobs(processed, checkCancel);
        bundleName = mode === 'clean'
          ? ('LocalBatchVault-CleanNoEXIF-' + processed.length + '.zip')
          : ('LocalBatchVault-Resized-' + processed.length + '.zip');
      }

      checkCancel();
      if (bundleBlob.size > maxOut) throw new Error('output');

      if (mode !== 'pdf') {
        for (var k = 0; k < processed.length; k++) {
          processed[k].url = URL.createObjectURL(processed[k].blob);
        }
      }

      output = {
        mode: mode,
        files: processed,
        bundleBlob: bundleBlob,
        bundleUrl: URL.createObjectURL(bundleBlob),
        bundleName: bundleName
      };
    });

    if (paywallPrompt !== null) {
      openProModal(paywallPrompt, executeBatch);
      return;
    }

    if (output && $('#resultBar')) {
      $('#resultBar').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  }

  // ===========================================================================
  // UI Rendering
  // ===========================================================================
  function makeIconBtn(iconName, title, onClick, extraCls) {
    var b = makeEl('button', 'icon-btn' + (extraCls ? ' ' + extraCls : ''));
    b.type = 'button';
    b.title = title;
    b.setAttribute('aria-label', title);
    b.appendChild(makeIcon(iconName));
    b.onclick = onClick;
    return b;
  }

  function makeDownloadLink(url, filename, labelText) {
    var a = makeEl('a', labelText ? 'btn-primary btn-download-bundle' : 'icon-btn dl-single');
    a.href = url;
    a.download = filename;
    var tip = labelText || tr('Download', '下载单张');
    a.title = tip;
    a.setAttribute('aria-label', tip);
    a.appendChild(makeIcon('download'));
    if (labelText) a.appendChild(document.createTextNode(' ' + labelText));
    return a;
  }

  function formatPageCount() {
    var pages = Math.max(1, Math.ceil((items.length || perPage) / perPage));
    return pages + tr(pages === 1 ? ' page' : ' pages', ' 页');
  }

  function describeCleanFlags(info, cleanedEntry) {
    var frag = document.createDocumentFragment();
    if (cleanedEntry && cleanedEntry.afterReport) {
      var cleanBadge = makeEl(
        'span',
        'meta-pill safe',
        cleanedEntry.afterReport.metadataBytes === 0
          ? tr('✓ Verified Clean (0 B Metadata)', '✓ 已复检清零 (0 B 元数据)')
          : tr('✓ Cleaned', '✓ 已清理')
      );
      frag.appendChild(cleanBadge);
      if (cleanedEntry.losslessUsed) {
        frag.appendChild(makeEl('span', 'meta-pill neutral', tr('Lossless Byte Strip', '无损字节剥离')));
      }
      return frag;
    }

    if (info.hasGPS) {
      frag.appendChild(makeEl('span', 'meta-pill danger', 'GPS' + (info.gpsCoords ? ': ' + info.gpsCoords : '')));
    }
    if (info.serialNumber) {
      frag.appendChild(makeEl('span', 'meta-pill warn', tr('Serial: ', '序列号: ') + info.serialNumber));
    }
    if (info.camera) {
      frag.appendChild(makeEl('span', 'meta-pill warn', tr('Camera: ', '相机: ') + info.camera));
    }
    if (info.orientation > 1) {
      frag.appendChild(makeEl('span', 'meta-pill neutral', tr('EXIF Rotate #' + info.orientation, '方向标签 #' + info.orientation)));
    }
    if (info.flags.indexOf('XMP') !== -1) {
      frag.appendChild(makeEl('span', 'meta-pill warn', 'XMP'));
    }
    if (info.flags.indexOf('Text') !== -1) {
      frag.appendChild(makeEl('span', 'meta-pill warn', tr('Text Chunk', '内嵌文本块')));
    }
    if (info.hasMetadata && !frag.childNodes.length) {
      frag.appendChild(makeEl('span', 'meta-pill warn', 'EXIF (' + info.metadataBytes + ' B)'));
    }
    if (!frag.childNodes.length) {
      frag.appendChild(makeEl('span', 'meta-pill safe', tr('No common EXIF/GPS tags', '未检出明文 EXIF/GPS')));
    }
    return frag;
  }

  function renderQueueList() {
    var listEl = $('#fileList');
    if (!listEl) return;
    listEl.replaceChildren();

    var hasItems = items.length > 0;
    $('#dropZone').hidden = hasItems;
    $('#btnLoadSamples').hidden = hasItems;
    listEl.hidden = !hasItems;
    $('#listActions').hidden = !hasItems;
    $('#queueCount').textContent = items.length + ' / ' + (isPro ? Config.safetyLimits.maxFilesPerBatch : Config.freemium.maxFreeFilesPerBatch);

    items.forEach(function (item, idx) {
      var row = makeEl('div', 'file-item');
      var thumbBtn = makeEl('button', 'thumb-btn');
      thumbBtn.type = 'button';
      var previewLabel = tr('Preview ', '点击对比预览 ') + item.file.name;
      thumbBtn.title = previewLabel;
      thumbBtn.setAttribute('aria-label', previewLabel);
      var img = makeEl('img');
      img.src = item.thumbUrl;
      img.alt = '';
      thumbBtn.appendChild(img);

      var converted = output && output.mode === mode ? output.files[idx] : null;
      thumbBtn.onclick = function () {
        openPreviewModal(item, mode === 'pdf' ? null : converted);
      };

      var body = makeEl('div', 'item-meta');
      body.appendChild(makeEl('strong', 'item-name', item.file.name));

      var dimLine = item.width + ' × ' + item.height + ' · ' + formatBytes(item.file.size);
      if (converted && mode !== 'pdf') {
        var deltaPct = item.file.size > 0 ? Math.round(((converted.blob.size - item.file.size) / item.file.size) * 100) : 0;
        var sign = deltaPct > 0 ? '+' : '';
        dimLine += ' → ' + formatBytes(converted.blob.size) + ' (' + sign + deltaPct + '%)';
      }
      body.appendChild(makeEl('p', 'item-sub', dimLine));

      if (mode === 'clean') {
        var pillsWrap = makeEl('div', 'meta-pills-row');
        pillsWrap.appendChild(describeCleanFlags(item.info, converted));
        body.appendChild(pillsWrap);
      }

      row.appendChild(thumbBtn);
      row.appendChild(body);

      if (mode === 'pdf') {
        var upBtn = makeIconBtn('up', tr('Move up', '上移顺序'), function () { moveItem(idx, -1); }, 'move-up');
        var downBtn = makeIconBtn('up', tr('Move down', '下移顺序'), function () { moveItem(idx, 1); }, 'move-down');
        upBtn.disabled = idx === 0;
        downBtn.disabled = idx === items.length - 1;
        row.appendChild(upBtn);
        row.appendChild(downBtn);
      } else if (converted && converted.url) {
        row.appendChild(makeDownloadLink(converted.url, converted.name, ''));
      }

      row.appendChild(makeIconBtn('close', tr('Remove ', '移除 ') + item.file.name, function () { removeItemAt(idx); }, 'remove-btn'));
      listEl.appendChild(row);
    });

    var resBar = $('#resultBar');
    resBar.replaceChildren();
    resBar.hidden = !(output && output.mode === mode);
    if (output && output.mode === mode) {
      var beforeSum = items.reduce(function (n, it) { return n + it.file.size; }, 0);
      var afterSum = output.files.reduce(function (n, f) { return n + f.blob.size; }, 0);
      var summaryTxt;
      var dlLabel;
      if (mode === 'pdf') {
        summaryTxt = 'ISO A4 · ' + formatPageCount() + ' · ' + formatBytes(output.bundleBlob.size);
        dlLabel = tr('Download Printable PDF', '下载打印级 A4 PDF');
      } else {
        var savedPct = beforeSum > 0 ? (((beforeSum - afterSum) / beforeSum) * 100).toFixed(1) : '0.0';
        var deltaTxt = Number(savedPct) >= 0 ? ('-' + savedPct + '%') : ('+' + Math.abs(Number(savedPct)).toFixed(1) + '%');
        summaryTxt = formatBytes(beforeSum) + ' → ' + formatBytes(afterSum) + ' (' + deltaTxt + ')';
        dlLabel = tr('Download All (.ZIP)', '一键打包下载 (.ZIP)');
      }
      resBar.appendChild(makeEl('strong', 'result-summary', summaryTxt));
      resBar.appendChild(makeDownloadLink(output.bundleUrl, output.bundleName, dlLabel));
    }
  }

  function refreshUI() {
    renderQueueList();

    // Format & PDF per-page segmented buttons
    $$('#formatGroup button').forEach(function (b) {
      b.setAttribute('aria-pressed', String(b.dataset.fmt === format));
    });
    $$('#pdfLayoutGroup button').forEach(function (b) {
      b.setAttribute('aria-pressed', String(Number(b.dataset.up) === perPage));
    });

    // Resize panel controls
    var preset = $('#presetSelect');
    if (preset) {
      $('#customDims').hidden = preset.value !== 'custom';
    }
    $('#qualityRow').hidden = format === 'png';
    $('#qualityOut').value = $('#qualityRange').value + '%';
    $('#padColorHex').textContent = ($('#padColorInput').value || '#ffffff').toUpperCase();
    var swatch = $('.color-swatch');
    if (swatch) swatch.style.setProperty('--swatch-color', $('#padColorInput').value || '#ffffff');
    $('#watermarkFields').hidden = !$('#watermarkCheck').checked;
    $('#watermarkOpacityOut').value = $('#watermarkOpacity').value + '%';

    // Clean panel controls
    var cleanEngine = $('#cleanEngineSelect');
    var cleanFmtWrap = $('#cleanFormatRow');
    if (cleanEngine && cleanFmtWrap) {
      cleanFmtWrap.hidden = cleanEngine.value === 'lossless';
    }

    // PDF live miniature sheet preview
    var sheet = $('#a4LiveSheet');
    if (sheet) {
      sheet.replaceChildren();
      sheet.classList.toggle('with-cuts', $('#pdfCutLinesCheck').checked);
      sheet.classList.toggle('with-binding', $('#pdfBindingCheck').checked);
      sheet.style.gridTemplateColumns = perPage === 2 ? '1fr' : '1fr 1fr';
      var rows = perPage === 6 ? 3 : 2;
      sheet.style.setProperty('--sheet-rows', String(rows));
      sheet.style.gridTemplateRows = 'repeat(' + rows + ', 1fr)';
      for (var s = 0; s < perPage; s++) {
        var cell = makeEl('div', 'sheet-cell');
        if (items[s]) {
          var pic = makeEl('img');
          pic.src = items[s].thumbUrl;
          pic.alt = '';
          cell.appendChild(pic);
        } else {
          cell.appendChild(makeEl('span', 'sheet-placeholder', '#' + (s + 1)));
        }
        sheet.appendChild(cell);
      }
      $('#a4PageEstimate').textContent = 'ISO A4 · ' + formatPageCount();
    }

    // Header Pro button & badges
    var proLabel = $('#proBtnLabel');
    if (proLabel) {
      proLabel.textContent = isPro
        ? (activeTier === 'BUSINESS_UNLIMITED' ? tr('Business Pro', '团队无限版已激活') : tr('Pro Active', 'Pro 永久版已激活'))
        : tr('Unlock Pro', '解锁 Pro');
    }
    var btnUnlock = $('#btnUnlockPro');
    if (btnUnlock) btnUnlock.classList.toggle('is-pro', isPro);
    $$('.pro-tag').forEach(function (tag) { tag.hidden = isPro; });

    // Primary run action button
    var runLabel = mode === 'resize'
      ? tr('Process Images Locally', '立即纯本地批量处理主图')
      : (mode === 'clean'
        ? tr('Strip Privacy Metadata Now', '立即抹除全部隐私元数据')
        : tr('Generate Printable A4 PDF', '立即合成打印级 A4 PDF'));
    var runBtn = $('#btnRunTask');
    if (runBtn) {
      runBtn.replaceChildren(document.createTextNode(runLabel + ' '), makeIcon('arrow'));
    }
  }

  // ===========================================================================
  // Sample Loader & Queue-Preserving Multi-Route Router
  // ===========================================================================
  function loadDemoSamplesForCurrentMode() {
    var targetGroup = mode === 'pdf' ? 'receipt' : 'product';
    var subset = Demos.filter(function (d) { return d.group === targetGroup; });
    if (!subset.length) subset = Demos.slice(0, 3);
    var demoFiles = subset.map(function (d) {
      var bin = atob(d.b64);
      var bytes = new Uint8Array(bin.length);
      for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return new File([bytes], d.name, { type: d.mime });
    });
    addFiles(demoFiles);
  }

  function renderSampleMiniThumbs() {
    var holder = $('.sample-thumbs');
    if (!holder) return;
    var targetGroup = mode === 'pdf' ? 'receipt' : 'product';
    var subset = Demos.filter(function (d) { return d.group === targetGroup; }).slice(0, 3);
    holder.replaceChildren();
    subset.forEach(function (d) {
      var img = makeEl('img');
      img.alt = '';
      img.src = 'data:' + d.mime + ';base64,' + d.b64;
      holder.appendChild(img);
    });
  }

  function bindEvents() {
    $('#btnUnlockPro').onclick = function () { openProModal(''); };
    $('#btnActivateKey').onclick = handleActivatePro;
    $('#btnClosePro').onclick = function () { $('#proDialog').close(); };
    $('#btnClosePreview').onclick = function () { $('#previewDialog').close(); };

    $('#btnDeactivateKey').onclick = function () {
      try { localStorage.removeItem(Config.freemium.storageKey); } catch (e) {}
      isPro = false;
      activeTier = 'FREE';
      $('#watermarkCheck').checked = false;
      $('#proDialog').close();
      invalidateOutput();
    };

    $('#dropZone').onclick = function () { if (!busy) $('#fileInput').click(); };
    $('#btnAddMore').onclick = function () { if (!busy) $('#fileInput').click(); };
    $('#fileInput').onchange = function (e) {
      addFiles(e.target.files);
      e.target.value = '';
    };
    $('#btnClearAll').onclick = clearAllItems;
    $('#btnCancelTask').onclick = function () { cancelled = true; };
    $('#btnLoadSamples').onclick = loadDemoSamplesForCurrentMode;

    $('.settings-card').oninput = function (e) {
      var target = e.target;
      if (target.id === 'presetSelect' && target.selectedIndex === 0) {
        $('#padColorInput').value = '#ffffff';
      }
      if (target.id === 'watermarkCheck' && target.checked && !isPro) {
        target.checked = false;
        openProModal(tr('Batch text watermarks require LocalBatch Vault Pro.', '批量防盗文字水印需解锁 Pro 永久版。'));
        return;
      }
      invalidateOutput();
    };

    $$('#formatGroup button').forEach(function (b) {
      b.onclick = function () {
        format = b.dataset.fmt;
        invalidateOutput();
      };
    });

    $$('#pdfLayoutGroup button').forEach(function (b) {
      b.onclick = function () {
        perPage = Number(b.dataset.up);
        invalidateOutput();
      };
    });

    $('#btnRunTask').onclick = executeBatch;

    // Queue-preserving interception for tool tabs and EN/ZH language menu
    $$('.tool-tabs a, #langMenu a').forEach(function (a) {
      a.onclick = function (e) {
        if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey || e.button !== 0) return;
        e.preventDefault();
        if (busy) return;
        var nextMode = a.dataset.mode || mode;
        var nextZh = a.lang ? a.lang !== 'en' : zh;
        if (nextMode === mode && nextZh === zh) return;
        var nextState = { mode: nextMode, zh: nextZh };
        var href = a.getAttribute('href');
        try {
          history.pushState(nextState, '', href);
        } catch (err) {
          history.pushState(nextState, '', '#' + href);
        }
        navigateToState(nextState);
      };
    });
  }

  function navigateToState(nextState) {
    if (nextState.zh !== zh) {
      var altTpl = $('#alternate');
      var viewRoot = $('#view');
      if (altTpl && viewRoot) {
        var savedControls = $$('.settings-card input, .settings-card select').map(function (el) {
          return [el.id, el.value, el.checked];
        });
        var previousNodes = Array.prototype.slice.call(viewRoot.childNodes);
        viewRoot.replaceChildren.apply(viewRoot, Array.prototype.slice.call(altTpl.content.childNodes));
        previousNodes.forEach(function (n) { altTpl.content.appendChild(n); });
        savedControls.forEach(function (triple) {
          var ctrl = document.getElementById(triple[0]);
          if (ctrl) {
            ctrl.value = triple[1];
            ctrl.checked = triple[2];
          }
        });
        zh = nextState.zh;
        document.documentElement.lang = zh ? 'zh-Hans' : 'en';
        bindEvents();
      }
    }

    if (mode !== nextState.mode) {
      releaseOutputUrls();
      mode = nextState.mode;
    }

    var modeIdx = MODES.indexOf(mode);
    if (modeIdx === -1) modeIdx = 0;

    $$('[data-panel]').forEach(function (panel) {
      panel.hidden = panel.dataset.panel !== mode;
    });
    $$('.tool-tabs a').forEach(function (tab) {
      if (tab.dataset.mode === mode) tab.setAttribute('aria-current', 'page');
      else tab.removeAttribute('aria-current');
    });

    var activeTabHref = ($('.tool-tabs [aria-current]') || {}).getAttribute
      ? $('.tool-tabs [aria-current]').getAttribute('href').replace(/^zh-/, '')
      : 'index.html';
    $$('#langMenu a').forEach(function (link) {
      link.href = (link.lang === 'en' ? '' : 'zh-') + activeTabHref;
    });
    var langMenu = $('#langMenu');
    var langBtn = $('#langToggle');
    if (langMenu && langBtn) {
      langMenu.hidden = true;
      langBtn.setAttribute('aria-expanded', 'false');
    }

    // Update <head> SEO title, meta description, self-canonical, hreflang & JSON-LD dynamically
    if (RouteHeads[Number(zh)] && RouteHeads[Number(zh)][modeIdx]) {
      var parsedHead = new DOMParser().parseFromString(RouteHeads[Number(zh)][modeIdx], 'text/html').head;
      $$('title, meta[name="description"], link[rel="canonical"], link[rel="alternate"], meta[property^="og:"], meta[name="twitter:card"], script[type="application/ld+json"]').forEach(function (n) {
        n.remove();
      });
      Array.prototype.slice.call(parsedHead.children).forEach(function (child) {
        document.head.appendChild(child);
      });
    }

    renderSampleMiniThumbs();
    showNotice('');
    refreshUI();
  }

  function handlePopState() {
    if (busy) {
      cancelled = true;
      pendingRouteRestore = true;
      return;
    }
    if (history.state && history.state.mode) {
      navigateToState(history.state);
    }
  }

  window.addEventListener('popstate', handlePopState);
  window.addEventListener('dragover', function (e) {
    e.preventDefault();
    var card = $('.files-card');
    if (!busy && card) card.classList.add('is-dragging');
  });
  window.addEventListener('dragleave', function (e) {
    var card = $('.files-card');
    if (!e.relatedTarget && card) card.classList.remove('is-dragging');
  });
  window.addEventListener('drop', function (e) {
    e.preventDefault();
    var card = $('.files-card');
    if (card) card.classList.remove('is-dragging');
    if (!$('dialog[open]') && e.dataTransfer && e.dataTransfer.files) {
      addFiles(e.dataTransfer.files);
    }
  });

  history.replaceState({ mode: mode, zh: zh }, '');
  bindEvents();
  navigateToState({ mode: mode, zh: zh });

  // Startup Web Crypto ECDSA P-256 verification of any saved license token
  revalidateStoredLicense().then(function () {
    refreshUI();
  });
})();
