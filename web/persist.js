/* IndexedDB persistence for guest files. No dependencies.
 * API: Persist.open() -> bool, getAll() -> {path: Uint8Array}, putIfChanged(path, bytes) -> bool,
 *      clear(), available. All methods are safe to call when IndexedDB is unavailable. */
(function (global) {
  "use strict";
  var DB_NAME = "bufriends-web-emu", STORE = "files", VERSION = 1;
  var db = null;
  var Persist = { available: false, error: null };

  function fnv1a(bytes) {
    var h = 0x811c9dc5;
    for (var i = 0; i < bytes.length; i++) { h ^= bytes[i]; h = Math.imul(h, 0x01000193) >>> 0; }
    return h >>> 0;
  }
  Persist.hash = fnv1a;

  function req(r) {
    return new Promise(function (res, rej) { r.onsuccess = function () { res(r.result); }; r.onerror = function () { rej(r.error); }; });
  }
  function done(tx) {
    return new Promise(function (res, rej) { tx.oncomplete = res; tx.onerror = tx.onabort = function () { rej(tx.error); }; });
  }

  Persist.open = function () {
    return new Promise(function (resolve) {
      try {
        if (!global.indexedDB) throw new Error("IndexedDB not supported");
        var r = indexedDB.open(DB_NAME, VERSION);
        r.onupgradeneeded = function () { r.result.createObjectStore(STORE, { keyPath: "path" }); };
        r.onsuccess = function () { db = r.result; Persist.available = true; resolve(true); };
        r.onerror = r.onblocked = function () { Persist.error = String(r.error || "blocked"); resolve(false); };
      } catch (e) { Persist.error = String(e); resolve(false); }
    });
  };

  Persist.getAll = async function () {
    var out = {};
    if (!db) return out;
    var rows = await req(db.transaction(STORE).objectStore(STORE).getAll());
    rows.forEach(function (row) { out[row.path] = new Uint8Array(row.data); });
    return out;
  };

  /* Stores bytes only when length+hash differ from the stored copy. Returns true when written. */
  Persist.putIfChanged = async function (path, bytes) {
    if (!db) return false;
    var tx = db.transaction(STORE, "readwrite"), st = tx.objectStore(STORE);
    var old = await req(st.get(path));
    var h = fnv1a(bytes);
    if (old && old.len === bytes.length && old.hash === h) return false;
    st.put({ path: path, data: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length), len: bytes.length, hash: h, ts: Date.now() });
    await done(tx);
    return true;
  };

  /* Deletes the whole database (used by Reset demo). */
  Persist.clear = function () {
    return new Promise(function (resolve) {
      try { if (db) { db.close(); db = null; } } catch (e) {}
      Persist.available = false;
      if (!global.indexedDB) return resolve();
      var r = indexedDB.deleteDatabase(DB_NAME);
      r.onsuccess = r.onerror = r.onblocked = function () { resolve(); };
    });
  };

  global.Persist = Persist;
})(window);
