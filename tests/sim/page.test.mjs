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
const scriptSrc = html.match(/<script>([\s\S]*)<\/script>/)[1];
const HOOK = `
;globalThis.__test = { handleLine, connect, send, render, detections, history,
  huntPoints, showTab, fsList, request, b64enc, b64dec,
  startDemo, stopDemo, demoTick, parseBinlog, screenState, toolState,
  startTool, b64encodeBytes,
  get currentTab() { return currentTab; }, get screenOn() { return screenOn; },
  stopReading: () => { reading = false; },
  get device() { return device; }, get epIn() { return epIn; },
  get epOut() { return epOut; }, get demoBoard() { return demoBoard; },
  get serialPort() { return serialPort; },
  get transportKind() { return transportKind; },
  transportCandidates, isAndroidPlatform,
  get menuSnap() { return menuSnap; }, get fsCwd() { return fsCwd; } };`;

class El {
  constructor(tag, id = "") {
    this.tagName = tag; this.id = id; this.children = [];
    this.style = {}; this.disabled = false; this.value = "";
    this.textContent = ""; this.className = ""; this.title = "";
    this.onclick = null; this.onchange = null;
    this.scrollTop = 0; this.scrollHeight = 999; this._html = ""; this._b = null;
    this.checked = false; this.files = []; this.width = 800; this.height = 180;
    this.href = ""; this.download = "";
  }
  get childNodes() { return this.children; }
  get firstChild() { return this.children[0] ?? null; }
  set innerHTML(v) {
    this._html = v;
    const tds = (v.match(/<td/g) || []).length;
    this.children = Array.from({ length: tds }, () => new El("td"));
  }
  get innerHTML() { return this._html; }
  appendChild(c) { this.children.push(c); return c; }
  removeChild(c) { this.children = this.children.filter(x => x !== c); return c; }
  querySelector(sel) {
    if (sel === "b") return (this._b ??= new El("b"));
    throw new Error("fake DOM: querySelector " + sel);
  }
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
      fill: rec("fill"), fillText: rec("fillText"), drawImage: rec("drawImage"),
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
                       rejectSerialPicker = null, userAgent = "", transport = "auto" } = {}) {
  const els = {};
  for (const m of html.matchAll(/ id="(\w+)"/g)) els[m[1]] = new El("div", m[1]);
  els.filter.value = "med";           // <option selected> in the page
  els.fsSelect.value = "littlefs";
  els.transport.value = transport;     // <option selected> in the page
  const document = { hidden: false, listeners: {},
    getElementById: id => els[id], createElement: tag => new El(tag),
    addEventListener: (type, fn) => { document.listeners[type] = fn; } };
  const listeners = {};
  const serialListeners = {};
  const pickerCalls = [];
  const serialPickerCalls = [];
  const navigator = { userAgent };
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
  const ctx = vm.createContext({ document, navigator, console, TextEncoder, TextDecoder,
    URLSearchParams, location: { search }, queueMicrotask, Blob, URL,
    prompt: () => "renamed.txt", confirm: () => true,
    setInterval: () => 0, clearInterval: () => {}, setTimeout, clearTimeout });
  vm.runInContext(scriptSrc + HOOK, ctx);
  const api = ctx.__test;
  t.after(async () => { api.stopReading(); device.push(Buffer.alloc(0)); await tick(); });
  return { els, device, port, api, document, pickerCalls, serialPickerCalls,
           listeners, serialListeners, downloads,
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
  for (const id of ["start", "stop", "refresh", "clear", "filter", "huntmac", "hunt", "huntoff"])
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
  assert.equal(p.els.start.disabled, true);
  assert.equal(p.api.device, null);
});

test("connect: picker rejection -> error logged, UI disabled", async t => {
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
  assert.equal(p.els.start.disabled, true);
  assert.match(p.logText(), /device disconnected/);
});

test("read error breaks loop and disables UI", async t => {
  const p = await connected(t);
  p.device._readError = new Error("device gone");
  p.device.push(det() + "\n");        // wakes pending read; next read fails
  await tick();
  assert.match(p.logText(), /read error: device gone/);
  assert.equal(p.els.start.disabled, true);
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
  await p.els.start.click(); await tick();
  assert.deepEqual(p.port.sentText(), ["detector start\n", "detector list\n"]);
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
  assert.match(p.els.devstatus.textContent, /scanning \(full, ch 6\)/);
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
  assert.equal(p.els.start.disabled, true);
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
  assert.equal(q.els.start.disabled, true);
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
test("start/stop/refresh/clear emit byte-exact commands", async t => {
  const p = await connected(t);
  await p.els.start.click(); await tick();
  assert.deepEqual(p.device.sentText(), ["detector start\n", "detector list\n"]);
  p.device.sent.length = 0;
  await p.els.stop.click(); await tick();
  assert.deepEqual(p.device.sentText(), ["detector stop\n"]);
  p.device.sent.length = 0;
  await p.els.refresh.click(); await tick();
  assert.deepEqual(p.device.sentText(), ["detector list\n", "detector status\n"]);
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
  assert.deepEqual(p.device.sentText(), ["detector hunt AA:BB:CC:DD:EE:FF\n"]);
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
  await p.feed(det() + "\n");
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
  const row = p.els.rows.children[0];
  assert.match(row.innerHTML, /BLE/);
  assert.match(row.innerHTML, /badge med">med</);
  assert.match(row.innerHTML, /1×/);
  assert.equal(row.children[3].textContent, "Apple");
  await p.feed(det({ mac: "00:00:00:00:00:08", ch: 11 }) + "\n");
  assert.ok(p.els.rows.children.some(r => /ch11/.test(r.innerHTML)));
});

test("render: name/vendor/type go through textContent, not innerHTML", async t => {
  const p = await connected(t);
  await p.feed(det({ name: "<img src=x onerror=alert(1)>", vendor: "" }) + "\n");
  const row = p.els.rows.children[0];
  assert.equal(row.children[3].textContent, "<img src=x onerror=alert(1)>");
  assert.doesNotMatch(row.innerHTML, /<img/);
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

test("status line renders running/filter/count/hunting", async t => {
  const p = await connected(t);
  await p.feed(status() + "\n");
  assert.equal(p.els.devstatus.textContent, "scanning (full, ch 6) · filter med · 2 found");
  await p.feed(status({ hunting: true, huntMac: "AA:BB:CC:DD:EE:FF" }) + "\n");
  assert.match(p.els.devstatus.textContent, /hunting AA:BB:CC:DD:EE:FF$/);
  await p.feed(status({ running: false, mode: "stopped", channel: 0, count: 0 }) + "\n");
  assert.match(p.els.devstatus.textContent, /^stopped · filter med · 0 found/);
});

// ---------- characterization of known page bugs (see README) ----------
test("ok-replies trigger status refresh (devstatus never stale)", async t => {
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

test("demo: button starts sim, banner + DEMO conn label, scan auto-starts", async t => {
  const p = await demoPage(t);
  assert.ok(p.api.demoBoard);
  assert.equal(p.els.demobanner.style.display, "block");
  assert.match(p.els.conn.textContent, /DEMO MODE/);
  assert.equal(p.els.demo.textContent, "Exit demo");
  assert.equal(p.els.connect.disabled, true);
  assert.equal(p.els.start.disabled, false);
  assert.match(p.logText(), /DEMO MODE: simulated board/);
  assert.match(p.els.devstatus.textContent, /scanning \(full, ch \d+\)/);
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
  assert.equal(p.els.rows.children.length, types.length);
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
  assert.deepEqual(types, ["AXON", "DEAUTH", "EVIL TWIN", "FLOCK"]);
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
  await p.els.stop.click(); await tick();
  assert.match(p.els.devstatus.textContent, /^stopped/);
  p.api.demoTick(60000); await tick();   // no spawns/expiry while stopped
  assert.equal(p.api.detections.size, sizeAtStop);
  await p.els.refresh.click(); await tick();
  assert.equal(p.api.detections.size, sizeAtStop);  // list = same set
  await p.els.start.click(); await tick();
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
  assert.equal(p.els.start.disabled, true);
  assert.equal(p.api.detections.size, 0);
  const q = await connected(t);
  assert.equal(q.els.demo.disabled, true);
  await q.els.demo.click(); await tick();
  assert.equal(q.api.demoBoard, null);
});

// ---------- Phase 2: tabs / navigator / files / system / terminal / offload ----------
test("tabs switch panels; navigator/files/system request fresh data", async t => {
  const p = await demoPage(t);
  await p.els.tabNavigator.click(); await tick();
  assert.equal(p.els.panelNavigator.className, "panel active");
  assert.equal(p.els.panelDetector.className, "panel");
  assert.equal(p.els.tabNavigator.className, "active");
  assert.match(p.logText(), /> menu get/);
  await p.els.tabFiles.click(); await tick();
  assert.match(p.logText(), /> files list littlefs/);
  await p.els.tabSystem.click(); await tick();
  assert.match(p.logText(), /> sys info/);
  await p.els.tabTerminal.click(); await tick();
  assert.equal(p.els.panelTerminal.className, "panel active");
});

test("demo navigator: mirror renders, tap launches submenu then tool, back/home", async t => {
  const p = await demoPage(t);
  assert.equal(p.api.menuSnap.title, "Main Menu");
  assert.equal(p.els.menuList.children.length, 5);
  assert.match(p.els.menuList.children[0].textContent, /WiFi/);
  await p.els.menuList.children[0].click(); await tick();   // WiFi submenu
  assert.equal(p.api.menuSnap.title, "WiFi");
  assert.equal(p.api.menuSnap.options.length, 6, "firmware menu incl. Main Menu");
  assert.equal(p.els.menuList.children.length, 5, "Main Menu filtered from UI");
  assert.ok(!p.els.menuList.children.some(b => /Main Menu/.test(b.textContent)));
  await p.els.navDown.click(); await tick();                // highlight Sniffer
  assert.equal(p.api.menuSnap.index, 1);
  await p.els.navSelect.click(); await tick();              // launch Sniffer
  assert.equal(p.api.menuSnap.active, false);
  assert.equal(p.api.menuSnap.running, "Sniffer");
  assert.match(p.els.menuState.textContent, /running: Sniffer/);
  assert.equal(p.api.demoBoard.running, false, "arbitration stopped detector");
  // detector start refused while tool running
  await p.els.start.click(); await tick();
  assert.match(p.logText(), /tool running: Sniffer/);
  await p.els.navBack.click(); await tick();
  assert.equal(p.api.menuSnap.title, "Main Menu");
  assert.equal(p.api.menuSnap.active, true);
});

test("demo files: list/edit/save/upload-path/delete/rename/mkdir, sd unmounted", async t => {
  const p = await demoPage(t);
  await p.els.tabFiles.click(); await tick();
  const names = p.els.fsRows.children.map(r => r.children[0].children[0].textContent);
  assert.ok(names.some(n => n.includes("bruce.conf")), names.join());
  assert.ok(names.some(n => n.includes("scripts")), names.join());
  // open notes.txt in editor via its Edit button
  const notesRow = p.els.fsRows.children.find(r =>
    r.children[0].children[0].textContent.includes("notes.txt"));
  const editBtn = notesRow.children[2].children.find(b => b.textContent === "Edit");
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

test("b64 helpers round-trip unicode and binary", async t => {
  const p = loadPage(t);
  assert.equal(p.api.b64dec(p.api.b64enc("/a b/é.txt")), "/a b/é.txt");
  assert.equal(p.api.b64enc(""), "");
  assert.equal(p.api.b64dec(""), "");
});

test("active states: start green while scanning, stop clears, demo/tab/filter/transport", async t => {
  const p = await demoPage(t);
  // demo auto-starts scan: Start is the green/active control, Demo too
  assert.match(p.els.start.className, /state-on/);
  assert.equal(p.els.start.ariaPressed, "true");
  assert.match(p.els.start.textContent, /Scanning/);
  assert.doesNotMatch(p.els.stop.className, /state-on/);
  assert.match(p.els.demo.className, /state-on/);
  assert.equal(p.els.demo.ariaPressed, "true");
  assert.match(p.els.filter.className, /state-on/);
  // tab selection state
  assert.equal(p.els.tabDetector.className, "active");
  assert.equal(p.els.tabDetector.ariaPressed, "true");
  await p.els.tabFiles.click(); await tick();
  assert.equal(p.els.tabFiles.className, "active");
  assert.equal(p.els.tabFiles.ariaPressed, "true");
  assert.equal(p.els.tabDetector.ariaPressed, "false");
  await p.els.tabDetector.click(); await tick();
  // stop: green moves off Start (real status reply drives it)
  await p.els.stop.click(); await tick();
  assert.doesNotMatch(p.els.start.className, /state-on/);
  assert.equal(p.els.start.ariaPressed, "false");
  assert.match(p.els.start.textContent, /Start scan/);
  assert.match(p.els.stop.className, /state-on/);
  // start again -> green returns
  await p.els.start.click(); await tick();
  assert.match(p.els.start.className, /state-on/);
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
  assert.doesNotMatch(p.els.start.className, /state-on/);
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
  assert.match(p.els.start.className, /state-on/);
  await p.feed(status({ running: false }) + "\n");
  assert.doesNotMatch(p.els.start.className, /state-on/);
  // disconnect clears connect/scan highlight
  p.listeners.disconnect({ device: p.device }); await tick();
  assert.doesNotMatch(p.els.connect.className, /state-on/);
  assert.doesNotMatch(p.els.start.className, /state-on/);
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

test("menu: Main Menu filtered from display, firmware index kept for select", async t => {
  const p = await connected(t);
  const menu = { seq: 7, type: 1, title: "WiFi", index: 0, active: true, running: "",
    options: [
      { n: 0, label: "Detector", enabled: true, selected: false },
      { n: 1, label: "Main Menu", enabled: true, selected: false },
      { n: 2, label: "Sniffer", enabled: true, selected: false },
      { n: 3, label: " main menu ", enabled: true, selected: false },
      { n: 4, label: "Config", enabled: true, selected: false },
    ] };
  await p.feed(JSON.stringify(menu) + "\n");
  const labels = p.els.menuList.children.map(b => b.textContent);
  assert.equal(labels.length, 3);
  assert.ok(!labels.some(l => /main menu/i.test(l)), labels.join());
  p.device.sent.length = 0;
  await p.els.menuList.children[1].click(); await tick();   // Sniffer, firmware n=2
  assert.deepEqual(p.device.sentText(), ["menu select 2 7\n"]);
  await p.els.menuList.children[2].click(); await tick();   // Config, firmware n=4
  assert.deepEqual(p.device.sentText(), ["menu select 2 7\n", "menu select 4 7\n"]);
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

test("screen mirror: frame renders to canvas, image placeholder, stale seq dropped, get forces", async t => {
  const p = await connected(t);
  await p.els.tabNavigator.click(); await tick();
  const frame = screenFrame(5, [
    pkt(18, [188, 22, 0, 0], Buffer.concat([Buffer.from([1]), Buffer.from("/img/logo.png")])),
    pkt(19, [3, 4, 0x07E0]),
  ]);
  await p.feed(frame + "\n");
  assert.equal(p.els.screenCanvas.width, 240);
  assert.equal(p.els.screenCanvas.height, 135);
  assert.equal(p.api.screenState.frames, 1);
  assert.ok(p.api.screenState.texts.includes("Sniffer"));
  const calls = p.els.screenCanvas.getContext().calls;
  assert.ok(calls.some(c => c[0] === "fillText" && /Sniffer/.test(c[1])));
  assert.ok(calls.some(c => c[0] === "fillText" && /logo\.png/.test(c[1])),
    "fn18 placeholder labelled, not fetched");
  assert.match(p.els.screenState.textContent, /seq 5 · 240×135 · frame 1/);
  assert.equal(p.els.screenWrap.style.display, "block");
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

test("screen stream lifecycle: on in Navigator, off leaving/toggle/disconnect", async t => {
  const p = await connected(t);
  p.device.sent.length = 0;
  await p.els.tabNavigator.click(); await tick();
  let sent = p.device.sentText();
  assert.ok(sent.includes("screen stream on\n"), sent.join());
  assert.ok(sent.includes("screen get\n"), sent.join());
  assert.ok(sent.includes("menu get\n") && sent.includes("tool status\n"));
  assert.match(p.els.screenToggle.className, /state-on/);
  p.device.sent.length = 0;
  await p.els.tabDetector.click(); await tick();
  assert.deepEqual(p.device.sentText(), ["screen stream off\n"]);
  p.device.sent.length = 0;
  await p.els.tabNavigator.click(); await tick();
  assert.ok(p.device.sentText().includes("screen stream on\n"));
  // toggle off: stream off + mirror hidden; toggle on: stream on + get
  p.device.sent.length = 0;
  await p.els.screenToggle.click(); await tick();
  assert.deepEqual(p.device.sentText(), ["screen stream off\n"]);
  assert.equal(p.els.screenWrap.style.display, "none");
  assert.match(p.els.screenToggle.textContent, /mirror: off/);
  assert.doesNotMatch(p.els.screenToggle.className, /state-on/);
  p.device.sent.length = 0;
  await p.els.screenToggle.click(); await tick();
  assert.deepEqual(p.device.sentText(), ["screen stream on\n", "screen get\n"]);
  assert.equal(p.els.screenWrap.style.display, "block");
  // disconnect resets mirror/tool state without sending
  await p.feed(screenFrame(1) + "\n");
  assert.equal(p.api.screenState.frames, 1);
  p.device.sent.length = 0;
  p.listeners.disconnect({ device: p.device }); await tick();
  assert.deepEqual(p.device.sentText(), []);
  assert.equal(p.api.screenState.frames, 0);
  assert.equal(p.els.screenWrap.style.display, "none");
  assert.match(p.els.screenState.textContent, /not connected/);
});

test("tool panels: buttons send start/stop/set; events auto-show + render per tool", async t => {
  const p = await connected(t);
  await p.els.tabNavigator.click(); await tick();
  p.device.sent.length = 0;
  await p.els.toolSdr.click(); await tick();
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
  assert.match(p.els.toolSdr.className, /state-on/);
  assert.equal(p.els.sdrFreq.textContent, "433.92 MHz");
  assert.match(p.els.sdrStatus.textContent, /128 bins · peak 95%/);
  assert.ok(p.els.sdrSpectrum.getContext().calls
    .filter(c => c[0] === "lineTo").length >= 127, "spectrum line drawn");
  assert.ok(p.els.sdrWaterfall.getContext().calls
    .some(c => c[0] === "drawImage"), "waterfall scrolls");
  assert.match(p.els.toolState.textContent, /SDR Spectrum running — detector stopped/);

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

  // stopped event hides panel, clears green, arbitration text resets
  await p.feed(JSON.stringify({ ev: "tool", tool: "ble", running: false }) + "\n");
  assert.equal(p.els.toolPanelBle.style.display, "none");
  assert.doesNotMatch(p.els.toolBle.className, /state-on/);
  assert.match(p.els.toolState.textContent, /No tool running/);
  assert.match(p.els.toolStop.className, /state-on/);
});

test("tool replies: status/start arbitration + hint, error surfaced", async t => {
  const p = await connected(t);
  await p.feed(status({ running: true }) + "\n");
  assert.match(p.els.start.className, /state-on/);
  await p.feed(JSON.stringify({ ok: true, cmd: "tool.start", tool: "sniffer",
    running: true, hint: "detector stopped; radio owned by Sniffer" }) + "\n");
  assert.equal(p.els.toolPanelSniffer.style.display, "block",
    "panel shows on start reply, before first data event");
  assert.match(p.els.toolState.textContent, /radio owned by Sniffer/);
  assert.doesNotMatch(p.els.start.className, /state-on/, "detector arbitration reflected");
  await p.feed(JSON.stringify({ ok: false, cmd: "tool.start",
    error: "tool start <sdr|channel|sniffer|evilportal|ble>" }) + "\n");
  assert.match(p.els.toolState.textContent, /tool start </);
  assert.match(p.logText(), /error: tool start/);
  // menu-launched tool auto-shows its panel from the menu snapshot alone
  await p.feed(JSON.stringify({ ev: "menu", seq: 9, type: 1, title: "WiFi",
    index: -1, active: false, running: "Evil Portal", options: [] }) + "\n");
  await p.feed(JSON.stringify({ ok: true, cmd: "tool.stop", tool: "sniffer",
    running: false, hint: "tool stopped" }) + "\n");
  assert.equal(p.els.toolPanelEvilportal.style.display, "block");
  assert.match(p.els.menuState.textContent, /running: Evil Portal/);
});

test("demo panels: mirror + every panel streams, arbitration, stop returns to menu", async t => {
  const p = await demoPage(t);
  await p.els.tabNavigator.click(); await tick();
  assert.ok(p.api.screenState.frames >= 1, "demo screen frame received");
  assert.ok(p.api.screenState.texts.includes("WiFi"), "mirror shows demo menu");
  assert.equal(p.els.screenWrap.style.display, "block");
  // WiFi submenu: UI filters Main Menu, device screen still draws it
  await p.els.menuList.children[0].click(); await tick();
  assert.ok(!p.els.menuList.children.some(b => /Main Menu/.test(b.textContent)));
  assert.ok(p.api.screenState.texts.includes("Main Menu"),
    "fake TFT still has Main Menu item — filtering is display-only");
  await p.els.navHome.click(); await tick();

  const runPanel = async (btn, panel, tickMs, check) => {
    await p.els[btn].click(); await tick();
    assert.equal(p.els[panel].style.display, "block", panel + " auto-shows");
    assert.equal(p.api.demoBoard.running, false, "detector stopped (arbitration)");
    assert.match(p.els.toolState.textContent, /running — detector stopped/);
    p.api.demoTick(tickMs); await tick();
    check();
    await p.els.toolStop.click(); await tick();
    assert.equal(p.els[panel].style.display, "none", panel + " hides on stop");
    assert.equal(p.api.menuSnap.title, "Main Menu");
    assert.match(p.els.toolState.textContent, /No tool running/);
  };

  await runPanel("toolSdr", "toolPanelSdr", 1000, () => {
    assert.equal(p.els.sdrFreq.textContent, "433.92 MHz");
    assert.match(p.els.sdrStatus.textContent, /128 bins · peak \d+% · waterfall [1-9]\d* rows · DEMO/);
    assert.ok(p.api.screenState.texts.some(x => /MHz/.test(x)), "mirror shows SDR screen");
    assert.ok(p.api.screenState.texts.some(x => /\[image logo\.png\]/.test(x)),
      "mirror image placeholder");
  });
  // freq +/- through tool set
  await p.els.toolSdr.click(); await tick();
  await p.els.sdrFreqUp.click(); await tick();
  assert.equal(p.els.sdrFreq.textContent, "434.02 MHz");
  await p.els.sdrFreqDown.click(); await tick();
  await p.els.sdrFreqDown.click(); await tick();
  assert.equal(p.els.sdrFreq.textContent, "433.82 MHz");
  await p.els.toolStop.click(); await tick();

  await runPanel("toolChannel", "toolPanelChannel", 1000, () => {
    assert.equal(p.els.channelBars.children.length, 11);
    assert.match(p.els.channelStatus.textContent, /scanning ch \d+.*DEMO/);
  });

  let packets1 = 0;
  await runPanel("toolSniffer", "toolPanelSniffer", 1000, () => {
    packets1 = Number(p.els.snifferStats.children[0].children[0].textContent);
    assert.ok(packets1 > 0);
    assert.match(p.els.snifferStatus.textContent, /DEMO/);
  });
  await p.els.toolSniffer.click(); await tick();
  p.api.demoTick(2000); await tick();
  assert.ok(Number(p.els.snifferStats.children[0].children[0].textContent) > 0);
  await p.els.navBack.click(); await tick();   // Back also stops the panel
  assert.equal(p.els.toolPanelSniffer.style.display, "none");
  assert.equal(p.api.demoBoard.toolRunning, false);

  await runPanel("toolEvilportal", "toolPanelEvilportal", 5000, () => {
    assert.match(p.els.evilStatus.textContent, /SSID FreeWiFi · clients [1-9]/);
    const creds = p.els.evilCreds.children.map(r => r.children[1].textContent);
    assert.ok(creds.some(c => /demo-password/.test(c)), creds.join());
  });

  await runPanel("toolBle", "toolPanelBle", 2000, () => {
    const rssis = p.els.bleList.children.map(r =>
      Number(r.children[1].textContent.match(/(-?\d+) dBm/)[1]));
    assert.ok(rssis.length >= 3);
    assert.deepEqual(rssis, [...rssis].sort((a, b) => b - a), "RSSI sorted");
    assert.match(p.els.bleStatus.textContent, /DEMO/);
  });
});

test("demo: menu-launched Sniffer auto-shows panel; screen stream off outside Navigator", async t => {
  const p = await demoPage(t);
  await p.els.tabNavigator.click(); await tick();
  await p.els.menuList.children[0].click(); await tick();    // WiFi
  const snifferBtn = p.els.menuList.children
    .find(b => /Sniffer/.test(b.textContent));
  await snifferBtn.click(); await tick();
  assert.equal(p.els.toolPanelSniffer.style.display, "block");
  assert.equal(p.api.demoBoard.tool, "sniffer");
  p.api.demoTick(1000); await tick();
  assert.ok(Number(p.els.snifferStats.children[0].children[0].textContent) > 0);
  // leaving Navigator stops the screen stream (demo board sees it)
  assert.equal(p.api.demoBoard.screenStream, true);
  await p.els.tabDetector.click(); await tick();
  assert.equal(p.api.demoBoard.screenStream, false);
  const frames = p.api.screenState.frames;
  p.api.demoTick(1000); await tick();
  assert.equal(p.api.screenState.frames, frames, "no frames while stream off");
  await p.els.tabNavigator.click(); await tick();
  assert.equal(p.api.demoBoard.screenStream, true);
  assert.ok(p.api.screenState.frames > frames, "frames resume in Navigator");
  // detector start refused while panel tool runs
  await p.els.start.click(); await tick();
  assert.match(p.logText(), /tool running: Sniffer/);
});

test("screen stream pauses while the browser tab is hidden", async t => {
  const p = await connected(t);
  await p.els.tabNavigator.click(); await tick();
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
