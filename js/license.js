/**
 * LocalBatch Vault v2.0.0 — Asymmetric ECDSA P-256 + SHA-256 Web Crypto Offline License Verifier
 *
 * Security model:
 *   - ZERO symmetric secrets or signing capability in client code.
 *   - Only the merchant's ECDSA P-256 public JWK (`globalThis.LBV_PUBLIC_JWK`) ships with `site/`.
 *   - Every startup AND every Pro export calls `crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, ...)`
 *     against the raw signed token; editable booleans in `localStorage` are never trusted.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.LBVLicense = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var TOKEN_REGEX = /^LBV2\.([A-Za-z0-9_-]{20,360})\.([A-Za-z0-9_-]{86})$/;
  var UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  function getSubtleCrypto() {
    if (typeof globalThis !== 'undefined' && globalThis.crypto && globalThis.crypto.subtle) {
      return globalThis.crypto.subtle;
    }
    if (typeof require === 'function') {
      try {
        var nodeCrypto = require('node:crypto');
        if (nodeCrypto && nodeCrypto.webcrypto && nodeCrypto.webcrypto.subtle) {
          return nodeCrypto.webcrypto.subtle;
        }
      } catch (e) {}
    }
    return null;
  }

  function encodeBase64Url(bytes) {
    var bin = '';
    for (var i = 0; i < bytes.length; i++) {
      bin += String.fromCharCode(bytes[i]);
    }
    var b64 = typeof btoa === 'function'
      ? btoa(bin)
      : Buffer.from(bytes).toString('base64');
    return b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  /**
   * Strict canonical Base64URL decoder — rejects non-canonical padding/bits malleability.
   */
  function decodeBase64UrlStrict(segment) {
    var b64 = segment.replace(/-/g, '+').replace(/_/g, '/');
    var padLen = (4 - (b64.length % 4)) % 4;
    var padded = b64 + '===='.slice(0, padLen);
    var bytes;
    if (typeof atob === 'function') {
      var binary = atob(padded);
      bytes = new Uint8Array(binary.length);
      for (var i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
      }
    } else {
      var buf = Buffer.from(padded, 'base64');
      bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    }
    if (encodeBase64Url(bytes) !== segment) {
      throw new Error('Non-canonical base64url encoding');
    }
    return bytes;
  }

  function normalizeToken(rawInput) {
    if (typeof rawInput !== 'string') return '';
    return rawInput.trim().replace(/\s+/g, '');
  }

  /**
   * Cryptographically verifies an `LBV2.<payload>.<signature>` token using Web Crypto ECDSA P-256 + SHA-256.
   * @param {string} rawToken
   * @param {object} [overridePublicJwk] Optional JWK override for multi-key / unit testing
   * @returns {Promise<{ valid: boolean, token: string, tier: string, id?: string, batch?: string, reason?: string }>}
   */
  async function verifyLicenseToken(rawToken, overridePublicJwk) {
    var cleaned = normalizeToken(rawToken);
    var match = TOKEN_REGEX.exec(cleaned);
    if (!match) {
      return { valid: false, token: cleaned, tier: 'FREE', reason: 'INVALID_FORMAT' };
    }

    var payloadB64 = match[1];
    var sigB64 = match[2];
    var pubJwk = overridePublicJwk || (typeof globalThis !== 'undefined' ? globalThis.LBV_PUBLIC_JWK : null);

    if (!pubJwk || pubJwk.kty !== 'EC' || pubJwk.crv !== 'P-256' || !pubJwk.x || !pubJwk.y || pubJwk.d) {
      return { valid: false, token: cleaned, tier: 'FREE', reason: 'INVALID_PUBLIC_KEY' };
    }

    var subtle = getSubtleCrypto();
    if (!subtle) {
      return { valid: false, token: cleaned, tier: 'FREE', reason: 'WEBCRYPTO_UNAVAILABLE' };
    }

    try {
      var sigBytes = decodeBase64UrlStrict(sigB64);
      if (sigBytes.length !== 64) {
        return { valid: false, token: cleaned, tier: 'FREE', reason: 'INVALID_SIGNATURE_LENGTH' };
      }
      var payloadBytes = decodeBase64UrlStrict(payloadB64);
      var signedBytes = new TextEncoder().encode('LBV2.' + payloadB64);

      var cryptoKey = await subtle.importKey(
        'jwk',
        { kty: 'EC', crv: 'P-256', x: pubJwk.x, y: pubJwk.y },
        { name: 'ECDSA', namedCurve: 'P-256' },
        false,
        ['verify']
      );

      var verified = await subtle.verify(
        { name: 'ECDSA', hash: 'SHA-256' },
        cryptoKey,
        sigBytes,
        signedBytes
      );

      if (!verified) {
        return { valid: false, token: cleaned, tier: 'FREE', reason: 'SIGNATURE_MISMATCH' };
      }

      var grant = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(payloadBytes));
      if (
        !grant ||
        grant.p !== 'LocalBatchVault' ||
        grant.v !== 2 ||
        (grant.tier !== 'PRO_LIFETIME' && grant.tier !== 'BUSINESS_UNLIMITED') ||
        typeof grant.id !== 'string' ||
        !UUID_REGEX.test(grant.id)
      ) {
        return { valid: false, token: cleaned, tier: 'FREE', reason: 'INVALID_GRANT_CLAIMS' };
      }

      return {
        valid: true,
        token: cleaned,
        tier: grant.tier,
        id: grant.id,
        batch: typeof grant.batch === 'string' ? grant.batch : ''
      };
    } catch (err) {
      return { valid: false, token: cleaned, tier: 'FREE', reason: 'CRYPTO_ERROR' };
    }
  }

  return {
    normalizeToken: normalizeToken,
    verifyLicenseToken: verifyLicenseToken
  };
});
