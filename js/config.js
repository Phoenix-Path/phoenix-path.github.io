/**
 * LocalBatch Vault v2.0.0 — Global Freemium, OOM Safety, Checkout & Guide AdSense Configuration
 * Zero-server static deployment ready (Cloudflare Pages / Netlify / GitHub Pages / Offline file://)
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.LBVConfig = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  return {
    appName: 'LocalBatch Vault',
    appVersion: '2.0.0',

    // =========================================================================
    // 1. Freemium Paywall & Pro Limits
    // =========================================================================
    freemium: {
      // Casual visitors process up to 5 images per batch completely free
      maxFreeFilesPerBatch: 5,

      // Free tier includes single-page A4 PDF export (users with 3-5 receipts can
      // switch from 2-Up to 4-Up or 6-Up to export 1 free page, or unlock Pro for multi-page)
      maxFreeA4Pages: 1,

      // Pro batch ceiling (60 high-res images sequentially decoded without OOM)
      maxProFilesPerBatch: 60,

      // Batch text watermark (30-deg tiled grid or corner brand badge) requires Pro
      watermarkRequiresPro: true,

      // LocalStorage key storing the ECDSA P-256 signed LBV2 token (re-verified on startup & export)
      storageKey: 'lbv_pro_license_v2'
    },

    // =========================================================================
    // 2. OOM & Decompression-Bomb Memory Safety Thresholds
    // =========================================================================
    safetyLimits: {
      maxFilesPerBatch: 60,
      maxFileBytes: 25 * 1024 * 1024,       // 25 MiB per file
      maxTotalInputBytes: 180 * 1024 * 1024, // 180 MiB total batch input
      maxPixelsPerImage: 24000000,           // 24 MP ceiling before full decode
      maxEdgePx: 10000,                      // 10,000 px max single dimension
      maxCanvasTargetPx: 4096,               // 4096 x 4096 max output target canvas
      maxTotalOutputBytes: 120 * 1024 * 1024 // 120 MiB total output ZIP/PDF ceiling
    },

    // =========================================================================
    // 3. Optional Self-Serve Checkout Links (Leave empty '' until live store is ready)
    // When empty, UI cleanly hides store links without showing fake sales or dead links.
    // =========================================================================
    checkout: {
      globalUrl: 'https://mbd.pub/o/bread/YZaakplrbQ==',
      cnUrl: 'https://mbd.pub/o/bread/YZaakplrbQ==',
      globalPriceLabel: '¥29.9 (~$4.2)',
      cnPriceLabel: '¥29.9'
    },

    // =========================================================================
    // 4. Guide-Only Google AdSense Configuration
    // Tool processing pages enforce strict `connect-src 'none'` CSP and NEVER load ads.js.
    // Only `guide.html` and `zh-guide.html` load `js/ads.js` when enabled + valid ca-pub ID.
    // =========================================================================
    adsense: {
      enabled: false,
      publisherId: '', // e.g. 'ca-pub-1234567890123456'
      slots: ['', ''], // e.g. ['1111111111', '2222222222']
      requireConsentSignal: true, // Waits for `window.lbvAdsConsent === true` or `lbv:ads-consent` event
      hideAdsForProUsers: true
    },

    // =========================================================================
    // 5. E-Commerce Marketplace Dimension Presets (Module A)
    // =========================================================================
    ecommercePresets: [
      {
        id: 'amazon_main',
        width: 1600,
        height: 1600,
        bg: '#FFFFFF',
        format: 'jpeg',
        quality: 90,
        labelEn: 'Amazon Main · 1600 × 1600 (#FFFFFF)',
        labelZh: 'Amazon 亚马逊主图 · 1600 × 1600 (纯白)'
      },
      {
        id: 'shopify_square',
        width: 2048,
        height: 2048,
        bg: '#FFFFFF',
        format: 'webp',
        quality: 88,
        labelEn: 'Shopify / DTC · 2048 × 2048',
        labelZh: 'Shopify / 独立站 · 2048 × 2048'
      },
      {
        id: 'etsy_listing',
        width: 2700,
        height: 2025,
        bg: '#FFFFFF',
        format: 'jpeg',
        quality: 90,
        labelEn: 'Etsy Listing 4:3 · 2700 × 2025',
        labelZh: 'Etsy 跨境商品图 4:3 · 2700 × 2025'
      },
      {
        id: 'xiaohongshu_3_4',
        width: 1242,
        height: 1660,
        bg: '#FFFFFF',
        format: 'jpeg',
        quality: 90,
        labelEn: 'Xiaohongshu 3:4 · 1242 × 1660',
        labelZh: '小红书种草首图 3:4 · 1242 × 1660'
      },
      {
        id: 'taobao_1688',
        width: 800,
        height: 800,
        bg: '#FFFFFF',
        format: 'jpeg',
        quality: 88,
        labelEn: 'Taobao / 1688 · 800 × 800',
        labelZh: '淘宝 / 1688 主图 · 800 × 800'
      },
      {
        id: 'custom',
        width: 1200,
        height: 1200,
        bg: '#FFFFFF',
        format: 'jpeg',
        quality: 88,
        labelEn: 'Custom Size (1–4096 px)',
        labelZh: '自定义宽高尺寸 (1–4096 px)'
      }
    ]
  };
});
