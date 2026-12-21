// Page-logic tests for webui-usb/index.html against a mock navigator.usb.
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
  startDemo, stopDemo, demoTick,
  stopReading: () => { reading = false; },
  get device() { return device; }, get epIn() { return epIn; },
  get epOut() { return epOut; }, get demoBoard() { return demoBoard; },
  get menuSnap() { return menuSnap; }, get fsCwd() { return fsCwd; } };`;

class El {
  constructor(tag, id = "") {
    this.tagName = tag; this.id = id; this.children = []; this.parent = null;
    this.style = {}; this.disabled = false; this.value = "";
    this.textContent = ""; this.className = ""; this.title = "";
    this.onclick = null; this.onchange = null; this.attrs = {};
    this.scrollTop = 0; this.scrollHeight = 999; this._html = ""; this._b = null;
    this.checked = false; this.files = []; this.width = 800; this.height = 180;
    this.href = ""; this.download = "";
  }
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
  appendChild(c) { c.parent = this; this.children.push(c); return c; }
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
  click() { if (!this.disabled && this.onclick) return this.onclick({ target: this }); }
  getContext() {
    return { fillStyle: "", strokeStyle: "", lineWidth: 1,
      fillRect() {}, beginPath() {}, moveTo() {}, lineTo() {}, stroke() {},
      fillText() {} };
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
const dv = buf => new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
const tick = async () => { for (let i = 0; i < 5; i++) await new Promise(setImmediate); };

function loadPage(t, { device = new MockDevice(), usb = true, rejectPicker = null, search = "" } = {}) {
  const els = {};
  for (const m of html.matchAll(/<([a-z]+)([^>]*\bid="(\w+)"[^>]*)>/gi)) {
    const el = new El(m[1].toLowerCase(), m[3]);
    const tip = m[0].match(/data-tip="([^"]*)"/);
    if (tip) el.attrs["data-tip"] = tip[1];
    els[m[3]] = el;
  }
  els.filter.value = "med";           // <option selected> in the page
  els.fsSelect.value = "littlefs";
  const docListeners = {};
  const body = new El("body");
  const document = { getElementById: id => els[id], createElement: tag => new El(tag),
    body, addEventListener: (type, fn) => { (docListeners[type] ||= []).push(fn); } };
  const listeners = {};
  const pickerCalls = [];
  const navigator = usb ? { usb: {
    requestDevice: async opts => {
      pickerCalls.push(opts);
      if (rejectPicker) throw rejectPicker;
      return device;
    },
    addEventListener: (type, fn) => { listeners[type] = fn; },
  } } : {};
  const downloads = [];
  class Blob { constructor(parts) { this.parts = parts; } }
  const URL = { createObjectURL: b => { downloads.push(b); return "blob:x"; },
                revokeObjectURL: () => {} };
  const window = { innerWidth: 412, innerHeight: 915, addEventListener: () => {} };
  const ctx = vm.createContext({ document, navigator, console, TextEncoder, TextDecoder,
    URLSearchParams, location: { search }, queueMicrotask, Blob, URL, window,
    prompt: () => "renamed.txt", confirm: () => true,
    setInterval: () => 0, clearInterval: () => {}, setTimeout, clearTimeout });
  vm.runInContext(scriptSrc + HOOK, ctx);
  const api = ctx.__test;
  t.after(async () => { api.stopReading(); device.push(Buffer.alloc(0)); await tick(); });
  const fire = (type, init = {}) => {
    const e = Object.assign({ target: null, pointerType: "", relatedTarget: null,
      clientX: 0, clientY: 0, key: "", _prevented: false, _stopped: false,
      preventDefault() { this._prevented = true; },
      stopPropagation() { this._stopped = true; } }, init);
    for (const fn of docListeners[type] || []) fn(e);
    return e;
  };
  const tipEl = () => body.children.find(c => c.id === "tipbubble");
  return { els, device, api, pickerCalls, listeners, downloads, body, fire, tipEl,
           feed: async chunk => { device.push(chunk); await tick(); },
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
  p.fire("pointerdown", { target: p.els.refresh, pointerType: "touch", clientX: 50, clientY: 60 });
  p.fire("pointerup", { target: p.els.refresh, pointerType: "touch", clientX: 50, clientY: 60 });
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
  for (const id of ["scanToggle", "refresh", "clear", "filter", "huntmac", "hunt", "huntoff"])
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
  assert.equal(p.els.scanToggle.disabled, true);
  assert.equal(p.api.device, null);
});

test("connect: picker cancel -> cancelled logged, UI disabled", async t => {
  const p = loadPage(t, { rejectPicker: new Error("No device selected") });
  await p.els.connect.click(); await tick();
  assert.match(p.logText(), /connect cancelled \(WebUSB picker\)/);
  assert.equal(p.els.conn.textContent, "not connected");
});

test("connect: WebUSB unavailable -> error logged, no throw", async t => {
  const p = loadPage(t, { usb: false });
  await p.els.connect.click(); await tick();
  assert.match(p.logText(), /WebUSB unavailable/);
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

// ---------- commands emitted, byte-exact ----------
test("scan toggle: one button starts when stopped, stops when running; refresh/clear", async t => {
  const p = await connected(t);
  assert.equal(p.els.start, undefined, "old Start button removed");
  assert.equal(p.els.stop, undefined, "old Stop button removed");
  await p.feed(status({ running: false, mode: "stopped", channel: 0 }) + "\n");
  assert.equal(p.els.scanToggle.textContent, "▶ Start scan");
  assert.doesNotMatch(p.els.scanToggle.className, /state-on/);
  await p.els.scanToggle.click(); await tick();
  assert.deepEqual(p.device.sentText(), ["detector start\n", "detector list\n"]);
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
  assert.match(row.getAttribute("data-tip"), /Tap to hunt AA:BB:CC:DD:EE:FF/);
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
  assert.equal(p.els.scanToggle.disabled, false);
  assert.match(p.logText(), /DEMO MODE: simulated board/);
  assert.equal(p.els.scanToggle.textContent, "■ Stop");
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
  await p.els.scanToggle.click(); await tick();
  assert.match(p.els.devstatus.textContent, /^stopped/);
  assert.equal(p.els.scanToggle.textContent, "▶ Start scan");
  p.api.demoTick(60000); await tick();   // no spawns/expiry while stopped
  assert.equal(p.api.detections.size, sizeAtStop);
  await p.els.refresh.click(); await tick();
  assert.equal(p.api.detections.size, sizeAtStop);  // list = same set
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

test("demo navigator: mirror renders, tap item launches submenu then tool, back/home", async t => {
  const p = await demoPage(t);
  assert.equal(p.api.menuSnap.title, "Main Menu");
  assert.equal(p.els.menuList.children.length, 5);
  assert.match(p.els.menuList.children[0].textContent, /WiFi/);
  assert.match(p.els.menuList.children[0].getAttribute("data-tip"), /Open “WiFi”/);
  await p.els.menuList.children[0].click(); await tick();   // WiFi submenu
  assert.equal(p.api.menuSnap.title, "WiFi");
  assert.equal(p.els.menuList.children.length, 5);
  // Up/Down/Select buttons are gone: tap the item directly.
  assert.equal(p.els.navUp, undefined);
  assert.equal(p.els.navDown, undefined);
  assert.equal(p.els.navSelect, undefined);
  await p.els.menuList.children[1].click(); await tick();   // launch Sniffer
  assert.equal(p.api.menuSnap.active, false);
  assert.equal(p.api.menuSnap.running, "Sniffer");
  assert.match(p.els.menuState.textContent, /running: Sniffer/);
  assert.equal(p.api.demoBoard.running, false, "arbitration stopped detector");
  assert.equal(p.els.scanToggle.textContent, "▶ Start scan", "toggle reflects stopped detector");
  // detector start refused while tool running
  await p.els.scanToggle.click(); await tick();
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

test("b64 helpers round-trip unicode and binary", async t => {
  const p = loadPage(t);
  assert.equal(p.api.b64dec(p.api.b64enc("/a b/é.txt")), "/a b/é.txt");
  assert.equal(p.api.b64enc(""), "");
  assert.equal(p.api.b64dec(""), "");
});
