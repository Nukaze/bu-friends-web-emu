/* BU Friends web emulator wrapper. See README-web.md for the guest-side contract. */
(function () {
  "use strict";

  /* ---------- Config (constants) ---------- */
  var q = new URLSearchParams(location.search);
  var CFG = {
    READY_MARKER: q.get("marker") || "BUFRIENDS-READY",   // exact serial line printed by the guest when the app window is up
    PERSIST_PATHS: q.get("paths") ? q.get("paths").split(",") : ["/root/app/database/BUFriends.db", "/root/app/database/sessions.txt"],   // ?paths= is for tests
    JOURNAL_PATH: "/root/app/database/BUFriends.db-journal", // present while sqlite is mid-transaction: skip that save cycle
    RESTORE_DONE_PATH: "/tmp/restore.done",                // created by the page after restoring files
    SAVE_INTERVAL_MS: +q.get("saveinterval") || 20000,
    SYNC_WAIT_MS: 1500,                                    // time given to the guest `sync` before read_file
    SERIAL_SYNC: q.get("serialsync") !== "0",
    STATE_URLS: ["state.bin.zst", "state.bin"],            // optional fast-boot snapshots, first that answers HEAD 200 wins
    GUEST_W: 1024, GUEST_H: 768,
    MEMORY: 256 * 1024 * 1024,           // must equal the snapshot memory_size (tools/snapshot)
    VGA_MEMORY: 8 * 1024 * 1024,
    CMDLINE: "rw root=host9p rootfstype=9p rootflags=trans=virtio,cache=loose modules=virtio_pci tsc=reliable",
    SKIP_BUTTON_AFTER_S: 240
  };
  var $ = function (id) { return document.getElementById(id); };

  /* ---------- Loader UI ---------- */
  var t0 = performance.now(), ready = false, stage = "download";
  var STAGE_ORDER = ["download", "boot", "app"];
  var MESSAGES = [
    "An entire PC is booting inside your browser. The first start takes about 2 minutes, later visits are faster because files are cached.",
    "Fun fact: the original Tk app is running unchanged on Linux, inside WebAssembly.",
    "Tip: sign up with any email ending in @bumail.net, like demo1@bumail.net.",
    "Almost there. Files are streamed on demand, so the first screen is the slowest part.",
    "Please keep this tab open and in the foreground, browsers slow down hidden tabs."
  ];
  function setStage(s) {
    if (STAGE_ORDER.indexOf(s) < STAGE_ORDER.indexOf(stage) && s !== "download") return;
    stage = s;
    var idx = STAGE_ORDER.indexOf(s);
    document.querySelectorAll("#stages li").forEach(function (li) {
      var i = STAGE_ORDER.indexOf(li.dataset.stage);
      li.className = i < idx ? "done" : i === idx ? "active" : "";
    });
  }
  function setBar(p) { $("bar-fill").style.width = Math.max(0, Math.min(100, p)) + "%"; }
  function detail(t) { $("loader-detail").textContent = t; }
  function fmtTime(s) { s = Math.floor(s); return Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0"); }
  var tick = setInterval(function () {
    var s = (performance.now() - t0) / 1000;
    $("elapsed").textContent = fmtTime(s);
    $("loader-msg").textContent = MESSAGES[Math.floor(s / 25) % MESSAGES.length];
    if (stage === "boot") setBar(15 + Math.min(45, s / 120 * 45));       // rough estimate, ~2 min boot
    if (stage === "app") setBar(60 + Math.min(38, (s - 60) / 90 * 38));
    if (s > CFG.SKIP_BUTTON_AFTER_S && !ready) $("btn-skip").hidden = false;
  }, 500);
  function hideLoader() {
    ready = true;
    clearInterval(tick);
    document.querySelectorAll("#stages li").forEach(function (li) { li.className = "done"; });
    setBar(100);
    $("loader").classList.add("done");
    setTimeout(function () { $("loader").hidden = true; }, 500);
    onReady();
  }
  $("btn-skip").onclick = function () { $("loader").hidden = true; };

  function fail(msg) {
    $("loader-title").textContent = "Something went wrong";
    detail(msg);
    $("loader-msg").innerHTML = "Try reloading the page. If it keeps failing, use Chrome, Edge or Firefox on a desktop.";
    clearInterval(tick);
  }

  /* ---------- Scale canvas to viewport ---------- */
  var emulator = null;
  function fit() {
    var main = $("main"), cs = getComputedStyle(main);
    var aw = main.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
    var ah = main.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
    var s = Math.max(0.2, Math.min(aw / CFG.GUEST_W, ah / CFG.GUEST_H, 2));
    s = Math.floor(CFG.GUEST_W * s) / CFG.GUEST_W;           // integer canvas width: container == canvas, so v86 click mapping stays exact
    $("stage").style.width = CFG.GUEST_W * s + "px";
    $("stage").style.height = CFG.GUEST_H * s + "px";
    if (emulator) emulator.screen_set_scale(s, s);
    return s;
  }
  window.addEventListener("resize", fit);

  /* ---------- Persistence status ---------- */
  var persistOK = false, resetting = false, lastSaved = null;
  function status(text, cls) { var e = $("save-status"); e.textContent = text; e.className = "chip " + (cls || ""); }
  function notice(text) { var n = $("notice"); n.textContent = text; n.hidden = false; }

  /* ---------- Misc helpers ---------- */
  function enc(s) { return new TextEncoder().encode(s); }
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  async function headOK(url) {
    try { var r = await fetch(url, { method: "HEAD", cache: "no-cache" }); if (!r.ok) return false;
      var ct = r.headers.get("content-type") || ""; return ct.indexOf("text/html") < 0;   // SPA fallbacks return html
    } catch (e) { return false; }
  }

  /* ---------- Restore (before the guest runs) ---------- */
  async function restore() {
    var restored = 0;
    if (persistOK) {
      try {
        var all = await Persist.getAll();
        for (var i = 0; i < CFG.PERSIST_PATHS.length; i++) {
          var p = CFG.PERSIST_PATHS[i];
          if (all[p]) { await emulator.create_file(p, all[p]); restored++; console.log("restored", p, all[p].length); }
        }
      } catch (e) { console.warn("restore failed", e); notice("Could not restore your saved data: " + e); }
    }
    try { await emulator.create_file(CFG.RESTORE_DONE_PATH, enc("restored=" + restored + "\n")); }
    catch (e) { console.warn("restore.done failed", e); }   // guest falls back to its timeout
    window.restoredCount = restored;
    return restored;
  }

  /* ---------- Save ---------- */
  var saving = false;
  async function save(opts) {
    opts = opts || {};
    if (!persistOK || !ready || resetting || saving || !emulator) return false;
    saving = true;
    try {
      if (!opts.nosync && CFG.SERIAL_SYNC) { emulator.serial0_send("sync\n"); await sleep(CFG.SYNC_WAIT_MS); }
      try { var j = await emulator.read_file(CFG.JOURNAL_PATH); if (j && j.length > 0) return false; } catch (e) { /* no journal: good */ }
      var wrote = false;
      for (var i = 0; i < CFG.PERSIST_PATHS.length; i++) {
        var bytes;
        try { bytes = await emulator.read_file(CFG.PERSIST_PATHS[i]); } catch (e) { continue; }   // file may not exist yet
        if (!bytes) continue;
        if (resetting) return false;
        wrote = (await Persist.putIfChanged(CFG.PERSIST_PATHS[i], bytes)) || wrote;
      }
      lastSaved = new Date();
      status("Saved " + lastSaved.toLocaleTimeString() + (wrote ? "" : " (no changes)"), "ok");
      return wrote;
    } catch (e) {
      console.warn("save failed", e); status("Save failed", "bad"); return false;
    } finally { saving = false; }
  }
  window.__save = save;   // used by tests

  function onReady() {
    if (!persistOK) return;
    status("Persistence: on", "ok");
    setInterval(function () { save(); }, CFG.SAVE_INTERVAL_MS);
  }
  document.addEventListener("visibilitychange", function () { if (document.visibilityState === "hidden") save(); });
  window.addEventListener("pagehide", function () { save({ nosync: true }); });   // best effort, cannot wait for the guest

  /* ---------- Buttons ---------- */
  $("btn-help").onclick = function () { $("help").showModal(); };
  $("btn-reset").onclick = async function () {
    if (!confirm("Reset the demo? This deletes your saved data in this browser and restores the original database.")) return;
    resetting = true;
    await Persist.clear();
    location.reload();
  };

  /* ---------- Boot ---------- */
  var serialBuf = "", serialAll = "", curLine = "";
  window.serialLog = "";
  function onSerialByte(b) {
    var c = String.fromCharCode(b);
    if (window.serialLog.length < 400000) window.serialLog += c;
    if (c === "\n") {
      var line = curLine.replace(/\r/g, "").trim(); curLine = "";
      if (line === CFG.READY_MARKER && !ready) hideLoader();
      else if (line === "BUFRIENDS-STARTING" && !ready) { setStage("app"); }
      return;
    }
    curLine += c; if (curLine.length > 2000) curLine = curLine.slice(-500);
  }

  async function start() {
    if (typeof WebAssembly !== "object" || typeof V86 !== "function") return fail("This browser does not support WebAssembly.");
    status("Persistence: checking...");
    persistOK = await Persist.open();
    if (!persistOK) { status("Persistence: off", "bad"); notice("Your browser blocks local storage (private mode?). The demo works, but your changes will be lost when you close or reload this page."); }
    else status("Persistence: ready", "ok");

    var stateUrl = null;
    for (var i = 0; i < CFG.STATE_URLS.length && !stateUrl; i++) if (await headOK(CFG.STATE_URLS[i])) stateUrl = CFG.STATE_URLS[i];
    if (stateUrl) detail("Fast-boot snapshot found: " + stateUrl);

    var opts = {
      wasm_path: "v86.wasm",
      memory_size: CFG.MEMORY, vga_memory_size: CFG.VGA_MEMORY,
      screen_container: $("screen_container"),
      bios: { url: "seabios.bin" }, vga_bios: { url: "vgabios.bin" },
      filesystem: { baseurl: "rootfs-flat/", basefs: "fs.json" },
      autostart: false,                        // we restore files first, then call run()
      bzimage_initrd_from_filesystem: true,
      cmdline: CFG.CMDLINE
    };
    if (stateUrl) opts.initial_state = { url: stateUrl };

    emulator = new V86(opts);
    window.emulator = emulator;
    fit();
    setStage("download"); setBar(2);

    emulator.add_listener("download-progress", function (e) {
      if (stage !== "download") return;
      var n = e.file_count || 1, frac = e.lengthComputable && e.total ? e.loaded / e.total : 0;
      setBar(((e.file_index + frac) / n) * 14);
      detail("Downloading " + e.file_name + " (" + Math.round(frac * 100) + "%)");
    });
    emulator.add_listener("download-error", function (e) { fail("Download failed: " + (e && e.file_name)); });
    emulator.add_listener("serial0-output-byte", onSerialByte);
    emulator.add_listener("screen-set-size", function (a) {      // bpp > 0: a graphics mode was set, so X is starting
      if (a[2] > 0 && !ready && stage === "boot") { setStage("app"); detail("Graphics started, waiting for the app window..."); }
      fit();
    });
    emulator.add_listener("emulator-loaded", async function () {
      detail("Restoring saved data...");
      await restore();
      setStage("boot"); detail("Linux is booting. Console output is hidden behind this panel.");
      if (stateUrl) { setStage("app"); }
      emulator.run();
    });
  }
  start().catch(function (e) { console.error(e); fail(String(e)); });
})();
