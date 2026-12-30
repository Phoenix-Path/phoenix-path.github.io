/**
 * LocalBatch Vault v2.0.0 — Pure JS Zero-Dependency Store-Mode PKZIP Builder
 *
 * Features:
 *   - Uncompressed Store mode (method 0) since JPEG, PNG, and WebP are already entropy-compressed.
 *   - IEEE 802.3 CRC32 checksums and UTF-8 EFS flag (`0x0800`) for Chinese/Unicode filenames.
 *   - `buildZipBlobFromBlobs(entries, checkCancel)`: OOM-safe sequential Blob reader that streams
 *     Local File Headers + original Blob references directly into `new Blob(...)` without duplicating
 *     the entire 60-image archive into a single giant contiguous `Uint8Array`!
 *   - `buildZipBytes(files)` & `inspectZipBytes(zipBytes)`: Synchronous Node.js & unit-test helpers.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.LBVZip = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var CRC_TABLE = (function () {
    var table = new Uint32Array(256);
    for (var n = 0; n < 256; n++) {
      var c = n;
      for (var k = 0; k < 8; k++) {
        c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
      }
      table[n] = c >>> 0;
    }
    return table;
  })();

  function crc32(bytes) {
    var crc = 0xffffffff;
    for (var i = 0; i < bytes.length; i++) {
      crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
  }

  function encodeUtf8(str) {
    if (typeof TextEncoder !== 'undefined') {
      return new TextEncoder().encode(str);
    }
    var buf = Buffer.from(str, 'utf8');
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  }

  function toDosDateTime(dateObj) {
    var d = dateObj instanceof Date ? dateObj : new Date();
    var year = Math.max(1980, d.getFullYear());
    var dosDate = ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
    var dosTime = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
    return { dosDate: dosDate & 0xffff, dosTime: dosTime & 0xffff };
  }

  function sanitizeZipPath(name) {
    return String(name || 'file.bin')
      .replace(/\\/g, '/')
      .replace(/^\/+/, '')
      .replace(/\.\.\//g, '')
      .replace(/[\x00-\x1f]/g, '_');
  }

  function deduplicateNames(entries) {
    var seen = new Set();
    return entries.map(function (entry, idx) {
      var clean = sanitizeZipPath(entry.name);
      if (!seen.has(clean)) {
        seen.add(clean);
        return clean;
      }
      var dot = clean.lastIndexOf('.');
      var stem = dot > 0 ? clean.slice(0, dot) : clean;
      var ext = dot > 0 ? clean.slice(dot) : '';
      var n = 2;
      var candidate = stem + '_' + n + ext;
      while (seen.has(candidate)) {
        n++;
        candidate = stem + '_' + n + ext;
      }
      seen.add(candidate);
      return candidate;
    });
  }

  /**
   * OOM-safe async ZIP Blob builder for browser batch downloads.
   * Reads only one Blob into RAM at a time to compute CRC32, then stores the Blob reference directly.
   * @param {Array<{ name: string, blob: Blob, lastModified?: Date }>} files
   * @param {function} [checkCancel] Optional callback throwing Error('cancelled') if aborted
   * @returns {Promise<Blob>}
   */
  async function buildZipBlobFromBlobs(files, checkCancel) {
    if (!Array.isArray(files) || files.length === 0) {
      throw new Error('ZIP builder requires at least one file entry.');
    }
    var uniqueNames = deduplicateNames(files);
    var localParts = [];
    var centralParts = [];
    var offset = 0;
    var centralDirSize = 0;

    for (var i = 0; i < files.length; i++) {
      if (typeof checkCancel === 'function') checkCancel();
      var item = files[i];
      var blob = item.blob;
      var rawBytes = new Uint8Array(await blob.arrayBuffer());
      var checksum = crc32(rawBytes);
      var byteLen = rawBytes.length;
      rawBytes = null; // Release temporary ArrayBuffer view immediately

      var nameBytes = encodeUtf8(uniqueNames[i]);
      var dt = toDosDateTime(item.lastModified);

      var localHeader = new Uint8Array(30 + nameBytes.length);
      var lv = new DataView(localHeader.buffer);
      lv.setUint32(0, 0x04034b50, true);
      lv.setUint16(4, 20, true);
      lv.setUint16(6, 0x0800, true);
      lv.setUint16(8, 0, true);
      lv.setUint16(10, dt.dosTime, true);
      lv.setUint16(12, dt.dosDate, true);
      lv.setUint32(14, checksum, true);
      lv.setUint32(18, byteLen, true);
      lv.setUint32(22, byteLen, true);
      lv.setUint16(26, nameBytes.length, true);
      lv.setUint16(28, 0, true);
      localHeader.set(nameBytes, 30);

      localParts.push(localHeader, blob);

      var cdHeader = new Uint8Array(46 + nameBytes.length);
      var cv = new DataView(cdHeader.buffer);
      cv.setUint32(0, 0x02014b50, true);
      cv.setUint16(4, 20, true);
      cv.setUint16(6, 20, true);
      cv.setUint16(8, 0x0800, true);
      cv.setUint16(10, 0, true);
      cv.setUint16(12, dt.dosTime, true);
      cv.setUint16(14, dt.dosDate, true);
      cv.setUint32(16, checksum, true);
      cv.setUint32(20, byteLen, true);
      cv.setUint32(24, byteLen, true);
      cv.setUint16(28, nameBytes.length, true);
      cv.setUint32(42, offset, true);
      cdHeader.set(nameBytes, 46);

      centralParts.push(cdHeader);
      centralDirSize += cdHeader.length;
      offset += localHeader.length + byteLen;
    }

    var eocd = new Uint8Array(22);
    var ev = new DataView(eocd.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(8, files.length, true);
    ev.setUint16(10, files.length, true);
    ev.setUint32(12, centralDirSize, true);
    ev.setUint32(16, offset, true);

    return new Blob(localParts.concat(centralParts, [eocd]), { type: 'application/zip' });
  }

  /**
   * Synchronous Uint8Array ZIP builder (used in Node.js unit tests & small in-memory buffers).
   */
  function buildZipBytes(files) {
    if (!Array.isArray(files) || files.length === 0) {
      throw new Error('ZIP builder requires at least one file entry.');
    }
    var uniqueNames = deduplicateNames(files);
    var prepared = [];
    var localSectionSize = 0;
    var centralDirSize = 0;

    for (var i = 0; i < files.length; i++) {
      var item = files[i];
      var data = item.data instanceof Uint8Array ? item.data : new Uint8Array(item.data);
      var nameBytes = encodeUtf8(uniqueNames[i]);
      var dt = toDosDateTime(item.lastModified);
      var checksum = crc32(data);

      prepared.push({
        nameBytes: nameBytes,
        data: data,
        crc: checksum,
        dosTime: dt.dosTime,
        dosDate: dt.dosDate,
        localHeaderOffset: localSectionSize
      });

      localSectionSize += 30 + nameBytes.length + data.length;
      centralDirSize += 46 + nameBytes.length;
    }

    var totalSize = localSectionSize + centralDirSize + 22;
    var out = new Uint8Array(totalSize);
    var view = new DataView(out.buffer);
    var pos = 0;

    for (var j = 0; j < prepared.length; j++) {
      var entry = prepared[j];
      view.setUint32(pos, 0x04034b50, true);
      view.setUint16(pos + 4, 20, true);
      view.setUint16(pos + 6, 0x0800, true);
      view.setUint16(pos + 8, 0, true);
      view.setUint16(pos + 10, entry.dosTime, true);
      view.setUint16(pos + 12, entry.dosDate, true);
      view.setUint32(pos + 14, entry.crc, true);
      view.setUint32(pos + 18, entry.data.length, true);
      view.setUint32(pos + 22, entry.data.length, true);
      view.setUint16(pos + 26, entry.nameBytes.length, true);
      view.setUint16(pos + 28, 0, true);
      pos += 30;
      out.set(entry.nameBytes, pos);
      pos += entry.nameBytes.length;
      out.set(entry.data, pos);
      pos += entry.data.length;
    }

    var centralDirStart = pos;
    for (var m = 0; m < prepared.length; m++) {
      var cEntry = prepared[m];
      view.setUint32(pos, 0x02014b50, true);
      view.setUint16(pos + 4, 20, true);
      view.setUint16(pos + 6, 20, true);
      view.setUint16(pos + 8, 0x0800, true);
      view.setUint16(pos + 10, 0, true);
      view.setUint16(pos + 12, cEntry.dosTime, true);
      view.setUint16(pos + 14, cEntry.dosDate, true);
      view.setUint32(pos + 16, cEntry.crc, true);
      view.setUint32(pos + 20, cEntry.data.length, true);
      view.setUint32(pos + 24, cEntry.data.length, true);
      view.setUint16(pos + 28, cEntry.nameBytes.length, true);
      view.setUint32(pos + 42, cEntry.localHeaderOffset, true);
      pos += 46;
      out.set(cEntry.nameBytes, pos);
      pos += cEntry.nameBytes.length;
    }

    view.setUint32(pos, 0x06054b50, true);
    view.setUint16(pos + 8, prepared.length, true);
    view.setUint16(pos + 10, prepared.length, true);
    view.setUint32(pos + 12, centralDirSize, true);
    view.setUint32(pos + 16, centralDirStart, true);

    return out;
  }

  function inspectZipBytes(zipBytes) {
    var view = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);
    if (zipBytes.length < 22 || view.getUint32(0, true) !== 0x04034b50) {
      throw new Error('Invalid ZIP header signature');
    }
    var eocdOffset = zipBytes.length - 22;
    if (view.getUint32(eocdOffset, true) !== 0x06054b50) {
      throw new Error('Invalid ZIP EOCD signature');
    }

    var totalEntries = view.getUint16(eocdOffset + 10, true);
    var cdSize = view.getUint32(eocdOffset + 12, true);
    var cdOffset = view.getUint32(eocdOffset + 16, true);
    var entries = [];
    var pos = cdOffset;
    var decoder = typeof TextDecoder !== 'undefined' ? new TextDecoder('utf-8') : null;

    for (var i = 0; i < totalEntries; i++) {
      if (view.getUint32(pos, true) !== 0x02014b50) {
        throw new Error('Invalid Central Directory signature at entry ' + i);
      }
      var expectedCrc = view.getUint32(pos + 16, true);
      var compSize = view.getUint32(pos + 20, true);
      var uncompSize = view.getUint32(pos + 24, true);
      var nameLen = view.getUint16(pos + 28, true);
      var extraLen = view.getUint16(pos + 30, true);
      var commentLen = view.getUint16(pos + 32, true);
      var localOffset = view.getUint32(pos + 42, true);

      var nameSlice = zipBytes.subarray(pos + 46, pos + 46 + nameLen);
      var fileName = decoder ? decoder.decode(nameSlice) : Buffer.from(nameSlice).toString('utf8');

      if (view.getUint32(localOffset, true) !== 0x04034b50) {
        throw new Error('Invalid Local File Header for ' + fileName);
      }
      var localNameLen = view.getUint16(localOffset + 26, true);
      var localExtraLen = view.getUint16(localOffset + 28, true);
      var dataStart = localOffset + 30 + localNameLen + localExtraLen;
      var fileData = zipBytes.subarray(dataStart, dataStart + compSize);
      var actualCrc = crc32(fileData);

      if (actualCrc !== expectedCrc) {
        throw new Error('CRC32 mismatch for ' + fileName);
      }
      entries.push({ name: fileName, size: uncompSize, crc32: actualCrc });
      pos += 46 + nameLen + extraLen + commentLen;
    }

    if (pos - cdOffset !== cdSize) {
      throw new Error('Central directory byte size mismatch');
    }
    return { valid: true, entryCount: totalEntries, entries: entries };
  }

  return {
    crc32: crc32,
    buildZipBlobFromBlobs: buildZipBlobFromBlobs,
    buildZipBytes: buildZipBytes,
    inspectZipBytes: inspectZipBytes
  };
});
