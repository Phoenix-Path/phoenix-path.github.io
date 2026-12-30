/**
 * LocalBatch Vault v2.0.0 — Pure JS Zero-Dependency Native %PDF-1.4 Vector Grid & Multi-Page Composer
 *
 * Key v2.0 Architectural Upgrade (fused from Codex Design Review):
 *   - `composeReceiptPdfBlob(images, options)`: Places each individual `/DCTDecode` JPEG receipt XObject
 *     directly onto ISO 216 A4 pages (`595.28 × 841.89 pt`) using exact mathematical PDF coordinates,
 *     avoiding allocating huge full-page bitmaps while rendering crisp vector cut guides & 20mm/15mm binding margins!
 *   - Preserves exact receipt aspect ratios (`fitRect`), supports 2-Up (`1×2`), 4-Up (`2×2`), and 6-Up (`2×3`),
 *     optional left binding margin (`56.69 pt` = 20 mm) with vector guide line, and optional dashed scissor cut lines.
 *   - Also exports `buildPdfFromJpegs` and `inspectPdfBytes` for Node.js structural verification.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.LBVPdf = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  // Standard ISO 216 A4 dimensions in PDF points (1 pt = 1/72 in; 210 mm x 297 mm)
  var A4_WIDTH_PT = 595.28;
  var A4_HEIGHT_PT = 841.89;
  var MM_TO_PT = 72 / 25.4; // ~2.83464567 pt/mm

  function fitRect(srcW, srcH, maxW, maxH) {
    var ratio = Math.min(maxW / srcW, maxH / srcH);
    return [srcW * ratio, srcH * ratio];
  }

  /**
   * Computes exact ISO A4 grid geometry in PDF points for 2-Up, 4-Up, or 6-Up receipt imposition.
   * @param {number} perPage 2 | 4 | 6
   * @param {boolean} [bindingMargin=true] When true, reserves 20mm (`56.69 pt`) on the left for finance stapling/binding
   */
  function computeA4Grid(perPage, bindingMargin) {
    var count = perPage === 6 ? 6 : (perPage === 4 ? 4 : 2);
    var useBinding = bindingMargin !== false;
    var left = useBinding ? Number((20 * MM_TO_PT).toFixed(2)) : Number((10 * MM_TO_PT).toFixed(2)); // 56.69 pt or 28.35 pt
    var right = Number((8 * MM_TO_PT).toFixed(2));  // 22.68 pt
    var marginY = Number((8 * MM_TO_PT).toFixed(2)); // 22.68 pt
    var cols = count === 2 ? 1 : 2;
    var rows = count / cols;
    var cw = (A4_WIDTH_PT - left - right) / cols;
    var ch = (A4_HEIGHT_PT - 2 * marginY) / rows;
    return {
      W: A4_WIDTH_PT,
      H: A4_HEIGHT_PT,
      left: left,
      right: right,
      margin: marginY,
      cols: cols,
      rows: rows,
      cw: cw,
      ch: ch,
      cellPad: 8
    };
  }

  /**
   * Composes a multi-page `%PDF-1.4` Blob directly from individual JPEG receipt Blobs/Uint8Arrays.
   * Uses Blob parts directly so binary streams never duplicate memory.
   *
   * @param {Array<{ blob?: Blob, jpegBytes?: Uint8Array, width: number, height: number, sourceWidth?: number, sourceHeight?: number }>} images
   * @param {{ perPage?: number, cutLines?: boolean, bindingMargin?: boolean }} [opts]
   * @returns {Blob}
   */
  function composeReceiptPdfBlob(images, opts) {
    if (!Array.isArray(images) || images.length === 0) {
      throw new Error('PDF composer requires at least one receipt image.');
    }
    var options = opts || {};
    var count = options.perPage === 6 ? 6 : (options.perPage === 4 ? 4 : 2);
    var drawCuts = Boolean(options.cutLines);
    var useBinding = options.bindingMargin !== false;
    var grid = computeA4Grid(count, useBinding);

    var parts = [];
    var offsets = [0];
    var kids = [];
    var byteSize = 0;

    function pushPart(part) {
      parts.push(part);
      if (typeof part === 'string') {
        byteSize += part.length;
      } else if (part && typeof part.size === 'number') {
        byteSize += part.size;
      } else if (part && typeof part.byteLength === 'number') {
        byteSize += part.byteLength;
      }
    }

    function writeObject(id, dictBody, streamPayload) {
      offsets[id] = byteSize;
      pushPart(id + ' 0 obj\n<< ' + dictBody);
      if (streamPayload !== undefined && streamPayload !== null) {
        var sLen = typeof streamPayload === 'string'
          ? streamPayload.length
          : (typeof streamPayload.size === 'number' ? streamPayload.size : streamPayload.byteLength);
        pushPart(' /Length ' + sLen + ' >>\nstream\n');
        pushPart(streamPayload);
        pushPart('\nendstream');
      } else {
        pushPart(' >>');
      }
      pushPart('\nendobj\n');
    }

    pushPart('%PDF-1.4\n');
    writeObject(1, '/Type /Catalog /Pages 2 0 R');

    var nextId = 3;
    for (var start = 0; start < images.length; start += count) {
      var pageSlice = images.slice(start, start + count);
      var xobjRefs = '';
      var ops = '';

      // Optional vector dashed cut lines between grid cells + left binding guide line
      if (drawCuts) {
        ops += '0.60 G 0.55 w [3 3] 0 d\n';
        if (useBinding) {
          var bindX = (14.5 * MM_TO_PT).toFixed(2);
          ops += bindX + ' ' + grid.margin.toFixed(2) + ' m ' + bindX + ' ' + (grid.H - grid.margin).toFixed(2) + ' l S\n';
        }
        for (var r = 1; r < grid.rows; r++) {
          var gy = (grid.margin + r * grid.ch).toFixed(2);
          ops += grid.left.toFixed(2) + ' ' + gy + ' m ' + (grid.W - grid.right).toFixed(2) + ' ' + gy + ' l S\n';
        }
        if (grid.cols === 2) {
          var gx = (grid.left + grid.cw).toFixed(2);
          ops += gx + ' ' + grid.margin.toFixed(2) + ' m ' + gx + ' ' + (grid.H - grid.margin).toFixed(2) + ' l S\n';
        }
      }

      for (var i = 0; i < pageSlice.length; i++) {
        var img = pageSlice[i];
        var streamData = img.blob || img.jpegBytes;
        var imgObjId = nextId++;
        writeObject(
          imgObjId,
          '/Type /XObject /Subtype /Image /Width ' + img.width + ' /Height ' + img.height +
          ' /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode',
          streamData
        );
        xobjRefs += '/I' + i + ' ' + imgObjId + ' 0 R ';

        var aspectW = img.sourceWidth || img.width;
        var aspectH = img.sourceHeight || img.height;
        var fitted = fitRect(aspectW, aspectH, grid.cw - grid.cellPad * 2, grid.ch - grid.cellPad * 2);
        var drawW = fitted[0];
        var drawH = fitted[1];
        var colIdx = i % grid.cols;
        var rowIdx = Math.floor(i / grid.cols);
        var x = grid.left + grid.cw * colIdx + (grid.cw - drawW) / 2;
        var y = grid.H - grid.margin - grid.ch * rowIdx - (grid.ch + drawH) / 2;

        ops += 'q ' + drawW.toFixed(3) + ' 0 0 ' + drawH.toFixed(3) + ' ' + x.toFixed(3) + ' ' + y.toFixed(3) + ' cm /I' + i + ' Do Q\n';
      }

      var contentObjId = nextId++;
      writeObject(contentObjId, '', ops);

      var pageObjId = nextId++;
      kids.push(pageObjId + ' 0 R');
      writeObject(
        pageObjId,
        '/Type /Page /Parent 2 0 R /MediaBox [0 0 ' + grid.W + ' ' + grid.H + '] ' +
        '/Resources << /XObject << ' + xobjRefs + '>> >> /Contents ' + contentObjId + ' 0 R'
      );
    }

    writeObject(2, '/Type /Pages /Count ' + kids.length + ' /Kids [' + kids.join(' ') + ']');

    var infoId = nextId++;
    writeObject(infoId, '/Title (LocalBatch Vault A4 Receipt Sheet) /Producer (LocalBatch Vault v2.0 Pure-JS PDF 1.4)');

    var xrefOffset = byteSize;
    pushPart('xref\n0 ' + nextId + '\n0000000000 65535 f \n');
    for (var objIdx = 1; objIdx < nextId; objIdx++) {
      pushPart(String(offsets[objIdx]).padStart(10, '0') + ' 00000 n \n');
    }
    pushPart(
      'trailer\n<< /Size ' + nextId + ' /Root 1 0 R /Info ' + infoId + ' 0 R >>\n' +
      'startxref\n' + xrefOffset + '\n%%EOF\n'
    );

    return new Blob(parts, { type: 'application/pdf' });
  }

  function asciiBytes(str) {
    var arr = new Uint8Array(str.length);
    for (var i = 0; i < str.length; i++) arr[i] = str.charCodeAt(i) & 0xff;
    return arr;
  }

  function parseJpegDimensions(jpegBytes) {
    if (!jpegBytes || jpegBytes.length < 4 || jpegBytes[0] !== 0xff || jpegBytes[1] !== 0xd8) {
      throw new Error('Invalid JPEG stream (missing SOI FFD8).');
    }
    var offset = 2;
    while (offset + 4 < jpegBytes.length) {
      if (jpegBytes[offset] !== 0xff) {
        offset++;
        continue;
      }
      var marker = jpegBytes[offset + 1];
      if (marker === 0xff) {
        offset++;
        continue;
      }
      if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
        offset += 2;
        continue;
      }
      if (offset + 3 >= jpegBytes.length) break;
      var segLen = (jpegBytes[offset + 2] << 8) | jpegBytes[offset + 3];
      if (segLen < 2) break;
      if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
        if (offset + 9 >= jpegBytes.length) break;
        return {
          height: (jpegBytes[offset + 5] << 8) | jpegBytes[offset + 6],
          width: (jpegBytes[offset + 7] << 8) | jpegBytes[offset + 8],
          components: jpegBytes[offset + 9]
        };
      }
      offset += 2 + segLen;
    }
    throw new Error('Could not find SOF dimensions inside JPEG stream.');
  }

  /**
   * Synchronous Uint8Array PDF builder for Node.js tests.
   */
  function buildPdfFromJpegs(pages, opts) {
    var normalized = pages.map(function (p) {
      var jpeg = p.jpegBytes instanceof Uint8Array ? p.jpegBytes : new Uint8Array(p.jpegBytes);
      var parsed = parseJpegDimensions(jpeg);
      return {
        jpegBytes: jpeg,
        width: p.width || parsed.width,
        height: p.height || parsed.height,
        sourceWidth: p.sourceWidth || parsed.width,
        sourceHeight: p.sourceHeight || parsed.height
      };
    });

    // If opts.perPage is provided, use multi-up grid; otherwise 1 full-bleed or 1-per-page
    if (opts && opts.perPage) {
      var grid = computeA4Grid(opts.perPage, opts.bindingMargin);
      var count = opts.perPage;
      var drawCuts = Boolean(opts.cutLines);
      var chunks = [];
      var byteOffset = 0;
      var offsets = [0];
      var kids = [];

      function pushB(b) { chunks.push(b); byteOffset += b.length; }
      function pushS(s) { pushB(asciiBytes(s)); }
      function writeObj(id, body, streamBytes) {
        offsets[id] = byteOffset;
        pushS(id + ' 0 obj\n<< ' + body);
        if (streamBytes) {
          pushS(' /Length ' + streamBytes.length + ' >>\nstream\n');
          pushB(streamBytes);
          pushS('\nendstream');
        } else {
          pushS(' >>');
        }
        pushS('\nendobj\n');
      }

      pushS('%PDF-1.4\n');
      writeObj(1, '/Type /Catalog /Pages 2 0 R');
      var next = 3;
      for (var s = 0; s < normalized.length; s += count) {
        var slice = normalized.slice(s, s + count);
        var refs = '';
        var ops = '';
        if (drawCuts) {
          ops += '0.60 G 0.55 w [3 3] 0 d\n';
          for (var r = 1; r < grid.rows; r++) {
            var gy = (grid.margin + r * grid.ch).toFixed(2);
            ops += grid.left.toFixed(2) + ' ' + gy + ' m ' + (grid.W - grid.right).toFixed(2) + ' ' + gy + ' l S\n';
          }
          if (grid.cols === 2) {
            var gx = (grid.left + grid.cw).toFixed(2);
            ops += gx + ' ' + grid.margin.toFixed(2) + ' m ' + gx + ' ' + (grid.H - grid.margin).toFixed(2) + ' l S\n';
          }
        }
        slice.forEach(function (img, idx) {
          var id = next++;
          writeObj(id, '/Type /XObject /Subtype /Image /Width ' + img.width + ' /Height ' + img.height + ' /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode', img.jpegBytes);
          refs += '/I' + idx + ' ' + id + ' 0 R ';
          var wh = fitRect(img.sourceWidth, img.sourceHeight, grid.cw - 16, grid.ch - 16);
          var x = grid.left + grid.cw * (idx % grid.cols) + (grid.cw - wh[0]) / 2;
          var y = grid.H - grid.margin - grid.ch * Math.floor(idx / grid.cols) - (grid.ch + wh[1]) / 2;
          ops += 'q ' + wh[0].toFixed(3) + ' 0 0 ' + wh[1].toFixed(3) + ' ' + x.toFixed(3) + ' ' + y.toFixed(3) + ' cm /I' + idx + ' Do Q\n';
        });
        var cid = next++;
        writeObj(cid, '', asciiBytes(ops));
        var pid = next++;
        kids.push(pid + ' 0 R');
        writeObj(pid, '/Type /Page /Parent 2 0 R /MediaBox [0 0 ' + grid.W + ' ' + grid.H + '] /Resources << /XObject << ' + refs + '>> >> /Contents ' + cid + ' 0 R');
      }
      writeObj(2, '/Type /Pages /Count ' + kids.length + ' /Kids [' + kids.join(' ') + ']');
      var xref = byteOffset;
      pushS('xref\n0 ' + next + '\n0000000000 65535 f \n');
      for (var k = 1; k < next; k++) pushS(String(offsets[k]).padStart(10, '0') + ' 00000 n \n');
      pushS('trailer\n<< /Size ' + next + ' /Root 1 0 R >>\nstartxref\n' + xref + '\n%%EOF\n');
      return concatBytes(chunks);
    }

    // 1-image-per-page mode
    return buildPdfFromJpegs(pages, { perPage: 1, bindingMargin: false, cutLines: false });
  }

  function concatBytes(chunks) {
    var total = 0;
    for (var i = 0; i < chunks.length; i++) total += chunks[i].length;
    var merged = new Uint8Array(total);
    var pos = 0;
    for (var j = 0; j < chunks.length; j++) {
      merged.set(chunks[j], pos);
      pos += chunks[j].length;
    }
    return merged;
  }

  function inspectPdfBytes(pdfBytes) {
    var header = '';
    for (var i = 0; i < 8 && i < pdfBytes.length; i++) header += String.fromCharCode(pdfBytes[i]);
    if (header !== '%PDF-1.4') throw new Error('Invalid PDF header: ' + header);

    var tailLen = Math.min(256, pdfBytes.length);
    var tailStr = '';
    for (var j = pdfBytes.length - tailLen; j < pdfBytes.length; j++) tailStr += String.fromCharCode(pdfBytes[j]);
    var match = /startxref\s+(\d+)\s+%%EOF\s*$/.exec(tailStr);
    if (!match) throw new Error('Missing valid startxref / %%EOF trailer in PDF');

    var xrefOffset = parseInt(match[1], 10);
    var xrefWord = '';
    for (var k = 0; k < 4; k++) xrefWord += String.fromCharCode(pdfBytes[xrefOffset + k]);
    if (xrefWord !== 'xref') throw new Error('startxref offset ' + xrefOffset + ' does not point to xref');

    var pageCount = 0;
    var dctCount = 0;
    var chunkSize = 32768;
    var carry = '';
    for (var pos = 0; pos < pdfBytes.length; pos += chunkSize) {
      var end = Math.min(pdfBytes.length, pos + chunkSize);
      var seg = carry;
      for (var b = pos; b < end; b++) {
        var code = pdfBytes[b];
        seg += (code >= 32 && code <= 126) ? String.fromCharCode(code) : ' ';
      }
      var searchable = pos + chunkSize < pdfBytes.length ? seg.slice(0, -64) : seg;
      carry = pos + chunkSize < pdfBytes.length ? seg.slice(-64) : '';
      var mPages = searchable.match(/\/Type \/Page\b(?!s)/g);
      if (mPages) pageCount += mPages.length;
      var mDct = searchable.match(/\/Filter \/DCTDecode\b/g);
      if (mDct) dctCount += mDct.length;
    }

    return {
      valid: true,
      version: '1.4',
      byteLength: pdfBytes.length,
      xrefOffset: xrefOffset,
      pageCount: pageCount,
      imageStreamCount: dctCount
    };
  }

  return {
    A4_WIDTH_PT: A4_WIDTH_PT,
    A4_HEIGHT_PT: A4_HEIGHT_PT,
    computeA4Grid: computeA4Grid,
    composeReceiptPdfBlob: composeReceiptPdfBlob,
    parseJpegDimensions: parseJpegDimensions,
    buildPdfFromJpegs: buildPdfFromJpegs,
    inspectPdfBytes: inspectPdfBytes
  };
});
