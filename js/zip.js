/* ==========================================================================
   zip.js — read a .zip in the browser, with no library
   --------------------------------------------------------------------------
   A ZIP is read back-to-front: find the End Of Central Directory record, walk
   the central directory it points at, then pull each file's bytes from its
   local header.

   Decompression uses the platform's own DecompressionStream('deflate-raw')
   (Chrome 103+), which is why this file is ~100 lines instead of a vendored
   inflate. Stored (uncompressed) entries need no help at all, so a zip made
   with -0 works even without it.
   ========================================================================== */

(function (FF) {
  'use strict';

  var EOCD_SIG   = 0x06054b50;
  var CD_SIG     = 0x02014b50;
  var LOCAL_SIG  = 0x04034b50;
  var ZIP64_LOC  = 0x07064b50;

  function fail(msg) { var e = new Error(msg); e.zip = true; throw e; }

  /* Find the EOCD by scanning back from the end. The trailing comment is at
     most 64 KB, so the record is inside the last 64 KB + 22 bytes. */
  function findEocd(dv) {
    var max = Math.min(dv.byteLength, 65557);
    for (var i = dv.byteLength - 22; i >= dv.byteLength - max; i--) {
      if (i >= 0 && dv.getUint32(i, true) === EOCD_SIG) return i;
    }
    fail('Not a .zip file (no end-of-archive record found).');
  }

  var inflateOk = typeof DecompressionStream === 'function';

  function inflateRaw(bytes) {
    if (!inflateOk) {
      return Promise.reject(new Error(
        'This browser cannot un-deflate zips. Upload the folder instead, ' +
        'or re-zip with no compression.'));
    }
    var ds = new DecompressionStream('deflate-raw');
    var blob = new Blob([bytes]);
    return new Response(blob.stream().pipeThrough(ds)).arrayBuffer()
      .then(function (buf) { return new Uint8Array(buf); });
  }

  /* Zip filenames are UTF-8 when bit 11 of the flags is set, and officially
     CP437 otherwise. Real-world archives are UTF-8 either way, and mis-decoding
     a name is cosmetic, so always try UTF-8. */
  var utf8 = new TextDecoder('utf-8');

  /* ---------- public: ArrayBuffer -> [{path, bytes}] -------------------- */
  /* onProgress(done, total) is optional. Rejects with a plain Error whose
     .zip flag marks "this isn't a zip" as opposed to "this zip broke". */
  FF.readZip = function (buffer, onProgress) {
    var u8 = new Uint8Array(buffer);
    var dv = new DataView(buffer);
    var eocd = findEocd(dv);

    var count  = dv.getUint16(eocd + 10, true);
    var cdSize = dv.getUint32(eocd + 12, true);
    var cdAt   = dv.getUint32(eocd + 16, true);

    // ZIP64 puts the real numbers in a separate record. Detect it and say so
    // rather than silently reading a truncated directory.
    if (count === 0xFFFF || cdAt === 0xFFFFFFFF || cdSize === 0xFFFFFFFF) {
      var loc = eocd - 20;
      if (loc >= 0 && dv.getUint32(loc, true) === ZIP64_LOC) {
        fail('This is a ZIP64 archive (over 4 GB or 65535 files). ' +
             'Upload the folder directly instead.');
      }
      fail('The archive index looks corrupt.');
    }

    var entries = [], p = cdAt;
    for (var i = 0; i < count; i++) {
      if (p + 46 > u8.length || dv.getUint32(p, true) !== CD_SIG) {
        fail('The archive index is damaged at entry ' + (i + 1) + '.');
      }
      var method   = dv.getUint16(p + 10, true);
      var compSize = dv.getUint32(p + 20, true);
      var fullSize = dv.getUint32(p + 24, true);
      var nameLen  = dv.getUint16(p + 28, true);
      var extraLen = dv.getUint16(p + 30, true);
      var cmtLen   = dv.getUint16(p + 32, true);
      var localAt  = dv.getUint32(p + 42, true);
      var name     = utf8.decode(u8.subarray(p + 46, p + 46 + nameLen));

      /* The spec says `/`, but PowerShell's Compress-Archive writes `\`, and a
         zip whose separators aren't recognised collapses into one flat folder
         of files called `src\algorithms\sorting.py`. Normalise here, once. */
      name = name.replace(/\\/g, '/').replace(/^\/+/, '');

      // Directory entries carry no data; the tree is rebuilt from paths anyway.
      if (!/\/$/.test(name)) {
        entries.push({ path: name, method: method, at: localAt,
                       compSize: compSize, size: fullSize });
      }
      p += 46 + nameLen + extraLen + cmtLen;
    }

    // Read sequentially: a 5000-file zip launching 5000 concurrent streams
    // makes Chrome thrash for no gain.
    var out = [], done = 0;
    function next(i) {
      if (i >= entries.length) return Promise.resolve(out);
      var e = entries[i];
      if (dv.getUint32(e.at, true) !== LOCAL_SIG) {
        fail('Entry "' + e.path + '" points at a damaged header.');
      }
      var nLen = dv.getUint16(e.at + 26, true);
      var xLen = dv.getUint16(e.at + 28, true);
      var from = e.at + 30 + nLen + xLen;
      var raw  = u8.subarray(from, from + e.compSize);

      var step = e.method === 0 ? Promise.resolve(raw)
               : e.method === 8 ? inflateRaw(raw)
               : Promise.reject(new Error('unsupported compression'));

      return step.then(function (bytes) {
        out.push({ path: e.path, bytes: bytes });
      }, function () {
        // One unreadable member shouldn't sink the whole upload.
        out.push({ path: e.path, bytes: null, error: true });
      }).then(function () {
        if (onProgress && (++done % 25 === 0 || done === entries.length)) {
          onProgress(done, entries.length);
        }
        return next(i + 1);
      });
    }

    return Promise.resolve().then(function () { return next(0); });
  };

  /* Streaming version: yields entries incrementally via onEntry callback. */
  FF.readZipStream = function (buffer, onEntry, onProgress) {
    var u8 = new Uint8Array(buffer);
    var dv = new DataView(buffer);
    var eocd = findEocd(dv);

    var count  = dv.getUint16(eocd + 10, true);
    var cdSize = dv.getUint32(eocd + 12, true);
    var cdAt   = dv.getUint32(eocd + 16, true);

    if (count === 0xFFFF || cdAt === 0xFFFFFFFF || cdSize === 0xFFFFFFFF) {
      var loc = eocd - 20;
      if (loc >= 0 && dv.getUint32(loc, true) === ZIP64_LOC) {
        fail('This is a ZIP64 archive (over 4 GB or 65535 files). Upload the folder directly instead.');
      }
      fail('The archive index looks corrupt.');
    }

    var entries = [], p = cdAt;
    for (var i = 0; i < count; i++) {
      if (p + 46 > u8.length || dv.getUint32(p, true) !== CD_SIG) {
        fail('The archive index is damaged at entry ' + (i + 1) + '.');
      }
      var method   = dv.getUint16(p + 10, true);
      var compSize = dv.getUint32(p + 20, true);
      var fullSize = dv.getUint32(p + 24, true);
      var nameLen  = dv.getUint16(p + 28, true);
      var extraLen = dv.getUint16(p + 30, true);
      var cmtLen   = dv.getUint16(p + 32, true);
      var localAt  = dv.getUint32(p + 42, true);
      var name     = utf8.decode(u8.subarray(p + 46, p + 46 + nameLen));
      name = name.replace(/\\/g, '/').replace(/^\/+/, '');

      if (!/\/$/.test(name)) {
        entries.push({ path: name, method: method, at: localAt, compSize: compSize, size: fullSize });
      }
      p += 46 + nameLen + extraLen + cmtLen;
    }

    var done = 0;
    function next(i) {
      if (i >= entries.length) return Promise.resolve();
      var e = entries[i];
      if (dv.getUint32(e.at, true) !== LOCAL_SIG) {
        fail('Entry "' + e.path + '" points at a damaged header.');
      }
      var nLen = dv.getUint16(e.at + 26, true);
      var xLen = dv.getUint16(e.at + 28, true);
      var from = e.at + 30 + nLen + xLen;
      var raw  = u8.subarray(from, from + e.compSize);

      var step = e.method === 0 ? Promise.resolve(raw)
                 : e.method === 8 ? inflateRaw(raw)
                 : Promise.reject(new Error('unsupported compression'));

      return step.then(function (bytes) {
        onEntry({ path: e.path, bytes: bytes, index: i });
      }, function () {
        onEntry({ path: e.path, bytes: null, error: true, index: i });
      }).then(function () {
        if (onProgress && (++done % 25 === 0 || done === entries.length)) {
          onProgress(done, entries.length);
        }
        return next(i + 1);
      });
    }

    return Promise.resolve().then(function () { return next(0); });
  };

  /* A function, not the bare boolean: a capability read as `if (!FF.zipCanInflate())`
     at the call site, and a missing `()` on a truthy boolean fails silently. */
  FF.zipCanInflate = function () { return inflateOk; };

})(window.FF);
