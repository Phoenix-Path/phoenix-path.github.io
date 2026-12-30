/**
 * LocalBatch Vault v2.0.0 — OOM-Safe Binary Image Validator, EXIF/Orientation/GPS Inspector & Lossless Byte Stripper
 *
 * Capabilities:
 *   1. Pre-decode binary header validation for JPEG, PNG, and WebP:
 *      - Rejects corrupt/truncated headers, animated PNG (`acTL`), and animated WebP (`ANIM`/`ANMF`).
 *      - Extracts raw & display-oriented dimensions (`orientation` 1..8) BEFORE pixel decoding to block >24MP / >10,000px bombs.
 *   2. Deep privacy metadata inspection:
 *      - Detects EXIF TIFF IFD0/ExifIFD/GPSIFD: Orientation (1..8), GPS coordinates, Camera Make/Model,
 *        Body/Lens Serial Number (`0xA431`/`0xA435`), Software, Timestamp, XMP, IPTC, COM, PNG `eXIf`/`tEXt`/`iTXt`/`zTXt`,
 *        and WebP `EXIF`/`XMP ` chunks.
 *   3. Dual-mode sanitization support:
 *      - `stripMetadataBytes(bytes)` performs 100% lossless byte-level chunk stripping for JPEG, PNG, and WebP
 *        without re-compressing image pixels!
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.LBVExif = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var DEFAULT_LIMITS = {
    maxFileBytes: 25 * 1024 * 1024,
    maxPixelsPerImage: 24000000,
    maxEdgePx: 10000
  };

  function readAscii(bytes, start, len) {
    var end = Math.min(bytes.length, start + len);
    var out = '';
    for (var i = start; i < end; i++) {
      if (bytes[i] === 0) break;
      if (bytes[i] >= 32 && bytes[i] <= 126) {
        out += String.fromCharCode(bytes[i]);
      }
    }
    return out.trim();
  }

  function asciiTag(bytes, start, len) {
    if (start < 0 || start + len > bytes.length) return '';
    var s = '';
    for (var i = 0; i < len; i++) {
      s += String.fromCharCode(bytes[start + i]);
    }
    return s;
  }

  function parseTiffExifBlock(bytes, tiffStart, maxLen) {
    var info = {
      validTiff: false,
      orientation: 1,
      make: '',
      model: '',
      software: '',
      dateTime: '',
      serialNumber: '',
      hasGPS: false,
      gpsCoords: ''
    };

    var tiffEnd = Math.min(bytes.length, tiffStart + maxLen);
    if (tiffStart + 8 > tiffEnd) return info;

    var le;
    if (bytes[tiffStart] === 0x49 && bytes[tiffStart + 1] === 0x49) {
      le = true; // 'II'
    } else if (bytes[tiffStart] === 0x4d && bytes[tiffStart + 1] === 0x4d) {
      le = false; // 'MM'
    } else {
      return info;
    }

    var view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    function u16(off) {
      if (off < tiffStart || off + 2 > tiffEnd) throw new Error('oob');
      return view.getUint16(off, le);
    }
    function u32(off) {
      if (off < tiffStart || off + 4 > tiffEnd) throw new Error('oob');
      return view.getUint32(off, le);
    }

    try {
      if (u16(tiffStart + 2) !== 0x002a) return info;
      var ifd0Rel = u32(tiffStart + 4);
      if (ifd0Rel < 8) return info;
      info.validTiff = true;

      function readTagString(type, count, valPos) {
        if (type !== 2 || count === 0) return '';
        if (count <= 4) return readAscii(bytes, valPos, count);
        var absOff = tiffStart + u32(valPos);
        if (absOff < tiffStart || absOff >= tiffEnd) return '';
        return readAscii(bytes, absOff, Math.min(count, tiffEnd - absOff));
      }

      function readShortVal(type, count, valPos) {
        if (type === 3 && count >= 1) return u16(valPos);
        return 0;
      }

      function readGpsTriplet(type, count, valPos) {
        if (type !== 5 || count < 3) return null;
        var absOff = tiffStart + u32(valPos);
        if (absOff < tiffStart || absOff + 24 > tiffEnd) return null;
        var vals = [];
        for (var k = 0; k < 3; k++) {
          var num = u32(absOff + k * 8);
          var den = u32(absOff + k * 8 + 4);
          vals.push(den === 0 ? 0 : num / den);
        }
        return vals[0] + vals[1] / 60 + vals[2] / 3600;
      }

      var exifSubIfdRel = 0;
      var gpsSubIfdRel = 0;

      function scanIfd(ifdRel, mode) {
        var abs = tiffStart + ifdRel;
        if (abs + 2 > tiffEnd) return;
        var entryCount = u16(abs);
        if (entryCount > 512) throw new Error('ifd_overflow');

        var latRef = 'N';
        var lonRef = 'E';
        var latVal = null;
        var lonVal = null;

        for (var i = 0; i < entryCount; i++) {
          var entryPos = abs + 2 + i * 12;
          if (entryPos + 12 > tiffEnd) break;
          var tag = u16(entryPos);
          var type = u16(entryPos + 2);
          var count = u32(entryPos + 4);
          var valPos = entryPos + 8;

          if (mode === 'IFD0' || mode === 'EXIF') {
            if (tag === 0x0112 && mode === 'IFD0') {
              var ori = readShortVal(type, count, valPos);
              if (ori >= 1 && ori <= 8) info.orientation = ori;
            } else if (tag === 0x010f) {
              info.make = readTagString(type, count, valPos) || info.make;
            } else if (tag === 0x0110) {
              info.model = readTagString(type, count, valPos) || info.model;
            } else if (tag === 0x0131) {
              info.software = readTagString(type, count, valPos) || info.software;
            } else if (tag === 0x0132 || tag === 0x9003) {
              info.dateTime = readTagString(type, count, valPos) || info.dateTime;
            } else if (tag === 0xa431 || tag === 0xa435) {
              info.serialNumber = readTagString(type, count, valPos) || info.serialNumber;
            } else if (tag === 0x8769 && mode === 'IFD0') {
              exifSubIfdRel = u32(valPos);
            } else if (tag === 0x8825 && mode === 'IFD0') {
              gpsSubIfdRel = u32(valPos);
              info.hasGPS = true;
            }
          } else if (mode === 'GPS') {
            info.hasGPS = true;
            if (tag === 0x0001) latRef = readTagString(type, count, valPos) || 'N';
            else if (tag === 0x0002) latVal = readGpsTriplet(type, count, valPos);
            else if (tag === 0x0003) lonRef = readTagString(type, count, valPos) || 'E';
            else if (tag === 0x0004) lonVal = readGpsTriplet(type, count, valPos);
          }
        }

        if (mode === 'GPS' && latVal !== null && lonVal !== null) {
          info.gpsCoords = latVal.toFixed(5) + '° ' + latRef + ', ' + lonVal.toFixed(5) + '° ' + lonRef;
        }
      }

      scanIfd(ifd0Rel, 'IFD0');
      if (exifSubIfdRel >= 8) scanIfd(exifSubIfdRel, 'EXIF');
      if (gpsSubIfdRel >= 8) scanIfd(gpsSubIfdRel, 'GPS');
    } catch (e) {
      info.partialParse = true;
    }

    return info;
  }

  function scanTextPayloadForSignals(bytes, start, end, report, flagsSet) {
    flagsSet.add('Text');
    var slice = bytes.subarray(start, Math.min(bytes.length, end));
    var text = '';
    try {
      text = new TextDecoder('utf-8', { fatal: false }).decode(slice);
    } catch (e) {
      text = readAscii(bytes, start, end - start);
    }
    if (/gps|latitude|longitude/i.test(text)) {
      report.hasGPS = true;
      if (!report.gpsCoords) report.gpsCoords = 'Text GPS Tag';
      flagsSet.add('GPS');
    }
    if (/serialnumber/i.test(text)) {
      flagsSet.add('Serial');
    }
    if (/xmp|adobe\.com\/xap/i.test(text)) {
      flagsSet.add('XMP');
    }
  }

  function recordExifFindings(exifInfo, report, flagsSet) {
    flagsSet.add('EXIF');
    if (exifInfo.orientation && exifInfo.orientation !== 1) {
      report.orientation = exifInfo.orientation;
      flagsSet.add('Orientation:' + exifInfo.orientation);
    }
    if (exifInfo.make || exifInfo.model) {
      report.camera = ((exifInfo.make || '') + ' ' + (exifInfo.model || '')).trim();
      flagsSet.add('Camera');
      report.tags.push('Camera: ' + report.camera);
    }
    if (exifInfo.hasGPS) {
      report.hasGPS = true;
      report.gpsCoords = exifInfo.gpsCoords || 'GPS IFD Present';
      flagsSet.add('GPS');
      report.tags.push('GPS: ' + report.gpsCoords);
    }
    if (exifInfo.serialNumber) {
      report.serialNumber = exifInfo.serialNumber;
      flagsSet.add('Serial');
      report.tags.push('Serial: ' + report.serialNumber);
    }
    if (exifInfo.software) {
      report.software = exifInfo.software;
      report.tags.push('Software: ' + report.software);
    }
    if (exifInfo.dateTime) {
      report.dateTime = exifInfo.dateTime;
      report.tags.push('Timestamp: ' + report.dateTime);
    }
    if (!exifInfo.validTiff || exifInfo.partialParse) {
      flagsSet.add('Partial');
    }
  }

  /**
   * Inspects raw image binary for format validity, dimensions, orientation, and privacy metadata.
   * Does NOT throw on metadata quirks; sets `report.validImage` and `report.errorCode` if malformed/oversized.
   * @param {Uint8Array} bytes
   * @param {object} [limits]
   */
  function inspectImageMetadata(bytes, limits) {
    var lim = Object.assign({}, DEFAULT_LIMITS, limits || {});
    var data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    var flagsSet = new Set();
    var report = {
      validImage: false,
      errorCode: '',
      format: 'UNKNOWN',
      mime: '',
      rawWidth: 0,
      rawHeight: 0,
      width: 0,
      height: 0,
      orientation: 1,
      hasMetadata: false,
      hasPrivacyRisk: false,
      hasGPS: false,
      gpsCoords: '',
      camera: '',
      software: '',
      dateTime: '',
      serialNumber: '',
      metadataBytes: 0,
      segments: [],
      tags: [],
      flags: []
    };

    if (!data.length || data.length > lim.maxFileBytes) {
      report.errorCode = 'size';
      return report;
    }
    if (data.length < 16) {
      report.errorCode = 'bad';
      return report;
    }

    var view = new DataView(data.buffer, data.byteOffset, data.byteLength);

    // 1. JPEG (`FF D8 FF`)
    if (data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) {
      report.format = 'JPEG';
      report.mime = 'image/jpeg';
      var pos = 2;
      while (pos + 4 <= data.length) {
        if (data[pos] !== 0xff) {
          report.errorCode = 'bad';
          return report;
        }
        pos++;
        while (pos < data.length && data[pos] === 0xff) pos++;
        if (pos >= data.length) break;
        var marker = data[pos++];
        if (marker === 0xda || marker === 0xd9) break; // SOS or EOI
        if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
          continue;
        }
        if (pos + 2 > data.length) {
          report.errorCode = 'bad';
          return report;
        }
        var segLen = view.getUint16(pos, false);
        var segEnd = pos + segLen;
        if (segLen < 2 || segEnd > data.length) {
          report.errorCode = 'bad';
          return report;
        }
        var segDataStart = pos + 2;
        var payloadLen = segLen - 2;

        // SOF markers (Baseline, Extended, Progressive, Lossless)
        if (
          (marker >= 0xc0 && marker <= 0xc3) ||
          (marker >= 0xc5 && marker <= 0xc7) ||
          (marker >= 0xc9 && marker <= 0xcb) ||
          (marker >= 0xcd && marker <= 0xcf)
        ) {
          if (report.rawWidth || payloadLen < 6) {
            report.errorCode = 'bad';
            return report;
          }
          report.rawHeight = view.getUint16(segDataStart + 1, false);
          report.rawWidth = view.getUint16(segDataStart + 3, false);
        } else if (marker === 0xe1) {
          report.hasMetadata = true;
          report.hasPrivacyRisk = true;
          report.metadataBytes += segLen + 2;
          if (asciiTag(data, segDataStart, 4) === 'Exif') {
            report.segments.push('APP1:EXIF (' + (segLen + 2) + ' B)');
            var tiffOff = segDataStart + 6;
            if (tiffOff < segEnd) {
              var exInfo = parseTiffExifBlock(data, tiffOff, segEnd - tiffOff);
              recordExifFindings(exInfo, report, flagsSet);
            } else {
              flagsSet.add('EXIF');
            }
          } else {
            report.segments.push('APP1:XMP (' + (segLen + 2) + ' B)');
            scanTextPayloadForSignals(data, segDataStart, segEnd, report, flagsSet);
            if (flagsSet.has('XMP')) report.tags.push('Adobe XMP Packet');
          }
        } else if (marker === 0xed) {
          report.hasMetadata = true;
          report.hasPrivacyRisk = true;
          report.metadataBytes += segLen + 2;
          report.segments.push('APP13:IPTC (' + (segLen + 2) + ' B)');
          scanTextPayloadForSignals(data, segDataStart, segEnd, report, flagsSet);
          report.tags.push('Photoshop IPTC Data');
        } else if (marker === 0xfe) {
          report.hasMetadata = true;
          report.metadataBytes += segLen + 2;
          report.segments.push('COM (' + (segLen + 2) + ' B)');
          scanTextPayloadForSignals(data, segDataStart, segEnd, report, flagsSet);
          var cmt = readAscii(data, segDataStart, Math.min(48, payloadLen));
          if (cmt) report.tags.push('Comment: ' + cmt);
        } else if (marker >= 0xe2 && marker <= 0xef) {
          report.hasMetadata = true;
          report.metadataBytes += segLen + 2;
          report.segments.push('APP' + (marker - 0xe0) + ' (' + (segLen + 2) + ' B)');
          flagsSet.add('Extra');
        }

        pos = segEnd;
      }
    }
    // 2. PNG (`89 50 4E 47 0D 0A 1A 0A` + `IHDR`)
    else if (
      asciiTag(data, 0, 8) === '\x89PNG\r\n\x1a\n' &&
      asciiTag(data, 12, 4) === 'IHDR' &&
      data.length >= 33
    ) {
      report.format = 'PNG';
      report.mime = 'image/png';
      report.rawWidth = view.getUint32(16, false);
      report.rawHeight = view.getUint32(20, false);

      var pOff = 8;
      var sawIend = false;
      while (pOff + 12 <= data.length) {
        var cLen = view.getUint32(pOff, false);
        var cType = asciiTag(data, pOff + 4, 4);
        var cDataEnd = pOff + 8 + cLen;
        if (cDataEnd + 4 > data.length) {
          report.errorCode = 'bad';
          return report;
        }
        if (cType === 'acTL') {
          report.errorCode = 'animated';
          return report;
        }
        if (cType === 'eXIf') {
          report.hasMetadata = true;
          report.hasPrivacyRisk = true;
          report.metadataBytes += cLen + 12;
          report.segments.push('PNG:eXIf (' + (cLen + 12) + ' B)');
          var pngEx = parseTiffExifBlock(data, pOff + 8, cLen);
          recordExifFindings(pngEx, report, flagsSet);
        } else if (cType === 'tEXt' || cType === 'iTXt' || cType === 'zTXt') {
          report.hasMetadata = true;
          report.hasPrivacyRisk = true;
          report.metadataBytes += cLen + 12;
          report.segments.push('PNG:' + cType + ' (' + (cLen + 12) + ' B)');
          scanTextPayloadForSignals(data, pOff + 8, cDataEnd, report, flagsSet);
          var keyPreview = readAscii(data, pOff + 8, Math.min(40, cLen));
          if (keyPreview) report.tags.push('TextChunk: ' + keyPreview);
        } else if (cType === 'tIME') {
          report.hasMetadata = true;
          report.metadataBytes += cLen + 12;
          report.segments.push('PNG:tIME (' + (cLen + 12) + ' B)');
          flagsSet.add('Extra');
        }
        if (cType === 'IEND') {
          sawIend = true;
          break;
        }
        pOff = cDataEnd + 4;
      }
      if (!sawIend && report.rawWidth === 0) {
        report.errorCode = 'bad';
        return report;
      }
    }
    // 3. WebP (`RIFF....WEBP`)
    else if (asciiTag(data, 0, 4) === 'RIFF' && asciiTag(data, 8, 4) === 'WEBP') {
      report.format = 'WEBP';
      report.mime = 'image/webp';
      var wPos = 12;
      while (wPos + 8 <= data.length) {
        var fourCC = asciiTag(data, wPos, 4);
        var chunkSize = view.getUint32(wPos + 4, true);
        var chunkEnd = wPos + 8 + chunkSize;
        if (chunkEnd > data.length) {
          report.errorCode = 'bad';
          return report;
        }
        if (fourCC === 'ANIM' || fourCC === 'ANMF') {
          report.errorCode = 'animated';
          return report;
        }
        if (fourCC === 'VP8X' && chunkSize >= 10) {
          report.rawWidth = ((data[wPos + 12] | (data[wPos + 13] << 8) | (data[wPos + 14] << 16)) >>> 0) + 1;
          report.rawHeight = ((data[wPos + 15] | (data[wPos + 16] << 8) | (data[wPos + 17] << 16)) >>> 0) + 1;
        } else if (fourCC === 'VP8L' && chunkSize >= 5) {
          var bits = view.getUint32(wPos + 9, true);
          var lw = (bits & 16383) + 1;
          var lh = ((bits >>> 14) & 16383) + 1;
          if (!report.rawWidth) {
            report.rawWidth = lw;
            report.rawHeight = lh;
          }
        } else if (fourCC === 'VP8 ' && chunkSize >= 10) {
          var vw = view.getUint16(wPos + 14, true) & 16383;
          var vh = view.getUint16(wPos + 16, true) & 16383;
          if (!report.rawWidth) {
            report.rawWidth = vw;
            report.rawHeight = vh;
          }
        } else if (fourCC === 'EXIF') {
          report.hasMetadata = true;
          report.hasPrivacyRisk = true;
          report.metadataBytes += chunkSize + 8;
          report.segments.push('WEBP:EXIF (' + (chunkSize + 8) + ' B)');
          var wbOff = wPos + 8;
          if (asciiTag(data, wbOff, 4) === 'Exif') wbOff += 6;
          var wbEx = parseTiffExifBlock(data, wbOff, chunkEnd - wbOff);
          recordExifFindings(wbEx, report, flagsSet);
        } else if (fourCC === 'XMP ') {
          report.hasMetadata = true;
          report.hasPrivacyRisk = true;
          report.metadataBytes += chunkSize + 8;
          report.segments.push('WEBP:XMP (' + (chunkSize + 8) + ' B)');
          scanTextPayloadForSignals(data, wPos + 8, chunkEnd, report, flagsSet);
        }
        wPos = chunkEnd + (chunkSize & 1);
      }
    } else {
      report.errorCode = 'bad';
      return report;
    }

    if (!report.rawWidth || !report.rawHeight) {
      report.errorCode = 'bad';
      return report;
    }
    if (
      report.rawWidth * report.rawHeight > lim.maxPixelsPerImage ||
      Math.max(report.rawWidth, report.rawHeight) > lim.maxEdgePx
    ) {
      report.errorCode = 'pixels';
      return report;
    }

    var swapAxes = report.orientation >= 5 && report.orientation <= 8;
    report.width = swapAxes ? report.rawHeight : report.rawWidth;
    report.height = swapAxes ? report.rawWidth : report.rawHeight;
    report.flags = Array.from(flagsSet);
    report.validImage = true;
    return report;
  }

  /**
   * Strict async File validator used by sequential browser ingestion.
   * Throws descriptive Error codes ('size' | 'bad' | 'animated' | 'pixels') on failure.
   */
  async function validateAndInspectFile(file, limits) {
    var lim = Object.assign({}, DEFAULT_LIMITS, limits || {});
    if (!file || !file.size || file.size > lim.maxFileBytes) {
      throw new Error('size');
    }
    var bytes = new Uint8Array(await file.arrayBuffer());
    var report = inspectImageMetadata(bytes, lim);
    if (!report.validImage) {
      throw new Error(report.errorCode || 'bad');
    }
    return report;
  }

  /**
   * Losslessly strips APP1..APP15 & COM metadata markers from JPEG, ancillary metadata chunks
   * (`eXIf`, `tEXt`, `iTXt`, `zTXt`, `tIME`) from PNG, and `EXIF`/`XMP ` chunks from WebP
   * purely at the byte level without re-encoding pixels!
   * @param {Uint8Array} bytes
   * @returns {Uint8Array}
   */
  function stripMetadataBytes(bytes) {
    var data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);

    // 1. JPEG lossless byte strip
    if (data.length >= 4 && data[0] === 0xff && data[1] === 0xd8) {
      var keepChunks = [data.subarray(0, 2)]; // FFD8
      var pos = 2;
      while (pos + 4 <= data.length) {
        if (data[pos] !== 0xff) {
          keepChunks.push(data.subarray(pos));
          break;
        }
        var marker = data[pos + 1];
        if (marker === 0xda || marker === 0xd9) {
          keepChunks.push(data.subarray(pos));
          break;
        }
        if (marker === 0xff) {
          pos++;
          continue;
        }
        var len = (data[pos + 2] << 8) | data[pos + 3];
        if (len < 2 || pos + 2 + len > data.length) {
          keepChunks.push(data.subarray(pos));
          break;
        }
        var shouldStrip = (marker >= 0xe1 && marker <= 0xef) || marker === 0xfe;
        if (!shouldStrip) {
          keepChunks.push(data.subarray(pos, pos + 2 + len));
        }
        pos += 2 + len;
      }
      return concatUint8Arrays(keepChunks);
    }

    // 2. PNG lossless chunk strip
    if (data.length >= 8 && asciiTag(data, 0, 8) === '\x89PNG\r\n\x1a\n') {
      var pngKeep = [data.subarray(0, 8)];
      var view = new DataView(data.buffer, data.byteOffset, data.byteLength);
      var pPos = 8;
      while (pPos + 12 <= data.length) {
        var cLen = view.getUint32(pPos, false);
        if (pPos + 12 + cLen > data.length) {
          pngKeep.push(data.subarray(pPos));
          break;
        }
        var cType = asciiTag(data, pPos + 4, 4);
        var stripPng = cType === 'eXIf' || cType === 'tEXt' || cType === 'iTXt' || cType === 'zTXt' || cType === 'tIME';
        if (!stripPng) {
          pngKeep.push(data.subarray(pPos, pPos + 12 + cLen));
        }
        pPos += 12 + cLen;
        if (cType === 'IEND') break;
      }
      return concatUint8Arrays(pngKeep);
    }

    // 3. WebP lossless RIFF chunk strip (removes EXIF & XMP chunks and updates RIFF size + VP8X flags)
    if (data.length >= 12 && asciiTag(data, 0, 4) === 'RIFF' && asciiTag(data, 8, 4) === 'WEBP') {
      var wView = new DataView(data.buffer, data.byteOffset, data.byteLength);
      var riffHeader = new Uint8Array(data.subarray(0, 12));
      var webpKeep = [riffHeader];
      var wPos = 12;
      while (wPos + 8 <= data.length) {
        var fourCC = asciiTag(data, wPos, 4);
        var chunkSize = wView.getUint32(wPos + 4, true);
        var paddedLen = 8 + chunkSize + (chunkSize & 1);
        if (wPos + paddedLen > data.length) {
          webpKeep.push(data.subarray(wPos));
          break;
        }
        if (fourCC === 'EXIF' || fourCC === 'XMP ') {
          // Drop metadata chunk
        } else if (fourCC === 'VP8X' && chunkSize >= 10) {
          var vp8xCopy = new Uint8Array(data.subarray(wPos, wPos + paddedLen));
          // Clear EXIF (bit 3 = 0x08) and XMP (bit 2 = 0x04) presence bits in VP8X flags byte
          vp8xCopy[8] = vp8xCopy[8] & ~(0x08 | 0x04);
          webpKeep.push(vp8xCopy);
        } else {
          webpKeep.push(data.subarray(wPos, wPos + paddedLen));
        }
        wPos += paddedLen;
      }
      var merged = concatUint8Arrays(webpKeep);
      new DataView(merged.buffer, merged.byteOffset, merged.byteLength).setUint32(4, merged.length - 8, true);
      return merged;
    }

    return data;
  }

  function concatUint8Arrays(chunks) {
    var total = 0;
    for (var i = 0; i < chunks.length; i++) total += chunks[i].length;
    var out = new Uint8Array(total);
    var off = 0;
    for (var j = 0; j < chunks.length; j++) {
      out.set(chunks[j], off);
      off += chunks[j].length;
    }
    return out;
  }

  return {
    DEFAULT_LIMITS: DEFAULT_LIMITS,
    inspectImageMetadata: inspectImageMetadata,
    validateAndInspectFile: validateAndInspectFile,
    stripMetadataBytes: stripMetadataBytes
  };
});
