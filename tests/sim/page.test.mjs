// Page-logic tests for webui-usb/index.html against mock navigator.usb
// (Android WebUSB) and mock navigator.serial (desktop Web Serial).
//
// DIRECT EXTRACTION, not replication: the <script> block is pulled out of
// index.html at test time and run unmodified in a vm context with a fake
// DOM + mock WebUSB device. The only addition is a test hook appended to
// the extracted source (same scope, exposes handleLine/connect/detections
// etc. for assertions). If index.html changes, these tests test the new
// code. Fake-DOM limitation: innerHTML is stored as a string and only the
// <td> skeleton is materialised, so some render assertions check the
// generated HTML string rather than a parsed DOM tree.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const html = readFileSync(path.join(here, "../../webui-usb/index.html"), "utf8");
// The page's JS now lives in an external, deferred app.js (loaded from <head>);
// index.html keeps only markup. Run app.js unmodified in the vm; scan `html` for markup.
const scriptSrc = readFileSync(path.join(here, "../../webui-usb/app.js"), "utf8");
const HOOK = `
;globalThis.__test = { handleLine, connect, send, render, detections, history,
  huntPoints, showTab, fsList, request, b64enc, b64dec,
  menuWatchdog, categoryOfTitle, catShown, get alertRules() { return alertRules; }, matchesAlertRules, typeToCat, sigHistory,
  startDemo, stopDemo, demoTick, parseBinlog, screenState, toolState,
  goCategory, updateAbout, b64encodeBytes, COMMAND_REFERENCE, renderCmdRef,
  get aboutLabel() { return aboutLabel; },
  get pendingCategory() { return pendingCategory; },
  get currentTab() { return currentTab; }, get screenOn() { return screenOn; },
  stopReading: () => { reading = false; },
  get device() { return device; }, get epIn() { return epIn; },
  get epOut() { return epOut; }, get demoBoard() { return demoBoard; },
  get serialPort() { return serialPort; },
  get transportKind() { return transportKind; },
  transportCandidates, isAndroidPlatform, launchMenuItem,
  trackNavPath, advanceReplay, armReplay,
  get navPath() { return navPath; }, get launchNavPath() { return launchNavPath; },
  get replayTarget() { return replayTarget; }, navMode,
  get MENU_ENGINE_PANELS() { return MENU_ENGINE_PANELS; },
  openPocket, closePocket, isMobileDevice, revealPocketButton, updatePocketStatus,
  pocketPressDown, pocketPressMove, pocketPressUp, cancelPocketPress,
  get pocketOpen() { return pocketOpen; }, setPocketHoldMs: ms => { pocketHoldMs = ms; },
  get menuSnap() { return menuSnap; }, get fsCwd() { return fsCwd; }, HISTORY_CAP,
  parseHistoryJSON, parseHistoryCSV, parseHistoryAuto, aggregateByMac, renderMap, setMapMode,
  setMapSource, setMapStreet, openMap, closeMap, mapTapAt, mapZoomAt, mapPanBy, typeColor, heatColor, heatT,
  get mapMode() { return mapMode; }, get mapPlaced() { return mapPlaced; },
  get mapStreet() { return mapStreet; }, get mapView() { return mapView; } };`;

class El {
  constructor(tag, id = "") {
    this.tagName = tag; this.id = id; this.children = []; this.parent = null;
    this.style = {}; this.disabled = false; this.value = "";
    this._text = ""; this.className = ""; this.title = "";
    this.onclick = null; this.onchange = null; this.attrs = {};
    this.scrollTop = 0; this.scrollHeight = 999; this._html = ""; this._b = null;
    this.checked = false; this.files = []; this.width = 800; this.height = 180;
    this.dataset = {};
    this.href = ""; this.download = "";
  }
  get textContent() { return this._text + this.children.map(c => c.textContent).join(""); }
  set textContent(v) { this._text = String(v); this.children = []; }
  getAttribute(n) { return Object.prototype.hasOwnProperty.call(this.attrs, n) ? this.attrs[n] : null; }
  setAttribute(n, v) { this.attrs[n] = String(v); }
  get childNodes() { return this.children; }
  get firstChild() { return this.children[0] ?? null; }
  set innerHTML(v) {
    this._html = v;
    const tds = (v.match(/<td/g) || []).length;
    this.children = Array.from({ length: tds }, () => new El("td"));
  }
  get innerHTML() { return this._html; }
  querySelectorAll(sel) {
    const cls = sel.startsWith(".") ? sel.slice(1) : null, out = [];
    const walk = e => { for (const c of e.children || []) {
      if (cls && (c.className || "").split(/\s+/).includes(cls)) out.push(c);
      walk(c); } };
    walk(this); return out;
  }
  appendChild(c) {
    if (c.parent) c.parent.children = c.parent.children.filter(x => x !== c);
    c.parent = this; this.children.push(c); return c;
  }
  removeChild(c) { this.children = this.children.filter(x => x !== c); return c; }
  querySelector(sel) {
    if (sel === "b") return (this._b ??= new El("b"));
    throw new Error("fake DOM: querySelector " + sel);
  }
  closest(sel) {
    if (sel === "button") {
      for (let n = this; n; n = n.parent) if (n.tagName === "button") return n;
      return null;
    }
    if (sel !== "[data-tip]") throw new Error("fake DOM: closest " + sel);
    for (let n = this; n; n = n.parent)
      if (n.attrs && n.attrs["data-tip"]) return n;
    return null;
  }
  getBoundingClientRect() { return { left: 10, top: 20, right: 110, bottom: 50, width: 100, height: 30 }; }
  contains(node) { for (let n = node; n; n = n.parent) if (n === this) return true; return false; }
  click() { if (!this.disabled && this.onclick) return this.onclick({ target: this }); }
  getContext() {
    if (this._ctx) return this._ctx;
    const calls = [];
    const rec = name => (...args) => { calls.push([name, ...args]); };
    this._ctx = { calls, fillStyle: "", strokeStyle: "", lineWidth: 1,
      font: "", textAlign: "", textBaseline: "",
      fillRect: rec("fillRect"), strokeRect: rec("strokeRect"),
      beginPath: rec("beginPath"), closePath: rec("closePath"),
      moveTo: rec("moveTo"), lineTo: rec("lineTo"), arc: rec("arc"),
      arcTo: rec("arcTo"), ellipse: rec("ellipse"), stroke: rec("stroke"),
      fill: rec("fill"), fillText: rec("fillText"), strokeText: rec("strokeText"), drawImage: rec("drawImage"),
      save: rec("save"), restore: rec("restore"), clearRect: rec("clearRect") };
    return this._ctx;
  }
}

const cdcInterfaces = (withCtrl = true) => [
  ...(withCtrl ? [{ interfaceNumber: 0, alternates: [{ interfaceClass: 0x02, endpoints: [] }] }] : []),
  { interfaceNumber: withCtrl ? 1 : 0, alternates: [{ interfaceClass: 0x0A, endpoints: [
      { type: "bulk", direction: "in", endpointNumber: 1 },
      { type: "bulk", direction: "out", endpointNumber: 2 },
      { type: "interrupt", direction: "in", endpointNumber: 3 } ] }] },
];

class MockDevice {
  constructor({ interfaces = cdcInterfaces(), configuration = "set" } = {}) {
    this.vendorId = 0x303A; this.productId = 0x1001; this.productName = "ESP32-S3";
    this.configuration = configuration === "set" ? { interfaces } : null;
    this._interfaces = interfaces;
    this.calls = []; this.sent = []; this.control = [];
    this._queue = []; this._pending = null; this._readError = null;
  }
  async open() { this.calls.push("open"); }
  async selectConfiguration(n) {
    this.calls.push("selectConfiguration:" + n);
    this.configuration = { interfaces: this._interfaces };
  }
  async claimInterface(n) { this.calls.push("claim:" + n); }
  async controlTransferOut(setup, data) {
    this.control.push({ setup, bytes: data ? Buffer.from(data.buffer, data.byteOffset, data.byteLength) : null });
    return { status: "ok" };
  }
  async transferOut(ep, data) {
    this.sent.push({ ep, bytes: Buffer.from(data) });
    return { status: "ok", bytesWritten: data.byteLength };
  }
  transferIn(ep, len) {
    this.calls.push(`transferIn:${ep}:${len}`);
    if (this._readError) { const e = this._readError; this._readError = null; return Promise.reject(e); }
    if (this._queue.length) return Promise.resolve({ data: dv(this._queue.shift()) });
    return new Promise(res => { this._pending = res; });
  }
  push(chunk) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    if (this._pending) { const r = this._pending; this._pending = null; r({ data: dv(buf) }); }
    else this._queue.push(buf);
  }
  sentText() { return this.sent.map(s => s.bytes.toString()); }
}
class MockSerialPort {
  constructor({ openError = null, info = { usbVendorId: 0x303A, usbProductId: 0x1001 } } = {}) {
    this.openError = openError; this._info = info;
    this.calls = []; this.sent = []; this.signals = [];
    this.closed = false; this._queue = []; this._pending = null;
    this._readError = null; this._done = false;
    const port = this;
    this.reader = {
      released: false, cancelled: false,
      read() {
        if (port._readError) { const e = port._readError; port._readError = null; return Promise.reject(e); }
        if (port._queue.length) return Promise.resolve({ value: port._queue.shift(), done: false });
        if (port._done || this.cancelled) return Promise.resolve({ value: undefined, done: true });
        return new Promise(res => { port._pending = res; });
      },
      async cancel() {
        this.cancelled = true;
        if (port._pending) { const r = port._pending; port._pending = null; r({ value: undefined, done: true }); }
      },
      releaseLock() { this.released = true; },
    };
    this.writer = {
      released: false,
      async write(data) { port.sent.push(Buffer.from(data)); },
      releaseLock() { this.released = true; },
    };
    this.readable = { getReader: () => this.reader };
    this.writable = { getWriter: () => this.writer };
  }
  async open(opts) {
    this.calls.push("open"); this.openOpts = opts;
    if (this.openError) throw this.openError;
  }
  async setSignals(sig) { this.signals.push(sig); }
  async close() {
    this.calls.push("close"); this.closed = true;
    if (this._pending) { const r = this._pending; this._pending = null; r({ value: undefined, done: true }); }
  }
  getInfo() { return this._info; }
  push(chunk) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    if (this._pending) { const r = this._pending; this._pending = null; r({ value: new Uint8Array(buf), done: false }); }
    else this._queue.push(new Uint8Array(buf));
  }
  pushDone() {
    this._done = true;
    if (this._pending) { const r = this._pending; this._pending = null; r({ value: undefined, done: true }); }
  }
  sentText() { return this.sent.map(b => b.toString()); }
}
const dv = buf => new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
const tick = async () => { for (let i = 0; i < 5; i++) await new Promise(setImmediate); };

function loadPage(t, { device = new MockDevice(), usb = true, rejectPicker = null, search = "",
                       port = new MockSerialPort(), serial = false,
                       rejectSerialPicker = null, userAgent = "", transport = "auto",
                       wakeLock = null } = {}) {
  const els = {};
  for (const m of html.matchAll(/<([a-z]+)([^>]*\bid="(\w+)"[^>]*)>/gi)) {
    const el = new El(m[1].toLowerCase(), m[3]);
    const tip = m[0].match(/data-tip="([^"]*)"/);
    if (tip) el.attrs["data-tip"] = tip[1];
    els[m[3]] = el;
  }
  els.filter.value = "med";           // <option selected> in the page
  els.fsSelect.value = "littlefs";
  els.transport.value = transport;     // <option selected> in the page
  const docListeners = {};
  const body = new El("body");
  const document = { hidden: false, listeners: {},
    getElementById: id => els[id], createElement: tag => new El(tag),
    createTextNode: text => { const e = new El("#text"); e.textContent = text; return e; },
    querySelectorAll: sel => {
      const cls = sel.replace(/^\./, "");
      const out = [];
      const walk = e => { if ((e.className || "").split(/\s+/).includes(cls)) out.push(e);
        for (const c of e.children || []) walk(c); };
      for (const e of Object.values(els)) walk(e);
      return out;
    },
    body, addEventListener: (type, fn) => {
      document.listeners[type] = fn;
      (docListeners[type] ||= []).push(fn);
    } };
  const listeners = {};
  const serialListeners = {};
  const pickerCalls = [];
  const serialPickerCalls = [];
  const navigator = { userAgent };
  if (wakeLock) navigator.wakeLock = wakeLock;
  if (usb) navigator.usb = {
    requestDevice: async opts => {
      pickerCalls.push(opts);
      if (rejectPicker) throw rejectPicker;
      return device;
    },
    addEventListener: (type, fn) => { listeners[type] = fn; },
  };
  if (serial) navigator.serial = {
    requestPort: async opts => {
      serialPickerCalls.push(opts);
      if (rejectSerialPicker) throw rejectSerialPicker;
      return port;
    },
    addEventListener: (type, fn) => { serialListeners[type] = fn; },
  };
  const downloads = [];
  class Blob { constructor(parts) { this.parts = parts; } }
  const URL = { createObjectURL: b => { downloads.push(b); return "blob:x"; },
                revokeObjectURL: () => {} };
  const window = { innerWidth: 412, innerHeight: 915, addEventListener: () => {} };
  const ctx = vm.createContext({ document, navigator, console, TextEncoder, TextDecoder,
    crypto: globalThis.crypto,
    URLSearchParams, location: { search }, queueMicrotask, Blob, URL, window,
    prompt: () => "renamed.txt", confirm: () => true,
    setInterval: () => 0, clearInterval: () => {}, setTimeout, clearTimeout });
  vm.runInContext(scriptSrc + HOOK, ctx);
  const api = ctx.__test;
  t.after(async () => { api.stopReading(); device.push(Buffer.alloc(0)); await tick(); });
  const fire = (type, init = {}) => {
    const e = Object.assign({ target: null, pointerType: "",
      relatedTarget: null, clientX: 0, clientY: 0, key: "",
      _prevented: false, _stopped: false,
      preventDefault() { this._prevented = true; },
      stopPropagation() { this._stopped = true; } }, init);
    for (const fn of docListeners[type] || []) fn(e);
    return e;
  };
  const tipEl = () => body.children.find(c => c.id === "tipbubble");
  return { ctx, els, device, port, api, document, pickerCalls, serialPickerCalls,
           listeners, serialListeners, downloads, body, fire, tipEl,
           feed: async chunk => { device.push(chunk); await tick(); },
           feedSerial: async chunk => { port.push(chunk); await tick(); },
           logText: () => els.log.children.map(c => c.textContent).join("\n") };
}

const det = (over = {}) => JSON.stringify({
  ev: "detect", mac: "AA:BB:CC:DD:EE:FF", type: "FLOCK", conf: "high",
  rssi: -60, peak: -55, ch: 6, ble: false, name: "Flock-1",
  vendor: "Flock Safety", seen: 3, ageMs: 0, ...over });
const status = (over = {}) => JSON.stringify({
  running: true, mode: "full", channel: 6, filter: "med", count: 2,
  hunting: false, ...over });

async function connected(t, opts) {
  const p = loadPage(t, opts);
  await p.els.connect.click();
  await tick();
  p.device.sent.length = 0;           // drop the connect-time status probe
  return p;
}

// ---------- tooltips: hover on desktop; long-press or ? Tips tap on touch ----------
test("tooltips: every control has data-tip (no hover-only title attributes)", () => {
  const controls = [...html.matchAll(/<(button|select|input|textarea)\b[^>]*>/gi)].map(m => m[0]);
  assert.ok(controls.length >= 50, "expected all page controls");
  for (const tag of controls) {
    assert.match(tag, /data-tip="[^"]+"/, tag);
  }
  assert.doesNotMatch(html, /\btitle="/, "hover-only title tooltips are gone");
  assert.match(html, /id="huntbar"[^>]*data-tip="[^"]+"/);
  assert.match(html, /id="huntgraph"[^>]*data-tip="[^"]+"/);
  assert.match(html, /<th data-tip="[^"]+"/);
});

test("tooltips: hover, touch long-press, and ? Tips tap without activating", async t => {
  const p = await connected(t);
  const tip = p.tipEl();
  assert.ok(tip, "tooltip bubble created");
  assert.equal(tip.style.display, "none");
  // desktop hover
  p.fire("pointerover", { target: p.els.scanToggle, pointerType: "mouse" });
  assert.equal(tip.style.display, "block");
  assert.match(tip.textContent, /Start scanning/);
  p.fire("pointerout", { target: p.els.scanToggle, pointerType: "mouse" });
  assert.equal(tip.style.display, "none");
  // Tips mode: tapping a control shows its tooltip and does not activate it
  await p.els.tips.click();
  assert.match(p.body.className, /tips-on/);
  assert.equal(p.els.tips.ariaPressed, "true");
  assert.match(tip.textContent, /Tips mode/);
  p.device.sent.length = 0;
  const tap = p.fire("click", { target: p.els.scanToggle, clientX: 10, clientY: 20 });
  assert.equal(tap._prevented, true);
  assert.equal(tap._stopped, true);
  assert.match(tip.textContent, /Start scanning/);
  assert.deepEqual(p.device.sentText(), [], "Tips tap did not start scan");
  // tapping anywhere without a tooltip hides it
  p.fire("click", { target: new El("div"), clientX: 1, clientY: 1 });
  assert.equal(tip.style.display, "none");
  // Tips mode: pointerdown shows immediately too (disabled controls may not click)
  p.device.sent.length = 0;
  const disabled = p.els.connect;  // disabled while connected
  assert.equal(disabled.disabled, true);
  p.fire("pointerdown", { target: disabled, pointerType: "touch", clientX: 5, clientY: 5 });
  assert.equal(tip.style.display, "block");
  assert.match(tip.textContent, /Connect to the board/);
  p.fire("click", { target: disabled, clientX: 5, clientY: 5 });
  assert.deepEqual(p.device.sentText(), []);
  // tapping Tips itself leaves the mode
  await p.els.tips.click();
  assert.doesNotMatch(p.body.className, /tips-on/);
  assert.equal(p.els.tips.ariaPressed, "false");
  // touch long-press shows the tooltip and suppresses the click
  p.device.sent.length = 0;
  p.fire("pointerdown", { target: p.els.scanToggle, pointerType: "touch", clientX: 30, clientY: 40 });
  await new Promise(r => setTimeout(r, 500));
  assert.equal(tip.style.display, "block");
  assert.match(tip.textContent, /Start scanning/);
  p.fire("pointerup", { target: p.els.scanToggle, pointerType: "touch", clientX: 30, clientY: 40 });
  const suppressed = p.fire("click", { target: p.els.scanToggle, clientX: 30, clientY: 40 });
  assert.equal(suppressed._prevented, true);
  assert.equal(suppressed._stopped, true);
  assert.deepEqual(p.device.sentText(), [], "long-press did not activate button");
  p.fire("keydown", { key: "Escape" });
  assert.equal(tip.style.display, "none");
  // quick tap does not pop a tooltip
  p.fire("pointerdown", { target: p.els.clear, pointerType: "touch", clientX: 50, clientY: 60 });
  p.fire("pointerup", { target: p.els.clear, pointerType: "touch", clientX: 50, clientY: 60 });
  assert.equal(tip.style.display, "none");
});

// ---------- connect flow ----------
test("connect: VID filter, CDC claim, line coding, DTR/RTS, status probe", async t => {
  const p = loadPage(t);
  await p.els.connect.click(); await tick();
  assert.deepEqual(JSON.parse(JSON.stringify(p.pickerCalls)), [{ filters: [{ vendorId: 0x303A }] }]);
  assert.deepEqual(p.device.calls.slice(0, 3), ["open", "claim:0", "claim:1"]);
  assert.equal(p.api.epIn, 1); assert.equal(p.api.epOut, 2);
  const [coding, lineState] = p.device.control;
  assert.deepEqual(JSON.parse(JSON.stringify(coding.setup)), { requestType: "class", recipient: "interface", request: 0x20, value: 0, index: 0 });
  assert.deepEqual([...coding.bytes], [0x00, 0xC2, 0x01, 0x00, 0, 0, 8]); // 115200 LE, 8N1
  assert.deepEqual(JSON.parse(JSON.stringify(lineState.setup)), { requestType: "class", recipient: "interface", request: 0x22, value: 0x03, index: 0 });
  assert.deepEqual(p.device.sentText(), ["detector stream on\n", "detector status\n",
    "menu stream on\n", "menu get\n", "sys info\n"]);
  assert.equal(p.device.sent[0].ep, 2);
  for (const id of ["scanToggle", "clear", "filter", "huntmac", "hunt", "huntoff"])
    assert.equal(p.els[id].disabled, false, id);
  assert.equal(p.els.connect.disabled, true);
  assert.equal(p.els.conn.textContent, "connected via WebUSB");
  assert.match(p.logText(), /connected via WebUSB: ESP32-S3 VID=303a PID=1001/);
});

test("connectAll: picker without VID filter", async t => {
  const p = loadPage(t);
  await p.els.connectAll.click(); await tick();
  assert.deepEqual(JSON.parse(JSON.stringify(p.pickerCalls)), [{ filters: [] }]);
  assert.equal(p.els.conn.textContent, "connected via WebUSB");
});

test("mobile header: Connect button toggles the connection sheet", async t => {
  const p = loadPage(t);
  p.els.connectSheet.hidden = true;            // HTML `hidden` attr (mock doesn't parse it)
  await p.els.connectMenuBtn.click();
  assert.equal(p.els.connectSheet.hidden, false, "opens on first tap");
  assert.equal(p.els.connectMenuBtn.getAttribute("aria-expanded"), "true");
  await p.els.connectMenuBtn.click();
  assert.equal(p.els.connectSheet.hidden, true, "closes on second tap");
});

test("mobile header: outside click closes the sheet, inside click keeps it", async t => {
  const p = loadPage(t);
  p.els.connect.parent = p.els.connectSheet;   // real DOM nests #connect inside the sheet
  p.els.connectSheet.hidden = true;
  await p.els.connectMenuBtn.click();          // open
  p.fire("click", { target: p.els.connect });  // a control inside the sheet
  assert.equal(p.els.connectSheet.hidden, false, "inside click keeps it open");
  p.fire("click", { target: p.els.tabWiFi });  // outside the sheet
  assert.equal(p.els.connectSheet.hidden, true, "outside click closes it");
});

test("Flash tab: flasher UI is inline (no iframe); lazy-inits flash.js", async t => {
  const p = loadPage(t);
  assert.equal(p.els.flashFrame, undefined, "old iframe is gone");
  assert.ok(p.els.fl_flashBtn, "Connect & flash button inlined in the panel");
  assert.ok(p.els.fl_log, "flasher log inlined in the panel");
  p.api.showTab("Flash");  // triggers the lazy import of flash.js (unavailable in the vm, caught)
  assert.equal(p.api.currentTab, "Flash");
  // System tab's flash button also routes to the Flash tab, not a new page.
  assert.equal(typeof p.els.sysFlash.onclick, "function");
});

test("Signal tab: start streams WiFi/BLE RSSI, sorted strongest-first", async t => {
  const p = loadPage(t);
  await p.els.connect.click(); await tick();
  p.api.showTab("Signal");
  assert.equal(p.els.sigToggle.disabled, false, "enabled once connected");
  await p.els.sigToggle.click();
  assert.ok(p.device.sentText().includes("tool start signal wifi\n"), "starts on the open tab");
  p.api.handleLine(JSON.stringify({ ev: "tool", tool: "signal", running: true, scanning: true,
    wifi: [{ mac: "AA:AA:AA:AA:AA:AA", ssid: "Weak", ch: 1, rssi: -90, age: 100 },
           { mac: "BB:BB:BB:BB:BB:BB", ssid: "Strong", ch: 6, rssi: -40, age: 50 }],
    ble:  [{ mac: "CC:CC:CC:CC:CC:CC", name: "Tag", rssi: -70, age: 80 }] }));
  const w = p.els.sigWifiList.children;
  assert.match(w[0].textContent, /Strong/, "strongest WiFi first");
  assert.match(w[1].textContent, /Weak/);
  assert.match(p.els.sigBleList.children[0].textContent, /Tag.*-70 dBm/s);
});

test("Signal tab: locking a row pins it to the top and highlights it", async t => {
  const p = loadPage(t);
  await p.els.connect.click(); await tick();
  p.api.showTab("Signal");
  await p.els.sigToggle.click();
  p.api.handleLine(JSON.stringify({ ev: "tool", tool: "signal", running: true, scanning: false,
    wifi: [{ mac: "AA:AA:AA:AA:AA:AA", ssid: "Weak", ch: 1, rssi: -90, age: 100 },
           { mac: "BB:BB:BB:BB:BB:BB", ssid: "Strong", ch: 6, rssi: -40, age: 50 }], ble: [] }));
  // lock the WEAK one (currently last) -> it jumps to the top, highlighted
  const rows = p.els.sigWifiList.children;
  rows[1].onclick();
  const after = p.els.sigWifiList.children;
  assert.match(after[0].textContent, /Weak/, "locked row pinned to top");
  assert.ok(after[0].className.includes("locked"), "locked row highlighted");
  // a fresh stream keeps the lock pinned even though Weak has the lower RSSI
  p.api.handleLine(JSON.stringify({ ev: "tool", tool: "signal", running: true, scanning: true,
    wifi: [{ mac: "AA:AA:AA:AA:AA:AA", ssid: "Weak", ch: 1, rssi: -91, age: 60 },
           { mac: "BB:BB:BB:BB:BB:BB", ssid: "Strong", ch: 6, rssi: -39, age: 40 }], ble: [] }));
  assert.match(p.els.sigWifiList.children[0].textContent, /Weak/, "lock survives re-render");
});

// ---------- WiFi / BLE tabs: one radio or two ----------
const verdict = (wifiUp, bleUp) => ({ bleUp, wifiUp, canRun: wifiUp && bleUp ? "both" : "wifi",
  owner: "detector", reason: wifiUp && bleUp ? "ok" : "degraded", dmaLargest: 9000 });
const activeTab = (p, k) => /\bactive\b/.test(p.els[k + "TabWifi"].className) ? "wifi"
  : /\bactive\b/.test(p.els[k + "TabBle"].className) ? "ble" : "none";
const sigEvent = (radio, over = {}) => JSON.stringify({ ev: "tool", tool: "signal",
  running: true, scanning: true, radio, wifi: [], ble: [], ...over });

test("Detector tabs: with both radios on, a tab only filters the list", async t => {
  const p = await connected(t);
  await p.feed(status({ radio: verdict(true, true) }) + "\n");
  await p.feed(det() + "\n" + det({ mac: "AA:BB:CC:00:00:01", type: "TILE", ble: true }) + "\n");
  assert.equal(activeTab(p, "det"), "wifi");
  assert.equal(p.els.rows.children.length, 1);
  assert.equal(p.els.detBleCount.textContent, "1", "the other tab shows its count");
  p.device.sent.length = 0;
  p.els.detTabBle.onclick(); await tick();
  assert.equal(activeTab(p, "det"), "ble");
  assert.equal(p.els.rows.children.length, 1);
  assert.equal(p.els.rows.children[0].children[4].textContent, "AA:BB:CC:00:00:01");
  assert.deepEqual(p.device.sentText(), [], "no radio command when both already run");
  assert.equal(p.els.detRadioNote.hidden, true);
});

test("Detector tabs: with one radio on, opening the other tab swaps it", async t => {
  const p = await connected(t);
  await p.feed(status({ radio: verdict(true, false) }) + "\n");
  assert.match(p.els.detRadioNote.textContent, /only WiFi is scanning/);
  assert.equal(p.els.detBleCount.textContent, "off");
  p.device.sent.length = 0;
  p.els.detTabBle.onclick(); await tick();
  assert.deepEqual(p.device.sentText(), ["detector radio ble\n"]);
  assert.match(p.els.detRadioNote.textContent, /Switching to BLE/);
  await p.feed(status({ radio: verdict(true, false) }) + "\n");   // poll sent before the swap
  assert.equal(activeTab(p, "det"), "ble", "an old status does not bounce the tab back");
  await p.feed('{"ok":true,"cmd":"radio"}\n' + status({ radio: verdict(false, true) }) + "\n");
  assert.equal(activeTab(p, "det"), "ble");
  assert.match(p.els.detRadioNote.textContent, /only BLE is scanning/);
});

test("Detector tabs: a refused swap returns to the running radio and says why", async t => {
  const p = await connected(t);
  await p.feed(status({ radio: verdict(true, false) }) + "\n");
  p.els.detTabBle.onclick(); await tick();
  await p.feed('{"ok":false,"cmd":"radio","error":"not enough memory for that radio"}\n' +
    status({ radio: verdict(true, false) }) + "\n");
  assert.equal(activeTab(p, "det"), "wifi");
  assert.match(p.els.detRadioNote.textContent, /Couldn't switch to BLE: not enough memory.*Still scanning WiFi/);
  // Firmware from before this feature answers with its usage line instead.
  p.els.detTabBle.onclick(); await tick();
  await p.feed('{"ok":false,"error":"detector start|stop|status|list|clear|"}\n');
  assert.equal(activeTab(p, "det"), "wifi");
  assert.match(p.els.detRadioNote.textContent, /firmware is too old/);
});

test("Detector tabs: the tab follows the board, and Start uses the open tab", async t => {
  const p = await connected(t);
  await p.feed(status({ radio: verdict(false, true) }) + "\n");
  assert.equal(activeTab(p, "det"), "ble", "connecting to a board that is on BLE opens BLE");
  await p.feed(status({ running: false, radio: verdict(false, false) }) + "\n");
  p.device.sent.length = 0;
  await p.els.scanToggle.click(); await tick();
  assert.deepEqual(p.device.sentText(), ["detector start ble\n", "detector list\n"]);
  await p.feed('{"ok":false,"cmd":"start"}\n' + status({ running: false, radio: verdict(false, false) }) + "\n");
  assert.match(p.els.detRadioNote.textContent, /Couldn't start/);
});

test("Signal tabs: one radio swaps with the tab; a mid-swap event is ignored", async t => {
  const p = await connected(t);
  p.api.showTab("Signal");
  await p.els.sigToggle.click();
  await p.feed(sigEvent(verdict(true, false)) + "\n");
  p.device.sent.length = 0;
  p.els.sigTabBle.onclick(); await tick();
  assert.deepEqual(p.device.sentText(), ["tool set radio ble\n"]);
  await p.feed(sigEvent(verdict(false, false)) + "\n");
  assert.equal(activeTab(p, "sig"), "ble");
  await p.feed(sigEvent(verdict(false, true)) + "\n");
  assert.equal(p.els.sigBlePane.hidden, false);
  assert.equal(p.els.sigWifiPane.hidden, true);
  assert.equal(p.els.sigWifiCount.textContent, "off");
  assert.match(p.els.sigRadioNote.textContent, /only BLE is scanning/);
  // refused: back to the radio that is on
  p.els.sigTabWifi.onclick(); await tick();
  await p.feed('{"ok":false,"cmd":"tool.set","error":"wifi bring-up failed"}\n');
  assert.equal(activeTab(p, "sig"), "ble");
  assert.match(p.els.sigRadioNote.textContent, /Couldn't switch to WiFi: wifi bring-up failed/);
});

test("Signal tab: Stop resets the button from the board's reply (no stop event)", async t => {
  const p = await connected(t);
  p.api.showTab("Signal");
  await p.els.sigToggle.click();
  await p.feed('{"ok":true,"cmd":"tool.start","tool":"signal","running":true}\n' +
    sigEvent(verdict(true, true)) + "\n");
  assert.match(p.els.sigToggle.textContent, /Stop/);
  await p.els.sigToggle.click();
  await p.feed('{"ok":true,"cmd":"tool.stop","tool":"none","running":false,"stopped":"signal"}\n');
  assert.match(p.els.sigToggle.textContent, /Start/);
});

test("Signal tab: a different tool starting stops the signal monitor (arbitration)", async t => {
  const p = loadPage(t);
  await p.els.connect.click(); await tick();
  p.api.showTab("Signal");
  await p.els.sigToggle.click();
  p.api.handleLine(JSON.stringify({ ev: "tool", tool: "signal", running: true, scanning: true,
    wifi: [], ble: [] }));
  assert.match(p.els.sigToggle.textContent, /Stop/);
  // sniffer engine takes the radio
  p.api.handleLine(JSON.stringify({ ev: "tool", tool: "sniffer", running: true, packets: 3 }));
  assert.match(p.els.sigToggle.textContent, /Start/, "signal toggle resets when another tool runs");
});

test("Signal tab: locking a signal charts it over time (history + legend)", async t => {
  const p = loadPage(t);
  await p.els.connect.click(); await tick();
  p.api.showTab("Signal");
  await p.els.sigToggle.click();
  const mac = "AA:AA:AA:AA:AA:AA";
  p.api.handleLine(JSON.stringify({ ev: "tool", tool: "signal", running: true, scanning: true,
    wifi: [{ mac, ssid: "Watched", ch: 6, rssi: -55, age: 10 }], ble: [] }));
  p.els.sigWifiList.children[0].onclick();   // lock it
  // locking pins the MAC on the board so it's always streamed (chart never gaps)
  assert.ok(p.device.sentText().includes(`tool set pins ${mac}\n`), "locking pins the MAC on the board");
  // next tick supplies a fresh RSSI sample for the locked signal
  p.api.handleLine(JSON.stringify({ ev: "tool", tool: "signal", running: true, scanning: true,
    wifi: [{ mac, ssid: "Watched", ch: 6, rssi: -50, age: 5 }], ble: [] }));
  assert.ok(p.api.sigHistory.has(mac), "locked signal is tracked in the graph history");
  assert.ok(p.api.sigHistory.get(mac).length >= 1, "history has samples");
  assert.match(p.els.sigLegend.textContent, /Watched/, "legend names the locked signal");
  // unlocking drops it from the history and unpins it on the board
  p.els.sigWifiList.children[0].onclick();
  assert.ok(!p.api.sigHistory.has(mac), "unlocked signal is dropped from the graph");
  assert.ok(p.device.sentText().includes("tool set pins none\n"), "unlocking last lock unpins on the board");
});

test("Detector: type filter hides a category from the list but keeps logging", async t => {
  const p = await connected(t);
  p.api.handleLine(JSON.stringify({ ev: "detect", mac: "AA:BB:CC:DD:EE:01", type: "FLOCK",
    conf: "high", rssi: -50, ble: false, ch: 6, name: "", vendor: "Flock Safety", seen: 1 }));
  p.api.handleLine(JSON.stringify({ ev: "detect", mac: "AA:BB:CC:DD:EE:02", type: "AIRTAG",
    conf: "med", rssi: -60, ble: true, name: "Tag", vendor: "Apple", seen: 1 }));
  const types = () => p.els.rows.children.map(r => r.children[0].querySelector("b").textContent);
  const onTab = tab => { p.els[tab].onclick(); return types(); };
  assert.deepEqual([...onTab("detTabWifi")], ["FLOCK"]);
  assert.deepEqual([...onTab("detTabBle")], ["AIRTAG"], "both shown by default, each on its tab");
  p.api.catShown.Tags = false; p.api.render();
  assert.match(p.els.rows.innerHTML, /All 1 detection\(s\) hidden/, "Tags hidden from the list");
  assert.equal(p.els.detBleCount.textContent, "0", "and from the tab's count");
  assert.deepEqual([...onTab("detTabWifi")], ["FLOCK"], "Flock still shown");
  assert.equal(p.api.detections.size, 2, "everything is still logged (filter is display-only)");
});

test("Detector: Networks/Computers are opt-in chips that toggle board reporting", async t => {
  const p = await connected(t);
  // new categories exist and start OFF (so they don't flood the surveillance list)
  assert.equal(p.api.typeToCat("NETWORK"), "Networks");
  assert.equal(p.api.typeToCat("COMPUTER"), "Computers");
  assert.equal(p.api.catShown.Networks, false, "Networks off by default");
  assert.equal(p.api.catShown.Computers, false, "Computers off by default");

  // a NETWORK detection is logged but hidden while the chip is off
  p.api.handleLine(JSON.stringify({ ev: "detect", mac: "A0:91:A2:11:22:33", type: "NETWORK",
    conf: "high", rssi: -55, ble: false, ch: 6, name: "HomeWiFi", vendor: "Netgear", seen: 1 }));
  p.els.detTabWifi.onclick();
  assert.match(p.els.rows.innerHTML, /All 1 detection\(s\) hidden/, "NETWORK hidden while the chip is off");

  const chip = c => p.els.typeFilters.children.find(x => x.id === "catchip_" + c);
  const types = () => p.els.rows.children.map(r => r.children[0].querySelector("b").textContent);

  // turning the chip on tells the board to report networks AND reveals the row
  p.device.sent.length = 0;
  chip("Networks").onclick();
  assert.deepEqual(p.device.sentText(), ["detector report networks on\n"], "chip on → board reports networks");
  assert.equal(p.api.catShown.Networks, true);
  assert.deepEqual([...types()], ["NETWORK"], "NETWORK now shown");

  // turning it off tells the board to stop
  p.device.sent.length = 0;
  chip("Networks").onclick();
  assert.deepEqual(p.device.sentText(), ["detector report networks off\n"]);

  // a detector status syncs the chips to the board state without echoing a command
  p.device.sent.length = 0;
  p.api.handleLine(JSON.stringify({ running: true, filter: "med", reportNetworks: false, reportComputers: true,
    radio: { wifiUp: true, bleUp: true, canRun: "both", owner: "detector", reason: "ok" } }));
  assert.equal(p.api.catShown.Computers, true, "status reportComputers=true syncs the chip on");
  assert.equal(p.device.sentText().filter(x => /detector report/.test(x)).length, 0, "status sync is silent");
});

test("Detector: alert rules match by category and minimum confidence", async t => {
  const p = await connected(t);
  p.api.alertRules.length = 0;
  p.api.alertRules.push({ cat: "Flock", minConf: "low" });
  assert.equal(p.api.typeToCat("FLOCK"), "Flock");
  assert.ok(p.api.matchesAlertRules({ type: "FLOCK", conf: "low" }), "flock low matches flock·low");
  assert.ok(p.api.matchesAlertRules({ type: "FLOCK", conf: "high" }), "flock high matches flock·low");
  assert.ok(!p.api.matchesAlertRules({ type: "AIRTAG", conf: "high" }), "airtag ignored by a flock rule");
  p.api.alertRules.length = 0;
  p.api.alertRules.push({ cat: "Any", minConf: "high" });
  assert.ok(p.api.matchesAlertRules({ type: "DRONE", conf: "high" }), "any·high fires on high");
  assert.ok(!p.api.matchesAlertRules({ type: "DRONE", conf: "med" }), "any·high ignores med");
});

test("connect: selectConfiguration(1) only when configuration is null", async t => {
  const p = loadPage(t, { device: new MockDevice({ configuration: null }) });
  await p.els.connect.click(); await tick();
  assert.deepEqual(p.device.calls.slice(0, 4),
    ["open", "selectConfiguration:1", "claim:0", "claim:1"]);
});

test("connect: no CDC control interface still connects, no control transfers", async t => {
  const p = loadPage(t, { device: new MockDevice({ interfaces: cdcInterfaces(false) }) });
  await p.els.connect.click(); await tick();
  assert.equal(p.els.conn.textContent, "connected via WebUSB");
  assert.equal(p.device.control.length, 0);
  assert.deepEqual(p.device.sentText(), ["detector stream on\n", "detector status\n",
    "menu stream on\n", "menu get\n", "sys info\n"]);
});

test("connect: no CDC data interface -> error, UI stays disabled", async t => {
  const p = loadPage(t, { device: new MockDevice({ interfaces: [
    { interfaceNumber: 0, alternates: [{ interfaceClass: 0x02, endpoints: [] }] }] }) });
  await p.els.connect.click(); await tick();
  assert.match(p.logText(), /connect failed: No CDC-ACM data interface/);
  assert.equal(p.els.scanToggle.disabled, true);
  assert.equal(p.api.device, null);
});

test("connect: picker cancel -> cancelled logged, UI disabled", async t => {
  const p = loadPage(t, { rejectPicker: new Error("No device selected") });
  await p.els.connect.click(); await tick();
  assert.match(p.logText(), /connect cancelled \(WebUSB picker\)/);
  assert.equal(p.els.conn.textContent, "not connected");
});

test("connect: no transport available -> clear error, no throw", async t => {
  const p = loadPage(t, { usb: false, serial: false });
  await p.els.connect.click(); await tick();
  assert.match(p.logText(), /Web Serial unavailable/);
  assert.match(p.logText(), /WebUSB unavailable/);
  assert.match(p.logText(), /Firefox\/Safari are unsupported/);
  assert.equal(p.els.conn.textContent, "not connected");
});

test("disconnect event resets UI; other device's disconnect ignored", async t => {
  const p = await connected(t);
  p.listeners.disconnect({ device: new MockDevice() });
  assert.equal(p.els.conn.textContent, "connected via WebUSB");
  p.listeners.disconnect({ device: p.device });
  await tick();
  assert.equal(p.els.conn.textContent, "not connected");
  assert.equal(p.els.scanToggle.disabled, true);
  assert.match(p.logText(), /device disconnected/);
});

test("read error breaks loop and disables UI", async t => {
  const p = await connected(t);
  p.device._readError = new Error("device gone");
  p.device.push(det() + "\n");        // wakes pending read; next read fails
  await tick();
  assert.match(p.logText(), /read error: device gone/);
  assert.equal(p.els.scanToggle.disabled, true);
});

// ---------- Web Serial (PC) + transport selection ----------
const UA_WINDOWS = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/140 Safari/537.36";
const UA_ANDROID = "Mozilla/5.0 (Linux; Android 16; OnePlus 13R) AppleWebKit/537.36 Chrome/140 Mobile Safari/537.36";
const pickerCancel = () => Object.assign(new Error("No port selected by the user."),
  { name: "NotFoundError" });

test("desktop Auto prefers Web Serial: VID filter, 115200 8N1, DTR/RTS once, probes", async t => {
  const p = loadPage(t, { serial: true, userAgent: UA_WINDOWS });
  assert.deepEqual([...p.api.transportCandidates()], ["webserial", "webusb"]);
  assert.match(p.els.transportHint.textContent, /Auto → Web Serial on PC/);
  await p.els.connect.click(); await tick();
  assert.deepEqual(JSON.parse(JSON.stringify(p.serialPickerCalls)),
    [{ filters: [{ usbVendorId: 0x303A }] }]);
  assert.equal(p.pickerCalls.length, 0, "WebUSB picker not used");
  assert.deepEqual(JSON.parse(JSON.stringify(p.port.openOpts)),
    { baudRate: 115200, dataBits: 8, stopBits: 1, parity: "none", flowControl: "none" });
  assert.deepEqual(JSON.parse(JSON.stringify(p.port.signals)),
    [{ dataTerminalReady: true, requestToSend: true }]);
  assert.deepEqual(p.port.sentText(), ["detector stream on\n", "detector status\n",
    "menu stream on\n", "menu get\n", "sys info\n"]);
  assert.equal(p.api.transportKind, "webserial");
  assert.equal(p.els.conn.textContent, "connected via Web Serial");
  assert.equal(p.els.transport.disabled, true);
  assert.match(p.logText(), /connected via Web Serial: VID=303a PID=1001/);
  // commands go out the serial writer, byte-exact
  p.port.sent.length = 0;
  await p.els.scanToggle.click(); await tick();
  assert.deepEqual(p.port.sentText(), ["detector start wifi\n", "detector list\n"]);
});

test("Web Serial reads: fragmented packets + split UTF-8 reassemble", async t => {
  const p = loadPage(t, { serial: true, userAgent: UA_WINDOWS });
  await p.els.connect.click(); await tick();
  const buf = Buffer.from(det({ name: "cam é📷" }) + "\r\n");
  for (const b of buf) p.port.push(Buffer.from([b]));
  await tick();
  assert.equal(p.api.detections.size, 1);
  assert.match(p.els.rows.children[0].children[3].textContent, /cam é📷/);
  await p.feedSerial(status() + "\n");
  assert.equal(p.els.scanToggle.textContent, "■ Stop");
});

test("Android Auto prefers WebUSB, never Web Serial first", async t => {
  const p = loadPage(t, { serial: true, userAgent: UA_ANDROID });
  assert.equal(p.api.isAndroidPlatform(), true);
  assert.deepEqual([...p.api.transportCandidates()], ["webusb", "webserial"]);
  assert.match(p.els.transportHint.textContent, /Auto → WebUSB on Android/);
  await p.els.connect.click(); await tick();
  assert.equal(p.pickerCalls.length, 1);
  assert.equal(p.serialPickerCalls.length, 0);
  assert.equal(p.api.transportKind, "webusb");
  assert.equal(p.els.conn.textContent, "connected via WebUSB");
});

test("explicit transport selector is honored on both platforms", async t => {
  const pc = loadPage(t, { serial: true, userAgent: UA_WINDOWS, transport: "webusb" });
  await pc.els.connect.click(); await tick();
  assert.equal(pc.api.transportKind, "webusb");
  assert.equal(pc.serialPickerCalls.length, 0);

  const phone = loadPage(t, { serial: true, userAgent: UA_ANDROID, transport: "webserial" });
  await phone.els.connect.click(); await tick();
  assert.equal(phone.api.transportKind, "webserial");
  assert.equal(phone.pickerCalls.length, 0);
});

test("connectAll on PC: serial picker without VID filter", async t => {
  const p = loadPage(t, { serial: true, userAgent: UA_WINDOWS });
  await p.els.connectAll.click(); await tick();
  assert.deepEqual(JSON.parse(JSON.stringify(p.serialPickerCalls)), [{}]);
  assert.equal(p.els.conn.textContent, "connected via Web Serial");
});

test("desktop fallback: Web Serial open fails -> WebUSB connects", async t => {
  const port = new MockSerialPort({ openError: new Error("port busy") });
  const p = loadPage(t, { serial: true, port, userAgent: UA_WINDOWS });
  await p.els.connect.click(); await tick();
  assert.match(p.logText(), /Web Serial connect failed: port busy/);
  assert.match(p.logText(), /falling back to WebUSB/);
  assert.equal(p.api.transportKind, "webusb");
  assert.equal(p.els.conn.textContent, "connected via WebUSB");
  assert.equal(port.closed, true, "failed port closed before fallback");
});

test("Android fallback: WebUSB claim fails -> Web Serial tried with warning", async t => {
  const device = new MockDevice({ interfaces: [
    { interfaceNumber: 0, alternates: [{ interfaceClass: 0x02, endpoints: [] }] }] });
  const p = loadPage(t, { serial: true, device, userAgent: UA_ANDROID });
  await p.els.connect.click(); await tick();
  assert.match(p.logText(), /WebUSB connect failed: No CDC-ACM data interface/);
  assert.match(p.logText(), /falling back to Web Serial — note: Android's serial picker only lists Bluetooth/);
  assert.equal(p.api.transportKind, "webserial");
});

test("picker cancel does not fall back to the other transport", async t => {
  const p = loadPage(t, { serial: true, userAgent: UA_WINDOWS,
                          rejectSerialPicker: pickerCancel() });
  await p.els.connect.click(); await tick();
  assert.equal(p.pickerCalls.length, 0, "no surprise second picker");
  assert.match(p.logText(), /connect cancelled \(Web Serial picker\)/);
  assert.equal(p.els.conn.textContent, "not connected");
  assert.equal(p.els.transport.disabled, false);
});

test("Web Serial disconnect event cleans up; other port ignored", async t => {
  const p = loadPage(t, { serial: true, userAgent: UA_WINDOWS });
  await p.els.connect.click(); await tick();
  p.serialListeners.disconnect({ target: new MockSerialPort() });
  await tick();
  assert.equal(p.els.conn.textContent, "connected via Web Serial");
  p.serialListeners.disconnect({ target: p.port });
  await tick();
  assert.equal(p.els.conn.textContent, "not connected");
  assert.equal(p.els.scanToggle.disabled, true);
  assert.equal(p.api.serialPort, null);
  assert.equal(p.api.transportKind, null);
  assert.equal(p.port.reader.released, true);
  assert.equal(p.port.writer.released, true);
  assert.equal(p.port.closed, true);
  assert.match(p.logText(), /serial port disconnected/);
});

test("Web Serial read error and stream end both reset UI", async t => {
  const p = loadPage(t, { serial: true, userAgent: UA_WINDOWS });
  await p.els.connect.click(); await tick();
  p.port._readError = new Error("device gone");
  p.port.push(det() + "\n");        // wakes pending read; next read fails
  await tick();
  assert.match(p.logText(), /read error: device gone/);
  assert.equal(p.els.conn.textContent, "not connected");

  const q = loadPage(t, { serial: true, userAgent: UA_WINDOWS });
  await q.els.connect.click(); await tick();
  q.port.pushDone();
  await tick();
  assert.match(q.logText(), /serial port closed/);
  assert.equal(q.els.scanToggle.disabled, true);
});

test("transport selector updates hint copy", async t => {
  const p = loadPage(t, { serial: true, userAgent: UA_WINDOWS });
  p.els.transport.value = "webusb";
  p.els.transport.onchange();
  assert.match(p.els.transportHint.textContent, /Transport: WebUSB/);
  p.els.transport.value = "webserial";
  p.els.transport.onchange();
  assert.match(p.els.transportHint.textContent, /Transport: Web Serial/);
  assert.match(p.els.transportHint.textContent, /Android.*Bluetooth/);
});

// ---------- commands emitted, byte-exact ----------
test("scan toggle: one button starts when stopped, stops when running; clear", async t => {
  const p = await connected(t);
  assert.equal(p.els.start, undefined, "old Start button removed");
  assert.equal(p.els.stop, undefined, "old Stop button removed");
  await p.feed(status({ running: false, mode: "stopped", channel: 0 }) + "\n");
  assert.equal(p.els.scanToggle.textContent, "▶ Start scan");
  assert.doesNotMatch(p.els.scanToggle.className, /state-on/);
  await p.els.scanToggle.click(); await tick();
  assert.deepEqual(p.device.sentText(), ["detector start wifi\n", "detector list\n"]);
  p.device.sent.length = 0;
  await p.feed(status({ running: true }) + "\n");
  assert.equal(p.els.scanToggle.textContent, "■ Stop");
  assert.match(p.els.scanToggle.className, /state-on/);
  assert.match(p.els.scanToggle.getAttribute("data-tip"), /Stop scanning/);
  await p.els.scanToggle.click(); await tick();
  assert.deepEqual(p.device.sentText(), ["detector stop\n"]);
  p.device.sent.length = 0;
  await p.feed(status({ running: false, mode: "stopped", channel: 0 }) + "\n");
  assert.equal(p.els.scanToggle.textContent, "▶ Start scan");
  p.device.sent.length = 0;
  await p.feed(det() + "\n");
  assert.equal(p.els.rows.children.length, 1);
  await p.els.clear.click(); await tick();
  assert.deepEqual(p.device.sentText(), ["detector clear\n"]);
  assert.equal(p.api.detections.size, 0);          // cleared locally at once
  assert.match(p.els.rows.innerHTML, /No detections yet/);
});

test("filter select emits filter+list for each level", async t => {
  const p = await connected(t);
  for (const v of ["high", "med", "low"]) {
    p.device.sent.length = 0;
    await p.els.filter.onchange({ target: { value: v } }); await tick();
    assert.deepEqual(p.device.sentText(), [`detector filter ${v}\n`, "detector list\n"]);
  }
});

test("hunt emits trimmed MAC; empty MAC sends nothing; hunt off resets meter", async t => {
  const p = await connected(t);
  p.els.huntmac.value = "  AA:BB:CC:DD:EE:FF  ";
  p.els.hunt.click(); await tick();
  assert.deepEqual(p.device.sentText(),
    ["detector start wifi\n", "detector hunt AA:BB:CC:DD:EE:FF\n"], "stopped: starts on the open tab");
  await p.feed(status() + "\n");
  p.device.sent.length = 0;
  p.els.hunt.click(); await tick();
  assert.deepEqual(p.device.sentText(), ["detector hunt AA:BB:CC:DD:EE:FF\n"], "already scanning: just hunts");
  p.device.sent.length = 0;
  p.els.huntmac.value = "   ";
  p.els.hunt.click(); await tick();
  assert.deepEqual(p.device.sentText(), []);
  await p.feed(JSON.stringify({ ev: "hunt", mac: "AA:BB:CC:DD:EE:FF", rssi: -50 }) + "\n");
  assert.notEqual(p.els.huntfill.style.width, "0%");
  p.els.huntoff.click(); await tick();
  assert.deepEqual(p.device.sentText(), ["detector hunt off\n"]);
  assert.equal(p.els.huntfill.style.width, "0%");
  assert.equal(p.els.huntval.textContent, "—");
});

test("tapping a row hunts that MAC", async t => {
  const p = await connected(t);
  await p.feed(status() + "\n" + det() + "\n");
  p.els.rows.children[0].onclick(); await tick();
  assert.equal(p.els.huntmac.value, "AA:BB:CC:DD:EE:FF");
  assert.deepEqual(p.device.sentText(), ["detector hunt AA:BB:CC:DD:EE:FF\n"]);
});

// ---------- line parsing / fragmentation ----------
test("fragmented USB packets: byte-by-byte line reassembles", async t => {
  const p = await connected(t);
  const line = Buffer.from(det() + "\r\n");        // firmware println = CRLF
  for (const b of line) p.device.push(Buffer.from([b]));
  await tick();
  assert.equal(p.api.detections.size, 1);
  assert.equal(p.els.rows.children.length, 1);
});

test("fragmented mid-UTF8 character in name survives (stream decoder)", async t => {
  const p = await connected(t);
  const buf = Buffer.from(det({ name: "cam é📷" }) + "\n");
  const cut = buf.indexOf(0xC3) + 1;               // inside the é sequence
  await p.feed(buf.subarray(0, cut));
  assert.equal(p.api.detections.size, 0);          // no newline yet
  await p.feed(buf.subarray(cut));
  assert.equal(p.api.detections.size, 1);
  assert.match(p.els.rows.children[0].children[3].textContent, /cam é📷/);
});

test("multiple lines in one packet; partial line held until newline", async t => {
  const p = await connected(t);
  await p.feed(det() + "\n" + det({ mac: "00:11:22:33:44:55", type: "AXON" }) + "\n" + '{"ev":"hu');
  assert.equal(p.api.detections.size, 2);
  await p.feed('nt","mac":"AA:BB:CC:DD:EE:FF","rssi":-40}\n');
  assert.equal(p.els.huntval.textContent, "AA:BB:CC:DD:EE:FF  -40 dBm");
});

test("non-JSON noise and blank lines ignored (but logged)", async t => {
  const p = await connected(t);
  await p.feed("[detector] BLE scan failed to start\n\nERROR: unknown\n" + det() + "\n");
  assert.equal(p.api.detections.size, 1);
  assert.match(p.logText(), /BLE scan failed/);
});

test("empty USB packets are skipped, loop keeps reading", async t => {
  const p = await connected(t);
  await p.feed(Buffer.alloc(0));
  await p.feed(det() + "\n");
  assert.equal(p.api.detections.size, 1);
});

// ---------- detection model ----------
test("dedupe by mac+type: repeat detect updates in place", async t => {
  const p = await connected(t);
  await p.feed(det() + "\n");
  await p.feed(det({ rssi: -45, seen: 9 }) + "\n");
  assert.equal(p.api.detections.size, 1);
  assert.equal(p.els.rows.children.length, 1);
  assert.match(p.els.rows.children[0].innerHTML, /-45 dBm/);
  assert.match(p.els.rows.children[0].innerHTML, /9×/);
  await p.feed(det({ type: "CAMERA" }) + "\n");    // same MAC, other type
  assert.equal(p.api.detections.size, 2);
});

test("lost removes only the matching mac+type", async t => {
  const p = await connected(t);
  await p.feed(det() + "\n" + det({ type: "CAMERA" }) + "\n");
  await p.feed(det({ ev: "lost" }) + "\n");
  assert.equal(p.api.detections.size, 1);
  assert.equal([...p.api.detections.values()][0].type, "CAMERA");
  await p.feed(det({ ev: "lost", type: "CAMERA" }) + "\n");
  assert.match(p.els.rows.innerHTML, /No detections yet/);
});

test("list response replaces model wholesale and sorts by ageMs", async t => {
  const p = await connected(t);
  await p.feed(det() + "\n");
  const list = JSON.stringify({ detections: [
    JSON.parse(det({ mac: "00:00:00:00:00:01", type: "AXON", ageMs: 5000 })),
    JSON.parse(det({ mac: "00:00:00:00:00:02", type: "RAVEN", ageMs: 100 })),
  ] });
  await p.feed(list + "\n");
  assert.equal(p.api.detections.size, 2);          // old FLOCK gone
  assert.equal(p.els.rows.children[0].children[0].querySelector("b").textContent, "RAVEN");
  assert.equal(p.els.rows.children[1].children[0].querySelector("b").textContent, "AXON");
});

test("confidence filter is firmware-side: page shows whatever list returns", async t => {
  const p = await connected(t);
  await p.els.filter.onchange({ target: { value: "high" } }); await tick();
  await p.feed(JSON.stringify({ detections: [JSON.parse(det({ conf: "high" }))] }) + "\n");
  assert.equal(p.els.rows.children.length, 1);
  assert.match(p.els.rows.children[0].innerHTML, /badge high/);
  // Characterization: a below-filter detect event, if one ever arrived,
  // would still render -- the page does no client-side filtering.
  await p.feed(det({ mac: "00:00:00:00:00:07", conf: "low", type: "CAMERA" }) + "\n");
  assert.equal(p.api.detections.size, 2);
});

test("render: BLE vs channel, badge, name/vendor, seen default", async t => {
  const p = await connected(t);
  const noSeen = JSON.parse(det({ ble: true, ch: 0, conf: "med", name: "", vendor: "Apple" }));
  delete noSeen.seen;
  await p.feed(JSON.stringify(noSeen) + "\n");
  p.els.detTabBle.onclick();
  const row = p.els.rows.children[0];
  assert.match(row.getAttribute("data-tip"), /Tap to hunt AA:BB:CC:DD:EE:FF/);
  assert.match(row.innerHTML, /BLE/);
  assert.match(row.innerHTML, /badge med">med</);
  assert.match(row.innerHTML, /1×/);
  assert.equal(row.children[3].textContent, "Apple");
  await p.feed(det({ mac: "00:00:00:00:00:08", ch: 11 }) + "\n");
  p.els.detTabWifi.onclick();
  assert.ok(p.els.rows.children.some(r => /ch11/.test(r.innerHTML)));
});

test("render: name/vendor/type go through textContent, not innerHTML", async t => {
  const p = await connected(t);
  await p.feed(det({ name: "<img src=x onerror=alert(1)>", vendor: "" }) + "\n");
  const row = p.els.rows.children[0];
  assert.equal(row.children[3].textContent, "<img src=x onerror=alert(1)>");
  assert.doesNotMatch(row.innerHTML, /<img/);
});


test("render: Remote ID drone detail, map links, history export fields", async t => {
  const p = await connected(t);
  const rid = { source:"ble", id:"1581F5FKD229400QZ0F7", idType:1, uaType:2,
    selfId:"<b>survey</b>", operatorId:"FA3OPERATOR1", status:2,
    lat:40.7484405, lon:-73.9856644, altM:118, heightM:61.5, speedMs:6.25,
    vspeedMs:-1.5, headingDeg:215, opLocType:1, opLat:40.7479,
    opLon:-73.9862, opAltM:12.5 };
  await p.feed(det({ type:"DRONE", ble:true, ch:0, name:rid.id,
                     vendor:"RemoteID", rid }) + "\n");
  p.els.detTabBle.onclick();
  const cell = p.els.rows.children[0].children[3];
  assert.match(cell.textContent, /ID 1581F5FKD229400QZ0F7 · ble/);
  assert.match(cell.textContent, /Drone 40\.748441, -73\.985664/);
  assert.match(cell.textContent, /alt 118 m/);
  assert.match(cell.textContent, /6\.3 m\/s/);
  assert.match(cell.textContent, /hdg 215°/);
  assert.match(cell.textContent, /airborne/);
  assert.match(cell.textContent, /Operator 40\.747900, -73\.986200/);
  assert.match(cell.textContent, /Operator ID FA3OPERATOR1/);
  assert.doesNotMatch(cell.innerHTML, /<b>survey/, "selfId is text, not HTML");
  const links = [];
  (function walk(e) { if (String(e.tagName).toLowerCase() === "a") links.push(e);
                      for (const c of e.children || []) walk(c); })(cell);
  assert.equal(links.length, 2);
  assert.match(links[0].href, /google\.com\/maps\?q=40\.7484405,-73\.9856644/);
  assert.match(links[1].href, /q=40\.7479,-73\.9862/);
  // History record + exports carry the Remote ID fields.
  const rec = p.api.history[p.api.history.length - 1];
  assert.equal(rec.ridId, rid.id);
  assert.equal(rec.ridLat, rid.lat);
  assert.equal(rec.ridOpLon, rid.opLon);
  await p.els.exportCsv.click(); await tick();
  const csv = p.downloads[p.downloads.length - 1].parts[0];
  assert.match(csv, /ridId,ridSource,ridLat/);
  assert.match(csv, /1581F5FKD229400QZ0F7/);
  await p.els.exportJson.click(); await tick();
  const json = JSON.parse(p.downloads[p.downloads.length - 1].parts[0]);
  assert.equal(json[json.length - 1].rid.operatorId, "FA3OPERATOR1");
});

test("demo: Remote ID drone appears with moving track updates", async t => {
  const p = await demoPage(t);
  p.api.demoTick(14000); await tick();   // drone spawns at 13 s
  const drone = [...p.api.detections.values()].find(d => d.type === "DRONE");
  assert.ok(drone && drone.rid, "demo drone carries rid");
  assert.equal(drone.rid.id, "1581F5FKD229400QZ0F7");
  const lat0 = drone.rid.lat;
  const hist0 = p.api.history.filter(r => r.type === "DRONE").length;
  p.api.demoTick(5000); await tick();    // ~1 Hz enriched updates
  const drone2 = [...p.api.detections.values()].find(d => d.type === "DRONE");
  assert.notEqual(drone2.rid.lat, lat0, "track moves");
  assert.ok(p.api.history.filter(r => r.type === "DRONE").length > hist0);
  p.els.detTabBle.onclick();
  const row = p.els.rows.children.find(r => r.children[0].querySelector("b").textContent === "DRONE");
  assert.match(row.children[3].textContent, /Operator 40\.747900/);
});

// ---------- hunt meter + status ----------
test("hunt meter maps -100..-30 dBm to 0..100% and clamps", async t => {
  const p = await connected(t);
  const cases = [[-100, "0%"], [-65, "50%"], [-30, "100%"], [-127, "0%"], [0, "100%"]];
  for (const [rssi, want] of cases) {
    await p.feed(JSON.stringify({ ev: "hunt", mac: "AA:BB:CC:DD:EE:FF", rssi }) + "\n");
    assert.equal(p.els.huntfill.style.width, want, `rssi ${rssi}`);
    assert.equal(p.els.huntval.textContent, `AA:BB:CC:DD:EE:FF  ${rssi} dBm`);
  }
});

test("status updates scan state and filter from the board", async t => {
  const p = await connected(t);
  await p.feed(status() + "\n");                     // running:true, filter med
  assert.equal(p.els.scanToggle.textContent, "■ Stop");
  assert.equal(p.els.filter.value, "med");
  await p.feed(status({ running: false, mode: "stopped", channel: 0, count: 0 }) + "\n");
  assert.equal(p.els.scanToggle.textContent, "▶ Start scan");
});

// ---------- characterization of known page bugs (see README) ----------
test("ok-replies trigger status refresh (state never stale)", async t => {
  const p = await connected(t);
  const before = p.device.sentText().length;
  await p.feed('{"ok":true,"cmd":"stop"}\n');
  assert.ok(p.device.sentText().slice(before).includes("detector status\n"));
});

test("filter select synced from board status", async t => {
  const p = await connected(t);
  await p.feed(status({ filter: "high" }) + "\n");
  assert.equal(p.els.filter.value, "high");
});

test("connectAll disabled while connected", async t => {
  const p = await connected(t);
  assert.equal(p.els.connect.disabled, true);
  assert.equal(p.els.connectAll.disabled, true);
});

// ---------- demo mode (simulated board, no hardware) ----------
async function demoPage(t, opts) {
  const p = loadPage(t, opts);
  await p.els.demo.click(); await tick();
  return p;
}

test("demo: button starts sim, banner once, scan auto-starts", async t => {
  const p = await demoPage(t);
  assert.ok(p.api.demoBoard);
  assert.equal(p.els.demobanner.style.display, "block");
  assert.equal(p.els.conn.textContent, "simulated board", "demo stated once (banner)");
  assert.equal(p.els.demo.textContent, "Exit demo");
  assert.equal(p.els.connect.disabled, true);
  assert.equal(p.els.scanToggle.disabled, false);
  assert.match(p.logText(), /DEMO MODE: simulated board/);
  assert.equal(p.els.scanToggle.textContent, "■ Stop");
});

test("demo: ?demo=1 auto-starts", async t => {
  const p = loadPage(t, { search: "?demo=1" });
  await tick();
  assert.ok(p.api.demoBoard);
  assert.equal(p.els.demobanner.style.display, "block");
});

test("demo: detections stream in over time through handleLine, med filter hides low", async t => {
  const p = await demoPage(t);
  p.api.demoTick(20000); await tick();   // whole scenario has appeared
  const types = [...p.api.detections.values()].map(d => d.type);
  for (const want of ["FLOCK", "AIRTAG", "META", "TILE", "AXON", "DEAUTH", "EVIL TWIN", "RING", "DRONE"])
    assert.ok(types.includes(want), want);
  assert.ok(!types.includes("SKIMMER"), "low-conf hidden at med filter");
  assert.ok(!types.includes("CAMERA"), "low-conf hidden at med filter");
  const wifiRows = p.els.rows.children.length;
  p.els.detTabBle.onclick();
  assert.ok(wifiRows > 0 && p.els.rows.children.length > 0);
  assert.equal(wifiRows + p.els.rows.children.length, types.length, "every detection is on one tab");
  assert.match(p.logText(), /"ev":"detect".*"type":"FLOCK".*"conf":"high"/);
});

test("demo: filter low reveals skimmer/camera via list; high narrows", async t => {
  const p = await demoPage(t);
  p.api.demoTick(20000); await tick();
  await p.els.filter.onchange({ target: { value: "low" } }); await tick();
  let types = [...p.api.detections.values()].map(d => d.type);
  assert.ok(types.includes("SKIMMER") && types.includes("CAMERA"));
  assert.equal(types.length, 11);
  await p.els.filter.onchange({ target: { value: "high" } }); await tick();
  types = [...p.api.detections.values()].map(d => d.type).sort();
  assert.deepEqual(types, ["AXON", "DEAUTH", "DRONE", "EVIL TWIN", "FLOCK"]);
});

test("demo: hunt produces ~4Hz RSSI updates; hunt off stops them", async t => {
  const p = await demoPage(t);
  p.api.demoTick(2000); await tick();    // FLOCK present
  p.els.huntmac.value = "B8:27:EB:11:22:33";
  p.els.hunt.click(); await tick();
  const before = (p.logText().match(/"ev":"hunt"/g) || []).length;
  p.api.demoTick(1000); await tick();    // 4 ticks of 250 ms
  const after = (p.logText().match(/"ev":"hunt"/g) || []).length;
  assert.equal(after - before, 4);
  assert.match(p.els.huntval.textContent, /^B8:27:EB:11:22:33 {2}-\d+ dBm$/);
  p.els.huntoff.click(); await tick();
  p.api.demoTick(1000); await tick();
  assert.equal((p.logText().match(/"ev":"hunt"/g) || []).length, after);
});

test("demo: stop halts events; list still returns current set; start resumes", async t => {
  const p = await demoPage(t);
  p.api.demoTick(5000); await tick();
  const sizeAtStop = p.api.detections.size;
  await p.els.scanToggle.click(); await tick();
  assert.equal(p.els.scanToggle.textContent, "▶ Start scan");
  p.api.demoTick(60000); await tick();   // no spawns/expiry while stopped
  assert.equal(p.api.detections.size, sizeAtStop);
  await p.els.scanToggle.click(); await tick();
  assert.equal(p.els.scanToggle.textContent, "■ Stop");
  p.api.demoTick(20000); await tick();
  assert.ok(p.api.detections.size > sizeAtStop, "new detections after resume");
});

test("demo: detections expire with lost events and later reappear", async t => {
  const p = await demoPage(t);
  p.api.demoTick(20000); await tick();
  assert.ok([...p.api.detections.values()].some(d => d.type === "DEAUTH"));
  p.api.demoTick(25000); await tick();   // DEAUTH life ends ~37.5s
  assert.ok(![...p.api.detections.values()].some(d => d.type === "DEAUTH"));
  assert.match(p.logText(), /"ev":"lost".*"type":"DEAUTH"/);
});

test("demo: clear empties, board re-detects", async t => {
  const p = await demoPage(t);
  p.api.demoTick(10000); await tick();
  assert.ok(p.api.detections.size > 0);
  await p.els.clear.click(); await tick();
  assert.equal(p.api.detections.size, 0);
  p.api.demoTick(2000); await tick();
  assert.ok(p.api.detections.size > 0, "re-detected after clear");
});

test("demo: exit resets UI; demo unavailable while USB connected", async t => {
  const p = await demoPage(t);
  p.api.demoTick(5000); await tick();
  await p.els.demo.click(); await tick();   // Exit demo
  assert.equal(p.api.demoBoard, null);
  assert.equal(p.els.demobanner.style.display, "none");
  assert.equal(p.els.conn.textContent, "not connected");
  assert.equal(p.els.scanToggle.disabled, true);
  assert.equal(p.api.detections.size, 0);
  const q = await connected(t);
  assert.equal(q.els.demo.disabled, true);
  await q.els.demo.click(); await tick();
  assert.equal(q.api.demoBoard, null);
});

// ---------- Phase 2: tabs / navigator / files / system / terminal / offload ----------
test("tabs: Detector/WiFi/Bluetooth/RF/System/Terminal, no Navigator/Files tabs", async t => {
  for (const tab of ["Detector", "WiFi", "Bluetooth", "RF", "System", "Terminal"]) {
    assert.ok(html.includes('id="tab' + tab + '"'), tab);
    assert.ok(html.includes('id="panel' + tab + '"'), tab);
  }
  assert.ok(!html.includes('id="tabNavigator"'));
  assert.ok(!html.includes('id="panelNavigator"'));
  assert.ok(!html.includes('id="tabFiles"'));
  assert.ok(!html.includes('id="panelFiles"'));
  assert.ok(html.includes('id="filesSection"'), "files folded into System");
  const sysSection = html.slice(html.indexOf('id="panelSystem"'),
    html.indexOf('id="panelTerminal"'));
  assert.ok(sysSection.includes('id="filesSection"'));
  const p = await demoPage(t);
  await p.els.tabWiFi.click(); await tick();
  assert.equal(p.els.panelWiFi.className, "panel active");
  assert.equal(p.els.navCard.parent, p.els.catSlotWiFi, "card moves into WiFi tab");
  assert.equal(p.api.menuSnap.title, "WiFi", "tab navigates board to WiFi root");
  await p.els.tabBluetooth.click(); await tick();
  assert.equal(p.els.navCard.parent, p.els.catSlotBluetooth);
  assert.equal(p.api.menuSnap.title, "Bluetooth");
  await p.els.tabRF.click(); await tick();
  assert.equal(p.els.navCard.parent, p.els.catSlotRF);
  assert.equal(p.api.menuSnap.title, "Radio Frequency");
  await p.els.tabSystem.click(); await tick();
  assert.match(p.logText(), /> sys info/);
  assert.match(p.logText(), /> files list littlefs/);
  await p.els.tabTerminal.click(); await tick();
  assert.equal(p.els.panelTerminal.className, "panel active");
});

test("demo WiFi tab: menu renders without Detector, Sniffer panel, back/home", async t => {
  const p = await demoPage(t);
  await p.els.tabWiFi.click(); await tick();
  assert.equal(p.api.menuSnap.title, "WiFi");
  const labels = p.els.menuList.children.map(b => b.textContent);
  assert.ok(!labels.some(l => /Detector/.test(l)), "Detector hidden (own tab): " + labels.join());
  assert.ok(!labels.some(l => /Config|Main Menu/.test(l)), "Config/Main Menu hidden: " + labels.join());
  const tap = async label => {
    const b = p.els.menuList.children.find(x => x.textContent.includes(label));
    assert.ok(b, label); await b.click(); await tick();
  };
  assert.equal(p.api.demoBoard.running, true, "detector scan auto-started");
  await tap("Sniffer");
  assert.equal(p.api.menuSnap.running, "Sniffer");
  assert.equal(p.els.menuState.textContent, "▶ running");
  assert.equal(p.api.demoBoard.running, false, "arbitration stopped detector");
  await p.els.scanToggle.click(); await tick();
  assert.match(p.logText(), /tool running: Sniffer/);
  await p.els.navBack.click(); await tick();
  assert.equal(p.api.menuSnap.title, "WiFi", "Back exits tool to the category root");
  // Back at the category root auto-recovers into the category instead of
  // stranding the raw Main Menu in the tab (the firmware pops there after a
  // submenu/tool exits). Main-menu label filtering is covered separately.
  await p.els.navBack.click(); await tick();
  assert.equal(p.api.menuSnap.title, "WiFi", "stays in the category, not the raw Main Menu");
  await p.els.navHome.click(); await tick();
  assert.equal(p.api.menuSnap.title, "WiFi", "Home = category root");
});

test("demo files: list/edit/save/upload-path/delete/rename/mkdir, sd unmounted", async t => {
  const p = await demoPage(t);
  await p.els.tabSystem.click(); await tick();
  const names = p.els.fsRows.children.map(r => r.children[0].children[0].textContent);
  assert.ok(names.some(n => n.includes("bruce.conf")), names.join());
  assert.ok(names.some(n => n.includes("scripts")), names.join());
  // open notes.txt in editor via its Edit button
  const notesRow = p.els.fsRows.children.find(r =>
    r.children[0].children[0].textContent.includes("notes.txt"));
  const editBtn = notesRow.children[2].children.find(b => b.textContent === "Edit");
  assert.match(notesRow.children[0].children[0].getAttribute("data-tip"), /Open notes\.txt/);
  for (const b of notesRow.children[2].children)
    assert.ok(b.getAttribute("data-tip"), "action button tooltip: " + b.textContent);
  await editBtn.click(); await tick();
  assert.match(p.els.editor.value, /demo notes/);
  p.els.editor.value = "edited on phone\n";
  await p.els.editorSave.click(); await tick();
  assert.equal(p.els.editorStatus.textContent, "saved");
  assert.equal(new TextDecoder().decode(p.api.demoBoard.files["/notes.txt"].data),
    "edited on phone\n");
  // mkdir + rename + delete through the UI
  p.els.fsNewName.value = "loot";
  await p.els.fsMkdir.click(); await tick();
  assert.ok(p.api.demoBoard.files["/loot"]);
  const lootRow = p.els.fsRows.children.find(r =>
    r.children[0].children[0].textContent.includes("loot"));
  await lootRow.children[2].children.find(b => b.textContent === "Rename").click();
  await tick();
  assert.ok(p.api.demoBoard.files["/renamed.txt"]);
  const renRow = p.els.fsRows.children.find(r =>
    r.children[0].children[0].textContent.includes("renamed.txt"));
  await renRow.children[2].children.find(b => b.textContent === "Delete").click();
  await tick();
  assert.equal(p.api.demoBoard.files["/renamed.txt"], undefined);
  // SD tab reports unmounted
  p.els.fsSelect.value = "sd";
  await p.els.fsSelect.onchange(); await tick();
  assert.match(p.els.fsStatus.textContent, /sd not mounted/);
});

test("demo system: sys info renders, settings load/save, wifi add/remove, ap/webui", async t => {
  const p = await demoPage(t);
  await p.els.tabSystem.click(); await tick();
  const sysText = p.els.sysInfo.children[0].children
    .map(r => r.children.map(c => c.textContent).join(" ")).join("\n");
  assert.match(sysText, /ESP32-S3/);
  assert.match(sysText, /no gauge/);
  assert.match(sysText, /not mounted/);
  await p.els.cfgLoad.click(); await tick();
  assert.equal(String(p.els.cfgBright.value), "100");
  assert.equal(p.els.apSsid.value, "BruceNet");
  assert.equal(p.els.apPwd.value, "", "redacted pwd not filled");
  p.els.cfgBright.value = "42";
  p.els.cfgPri.value = "#ff0000"; p.els.cfgSec.value = "#00ff00"; p.els.cfgBg.value = "#000000";
  await p.els.cfgSave.click(); await tick();
  assert.equal(p.api.demoBoard.cfg.bright, 42);
  assert.equal(p.api.demoBoard.cfg.priColor, 0xF800);
  // full load shows passwords
  p.els.cfgFull.checked = true;
  await p.els.cfgLoad.click(); await tick();
  assert.equal(p.els.apPwd.value, "brucenet");
  // wifi add/remove
  p.els.wifiSsid.value = "Cafe"; p.els.wifiPwd.value = "hunter2hunter2";
  await p.els.wifiAdd.click(); await tick();
  assert.equal(p.api.demoBoard.cfg.wifi.Cafe, "hunter2hunter2");
  // ap validation: short password rejected
  p.els.apSsid.value = "X"; p.els.apPwd.value = "short";
  await p.els.apSave.click(); await tick();
  assert.match(p.els.cfgStatus.textContent, /AP password 8/);
  p.els.apPwd.value = "longenough";
  await p.els.apSave.click(); await tick();
  assert.equal(p.api.demoBoard.cfg.apPwd, "longenough");
});

test("terminal: raw send + history arrows", async t => {
  const p = await demoPage(t);
  p.els.termInput.value = "sys info";
  await p.els.termSend.click(); await tick();
  assert.match(p.logText(), /> sys info/);
  assert.equal(p.els.termInput.value, "");
  p.els.termInput.onkeydown({ key: "ArrowUp", preventDefault() {} });
  assert.equal(p.els.termInput.value, "sys info");
  p.els.termInput.onkeydown({ key: "ArrowDown", preventDefault() {} });
  assert.equal(p.els.termInput.value, "");
  p.els.termInput.value = "menu get";
  p.els.termInput.onkeydown({ key: "Enter", preventDefault() {} });
  await tick();
  assert.match(p.logText(), /> menu get/);
});

test("offload: history + stats + export JSON/CSV + hunt graph points", async t => {
  const p = await demoPage(t);
  p.api.demoTick(5000); await tick();
  assert.ok(p.api.history.length >= 3);
  assert.match(p.els.stats.textContent, /unique devices/);
  assert.match(p.els.stats.textContent, /FLOCK/);
  await p.els.exportJson.click(); await tick();
  const json = JSON.parse(p.downloads[p.downloads.length - 1].parts[0]);
  assert.equal(json.length, p.api.history.length);
  assert.equal(json[0].type, "FLOCK");
  await p.els.exportCsv.click(); await tick();
  const csv = p.downloads[p.downloads.length - 1].parts[0];
  assert.match(csv, /^ts,ev,mac,type,conf/);
  assert.match(csv, /FLOCK/);
  // hunt graph collects points
  p.els.huntmac.value = "B8:27:EB:11:22:33";
  p.els.hunt.click(); await tick();
  p.api.demoTick(1000); await tick();
  assert.ok(p.api.huntPoints.length >= 4);
  await p.els.clearHistory.click(); await tick();
  assert.equal(p.api.history.length, 0);
});

test("offload stats: unique devices vs events labelled separately; cap is 50000", async t => {
  const p = await connected(t);
  assert.equal(p.api.HISTORY_CAP, 50000, "history cap is 50000");
  // two detects of the same device + one of another: 3 detect events, 2 unique
  await p.feed(det() + "\n" + det() + "\n" +
    det({ mac: "AA:BB:CC:00:00:02", type: "TILE", conf: "med" }) + "\n");
  const s = p.els.stats.textContent;
  assert.match(s, /2 unique devices/);
  assert.match(s, /3 detect events/);
  assert.match(s, /FLOCK 1 unique · 2 events/, s);
  assert.match(s, /TILE 1 unique · 1 events/, s);
  assert.match(s, /by conf: high 2 events, med 1 events/, s);
  // a "lost" record is retained but must not inflate detect counts
  await p.feed(det({ ev: "lost" }) + "\n");
  assert.match(p.els.stats.textContent, /3 detect events/, "lost not counted as a detect");
  // clear resets the incremental aggregates too
  await p.els.clearHistory.click();
  assert.match(p.els.stats.textContent, /No history yet/);
});

test("map viewer: parse JSON/CSV + aggregate one point per MAC at strongest-RSSI GPS fix", async t => {
  const p = loadPage(t);
  const recs = [
    { ev:"detect", mac:"AA:00", type:"FLOCK", rssi:-70, peak:-65, ts:"T1", lat:42.000, lon:-71.000, name:"F1", vendor:"Flock" },
    { ev:"detect", mac:"AA:00", type:"FLOCK", rssi:-50, peak:-48, ts:"T2", lat:42.010, lon:-71.010 },
    { ev:"detect", mac:"BB:11", type:"TILE",  rssi:-80, peak:-78, ts:"T1", lat:42.020, lon:-71.005 },
    { ev:"detect", mac:"CC:22", type:"SDR",   rssi:-60, peak:-55, ts:"T1" },
    { ev:"lost",   mac:"AA:00", type:"FLOCK", rssi:-40, peak:-40, ts:"T3", lat:42.0, lon:-71.0 },
  ];
  // (compare by JSON string: vm-realm objects have a different prototype than deepEqual expects)
  assert.equal(JSON.stringify(p.api.parseHistoryJSON(JSON.stringify(recs))), JSON.stringify(recs), "JSON round-trips");
  assert.throws(() => p.api.parseHistoryJSON('{"not":"an array"}'), "non-array rejected");
  const agg = p.api.aggregateByMac(recs);
  assert.equal(agg.total, 3, "3 unique MACs");
  assert.equal(agg.mapped.length, 2, "AA:00 + BB:11 have GPS");
  assert.equal(agg.noGpsCount, 1, "CC:22 never GPS-tagged -> counted, not mapped");
  const aa = agg.mapped.find(a => a.mac === "AA:00");
  assert.equal(aa.count, 2, "two detects (the lost event is ignored)");
  assert.equal(aa.lat, 42.010, "position taken from the strongest-RSSI detection");
  assert.equal(aa.lon, -71.010);
  assert.equal(aa.peak, -48, "peak = strongest peak across detects");
  assert.equal(aa.type, "FLOCK");
  assert.equal(aa.name, "F1");
  // CSV parse: quoted fields, numeric coercion, ble bool, empty -> undefined, embedded comma
  const csv = 'ts,ev,mac,type,conf,rssi,peak,ble,name,lat,lon\n' +
    '"T1","detect","AA:00","FLOCK","high","-70","-65","false","a,b","42","-71"\n' +
    '"T2","detect","DD:33","SDR","","-60","","true","","",""';
  const precs = p.api.parseHistoryCSV(csv);
  assert.equal(precs.length, 2);
  assert.equal(precs[0].rssi, -70); assert.equal(typeof precs[0].rssi, "number");
  assert.equal(precs[0].ble, false);
  assert.equal(precs[0].name, "a,b", "comma inside quotes preserved");
  assert.equal(precs[0].lat, 42);
  assert.equal(precs[1].ble, true);
  assert.equal(precs[1].peak, undefined, "empty field -> undefined");
  assert.equal(precs[1].conf, undefined);
});

test("map viewer: GPS loads from a full-column export CSV + JSON (regression: Grant's bug)", async t => {
  const p = loadPage(t);
  const cols = ["ts","ev","mac","type","conf","rssi","peak","ch","ble","name","vendor","seen","lat","lon","acc","ridId","ridSource","ridLat","ridLon","ridAltM","ridSpeedMs","ridHeadingDeg","ridOpLat","ridOpLon","ridOperatorId"];
  const esc = v => '"' + String(v === undefined ? "" : v).replace(/"/g, '""') + '"';
  const recs = [
    { ts:"2026-12-23T18:00:01Z", ev:"detect", mac:"AA:BB:CC:DD:EE:01", type:"FLOCK", conf:"high", rssi:-55, peak:-50, ch:6, ble:false, name:"Flock-1", vendor:"Flock Safety", seen:3, lat:42.328, lon:-71.063, acc:15 },
    { ts:"2026-12-23T18:00:05Z", ev:"detect", mac:"AA:BB:CC:DD:EE:02", type:"TILE", conf:"med", rssi:-72, peak:-70, ch:1, ble:true, name:"", vendor:"", seen:1, lat:42.329, lon:-71.065, acc:12 },
  ];
  const csv = cols.join(",") + "\n" + recs.map(r => cols.map(c => esc(r[c])).join(",")).join("\n");
  const pc = p.api.parseHistoryCSV(csv);
  assert.equal(typeof pc[0].lat, "number", "CSV lat coerced to number");
  assert.equal(pc[0].lat, 42.328);
  assert.equal(pc[0].ev, "detect");
  const aggCsv = p.api.aggregateByMac(pc);
  assert.equal(aggCsv.mapped.length, 2, "both GPS-tagged MACs map from CSV");
  assert.equal(aggCsv.noGpsCount, 0);
  const aggJson = p.api.aggregateByMac(p.api.parseHistoryJSON(JSON.stringify(recs)));
  assert.equal(aggJson.mapped.length, 2, "both GPS-tagged MACs map from JSON");
});

test("map viewer: renders dots/count/heat, summary counts, tap shows a card", async t => {
  const p = loadPage(t);
  const recs = [
    { ev:"detect", mac:"AA:00", type:"FLOCK", rssi:-50, peak:-48, ts:"T1", lat:42.00, lon:-71.00 },
    { ev:"detect", mac:"AA:00", type:"FLOCK", rssi:-55, peak:-52, ts:"T2", lat:42.00, lon:-71.00 },
    { ev:"detect", mac:"BB:11", type:"TILE",  rssi:-80, peak:-78, ts:"T1", lat:42.02, lon:-71.03 },
    { ev:"detect", mac:"CC:22", type:"SDR",   rssi:-60, peak:-55, ts:"T1" },
  ];
  const calls = p.els.mapCanvas.getContext().calls;
  p.api.openMap();
  calls.length = 0;
  p.api.setMapSource(recs, false);                 // renders, current mode = dots
  assert.match(p.els.mapSummary.textContent, /2 mapped/);
  assert.match(p.els.mapSummary.textContent, /1 without GPS/);
  assert.match(p.els.mapSummary.textContent, /loaded file/);
  assert.equal(p.api.mapPlaced.length, 2);
  assert.ok(calls.some(c => c[0] === "arc"), "dots draw arcs");
  assert.ok(!calls.some(c => c[0] === "fillText"), "dots mode has no count labels");
  calls.length = 0; p.api.setMapMode("count");
  assert.equal(p.api.mapMode, "count");
  assert.ok(calls.some(c => c[0] === "fillText" && String(c[1]) === "2"), "AA:00 labelled with 2 pings");
  assert.ok(calls.some(c => c[0] === "strokeText" && String(c[1]) === "2"), "count label has a dark halo (visible over tiles)");
  calls.length = 0; p.api.setMapMode("heat");
  assert.ok(calls.some(c => c[0] === "arc"), "heat draws blobs");
  assert.ok(!calls.some(c => c[0] === "fillText"), "heat has no count labels");
  p.api.setMapMode("dots");
  const pt = p.api.mapPlaced.find(q => q.mac === "AA:00");
  p.api.mapTapAt(pt.x, pt.y);
  assert.match(p.els.mapCard.textContent, /AA:00/);
  assert.match(p.els.mapCard.textContent, /2 pings/);
  p.api.setMapSource([], false);                   // empty -> friendly empty state
  assert.equal(p.api.mapPlaced.length, 0);
  assert.match(p.els.mapSummary.textContent, /0 mapped/);
});

test("map heatmap: ping count drives a dark-blue→red log gradient (not all red)", async t => {
  const p = loadPage(t);
  // Scale endpoints: 0 = dark blue, 1 = red.
  assert.equal(p.api.heatColor(0), "rgb(10,32,96)", "0 maps to dark blue");
  assert.equal(p.api.heatColor(1), "rgb(239,68,68)", "1 maps to red");
  // A lone 1-ping device is blue regardless of the max (the old bug painted everything red).
  assert.equal(p.api.heatT(1, 1), 0, "1 of 1 -> 0 (dark blue)");
  assert.equal(p.api.heatT(1, 163), 0, "1 ping is the blue anchor");
  assert.ok(Math.abs(p.api.heatT(163, 163) - 1) < 1e-9, "the busiest -> 1 (red)");
  const mid = p.api.heatT(13, 163);
  assert.ok(mid > 0.1 && mid < 0.9, "a mid count lands mid-scale, not pinned at red");
  assert.notEqual(p.api.heatColor(mid), "rgb(239,68,68)", "mid density is not red");
  // Heat legend: a gradient bar labelled 1 .. max.
  const recs = [
    { ev:"detect", mac:"AA", type:"FLOCK", rssi:-50, ts:"T1", lat:42.00, lon:-71.00 },
    { ev:"detect", mac:"AA", type:"FLOCK", rssi:-40, ts:"T2", lat:42.00, lon:-71.00 },
    { ev:"detect", mac:"BB", type:"TILE",  rssi:-60, ts:"T3", lat:42.01, lon:-71.01 },
  ];
  p.api.openMap(); p.api.setMapSource(recs, false); p.api.setMapMode("heat");
  assert.match(p.els.mapLegend.innerHTML, /heatbar/, "heat legend shows a gradient bar");
  assert.match(p.els.mapLegend.innerHTML, /linear-gradient/, "gradient css present");
  assert.match(p.els.mapLegend.innerHTML, /1 ping/);
  assert.match(p.els.mapLegend.innerHTML, /2 pings/, "max-ping label");
});

test("map viewer: one upload sniffs JSON vs CSV; dots coloured by type; open/close; street toggle; pan/zoom", async t => {
  const p = loadPage(t);
  // one upload button -> content sniff
  const jsonText = JSON.stringify([{ ev:"detect", mac:"AA:00", type:"FLOCK", rssi:-50, lat:42, lon:-71, ts:"T1" }]);
  const csvText = "ts,ev,mac,type,rssi,lat,lon\n\"T1\",\"detect\",\"BB:11\",\"TILE\",\"-60\",\"42.1\",\"-71.1\"";
  // layout: a single Load button replaced the split JSON/CSV file inputs; compact header
  assert.ok(p.els.mapLoadBtn, "single Load button present");
  assert.ok(!p.els.mapLoadJson && !p.els.mapLoadCsv, "old split JSON/CSV buttons removed");
  assert.equal(p.api.parseHistoryAuto(jsonText).length, 1, "sniffs JSON");
  assert.equal(p.api.parseHistoryAuto("\uFEFF" + jsonText).length, 1, "sniffs JSON past BOM");
  const fromCsv = p.api.parseHistoryAuto(csvText);
  assert.equal(fromCsv.length, 1, "sniffs CSV"); assert.equal(fromCsv[0].lat, 42.1);
  // colour by device type (grouped into detector categories)
  assert.equal(p.api.typeColor("FLOCK"), "#ff5a3c");
  assert.equal(p.api.typeColor("TILE"), "#38bdf8", "Tags category colour");
  assert.equal(p.api.typeColor("NOPE"), "#9aa6b2", "unknown -> Other");
  // open/close overlay
  p.api.openMap();  assert.equal(p.els.mapOverlay.hidden, false, "opens");
  p.api.closeMap(); assert.equal(p.els.mapOverlay.hidden, true, "closes");
  // legend lists the categories present (dots/count only)
  p.api.setMapSource([
    { ev:"detect", mac:"AA:00", type:"FLOCK", rssi:-50, lat:42.00, lon:-71.00, ts:"T1" },
    { ev:"detect", mac:"BB:11", type:"TILE",  rssi:-60, lat:42.02, lon:-71.03, ts:"T1" },
  ], false);
  assert.match(p.els.mapLegend.innerHTML, /Flock/);
  assert.match(p.els.mapLegend.innerHTML, /Tags/);
  p.api.setMapMode("heat"); assert.match(p.els.mapLegend.innerHTML, /heatbar/, "heat mode shows a gradient legend");
  p.api.setMapMode("dots");
  // street-map opt-in toggle (tiles are not fetched in the headless test env)
  p.api.setMapStreet(true);  assert.equal(p.api.mapStreet, true); assert.match(p.els.mapStreetToggle.textContent, /on/);
  p.api.setMapStreet(false); assert.equal(p.api.mapStreet, false); assert.match(p.els.mapStreetToggle.textContent, /off/);
  // interactive: zoom increases z, pan shifts the center
  const z0 = p.api.mapView.z, cx0 = p.api.mapView.cx;
  p.api.mapZoomAt(1, 100, 50); assert.ok(p.api.mapView.z > z0, "zoom in raises z");
  p.api.mapPanBy(40, 0);       assert.notEqual(p.api.mapView.cx, cx0, "pan shifts center lon");
});

test("b64 helpers round-trip unicode and binary", async t => {
  const p = loadPage(t);
  assert.equal(p.api.b64dec(p.api.b64enc("/a b/é.txt")), "/a b/é.txt");
  assert.equal(p.api.b64enc(""), "");
  assert.equal(p.api.b64dec(""), "");
});

test("active states: scan toggle green while scanning, stop clears, demo/tab/filter/transport", async t => {
  const p = await demoPage(t);
  // demo auto-starts scan: the single toggle is green/active, Demo too
  assert.match(p.els.scanToggle.className, /state-on/);
  assert.equal(p.els.scanToggle.ariaPressed, "true");
  assert.match(p.els.scanToggle.textContent, /■ Stop/);
  assert.match(p.els.demo.className, /state-on/);
  assert.equal(p.els.demo.ariaPressed, "true");
  assert.match(p.els.filter.className, /state-on/);
  // tab selection state
  assert.equal(p.els.tabDetector.className, "active");
  assert.equal(p.els.tabDetector.ariaPressed, "true");
  await p.els.tabWiFi.click(); await tick();
  assert.equal(p.els.tabWiFi.className, "active");
  assert.equal(p.els.tabWiFi.ariaPressed, "true");
  assert.equal(p.els.tabDetector.ariaPressed, "false");
  await p.els.tabDetector.click(); await tick();
  // toggle stop: green moves off (real status reply drives it)
  await p.els.scanToggle.click(); await tick();
  assert.doesNotMatch(p.els.scanToggle.className, /state-on/);
  assert.equal(p.els.scanToggle.ariaPressed, "false");
  assert.match(p.els.scanToggle.textContent, /Start scan/);
  // toggle start again -> green returns
  await p.els.scanToggle.click(); await tick();
  assert.match(p.els.scanToggle.className, /state-on/);
  // filter change keeps selection highlighted
  p.els.filter.value = "low";
  await p.els.filter.onchange({ target: p.els.filter }); await tick();
  assert.match(p.els.filter.className, /state-on/);
  // hunt active state, then hunt off clears it
  p.els.huntmac.value = "B8:27:EB:11:22:33";
  await p.els.hunt.click(); await tick();
  assert.match(p.els.hunt.className, /state-on/);
  assert.equal(p.els.hunt.ariaPressed, "true");
  await p.els.huntoff.click(); await tick();
  assert.doesNotMatch(p.els.hunt.className, /state-on/);
  // toggles highlight their labels
  p.els.alertToggle.checked = true;
  await p.els.alertToggle.onchange({ target: p.els.alertToggle }); await tick();
  assert.match(p.els.alertLabel.className, /toggle-on/);
  // exit demo clears every active state
  await p.els.demo.click(); await tick();
  assert.doesNotMatch(p.els.scanToggle.className, /state-on/);
  assert.doesNotMatch(p.els.demo.className, /state-on/);
  assert.doesNotMatch(p.els.filter.className, /state-on/);
});

test("active states: transport selector + status-driven scan state over USB", async t => {
  const p = loadPage(t, { transport: "webusb" });
  assert.match(p.els.transport.className, /state-on/); // explicit choice highlighted
  p.els.transport.value = "auto";
  p.els.transport.onchange();
  assert.doesNotMatch(p.els.transport.className, /state-on/);
  await p.els.connect.click(); await tick();
  assert.match(p.els.connect.className, /state-on/);
  assert.equal(p.els.connect.ariaPressed, "true");
  // board reports scanning -> Start greens even without a local click
  await p.feed(status({ running: true }) + "\n");
  assert.match(p.els.scanToggle.className, /state-on/);
  await p.feed(status({ running: false }) + "\n");
  assert.doesNotMatch(p.els.scanToggle.className, /state-on/);
  // disconnect clears connect/scan highlight
  p.listeners.disconnect({ device: p.device }); await tick();
  assert.doesNotMatch(p.els.connect.className, /state-on/);
  assert.doesNotMatch(p.els.scanToggle.className, /state-on/);
});

// ---------- screen mirror + tool panels ----------
const pkt = (fn, fields = [], extra = Buffer.alloc(0)) => {
  const out = Buffer.alloc(3 + fields.length * 2 + extra.length);
  out[0] = 0xAA; out[1] = out.length; out[2] = fn;
  fields.forEach((v, i) => out.writeUInt16BE(v & 0xFFFF, 3 + i * 2));
  extra.copy(out, 3 + fields.length * 2);
  return out;
};
const screenFrame = (seq, extraPkts = []) => JSON.stringify({
  ev: "screen", seq, w: 240, h: 135,
  data: Buffer.concat([
    pkt(99, [240, 135], Buffer.from([0])),
    pkt(0, [0]),
    pkt(2, [0, 0, 240, 18, 0x07E0]),
    pkt(16, [6, 5, 1, 0, 0x07E0], Buffer.from("Sniffer")),
    ...extraPkts,
  ]).toString("base64"),
});

test("menu: Main Menu/Back/Files/Config/Detector(WiFi) filtered, firmware index kept", async t => {
  const p = await connected(t);
  const menu = { seq: 7, type: 1, title: "WiFi", index: 0, active: true, running: "",
    options: [
      { n: 0, label: "Detector", enabled: true, selected: false },
      { n: 1, label: "Main Menu", enabled: true, selected: false },
      { n: 2, label: "Jam Detect", enabled: true, selected: false },
      { n: 3, label: "Back", enabled: true, selected: false },
      { n: 4, label: " main menu ", enabled: true, selected: false },
      { n: 5, label: "Config", enabled: true, selected: false },
      { n: 6, label: " back ", enabled: true, selected: false },
    ] };
  await p.feed(JSON.stringify(menu) + "\n");
  const labels = p.els.menuList.children.map(b => b.textContent);
  assert.equal(labels.length, 1, labels.join());
  assert.ok(!labels.some(l => /detector/i.test(l)), "Detector hidden in WiFi menu: " + labels.join());
  assert.ok(!labels.some(l => /main menu/i.test(l)), labels.join());
  assert.ok(!labels.some(l => /^\s*(▶\s*)?back\s*$/i.test(l)), labels.join());
  p.device.sent.length = 0;
  // Display position != firmware index: Back/Main Menu mid-list shift
  // nothing — select still sends the original firmware n.
  await p.els.menuList.children[0].click(); await tick();   // Jam Detect, n=2 (Detector n=0 hidden)
  assert.deepEqual(p.device.sentText(), ["menu select 2 7\n"]);
  // "Detector" outside the WiFi menu is not hidden.
  const other = { seq: 8, type: 1, title: "Bluetooth", index: 0, active: true, running: "",
    options: [{ n: 0, label: "Detector", enabled: true, selected: false }] };
  await p.feed(JSON.stringify(other) + "\n");
  assert.equal(p.els.menuList.children.length, 1);
  // Main menu: "Files"/"Config" hidden (System tab covers both).
  const main = { seq: 8, type: 0, title: "Main Menu", index: 0, active: true, running: "",
    options: [
      { n: 0, label: "WiFi", enabled: true, selected: false },
      { n: 1, label: "Bluetooth", enabled: true, selected: false },
      { n: 2, label: "RF", enabled: true, selected: false },
      { n: 3, label: "Files", enabled: true, selected: false },
      { n: 4, label: "Config", enabled: true, selected: false },
    ] };
  await p.feed(JSON.stringify(main) + "\n");
  const mainLabels = p.els.menuList.children.map(b => b.textContent);
  assert.equal(mainLabels.length, 3, mainLabels.join());
  assert.ok(!mainLabels.some(l => /files|config/i.test(l)), mainLabels.join());
  p.device.sent.length = 0;
  await p.els.menuList.children[2].click(); await tick();   // RF, n=2
  assert.deepEqual(p.device.sentText(), ["menu select 2 8\n"]);
  // "Files" in a submenu is hidden too.
  const sub = { seq: 9, type: 1, title: "WiFi", index: 0, active: true, running: "",
    options: [
      { n: 0, label: "Files", enabled: true, selected: false },
      { n: 1, label: "Sniffer", enabled: true, selected: false },
    ] };
  await p.feed(JSON.stringify(sub) + "\n");
  assert.equal(p.els.menuList.children.length, 1);
});

// P2 (RC-B): engine-panel labels launch the tool_stream engine with `tool start`
// (the native menu tool produces no panel data); other labels keep `menu select`.
test("menu: Sniffer/Channel Analyzer launch via tool start; BLE Scan keeps menu select", async t => {
  const p = await connected(t);
  await p.els.tabWiFi.click(); await tick();
  const menu = { seq: 3, type: 1, title: "WiFi", index: 0, active: true, running: "",
    options: [
      { n: 0, label: "Sniffer", enabled: true, selected: false },
      { n: 1, label: "Channel Analyzer", enabled: true, selected: false },
      { n: 2, label: "BLE Scan", enabled: true, selected: false },
      { n: 3, label: "Jam Detect", enabled: true, selected: false },
    ] };
  await p.feed(JSON.stringify(menu) + "\n");
  const byText = s => [...p.els.menuList.children].find(b => b.textContent.includes(s));
  p.device.sent.length = 0;
  await byText("Sniffer").click(); await tick();
  assert.deepEqual(p.device.sentText(), ["tool start sniffer\n", "tool status\n"]);
  p.device.sent.length = 0;
  await byText("Channel Analyzer").click(); await tick();
  assert.deepEqual(p.device.sentText(), ["tool start channel\n", "tool status\n"]);
  p.device.sent.length = 0;
  await byText("BLE Scan").click(); await tick();          // not an engine panel
  assert.deepEqual(p.device.sentText(), ["menu select 2 3\n"]);
  p.device.sent.length = 0;
  await byText("Jam Detect").click(); await tick();         // plain native tool
  assert.deepEqual(p.device.sentText(), ["menu select 3 3\n"]);
  // A `tool start` refusal is surfaced in the menu state line, not just logged.
  await byText("Sniffer").click(); await tick();
  await p.feed(JSON.stringify({ ok: false, cmd: "tool.start",
    error: "Low RAM: free WiFi/SD first" }) + "\n");
  assert.match(p.els.menuState.textContent, /Low RAM/);
});

// P1 (RC-A): a snapshot carrying both an active menu and a stray `running`
// (the transient dispatch frame) shows the tappable menu, not the purple mirror.
test("menu: active menu with a stray running value shows the menu, not the screen mirror", async t => {
  const p = await connected(t);
  await p.els.tabWiFi.click(); await tick();
  await p.feed(JSON.stringify({ seq: 4, type: 1, title: "WiFi", index: 0, active: true,
    running: "WiFi", options: [{ n: 0, label: "Jam Detect", enabled: true, selected: false }] }) + "\n");
  assert.equal(p.els.navScreen.style.display, "none");   // no screen mirror
  assert.equal(p.els.menuList.style.display, "block");   // tappable menu shown
  assert.ok(p.els.menuList.children.length >= 1);
});

// P4 (RC-D): a running native screen tool shows Up/Down/Select/Reboot, which
// map to menu up/down + bare menu select (the firmware injects Prev/Next/Sel).
test("menu: native screen tool exposes Up/Down/Select keys that drive the tool", async t => {
  const p = await connected(t);
  await p.els.tabWiFi.click(); await tick();
  // Jam Detect is a native tool with no panel -> native mode.
  await p.feed(JSON.stringify({ seq: 5, type: 1, title: "WiFi", index: 0, active: false,
    running: "Jam Detect", options: [] }) + "\n");
  await sleep(820); await tick();   // a running-no-active state is confirmed native after the dispatch-blink grace
  assert.equal(p.els.navUp.style.display, "");           // visible in native mode
  assert.equal(p.els.navSel.style.display, "");
  assert.equal(p.els.navReboot.style.display, "");
  p.device.sent.length = 0;
  await p.els.navUp.click(); await p.els.navDown.click(); await p.els.navSel.click(); await tick();
  assert.deepEqual(p.device.sentText(), ["menu up\n", "menu down\n", "menu select\n"]);
  // keys hide again once a plain menu is active.
  await p.feed(JSON.stringify({ seq: 6, type: 1, title: "WiFi", index: 0, active: true,
    running: "", options: [{ n: 0, label: "Jam Detect", enabled: true, selected: false }] }) + "\n");
  assert.equal(p.els.navUp.style.display, "none");
});

// P3 (RC-C): a select rejected for a stale seq is retried once, by label, on the
// next fresh snapshot (at the label's new index -- indices shift on reshape).
const menuLine = (seq, title, labels, over = {}) => JSON.stringify({ ev: "menu", seq, type: 1,
  title, index: 0, active: true, running: "",
  options: labels.map((label, n) => ({ n, label, enabled: true, selected: false })), ...over });

test("menu: an older reply never replaces a newer menu; a restarted board is accepted", async t => {
  const p = await connected(t);
  p.api.showTab("WiFi");
  await p.feed(menuLine(40, "WiFi", ["Wifi Atks"]) + "\n");
  await p.feed(menuLine(42, "Wifi Atks", ["Target Atks"], { type: 2 }) + "\n");
  await p.feed(menuLine(41, "", [], { active: false, running: "Wifi Atks" }) + "\n");
  assert.equal(p.els.menuTitle.textContent, "Wifi Atks");
  assert.equal(p.els.menuState.textContent, "", "not stuck on waiting");
  await p.feed(menuLine(3, "WiFi", ["Wifi Atks"]) + "\n");
  assert.equal(p.els.menuTitle.textContent, "WiFi", "seq starts over after a restart");
});

test("menu: a lost update recovers by itself instead of staying on waiting", async t => {
  const p = await connected(t);
  p.api.showTab("WiFi");
  await p.feed(menuLine(40, "WiFi", ["Wifi Atks"]) + "\n");
  await p.feed(menuLine(41, "WiFi", [], { active: false }) + "\n");
  assert.equal(p.els.menuState.textContent, "waiting…");
  p.device.sent.length = 0;
  p.api.menuWatchdog(); await tick();
  assert.deepEqual(p.device.sentText(), [], "a normal menu change is not disturbed");
  p.api.menuWatchdog(); await tick();
  assert.deepEqual(p.device.sentText(), ["menu get\n"]);
  await p.feed(menuLine(42, "WiFi", ["Wifi Atks"]) + "\n");
  p.device.sent.length = 0;
  p.api.menuWatchdog(); p.api.menuWatchdog(); await tick();
  assert.deepEqual(p.device.sentText(), [], "quiet again once a menu is shown");
});

test("menu: a board that stops answering says so, and recovers when it answers", async t => {
  const p = await connected(t);
  p.api.showTab("WiFi");
  await p.feed(menuLine(41, "WiFi", [], { active: false }) + "\n");
  for (let i = 0; i < 8; i++) p.api.menuWatchdog();
  assert.equal(p.els.menuState.textContent, "waiting…");
  for (let i = 0; i < 2; i++) p.api.menuWatchdog();
  assert.match(p.els.menuState.textContent, /isn't answering/);
  await p.feed(menuLine(42, "WiFi", ["Wifi Atks"]) + "\n");
  assert.equal(p.els.menuState.textContent, "");
});

test("menu: a tool that refuses to start shows the board's reason", async t => {
  const p = await connected(t);
  p.api.showTab("WiFi");
  await p.feed(menuLine(40, "WiFi", ["Wifi Atks"]) + "\n" +
    "ERR: Bluetooth stuck on: reboot to use WiFi\r\n" + menuLine(41, "WiFi", ["Wifi Atks"]) + "\n");
  assert.equal(p.els.menuState.textContent, "⚠ Bluetooth stuck on: reboot to use WiFi");
  await p.els.menuList.children[0].click(); await tick();
  await p.feed(menuLine(42, "Wifi Atks", ["Target Atks"], { type: 2 }) + "\n");
  assert.equal(p.els.menuState.textContent, "", "cleared by the next launch");
});

test("menu: header and breadcrumb name a submenu; a WiFi-named submenu is not the root", async t => {
  const p = await connected(t);
  p.api.showTab("WiFi");
  await p.feed(menuLine(40, "Main Menu", ["WiFi"], { type: 0 }) + "\n" +
    menuLine(41, "WiFi", ["Wifi Atks"]) + "\n" + menuLine(42, "Wifi Atks", ["Target Atks"], { type: 2 }) + "\n");
  assert.equal(p.els.menuTitle.textContent, "Wifi Atks");
  assert.equal(p.els.navCrumb.textContent, "Main Menu › WiFi › Wifi Atks");
  assert.equal(p.api.categoryOfTitle("WiFi Pass Recovery"), "");
  assert.equal(p.api.categoryOfTitle("Radio Frequency (CC1101)"), "RF");
});

test("menu: stale-seq select is retried once by label on the fresh snapshot", async t => {
  const p = await connected(t);
  await p.els.tabWiFi.click(); await tick();
  await p.feed(JSON.stringify({ seq: 7, type: 1, title: "WiFi", index: 0, active: true,
    running: "", options: [{ n: 5, label: "Jam Detect", enabled: true, selected: false }] }) + "\n");
  p.device.sent.length = 0;
  await p.els.menuList.children[0].click(); await tick();
  assert.deepEqual(p.device.sentText(), ["menu select 5 7\n"]);
  p.device.sent.length = 0;
  await p.feed(JSON.stringify({ ok: false, cmd: "menu.select", error: "stale seq, menu changed" }) + "\n");
  assert.deepEqual(p.device.sentText(), ["menu get\n"]);          // resync only
  p.device.sent.length = 0;
  // fresh snapshot: same label, NEW index 3 -> retried there with the new seq.
  await p.feed(JSON.stringify({ seq: 8, type: 1, title: "WiFi", index: 0, active: true,
    running: "", options: [{ n: 3, label: "Jam Detect", enabled: true, selected: false }] }) + "\n");
  assert.deepEqual(p.device.sentText(), ["menu select 3 8\n"]);
});

test("binlog parser: fn codes, signed coords, image/text/pixel, unknown+truncated skipped", async t => {
  const p = loadPage(t);
  const bytes = new Uint8Array(Buffer.concat([
    pkt(99, [240, 135], Buffer.from([1])),
    pkt(2, [0xFFFB, 10, 20, 5, 0xF800]),                    // x = -5 signed
    pkt(16, [6, 5, 2, 0xFFFF, 0], Buffer.from("Hello")),
    pkt(18, [10, 20, 0, 0], Buffer.concat([Buffer.from([1]), Buffer.from("/img/logo.png")])),
    pkt(19, [3, 4, 0x07E0]),
    pkt(42, [1, 2]),                                        // unknown fn
    pkt(21, [0, 30, 100, 0xFFE0]),
    Buffer.from([0xAA, 9, 2, 0]),                          // truncated tail
  ]));
  const { ops, errors } = p.api.parseBinlog(bytes);
  assert.deepEqual([...ops.map(o => o.fn)], [99, 2, 16, 18, 19, 21]);
  assert.equal(ops[0].w, 240); assert.equal(ops[0].rotation, 1);
  assert.equal(ops[1].x, -5); assert.equal(ops[1].fg, 0xF800);
  assert.equal(ops[2].txt, "Hello"); assert.equal(ops[2].size, 2);
  assert.equal(ops[3].file, "/img/logo.png"); assert.equal(ops[3].fs, 1);
  assert.ok(errors >= 2, "unknown + truncated counted");
  // garbage before a header resyncs
  const resync = p.api.parseBinlog(new Uint8Array(
    Buffer.concat([Buffer.from([1, 2, 3]), pkt(0, [0])])));
  assert.deepEqual([...resync.ops.map(o => o.fn)], [0]);
});

test("tool-screen text: frame parses to crisp native lines, image placeholder, stale seq dropped, get forces", async t => {
  const p = await connected(t);
  await p.els.tabWiFi.click(); await tick();
  const frame = screenFrame(5, [
    pkt(18, [188, 22, 0, 0], Buffer.concat([Buffer.from([1]), Buffer.from("/img/logo.png")])),
    pkt(19, [3, 4, 0x07E0]),
  ]);
  await p.feed(frame + "\n");
  assert.equal(p.api.screenState.w, 240);
  assert.equal(p.api.screenState.h, 135);
  assert.equal(p.api.screenState.frames, 1);
  assert.ok(p.api.screenState.texts.some(x => /Sniffer/.test(x)),
    "header text extracted: " + p.api.screenState.texts.join("|"));
  assert.ok(p.api.screenState.texts.some(x => /logo\.png/.test(x)),
    "fn18 placeholder labelled, not fetched");
  // rendered as native HTML lines (crisp), not a scaled canvas
  const lineTexts = p.els.screenLines.children.map(d =>
    d.children.map(c => c.textContent).join(" "));
  assert.ok(lineTexts.some(x => /Sniffer/.test(x)), lineTexts.join("|"));
  assert.ok(lineTexts.some(x => /logo\.png/.test(x)), lineTexts.join("|"));
  assert.equal(p.els.screenState.textContent, "", "no repeated screen state text");
  // browsing a menu: menu list is the content, screen text stays hidden
  assert.equal(p.els.navScreen.style.display, "none");
  // log carries a summary, not the base64 payload
  assert.match(p.logText(), /\[screen seq=5 240x135 b64 \d+ chars\]/);
  // stale + duplicate streamed frames dropped
  await p.feed(screenFrame(4) + "\n");
  await p.feed(screenFrame(5) + "\n");
  assert.equal(p.api.screenState.frames, 1);
  await p.feed(screenFrame(6) + "\n");
  assert.equal(p.api.screenState.frames, 2);
  // screen.get reply renders even with a repeated seq (explicit request)
  const get = JSON.parse(screenFrame(6)); get.cmd = "screen.get"; get.ok = true;
  delete get.ev;
  await p.feed(JSON.stringify(get) + "\n");
  assert.equal(p.api.screenState.frames, 3);
  // bad base64 reported, not thrown
  await p.feed(JSON.stringify({ ev: "screen", seq: 9, w: 240, h: 135, data: "!!!" }) + "\n");
  assert.match(p.els.screenState.textContent, /bad base64/);
});

test("screen stream lifecycle: on in category tab, off leaving/toggle/disconnect", async t => {
  const p = await connected(t);
  p.device.sent.length = 0;
  await p.els.tabWiFi.click(); await tick();
  let sent = p.device.sentText();
  assert.ok(sent.includes("screen stream on\n"), sent.join());
  assert.ok(sent.includes("screen get\n"), sent.join());
  assert.ok(sent.includes("menu home\n") && sent.includes("tool status\n"));
  assert.match(p.els.screenToggle.className, /state-on/);
  p.device.sent.length = 0;
  await p.els.tabDetector.click(); await tick();
  assert.deepEqual(p.device.sentText(), ["screen stream off\n"]);
  p.device.sent.length = 0;
  await p.els.tabWiFi.click(); await tick();
  assert.ok(p.device.sentText().includes("screen stream on\n"));
  // toggle off: stream off; toggle on: stream on + get
  p.device.sent.length = 0;
  await p.els.screenToggle.click(); await tick();
  assert.deepEqual(p.device.sentText(), ["screen stream off\n"]);
  assert.equal(p.els.navScreen.style.display, "none");
  assert.match(p.els.screenToggle.textContent, /Screen text: off/);
  assert.doesNotMatch(p.els.screenToggle.className, /state-on/);
  p.device.sent.length = 0;
  await p.els.screenToggle.click(); await tick();
  assert.deepEqual(p.device.sentText(), ["screen stream on\n", "screen get\n"]);
  assert.match(p.els.screenToggle.textContent, /Screen text: on/);
  // disconnect resets screen/tool state without sending
  await p.feed(screenFrame(1) + "\n");
  assert.equal(p.api.screenState.frames, 1);
  p.device.sent.length = 0;
  p.listeners.disconnect({ device: p.device }); await tick();
  assert.deepEqual(p.device.sentText(), []);
  assert.equal(p.api.screenState.frames, 0);
  assert.equal(p.els.navScreen.style.display, "none");
  assert.equal(p.els.screenState.textContent, "");
});

test("tool panels: menu/send start, stop/set; events auto-show + render per tool", async t => {
  const p = await connected(t);
  await p.els.tabWiFi.click(); await tick();
  p.device.sent.length = 0;
  await p.api.send("tool start sdr"); await tick();
  await p.els.sdrFreqUp.click(); await tick();
  await p.els.sdrFreqDown.click(); await tick();
  await p.els.toolStop.click(); await tick();
  assert.deepEqual(p.device.sentText(),
    ["tool start sdr\n", "tool set freq_up 1\n", "tool set freq_down 1\n", "tool stop\n"]);

  const bins = Array.from({ length: 128 }, (_, i) => i === 64 ? 95 : 10 + (i % 20));
  await p.feed(JSON.stringify({ ev: "tool", tool: "sdr", running: true,
    freqMHz: 433.92, bins, hint: "detector stopped" }) + "\n");
  assert.equal(p.els.toolPanelSdr.style.display, "block");
  assert.equal(p.els.toolPanelBle.style.display, "none");
  assert.equal(p.els.sdrFreq.textContent, "433.92 MHz");
  assert.match(p.els.sdrStatus.textContent, /128 bins · peak 95%/);
  assert.ok(p.els.sdrSpectrum.getContext().calls
    .filter(c => c[0] === "lineTo").length >= 127, "spectrum line drawn");
  assert.ok(p.els.sdrWaterfall.getContext().calls
    .some(c => c[0] === "drawImage"), "waterfall scrolls");
  assert.equal(p.els.menuState.textContent, "▶ running");
  assert.match(p.els.aboutSummary.textContent, /About: SDR Spectrum/);

  await p.feed(JSON.stringify({ ev: "tool", tool: "channel", running: true, ch: 6,
    load: [10,20,30,40,50,90,50,40,30,20,10], peak: [20,30,40,50,60,95,60,50,40,30,20],
    rssi: [-90,-85,-80,-75,-70,-45,-70,-75,-80,-85,-90] }) + "\n");
  assert.equal(p.els.toolPanelChannel.style.display, "block");
  assert.equal(p.els.toolPanelSdr.style.display, "none");
  assert.equal(p.els.channelBars.children.length, 11);
  assert.match(p.els.channelBars.children[5].children[0].textContent, /ch 6/);
  assert.match(p.els.channelBars.children[5].children[2].textContent, /90% · pk 95% · -45 dBm/);
  assert.equal(p.els.channelBars.children[5].children[1].children[0].style.width, "90%");

  await p.feed(JSON.stringify({ ev: "tool", tool: "sniffer", running: true,
    packets: 1234, eapol: 7, handshakes: 2, deauth: 3, channel: 6,
    mode: "hop", beacons: 456 }) + "\n");
  assert.equal(p.els.toolPanelSniffer.style.display, "block");
  const stats = p.els.snifferStats.children.map(d => d.children[0].textContent);
  assert.deepEqual(stats, ["1234", "7", "2", "3", "456", "6", "hop"]);

  await p.feed(JSON.stringify({ ev: "tool", tool: "evilportal", running: true,
    ssid: "FreeWiFi", clients: 3, victims: 1,
    creds: [{ ssid: "HomeWiFi", password: "<b>hunter2</b>" }] }) + "\n");
  assert.equal(p.els.toolPanelEvilportal.style.display, "block");
  assert.match(p.els.evilStatus.textContent, /SSID FreeWiFi · clients 3 · victims 1/);
  assert.equal(p.els.evilCreds.children[0].children[0].textContent, "HomeWiFi");
  assert.equal(p.els.evilCreds.children[0].children[1].textContent, "<b>hunter2</b>",
    "creds via textContent, not innerHTML");

  await p.feed(JSON.stringify({ ev: "tool", tool: "ble", running: true, devices: [
    { name: "Weak", mac: "AA:00:00:00:00:01", rssi: -88 },
    { name: "Strong", mac: "AA:00:00:00:00:02", rssi: -50 },
    { name: "", mac: "AA:00:00:00:00:03", rssi: -70 },
  ] }) + "\n");
  assert.equal(p.els.toolPanelBle.style.display, "block");
  const names = p.els.bleList.children.map(r => r.children[0].textContent);
  assert.deepEqual(names, ["Strong", "(unnamed)", "Weak"], "sorted by RSSI desc");
  assert.match(p.els.bleStatus.textContent, /3 devices/);

  await p.feed(JSON.stringify({ ev: "tool", tool: "karma", running: true,
    mode: "FULL", paused: false, channel: 6, autoHop: true, hopMs: 2000,
    bssid: "DE:AD:BE:EF:00:11", tmpl: "Router Update",
    probes: 128, clients: 9, networks: 4, pending: 1, queue: 2, beacons: 300,
    karma: 42, clones: 1, portals: 2, activePortals: 1, handshakes: 3, pmkid: 1 }) + "\n");
  assert.equal(p.els.toolPanelKarma.style.display, "block");
  assert.equal(p.els.toolPanelBle.style.display, "none");
  const kstats = p.els.karmaStats.children.map(d => d.children[0].textContent);
  assert.deepEqual(kstats, ["128","9","4","1","2","300","42","1","2","1","3","1"]);
  // slice 1b + portal-lock: a live portal pins the channel, so status says so and the channel shows a lock.
  assert.match(p.els.karmaStatus.textContent, /FULL · channel locked to portal · portal: Router Update · BSSID DE:AD:BE:EF:00:11/);
  assert.equal(p.els.karmaHop.textContent, "Hop: auto");
  assert.equal(p.els.karmaChan.textContent, "ch 6 🔒");
  assert.equal(p.els.karmaChUp.disabled, true, "channel stepper disabled (auto-hop + live portal lock)");
  assert.equal(p.els.karmaChDown.disabled, true);
  assert.equal(p.els.karmaPause.textContent, "Pause");

  // stopped event hides panel, clears green, arbitration text resets
  await p.feed(JSON.stringify({ ev: "tool", tool: "ble", running: false }) + "\n");
  assert.equal(p.els.toolPanelBle.style.display, "none");
  assert.equal(p.els.menuState.textContent, "waiting…");
  assert.equal(p.els.toolStop.style.display, "none", "Stop only in control bar while a panel runs");
});

test("karma: launch arms the panel then selects; a running karma shows native, Back stops it", async t => {
  const p = await connected(t);
  p.api.showTab("WiFi");
  await tick(); p.device.sent.length = 0;   // drop showTab's setup commands
  // launch: arm the dashboard panel, then run the Bruce tool from the menu
  p.api.launchMenuItem("Karma Attack", 3, 7);
  assert.deepEqual(p.device.sentText(), ["tool start karma\n", "menu select 3 7\n"]);
  p.device.sent.length = 0;
  // once karma publishes, the page is in tool mode (native panel, not purple)
  await p.feed(JSON.stringify({ ev: "tool", tool: "karma", running: true,
    mode: "PASSIVE", channel: 1, autoHop: true, probes: 5, clients: 0 }) + "\n");
  assert.equal(p.els.toolPanelKarma.style.display, "block");
  assert.equal(p.els.navScreen.style.display, "none", "no purple mirror for karma");
  assert.equal(p.els.toolStop.style.display, "", "Stop control shown in tool mode");
  // Back from a panel is a one-level `tool stop`, not a full home-unwind
  await p.els.navBack.click(); await tick();
  assert.deepEqual(p.device.sentText(), ["tool stop\n"]);
});

test("karma: launching a panel tool suppresses the purple mirror through setup until the first frame", async t => {
  const p = await connected(t);
  p.api.showTab("WiFi");
  await tick(); p.device.sent.length = 0;
  p.api.launchMenuItem("Karma Attack", 3, 7);   // sends tool start + select, marks pending launch
  p.device.sent.length = 0;
  await p.feed(JSON.stringify({ ok: true, cmd: "tool.start", tool: "karma", running: false }) + "\n");
  // During WiFi/AP setup (HW-measured ~2-5s) the board reports the TEMPLATE name as
  // `running` with active:false — a label the page can't map to a panel — while purple
  // screen frames flow. A real screen-only tool (BLE Spam test) would go purple after the
  // ~700ms confirm; a pending panel launch must not.
  await p.feed(JSON.stringify({ ev: "menu", seq: 11, type: 1, active: false,
    running: "[D] Google Login", title: "Karma Attack", index: -1, options: [] }) + "\n");
  assert.equal(p.els.navScreen.style.display, "none", "no purple during karma setup");
  assert.match(p.els.menuState.textContent, /starting Karma/);
  await sleep(820); await tick();
  assert.equal(p.els.navScreen.style.display, "none", "still no purple after the confirm window");
  assert.match(p.els.menuState.textContent, /starting Karma/);
  // first karma frame -> native panel, pending launch cleared
  await p.feed(JSON.stringify({ ev: "tool", tool: "karma", running: true,
    mode: "PASSIVE", channel: 1 }) + "\n");
  assert.equal(p.els.toolPanelKarma.style.display, "block");
  assert.equal(p.els.navScreen.style.display, "none");
});

test("karma Options (1b): auto/manual hop, manual channel stepper, pause over `tool set`", async t => {
  const p = await connected(t);
  p.api.showTab("WiFi"); await tick();
  p.api.launchMenuItem("Karma Attack", 3, 7);
  // auto-hop frame: steppers disabled, Hop shows auto, channel readout from the frame
  await p.feed(JSON.stringify({ ev:"tool", tool:"karma", running:true, mode:"PASSIVE",
    channel:6, autoHop:true, hopMs:2000, paused:false }) + "\n");
  assert.equal(p.els.karmaHop.textContent, "Hop: auto");
  assert.equal(p.els.karmaChan.textContent, "ch 6");
  assert.equal(p.els.karmaChUp.disabled, true, "no manual step under auto-hop");
  assert.match(p.els.karmaStatus.textContent, /hop 2000ms/, "auto status shows the hop interval");
  p.device.sent.length = 0;
  await p.els.karmaHop.click();                     // auto -> request manual
  assert.deepEqual(p.device.sentText(), ["tool set hop manual\n"]);
  // manual-hop frame: steppers enabled, Hop shows manual
  await p.feed(JSON.stringify({ ev:"tool", tool:"karma", running:true, mode:"PASSIVE",
    channel:6, autoHop:false, paused:false }) + "\n");
  assert.equal(p.els.karmaHop.textContent, "Hop: manual");
  assert.equal(p.els.karmaChUp.disabled, false, "manual hop enables the stepper");
  p.device.sent.length = 0;
  await p.els.karmaChUp.click();                    // ch 6 -> set 7 (absolute)
  assert.deepEqual(p.device.sentText(), ["tool set channel 7\n"]);
  p.device.sent.length = 0;
  await p.els.karmaChDown.click();                  // kChan still 6 until next frame -> set 5
  assert.deepEqual(p.device.sentText(), ["tool set channel 5\n"]);
  p.device.sent.length = 0;
  await p.els.karmaPause.click();                   // not paused -> pause on
  assert.deepEqual(p.device.sentText(), ["tool set pause on\n"]);
  await p.feed(JSON.stringify({ ev:"tool", tool:"karma", running:true, mode:"PASSIVE",
    channel:6, autoHop:false, paused:true }) + "\n");
  assert.equal(p.els.karmaPause.textContent, "Resume");
  p.device.sent.length = 0;
  await p.els.karmaPause.click();                   // paused -> pause off
  assert.deepEqual(p.device.sentText(), ["tool set pause off\n"]);
  // channel clamp at the band edges
  await p.feed(JSON.stringify({ ev:"tool", tool:"karma", running:true, mode:"PASSIVE",
    channel:13, autoHop:false, paused:false }) + "\n");
  assert.equal(p.els.karmaChUp.disabled, true, "can't step past ch 13");
  assert.equal(p.els.karmaChDown.disabled, false);
  // live portal pins the channel: lock shown, steppers off even in manual hop, status explains why
  await p.feed(JSON.stringify({ ev:"tool", tool:"karma", running:true, mode:"FULL",
    channel:6, autoHop:false, paused:false, activePortals:1, tmpl:"Google Login" }) + "\n");
  assert.equal(p.els.karmaChan.textContent, "ch 6 🔒", "channel shows a lock during a live portal");
  assert.equal(p.els.karmaChUp.disabled, true, "stepper disabled during portal lock even in manual hop");
  assert.equal(p.els.karmaChDown.disabled, true);
  assert.match(p.els.karmaStatus.textContent, /channel locked to portal/, "status explains the lock");
});

test("back-landing: Back walks the board down to the launch submenu after a tool exits (navPath replay)", async t => {
  const p = await connected(t);
  p.api.showTab("WiFi"); await tick();
  // Real-firmware launch chain: Main Menu > WiFi > Wifi Atks, where Karma is tapped.
  p.api.trackNavPath("Main Menu"); p.api.trackNavPath("WiFi"); p.api.trackNavPath("Wifi Atks");
  assert.equal(JSON.stringify(p.api.navPath), JSON.stringify(["Main Menu", "WiFi", "Wifi Atks"]));
  p.device.sent.length = 0;
  p.api.launchMenuItem("Karma Attack", 3, 7);
  assert.equal(JSON.stringify(p.api.launchNavPath), JSON.stringify(["Main Menu", "WiFi", "Wifi Atks"]), "launch parent recorded");
  await p.feed(JSON.stringify({ ev: "tool", tool: "karma", running: true, mode: "PASSIVE", channel: 1 }) + "\n");
  p.device.sent.length = 0;
  // Back stops the tool AND arms the replay (the board will unwind to Main Menu).
  await p.els.navBack.click(); await tick();
  assert.ok(p.device.sentText().includes("tool stop\n"), "Back stops the tool");
  assert.equal(JSON.stringify(p.api.replayTarget), JSON.stringify(["Main Menu", "WiFi", "Wifi Atks"]), "replay armed to the launch chain");
  await p.feed(JSON.stringify({ ok: true, cmd: "tool.stop", tool: "none", running: false, stopped: "karma" }) + "\n");
  // Firmware homes to the Main Menu (HW-confirmed) -> replay descends into WiFi.
  p.device.sent.length = 0;
  await p.feed(JSON.stringify({ ev: "menu", seq: 20, type: 0, active: true, title: "Main Menu",
    index: 0, options: [{ n: 0, label: "WiFi", enabled: true }, { n: 1, label: "BLE", enabled: true }] }) + "\n");
  assert.deepEqual(p.device.sentText(), ["menu select 0 20\n"], "descends into WiFi");
  assert.equal(p.els.navScreen.style.display, "none", "no purple mirror while replaying");
  // WiFi menu arrives -> descend into Wifi Atks.
  p.device.sent.length = 0;
  await p.feed(JSON.stringify({ ev: "menu", seq: 21, type: 0, active: true, title: "WiFi",
    index: 0, options: [{ n: 2, label: "Wifi Atks", enabled: true }, { n: 0, label: "WiFi AP", enabled: true }] }) + "\n");
  assert.deepEqual(p.device.sentText(), ["menu select 2 21\n"], "descends into Wifi Atks");
  // Wifi Atks arrives -> replay complete; we land here, not the raw WiFi root or Main Menu.
  p.device.sent.length = 0;
  await p.feed(JSON.stringify({ ev: "menu", seq: 22, type: 0, active: true, title: "Wifi Atks",
    index: 0, options: [{ n: 1, label: "Karma Attack", enabled: true }, { n: 5, label: "Main Menu", enabled: true }] }) + "\n");
  assert.equal(p.api.replayTarget, null, "replay done");
  assert.equal(p.api.menuSnap.title, "Wifi Atks", "Back landed on the launch submenu");
  assert.deepEqual(p.device.sentText(), [], "no further navigation once landed");
});

test("back-landing: a reshaped path stops the replay on a valid menu, never dead/Main Menu", async t => {
  const p = await connected(t);
  p.api.showTab("WiFi"); await tick();
  p.api.trackNavPath("Main Menu"); p.api.trackNavPath("WiFi"); p.api.trackNavPath("Wifi Atks");
  p.api.launchMenuItem("Karma Attack", 3, 7);
  await p.feed(JSON.stringify({ ev: "tool", tool: "karma", running: true, mode: "PASSIVE", channel: 1 }) + "\n");
  await p.els.navBack.click(); await tick();
  await p.feed(JSON.stringify({ ok: true, cmd: "tool.stop", running: false, stopped: "karma" }) + "\n");
  assert.ok(p.api.replayTarget, "armed");
  await p.feed(JSON.stringify({ ev: "menu", seq: 30, type: 0, active: true, title: "Main Menu",
    index: 0, options: [{ n: 0, label: "WiFi", enabled: true }] }) + "\n");   // -> selects WiFi
  p.device.sent.length = 0;
  // WiFi no longer lists "Wifi Atks" (reshaped/firmware changed) -> replay gives up here.
  await p.feed(JSON.stringify({ ev: "menu", seq: 31, type: 0, active: true, title: "WiFi",
    index: 0, options: [{ n: 0, label: "WiFi AP", enabled: true }] }) + "\n");
  assert.equal(p.api.replayTarget, null, "replay gave up");
  assert.deepEqual(p.device.sentText(), [], "no select into a missing submenu");
  assert.equal(p.api.menuSnap.title, "WiFi", "left on the category root, a valid menu");
});

test("back-landing: stays dormant for a shallow launch (demo-style path without Main Menu)", async t => {
  const p = await connected(t);
  p.api.showTab("WiFi"); await tick();
  // A path that doesn't start at the real Main Menu (e.g. demo board) must NOT arm replay.
  p.api.trackNavPath("WiFi"); p.api.trackNavPath("Wifi Atks");
  p.api.launchMenuItem("Karma Attack", 3, 7);
  await p.feed(JSON.stringify({ ev: "tool", tool: "karma", running: true, mode: "PASSIVE", channel: 1 }) + "\n");
  await p.els.navBack.click(); await tick();
  assert.equal(p.api.replayTarget, null, "no replay without a Main Menu-rooted chain");
});

test("tool replies: status/start arbitration + hint, error surfaced", async t => {
  const p = await connected(t);
  await p.feed(status({ running: true }) + "\n");
  assert.match(p.els.scanToggle.className, /state-on/);
  await p.feed(JSON.stringify({ ok: true, cmd: "tool.start", tool: "sniffer",
    running: true, hint: "detector stopped; radio owned by Sniffer" }) + "\n");
  assert.equal(p.els.toolPanelSniffer.style.display, "block",
    "panel shows on start reply, before first data event");
  assert.equal(p.els.menuState.textContent, "▶ running", "hint deduped");
  assert.doesNotMatch(p.els.scanToggle.className, /state-on/, "detector arbitration reflected");
  await p.feed(JSON.stringify({ ok: false, cmd: "tool.start",
    error: "tool start <sdr|channel|sniffer|evilportal|ble>" }) + "\n");
  assert.match(p.els.menuState.textContent, /tool start </);
  assert.match(p.logText(), /error: tool start/);
  // menu-launched tool auto-shows its panel from the menu snapshot alone
  await p.feed(JSON.stringify({ ev: "menu", seq: 9, type: 1, title: "WiFi",
    index: -1, active: false, running: "Evil Portal", options: [] }) + "\n");
  await p.feed(JSON.stringify({ ok: true, cmd: "tool.stop", tool: "sniffer",
    running: false, hint: "tool stopped" }) + "\n");
  assert.equal(p.els.toolPanelEvilportal.style.display, "block");
  assert.equal(p.els.menuState.textContent, "▶ running");
  assert.equal(p.els.menuTitle.textContent, "Evil Portal");
});

test("demo panels: every panel via its category menu, arbitration, stop returns", async t => {
  const p = await demoPage(t);
  const tap = async label => {
    const b = p.els.menuList.children.find(x => x.textContent.includes(label));
    assert.ok(b, label + " in " + p.els.menuList.children.map(x => x.textContent).join());
    await b.click(); await tick();
  };
  await p.els.tabWiFi.click(); await tick();
  assert.ok(p.api.screenState.frames >= 1);
  // SDR via WiFi -> SDR -> Spectrum; panel also hosted on RF tab
  await tap("SDR"); await tap("Spectrum");
  assert.equal(p.els.toolPanelSdr.style.display, "block");
  assert.equal(p.api.demoBoard.running, false, "detector stopped");
  assert.equal(p.els.menuState.textContent, "▶ running");
  p.api.demoTick(1000); await tick();
  assert.equal(p.els.sdrFreq.textContent, "433.92 MHz");
  assert.match(p.els.sdrStatus.textContent, /128 bins · peak \d+% · waterfall [1-9]/);
  assert.doesNotMatch(p.els.sdrStatus.textContent, /DEMO/);
  await p.els.tabRF.click(); await tick();
  assert.equal(p.els.navCard.parent, p.els.catSlotRF);
  assert.equal(p.els.toolPanelSdr.style.display, "block", "SDR panel on RF tab");
  await p.els.sdrFreqUp.click(); await tick();
  assert.equal(p.els.sdrFreq.textContent, "434.02 MHz");
  await p.els.toolStop.click(); await tick();
  assert.equal(p.els.toolPanelSdr.style.display, "none");
  assert.equal(p.api.menuSnap.title, "SDR", "stop returns to parent menu");
  await p.els.navHome.click(); await tick();
  assert.equal(p.api.menuSnap.title, "Radio Frequency", "Home = RF root");

  await p.els.tabWiFi.click(); await tick();
  await tap("Channel Analyzer");
  p.api.demoTick(1000); await tick();
  assert.equal(p.els.toolPanelChannel.style.display, "block");
  assert.equal(p.els.channelBars.children.length, 11);
  assert.doesNotMatch(p.els.channelStatus.textContent, /DEMO/);
  await p.els.navBack.click(); await tick();
  assert.equal(p.api.menuSnap.title, "WiFi");

  await tap("Sniffer");
  p.api.demoTick(1000); await tick();
  assert.equal(p.els.toolPanelSniffer.style.display, "block");
  assert.ok(Number(p.els.snifferStats.children[0].children[0].textContent) > 0);
  await p.els.navBack.click(); await tick();
  assert.equal(p.api.demoBoard.toolRunning, false);

  await tap("Evil Portal");
  p.api.demoTick(5000); await tick();
  assert.equal(p.els.toolPanelEvilportal.style.display, "block");
  assert.match(p.els.evilStatus.textContent, /SSID FreeWiFi · clients [1-9]/);
  assert.ok(p.els.evilCreds.children.some(r => /demo-password/.test(r.children[1].textContent)));
  await p.els.toolStop.click(); await tick();
  assert.equal(p.api.menuSnap.title, "WiFi");

  await p.els.tabBluetooth.click(); await tick();
  assert.equal(p.api.menuSnap.title, "Bluetooth");
  await tap("BLE Scan");
  p.api.demoTick(2000); await tick();
  assert.equal(p.els.toolPanelBle.style.display, "block");
  const rssis = p.els.bleList.children.map(r =>
    Number(r.children[1].textContent.match(/(-?\d+) dBm/)[1]));
  assert.ok(rssis.length >= 3);
  assert.deepEqual(rssis, [...rssis].sort((a, b) => b - a));
  assert.doesNotMatch(p.els.bleStatus.textContent, /DEMO/);
  await p.els.navBack.click(); await tick();
  assert.equal(p.api.menuSnap.title, "Bluetooth");
});

test("demo: menu-launched Sniffer panel; screen stream off outside category tabs", async t => {
  const p = await demoPage(t);
  await p.els.tabWiFi.click(); await tick();
  const snifferBtn = p.els.menuList.children.find(b => /Sniffer/.test(b.textContent));
  await snifferBtn.click(); await tick();
  assert.equal(p.els.toolPanelSniffer.style.display, "block");
  p.api.demoTick(1000); await tick();
  assert.ok(Number(p.els.snifferStats.children[0].children[0].textContent) > 0);
  assert.equal(p.api.demoBoard.screenStream, true);
  await p.els.tabDetector.click(); await tick();
  assert.equal(p.api.demoBoard.screenStream, false);
  const frames = p.api.screenState.frames;
  p.api.demoTick(1000); await tick();
  assert.equal(p.api.screenState.frames, frames);
  await p.els.tabWiFi.click(); await tick();
  assert.equal(p.api.demoBoard.screenStream, true);
  assert.ok(p.api.screenState.frames > frames);
  await p.els.scanToggle.click(); await tick();
  assert.match(p.logText(), /tool running: Sniffer/);
});

test("screen stream pauses while the browser tab is hidden", async t => {
  const p = await connected(t);
  await p.els.tabWiFi.click(); await tick();
  assert.equal(typeof p.document.listeners.visibilitychange, "function");
  p.device.sent.length = 0;
  p.document.hidden = true;
  p.document.listeners.visibilitychange(); await tick();
  assert.deepEqual(p.device.sentText(), ["screen stream off\n"]);
  p.device.sent.length = 0;
  p.document.hidden = false;
  p.document.listeners.visibilitychange(); await tick();
  assert.deepEqual(p.device.sentText(), ["screen stream on\n"]);
  // a fragmented screen frame reassembles across USB packets
  const frame = Buffer.from(screenFrame(3) + "\n");
  const cut = Math.floor(frame.length / 2);
  await p.feed(frame.subarray(0, cut));
  assert.equal(p.api.screenState.frames, 0);
  await p.feed(frame.subarray(cut));
  assert.equal(p.api.screenState.frames, 1);
});

test("demo back/home: Back one level, Home = category root", async t => {
  const p = await demoPage(t);
  await p.els.tabWiFi.click(); await tick();
  const tap = async label => {
    const btn = p.els.menuList.children.find(b => b.textContent.includes(label));
    assert.ok(btn, label + " in " + p.els.menuList.children.map(b => b.textContent).join());
    await btn.click(); await tick();
  };
  await tap("SDR");
  assert.equal(p.api.menuSnap.title, "SDR");
  await tap("Spectrum");
  assert.equal(p.api.menuSnap.running, "SDR Spectrum");
  await p.els.navBack.click(); await tick();
  assert.equal(p.api.menuSnap.title, "SDR", "tool -> parent");
  await p.els.navBack.click(); await tick();
  assert.equal(p.api.menuSnap.title, "WiFi", "one level up");
  await p.els.navBack.click(); await tick();
  assert.equal(p.api.menuSnap.title, "WiFi",
    "Back at the category root auto-recovers, never strands the raw Main Menu");
  await p.els.navHome.click(); await tick();
  assert.equal(p.api.menuSnap.title, "WiFi", "Home = WiFi root");
  // deep again, Home from tool
  await tap("SDR"); await tap("Spectrum");
  await p.els.navHome.click(); await tick();
  assert.equal(p.api.menuSnap.title, "WiFi");
  assert.equal(p.api.demoBoard.toolRunning, false);
  // Bluetooth Home root
  await p.els.tabBluetooth.click(); await tick();
  await tap("BLE Spam");
  assert.equal(p.api.menuSnap.running, "BLE Spam");
  await p.els.navHome.click(); await tick();
  assert.equal(p.api.menuSnap.title, "Bluetooth");
});

test("branding: SquachBruce title/header, upstream attribution kept", async t => {
  assert.match(html, /<title>SquachBruce/);
  assert.match(html, /<h1><img class="logo" src="icons\/icon-192\.png" alt="">SquachBruce<\/h1>/);
  assert.doesNotMatch(html, /<title>Bruce/);
  assert.doesNotMatch(html, /<h1>(?:<img[^>]*>)?Bruce<\/h1>/);
  assert.match(html, /fork of the Bruce firmware/);
  assert.match(html, /SquachWatch/);
});

test("system: screen settings collapsed by default, expandable, still work", async t => {
  // Markup: closed <details> (no open attr) wrapping the screen controls
  const m = html.match(/<details class="screen-settings" id="screenSettings">([\s\S]*?)<\/details>/);
  assert.ok(m, "screen settings details present");
  assert.doesNotMatch(html, /<details[^>]*\bopen\b/, "collapsed by default");
  assert.match(m[1], /Screen settings \(no display on this device\)/);
  for (const id of ["cfgBright", "cfgDimmer", "cfgClock24", "cfgMenuStyle",
                    "cfgTheme", "cfgPri", "cfgSec", "cfgBg"])
    assert.ok(m[1].includes('id="' + id + '"'), id + " inside collapsed section");
  for (const id of ["cfgTmz", "cfgSound", "cfgWifiStart", "cfgDev"])
    assert.ok(!m[1].includes('id="' + id + '"'), id + " stays outside");
  // Tooltips preserved on moved controls + summary
  assert.match(m[1], /id="cfgBright"[^>]*data-tip=/);
  assert.match(m[1], /id="screenSettingsSummary" data-tip=/);
  const p = await demoPage(t);
  await p.els.tabSystem.click(); await tick();
  assert.ok(p.els.screenSettings, "details element in DOM");
  assert.ok(!p.els.screenSettings.open, "closed by default");
  p.els.screenSettings.open = true;               // expand (native toggle)
  assert.equal(p.els.screenSettings.open, true);
  // Controls inside still load/save against the demo board
  await p.els.cfgLoad.click(); await tick();
  assert.equal(String(p.els.cfgBright.value), "100");
  p.els.cfgBright.value = "55";
  p.els.cfgDimmer.value = "30";
  p.els.cfgPri.value = "#00ff00";
  await p.els.cfgSave.click(); await tick();
  assert.equal(p.api.demoBoard.cfg.bright, 55);
  assert.equal(p.api.demoBoard.cfg.dimmerSet, 30);
  assert.equal(p.api.demoBoard.cfg.priColor, 0x07E0);
});

test("category unified: one card, breadcrumb, swaps menu->native/panel, About updates", async t => {
  assert.match(html, /id="navCard"/);
  assert.doesNotMatch(html, /screenCanvas|screenCard|toolsCard|Screen mirror|Quick panels|toolLaunch/);
  assert.doesNotMatch(html, /No tool running|radio has one owner/);
  for (const id of ["navCrumb", "menuTitle", "menuState", "navBack", "navHome",
      "menuRefresh", "toolStop", "screenToggle", "menuList",
      "toolPanelSdr", "navScreen", "aboutBox", "aboutBody"])
    assert.ok(html.includes('id="' + id + '"'), id);
  assert.ok(!html.includes('id="navRadio"'));
  assert.ok(!html.includes('id="toolState"'));

  const p = await demoPage(t);
  assert.match(p.els.aboutSummary.textContent, /About: Detector/);
  await p.els.tabBluetooth.click(); await tick();
  assert.equal(p.els.navCrumb.textContent, "Main Menu › Bluetooth");
  assert.equal(p.els.menuTitle.textContent, "Bluetooth");
  assert.equal(p.els.menuList.style.display, "block");
  assert.match(p.els.aboutSummary.textContent, /About: Bluetooth/);
  const clickLabel = async label => {
    const b = p.els.menuList.children.find(x => x.textContent.includes(label));
    assert.ok(b, label);
    if (b.onpointerover) b.onpointerover();
    await b.click(); await tick();
  };
  await clickLabel("BLE Spam");
  assert.equal(p.els.menuTitle.textContent, "BLE Spam");
  assert.equal(p.els.navCrumb.textContent, "Main Menu › Bluetooth › BLE Spam");
  assert.equal(p.els.menuState.textContent, "▶ running");
  assert.equal(p.els.navScreen.style.display, "block");
  assert.match(p.els.aboutSummary.textContent, /About: BLE Spam/);
  const aboutText = p.els.aboutBody.children.map(c =>
    [c.textContent, ...(c.children || []).map(x => x.textContent)].join(" ")).join(" ");
  assert.match(aboutText, /pairing popups/);
  assert.match(aboutText, /Output:/);
  assert.match(aboutText, /Limits:/);
  await p.els.navBack.click(); await tick();
  assert.equal(p.els.menuTitle.textContent, "Bluetooth");
  assert.equal(p.els.navCrumb.textContent, "Main Menu › Bluetooth");
  await clickLabel("BLE Scan");
  assert.equal(p.els.toolPanelBle.style.display, "block");
  assert.match(p.els.aboutSummary.textContent, /About: BLE Scan/);
  await p.els.navBack.click(); await tick();
  assert.equal(p.els.menuTitle.textContent, "Bluetooth");
  await p.els.navHome.click(); await tick();
  assert.equal(p.els.menuTitle.textContent, "Bluetooth", "Home = category root");
  // WiFi menu has no Detector row (own tab); Detector tab still works
  await p.els.tabWiFi.click(); await tick();
  assert.ok(!p.els.menuList.children.some(b => /Detector/.test(b.textContent)),
    "Detector hidden in WiFi menu");
  assert.ok(!html.includes('id="toolPanelDetector"'), "dead WiFi detector panel removed");
  await p.els.tabDetector.click(); await tick();
  assert.equal(p.api.currentTab, "Detector");
  assert.match(p.els.aboutSummary.textContent, /About: Detector/);
  // System About + files section
  await p.els.tabSystem.click(); await tick();
  assert.match(p.els.aboutSummary.textContent, /About: System/);
});

test("system config: Config-menu settings round-trip in demo", async t => {
  const p = await demoPage(t);
  await p.els.tabSystem.click(); await tick();
  await p.els.cfgLoad.click(); await tick();
  assert.equal(p.els.ledState.textContent, "No RGB LED on this board.");
  assert.equal(p.els.cfgLedColor.disabled, true);
  assert.ok(p.els.cfgStartup.children.some(o => o.value === "Clock"));
  assert.ok(p.els.menuToggles.children.length >= 5);
  assert.ok(p.els.pinFields.querySelectorAll(".pinField").length >= 20);
  p.els.cfgInstantBoot.value = "true";
  p.els.cfgKeyboardLang.value = "AZERTY";
  p.els.cfgBleName.value = "Keyboard_X";
  p.els.cfgWifiMac.value = "AA:BB:CC:DD:EE:FF";
  p.els.cfgEvilNames.value = "FreeWiFi, Airport";
  p.els.cfgRfModule.value = "1";
  p.els.cfgRfFreq.value = "315";
  const pin = p.els.pinFields.querySelectorAll(".pinField")
    .find(i => i.dataset.pinKey === "pin_cc1101_cs");
  assert.ok(pin); pin.value = "10";
  const wifiToggle = p.els.menuToggles.querySelectorAll(".menuToggle")
    .find(i => i.value === "WiFi");
  wifiToggle.checked = false;
  await p.els.cfgSave.click(); await tick(30);
  const c = p.api.demoBoard.cfg;
  assert.equal(c.instantBoot, 1);
  assert.equal(c.keyboardLang, "AZERTY");
  assert.equal(c.bleName, "Keyboard_X");
  assert.equal(c.wifiMac, "AA:BB:CC:DD:EE:FF");
  assert.equal(c.evilWifiNames.join(","), "FreeWiFi,Airport");
  assert.equal(c.rfModule, 1);
  assert.equal(c.rfFreq, 315);
  assert.equal(c.pins.cc1101.cs, 10);
  assert.ok(c.disabledMenus.includes("WiFi"));
});

test("system power/bleapi/appstore commands in demo", async t => {
  const p = await demoPage(t);
  await p.els.tabSystem.click(); await tick();
  // It takes the board away from this page, so it asks first.
  let asked = ""; p.ctx.confirm = msg => { asked = msg; return false; };
  await p.els.bleApiToggle.click(); await tick();
  assert.match(asked, /only answer over Bluetooth/);
  assert.equal(p.api.demoBoard.cfg.bleApi, false);
  p.ctx.confirm = () => true;
  await p.els.bleApiToggle.click(); await tick();
  assert.equal(p.api.demoBoard.cfg.bleApi, true);
  assert.match(p.els.bleApiToggle.className, /state-on/);
  await p.els.appStoreBtn.click(); await tick();
  assert.match(p.els.cfgStatus.textContent, /app store installed/);
  await p.els.powerSleep.click(); await tick();
  assert.equal(p.api.demoBoard.cfg.sleeping, true);
  await p.api.send("sys info"); await tick();
  assert.equal(p.api.demoBoard.cfg.sleeping, false, "sys info wakes");
});

test("about: fallback for unknown tool, dedupe audit", async t => {
  assert.doesNotMatch(html, /No tool running|radio has one owner|Quick panels|toolLaunch|tabNavigator|tabFiles/);
  const p = await demoPage(t);
  p.api.updateAbout("Some New Tool");
  assert.equal(p.els.aboutSummary.textContent, "About: Some New Tool");
  const text = p.els.aboutBody.children.map(c =>
    [c.textContent, ...(c.children || []).map(x => x.textContent)].join(" ")).join(" ");
  assert.match(text, /Output:/);
  assert.match(text, /Limits:/);
  // demo indicated once in chrome
  assert.equal(p.els.conn.textContent, "simulated board");
  assert.equal(p.els.demobanner.style.display, "block");
  assert.match(html, /DEMO MODE — simulated/);
  // Logic Analyzer (re-enabled in firmware) has an honest About: needs probes, 3.3V, SUMP
  p.api.updateAbout("Logic Analyzer");
  assert.equal(p.els.aboutSummary.textContent, "About: Logic Analyzer");
  const la = p.els.aboutBody.children.map(c =>
    [c.textContent, ...(c.children || []).map(x => x.textContent)].join(" ")).join(" ");
  assert.match(la, /probe/i, "About flags that LA needs physical probes");
  assert.match(la, /3\.3\s*V/i, "About warns 3.3V logic only");
  assert.match(la, /SUMP|sigrok|PulseView/, "About names the SUMP/sigrok transport");
});

test("terminal command reference: link, list, filter, insert-on-click", async t => {
  assert.match(html, /id="cmdRefLink" href="commands\.html"/);
  assert.match(html, /<details class="cmdref" id="cmdRef">/);
  const p = await demoPage(t);
  const total = p.api.COMMAND_REFERENCE.reduce((n, c) => n + c[1].length, 0);
  assert.ok(total >= 140, "reference entries: " + total);
  let items = p.els.cmdList.querySelectorAll(".cmditem");
  assert.equal(items.length, total);
  assert.match(p.els.cmdCount.textContent, new RegExp("\\(" + total + "\\)"));
  // categories render as collapsible sections, closed while browsing
  let secs = p.els.cmdList.querySelectorAll(".cmdsec");
  assert.equal(secs.length, p.api.COMMAND_REFERENCE.length);
  assert.equal(secs[0].open, false);
  assert.match(secs[0].children[0].textContent, /^Detector/);
  // filter narrows to matching commands and expands their section
  p.els.cmdSearch.value = "detector hunt";
  p.els.cmdSearch.oninput();
  items = p.els.cmdList.querySelectorAll(".cmditem");
  assert.equal(items.length, 1);
  assert.match(items[0].children[0].textContent, /detector hunt/);
  secs = p.els.cmdList.querySelectorAll(".cmdsec");
  assert.equal(secs.length, 1);
  assert.equal(secs[0].open, true);
  // tap inserts into the terminal input, green state, does not run
  const sentBefore = p.api.demoBoard.log ? p.api.demoBoard.log.length : 0;
  await items[0].click(); await tick();
  assert.equal(p.els.termInput.value, "detector hunt AA:BB:CC:DD:EE:FF");
  assert.match(items[0].className, /state-on/);
  // clearing the filter restores the full list
  p.els.cmdSearch.value = "";
  p.els.cmdSearch.oninput();
  assert.equal(p.els.cmdList.querySelectorAll(".cmditem").length, total);
  assert.equal(p.els.cmdList.querySelectorAll(".cmdsec").length,
    p.api.COMMAND_REFERENCE.length);
});

// ---------- Crack tab (handshake capture + hashcat export + quick check) ----------
test("crack: deauth off by default, AP scan, capture, export, quick check", async t => {
  assert.match(html, /id="tabCrack"[^>]*data-tip=/);
  assert.match(html, /id="panelCrack"/);
  assert.doesNotMatch(html, /id="crackDeauth"[^>]*\bchecked\b/,
    "deauth toggle starts off");
  const p = await demoPage(t);
  await p.els.tabCrack.click(); await tick();
  assert.equal(p.api.currentTab, "Crack");
  assert.match(p.els.aboutSummary.textContent, /About: Crack/);
  assert.equal(p.els.crackDeauth.checked, false);
  // scan lists demo APs as buttons
  await p.els.crackScan.click(); await tick();
  const aps = p.els.crackApList.children.filter(b => b.tagName === "button");
  assert.equal(aps.length, 3);
  assert.match(aps[0].textContent, /HomeWiFi.*AA:BB:CC:DD:EE:01/);
  aps[0].click(); await tick();
  assert.match(p.els.crackTarget.textContent, /HomeWiFi/);
  assert.equal(p.els.crackStart.disabled, false);
  // capture: M1/M2/handshake appear as the simulated radio runs
  await p.els.crackStart.click(); await tick();
  assert.equal(p.api.demoBoard.crack.running, true);
  p.api.demoTick(2000); await tick();
  assert.equal(p.api.demoBoard.crack.m2, true);
  assert.match(p.els.crackStatus.textContent, /handshake ready/);
  // export downloads the .hc22000 line
  await p.els.crackExport.click(); await tick();
  const dl = p.downloads[p.downloads.length - 1];
  assert.match(dl.parts[0], /^WPA\*02\*/);
  assert.match(p.els.crackHashText.value, /^WPA\*02\*/);
  // quick check finds the known demo password in the common list
  await p.els.crackCheck.click();
  assert.match(p.els.crackCheckResult.textContent, /"sunshine" matches/);
  // the deauth toggle is explicit and reaches the board while capturing
  p.els.crackDeauth.checked = true;
  p.els.crackDeauth.onchange();
  await tick();
  assert.equal(p.api.demoBoard.crack.deauth, true);
  // extra password is tried first, a wrong one reports honestly
  p.api.demoBoard.crack.deauth = false;
  p.els.crackPw.value = "definitely-not-it";
  await p.els.crackCheck.click();
  assert.match(p.els.crackCheckResult.textContent, /"sunshine" matches/);
});

test("crack quick check: malformed capture is rejected, not run", async t => {
  const p = await demoPage(t);
  p.api.handleLine(JSON.stringify({ ev: "crack", running: true, channel: 6,
    deauth: false, beacons: 1, eapol: 0, m1: false, m2: false, pmkid: false,
    handshake: false, deauthSent: 0, hash: "WPA*bogus" }));
  assert.equal(p.els.crackCheck.disabled, false);
  await p.els.crackCheck.click();
  assert.match(p.els.crackCheckResult.textContent, /Capture a handshake first/);
});

// ---------- Pocket mode (Hide screen): mobile-only black-out overlay ----------
const sleep = ms => new Promise(r => setTimeout(r, ms));
function makeWakeLock() {
  const s = { requested: 0, released: 0, deny: false, releaseCb: null };
  const sentinel = {
    release() { s.released++; if (s.releaseCb) s.releaseCb(); return Promise.resolve(); },
    addEventListener(type, cb) { if (type === "release") s.releaseCb = cb; },
  };
  s.wakeLock = { request() {
    s.requested++;
    return s.deny ? Promise.reject(new Error("denied")) : Promise.resolve(sentinel);
  } };
  return s;
}

test("pocket: Hide screen shows on a mobile UA, stays hidden on desktop", t => {
  const m = loadPage(t, { userAgent: "Mozilla/5.0 (Linux; Android 14; OnePlus) Mobile" });
  assert.equal(m.api.isMobileDevice(), true);
  assert.equal(m.els.hideScreenBtn.hidden, false);
  const d = loadPage(t, { userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" });
  assert.equal(d.api.isMobileDevice(), false);
  assert.equal(d.els.hideScreenBtn.hidden, true);
});

test("pocket: open blacks out the screen; unlock restores the exact prior tab", t => {
  const p = loadPage(t);
  p.api.showTab("Signal");
  assert.equal(p.api.currentTab, "Signal");
  p.api.openPocket();
  assert.equal(p.api.pocketOpen, true);
  assert.equal(p.els.pocketOverlay.hidden, false);
  assert.equal(p.document.body.style.overflow, "hidden");   // scroll locked
  p.api.closePocket();
  assert.equal(p.api.pocketOpen, false);
  assert.equal(p.els.pocketOverlay.hidden, true);
  assert.equal(p.api.currentTab, "Signal");                 // back where we were
  assert.equal(p.document.body.style.overflow, "");
});

test("pocket: one long press past the threshold unlocks", async t => {
  const p = loadPage(t);
  p.api.setPocketHoldMs(20);
  p.api.openPocket();
  p.api.pocketPressDown(1, 10, 10);
  await sleep(50);
  assert.equal(p.api.pocketOpen, false);
});

test("pocket: a short tap does not unlock", async t => {
  const p = loadPage(t);
  p.api.setPocketHoldMs(60);
  p.api.openPocket();
  p.api.pocketPressDown(1, 10, 10);
  p.api.pocketPressUp(1);
  await sleep(90);
  assert.equal(p.api.pocketOpen, true);
  p.api.closePocket();
});

test("pocket: releasing before the threshold cancels the unlock", async t => {
  const p = loadPage(t);
  p.api.setPocketHoldMs(60);
  p.api.openPocket();
  p.api.pocketPressDown(1, 10, 10);
  await sleep(25);
  p.api.pocketPressUp(1);
  await sleep(70);
  assert.equal(p.api.pocketOpen, true);
  p.api.closePocket();
});

test("pocket: a second finger / palm never unlocks", async t => {
  const p = loadPage(t);
  p.api.setPocketHoldMs(30);
  p.api.openPocket();
  p.api.pocketPressDown(1, 10, 10);
  p.api.pocketPressDown(2, 80, 80);     // multi-touch: cancels the hold
  await sleep(55);
  assert.equal(p.api.pocketOpen, true);
  p.api.closePocket();
});

test("pocket: drifting the finger past tolerance cancels the unlock", async t => {
  const p = loadPage(t);
  p.api.setPocketHoldMs(40);
  p.api.openPocket();
  p.api.pocketPressDown(1, 10, 10);
  p.api.pocketPressMove(1, 220, 220);   // a swipe, not a stable hold
  await sleep(65);
  assert.equal(p.api.pocketOpen, true);
  p.api.closePocket();
});

test("pocket: wake lock requested on hide, released on unlock", async t => {
  const w = makeWakeLock();
  const p = loadPage(t, { wakeLock: w.wakeLock });
  p.api.openPocket();
  await tick();
  assert.equal(w.requested, 1);
  p.api.closePocket();                  // no board connected → drop the lock
  await tick();
  assert.equal(w.released, 1);
});

test("pocket: wake-lock denial still blacks out the screen", async t => {
  const w = makeWakeLock(); w.deny = true;
  const p = loadPage(t, { wakeLock: w.wakeLock });
  p.api.openPocket();
  await tick();
  assert.equal(w.requested, 1);
  assert.equal(p.api.pocketOpen, true);
  p.api.closePocket();
});

test("pocket: lock re-acquired on visibilitychange while still hidden", async t => {
  const w = makeWakeLock();
  const p = loadPage(t, { wakeLock: w.wakeLock });
  p.api.openPocket();
  await tick();
  assert.equal(w.requested, 1);
  if (w.releaseCb) w.releaseCb();       // OS dropped the lock while pocketed
  p.fire("visibilitychange");
  await tick();
  assert.equal(w.requested, 2);
  p.api.closePocket();
});

test("pocket: page keeps scanning while hidden, and a USB drop stays hidden", async t => {
  const p = await connected(t);
  p.api.openPocket();
  await p.feed(det() + "\n");
  assert.equal(p.api.detections.size, 1);   // detections still processed underneath
  assert.equal(p.api.pocketOpen, true);
  if (p.listeners.disconnect) p.listeners.disconnect({ device: p.device });
  await tick();
  assert.equal(p.api.pocketOpen, true);      // disconnect does not unlock
  p.api.closePocket();
});

// ---------- WiFite: dedicated JSON panel (scan table + actions + log) ----------
const wfEvent = (over = {}) => JSON.stringify({
  ev: "tool", tool: "wifite", running: true, mode: "scan", scanning: false, busy: false,
  stopping: false, sel: -1, result: "", error: "", log: ["scan complete"],
  targets: [
    { mac: "AA:BB:CC:00:11:01", ssid: "HomeWPS", ch: 6, rssi: -52, wps: true, locked: 0, cli: 2 },
    { mac: "AA:BB:CC:00:11:02", ssid: "", ch: 11, rssi: -70, wps: false, locked: -1, cli: 0 },
  ],
  ...over });

test("wifite: tool event renders the scan table + status", async t => {
  const p = await connected(t);
  p.api.handleLine(wfEvent());
  assert.equal(p.api.toolState.tool, "wifite");
  assert.equal(p.els.wfRows.children.length, 2);
  assert.match(p.els.wfRows.children[0].textContent, /HomeWPS/);
  assert.match(p.els.wfRows.children[1].textContent, /<hidden>/);   // empty ssid shown as hidden
  assert.match(p.els.wfStatus.textContent, /2 networks/);
  assert.match(p.els.wfLog.textContent, /scan complete/);
});

test("wifite: tapping a row selects by BSSID (not index, survives reorder)", async t => {
  const p = await connected(t);
  p.api.handleLine(wfEvent());
  p.device.sent.length = 0;
  p.els.wfRows.children[0].click();
  assert.ok(p.device.sentText().includes("tool set select AA:BB:CC:00:11:01\n"),
    p.device.sentText().join(","));
});

test("wifite: selecting a target reveals attack buttons that send the attack", async t => {
  const p = await connected(t);
  p.api.handleLine(wfEvent({ sel: 0 }));
  assert.equal(p.els.wfActions.style.display, "");
  assert.equal(p.els.wfAuto.disabled, false);
  assert.match(p.els.wfRows.children[0].className, /sel/);          // selected row highlighted
  p.device.sent.length = 0;
  p.els.wfPixie.click();
  assert.ok(p.device.sentText().includes("tool set attack pixie\n"), p.device.sentText().join(","));
});

test("wifite: busy shows Stop + mode; idle hides Stop and shows the result", async t => {
  const p = await connected(t);
  p.api.handleLine(wfEvent({ sel: 0, busy: true, mode: "pixie" }));
  assert.equal(p.els.wfStop.style.display, "");
  assert.match(p.els.wfStatus.textContent, /pixie/);
  assert.equal(p.els.wfAuto.disabled, true);                        // no attacks while busy
  p.api.handleLine(wfEvent({ sel: 0, busy: false, result: "WPS PIN 12345670" }));
  assert.equal(p.els.wfStop.style.display, "none");
  assert.match(p.els.wfResult.textContent, /12345670/);
});

test("wifite: scanning -> finished transition flips the status line", async t => {
  const p = await connected(t);
  p.api.handleLine(wfEvent({ scanning: true, targets: [] }));
  assert.match(p.els.wfStatus.textContent, /scanning/i);
  p.api.handleLine(wfEvent({ scanning: false }));          // sweep done, targets present
  assert.doesNotMatch(p.els.wfStatus.textContent, /scanning/i);
  assert.match(p.els.wfStatus.textContent, /network/i);
});

test("wifite: an error field renders a prominent banner and clears when empty", async t => {
  const p = await connected(t);
  p.api.handleLine(wfEvent({ error: "attack rejected (bad channel/PIN or AP gone)" }));
  assert.equal(p.els.wfError.style.display, "");
  assert.match(p.els.wfError.textContent, /rejected/);
  p.api.handleLine(wfEvent({ error: "" }));
  assert.equal(p.els.wfError.style.display, "none");
});

test("wifite: stopping state disables actions + rescan and shows stopping…", async t => {
  const p = await connected(t);
  p.api.handleLine(wfEvent({ sel: 0, stopping: true, busy: false }));
  assert.match(p.els.wfStatus.textContent, /stopping/i);
  assert.equal(p.els.wfRescan.disabled, true);      // no new scan mid-teardown
  assert.equal(p.els.wfAuto.disabled, true);        // no attack mid-teardown
  assert.equal(p.els.wfStop.disabled, true);        // nothing to cancel while stopping
  assert.equal(p.els.wfStop.style.display, "");      // Stop stays visible during teardown
});

test("wifite: Stop is available during a scan and cancels it", async t => {
  const p = await connected(t);
  p.api.handleLine(wfEvent({ scanning: true }));
  assert.equal(p.els.wfStop.style.display, "");       // Stop shown during scan
  assert.equal(p.els.wfStop.disabled, false);
  assert.match(p.els.wfStop.textContent, /scan/i);    // labelled "Stop scan"
  p.device.sent.length = 0;
  p.els.wfStop.click();
  assert.ok(p.device.sentText().includes("tool set stop\n"), p.device.sentText().join(","));
});

test("wifite: Rescan button sends tool set rescan", async t => {
  const p = await connected(t);
  p.api.handleLine(wfEvent());
  p.device.sent.length = 0;
  p.els.wfRescan.click();
  assert.ok(p.device.sentText().includes("tool set rescan\n"));
});

test("about: the WiFi, Bluetooth and RF menu rows have their own text, not the fallback", async t => {
  const p = await demoPage(t);
  // Read the rows from the firmware menus, so a new tool without a text fails here.
  const rows = [];
  for (const [file, skip] of [["WifiMenu.cpp", ["ReverseShell", "Dual Band Analyzer"]], ["BleMenu.cpp", ["BLE Sniffer"]], ["RFMenu.cpp", []]]) {
    const src = readFileSync(path.join(here, "../../src/core/menu_items/" + file), "utf8");
    const menu = src.slice(src.indexOf("::optionsMenu()"), src.indexOf("loopOptions("));
    for (const m of menu.matchAll(/\{"([^"]+)",/g))
      if (!skip.includes(m[1]) && m[1] !== "Config") rows.push(m[1]);
  }
  assert.ok(rows.length > 36, "menu rows found: " + rows.length);
  for (const label of rows) {
    p.api.updateAbout(label);
    const parts = p.els.aboutBody.children;
    assert.ok(!/^Bruce tool:/.test(parts[0].textContent), "no About text for " + label);
    assert.ok(parts[1].children.length > 0, "no steps for " + label);
    assert.match(parts[2].textContent, /^Output: \S/, label);
    assert.match(parts[3].textContent, /^Limits: \S/, label);
  }
});

test("about: submenu rows, same name in two menus, and rows that carry their value", async t => {
  const p = await connected(t);
  const about = label => { p.api.updateAbout(label);
    return p.els.aboutSummary.textContent + " | " + p.els.aboutBody.children[0].textContent; };
  await p.feed(menuLine(41, "SDR", ["Spectrum", "Freq: 2437"], { type: 1 }) + "\n");
  assert.match(about("Spectrum"), /About: SDR Spectrum \| Receive-only/);
  assert.match(about("Freq: 2437"), /Sets the frequency/);
  assert.match(about("Rate: 80M"), /samples per second/);
  await p.feed(menuLine(42, "Radio Frequency", ["Spectrum"], { type: 1 }) + "\n");
  assert.match(about("Spectrum"), /About: Spectrum \|/);
  for (const label of ["Target Atks", "Deauth Flood", "Record IQ", "RSSI Spectrum", "Listen"])
    assert.doesNotMatch(about(label), /Bruce tool:/, label);
  assert.match(about("Something new"), /Bruce tool: Something new/);
});

test("launch: only tools the page can't finish ask first", async t => {
  const p = await demoPage(t);
  const asked = [];
  p.ctx.confirm = msg => { asked.push(msg); return false; };
  for (const label of ["Start WiFi AP", "Connect to Wifi", "SOCKS4 Proxy", "Jam Detect"]) p.api.launchMenuItem(label, 0, 1);
  assert.deepEqual(asked, []);
  p.api.launchMenuItem("SSH", 0, 1);
  assert.match(asked[0], /type on the board itself.*Back cancels/);
  p.api.launchMenuItem("Bad BLE", 0, 1);
  assert.match(asked[1], /can hang/);
  assert.equal(asked.length, 2);
});

test("nav: a submenu dispatch blink does not flash the purple screen; a real tool shows after a confirm", async t => {
  const p = await connected(t);
  p.api.showTab("Bluetooth");
  const runFrame = (seq, running) => JSON.stringify({ ev: "menu", seq, type: 1, active: false,
    running, title: "Bluetooth", index: -1,
    options: [{ n: 0, label: "BLE Spam", enabled: true, selected: false },
              { n: 1, label: "BLE Scan", enabled: true, selected: false }] }) + "\n";
  await p.feed(menuLine(10, "Bluetooth", ["BLE Spam", "BLE Scan"]) + "\n");
  assert.equal(p.els.navScreen.style.display, "none");
  // dispatch blink: running label, no active menu, parent rows still present
  await p.feed(runFrame(11, "BLE Spam"));
  assert.equal(p.els.navScreen.style.display, "none", "no purple on the dispatch blink");
  assert.equal(p.els.menuList.style.display, "block");
  // a submenu resolves to an active menu -> still no purple, blink forgotten
  await p.feed(menuLine(12, "Wifi Atks", ["Target Atks"]) + "\n");
  assert.equal(p.els.navScreen.style.display, "none");
  // a real screen-only tool stays running-no-active; purple appears only after the confirm
  await p.feed(runFrame(13, "BLE Spam"));
  assert.equal(p.els.navScreen.style.display, "none", "not confirmed yet");
  await sleep(820); await tick();
  assert.equal(p.els.navScreen.style.display, "block", "confirmed real tool -> screen shown");
});

test("wifite: the WiFi menu label launches the engine (tool start wifite)", async t => {
  const p = await connected(t);
  assert.equal(p.api.MENU_ENGINE_PANELS["WiFite"], "wifite");
  p.device.sent.length = 0;
  p.api.launchMenuItem("WiFite", 5, 1);
  assert.ok(p.device.sentText().includes("tool start wifite\n"), p.device.sentText().join(","));
});

test("wifite demo: start populates targets and an attack yields a result", async t => {
  const p = loadPage(t);
  p.api.startDemo();
  await p.api.send("tool start wifite"); await tick();
  p.api.demoTick(4000); await tick();                               // targets appear over ticks
  assert.equal(p.api.toolState.tool, "wifite");
  assert.ok(p.els.wfRows.children.length >= 1, "demo targets populate");
  await p.api.send("tool set select 0"); await tick();
  await p.api.send("tool set attack pixie"); await tick();
  p.api.demoTick(2000); await tick();                               // attack runs to completion
  assert.match(p.els.wfResult.textContent, /PIN/);
});
