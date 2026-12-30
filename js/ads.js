'use strict';
/**
 * Guide-Only Optional Google AdSense Loader (`guide.html` & `zh-guide.html` ONLY).
 *
 * Privacy & Policy Guardrails:
 *   1. NEVER included on tool processing pages (`index.html`, `exif-cleaner.html`, `receipt-a4-pdf.html`),
 *      which enforce `Content-Security-Policy: ... connect-src 'none' ...`.
 *   2. Disabled by default (`LBVConfig.adsense.enabled === false`).
 *   3. If the user has an active verified ECDSA P-256 Pro license and `hideAdsForProUsers` is true,
 *      no ad slots or third-party scripts are ever mounted.
 *   4. Supports CMP consent gating via `window.lbvAdsConsent === true` or `lbv:ads-consent` event.
 */
(function () {
  var cfg = globalThis.LBVConfig && globalThis.LBVConfig.adsense;
  if (!cfg || !cfg.enabled) return;
  if (!/^ca-pub-\d{16}$/.test(cfg.publisherId || '')) return;
  if (!Array.isArray(cfg.slots) || cfg.slots.length < 2 || !cfg.slots.every(function (s) { return /^\d{10}$/.test(s); })) {
    return;
  }

  async function mountGuideAds() {
    if (document.getElementById('lbv-adsense-sdk')) return;

    // Respect Pro user ad-free benefit if license verifier & public key are present or stored
    if (cfg.hideAdsForProUsers && globalThis.LBVLicense && globalThis.LBV_PUBLIC_JWK) {
      try {
        var saved = localStorage.getItem(globalThis.LBVConfig.freemium.storageKey);
        if (saved) {
          var check = await globalThis.LBVLicense.verifyLicenseToken(saved);
          if (check && check.valid) return;
        }
      } catch (e) {}
    }

    var sdk = document.createElement('script');
    sdk.id = 'lbv-adsense-sdk';
    sdk.async = true;
    sdk.crossOrigin = 'anonymous';
    sdk.src = 'https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=' + cfg.publisherId;
    document.head.appendChild(sdk);

    var slots = document.querySelectorAll('.guide-ad-slot');
    for (var i = 0; i < slots.length && i < cfg.slots.length; i++) {
      var box = slots[i];
      box.hidden = false;
      var ins = document.createElement('ins');
      ins.className = 'adsbygoogle';
      ins.style.display = 'block';
      ins.setAttribute('data-ad-client', cfg.publisherId);
      ins.setAttribute('data-ad-slot', cfg.slots[i]);
      ins.setAttribute('data-ad-format', 'auto');
      ins.setAttribute('data-full-width-responsive', 'true');
      box.appendChild(ins);
      (window.adsbygoogle = window.adsbygoogle || []).push({});
    }
  }

  if (!cfg.requireConsentSignal || window.lbvAdsConsent === true) {
    mountGuideAds();
  } else {
    window.addEventListener('lbv:ads-consent', mountGuideAds, { once: true });
  }
})();
