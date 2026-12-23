// Flasher page tests: extract flash.html module script, run with fake DOM +
// mock fetch/confirm/serial/esptool. No hardware.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { webcrypto } from "node:crypto";

const here = path.dirname(fileURLToPath(import.meta.url));
// The flasher now lives in a shared module (flash.js); flash.html and the Flash
// tab both import it and call initFlasher(). Load the module, neutralise the
// export + the dynamic esptool import, and invoke it against the mock document.
const js = readFileSync(path.join(here, "../../webui-usb/flash.js"), "utf8")
  .replace("export function initFlasher", "function initFlasher")
  .replace('await import("./esptool-js.bundle.js")', 'await deps.loadEsptool()');
const src = js + '\ninitFlasher(document, "", globalThis.__flashHooks || {});';

class El {
  constructor() { this.children = []; this.style = {}; this.disabled = false;
    this.value = ""; this.checked = false; this.hidden = false; this.className = "";
    this._text = ""; this.scrollTop = 0; this.scrollHeight = 0; this.onclick = null; }
  get textContent() { return this._text + this.children.map(c => c.textContent).join(""); }
  set textContent(v) { this._text = String(v); this.children = []; }
  set innerHTML(v) { this._text = v; this.children = []; }
  get innerHTML() { return this._text; }
  appendChild(c) { this.children.push(c); return c; }
}

async function sha256(buf) {
  const d = await webcrypto.subtle.digest("SHA-256", buf);
  return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, "0")).join("");
}

async function makePage(opts = {}) {
  const bin = new TextEncoder().encode(opts.binText ?? "FAKEFIRMWARE1234");
  const manifest = { name: "SquachBruce", chip: "ESP32-S3", version: "test1",
    date: "2026-12-21", file: "fw.bin", size: bin.length,
    sha256: opts.badSha ? "0".repeat(64) : await sha256(bin), address: 0 };
  const els = {};
  for (const id of ["log","status","fwInfo","flashBtn","bootBtn","baud","eraseAll","showAll","bar","transportSel"])
    els[id] = new El();
  els.baud.value = "460800"; els.flashBtn.disabled = true; els.transportSel.value = opts.transportSel ?? "auto";
  const calls = { writeFlash: null, after: null, requestPort: null, confirm: [], reset: [] };
  class FakeTransport {
    constructor(port) { this.port = port; }
    async disconnect() { calls.disconnected = true; }
    async setDTR(v) { calls.reset.push("DTR=" + v); }
    async setRTS(v) { if (opts.resetFail) throw new Error("port gone"); calls.reset.push("RTS=" + v); }
  }
  class FakeLoader {
    constructor(o) { calls.loaderOpts = o; }
    async main() { if (opts.connectFail) throw new Error("Failed to connect with the device"); return opts.chip ?? "ESP32-S3 (QFN56) (revision v0.2)"; }
    async writeFlash(o) { calls.writeFlash = o; o.reportProgress(0, 50, 100); o.reportProgress(0, 100, 100); }
    async after(mode, otg) { calls.after = [mode, otg]; calls.reset.push(mode); }
    async writeReg(addr, value, mask) {
      if (opts.writeRegFail) throw new Error("no reply");
      calls.reset.push("reg " + addr.toString(16) + "=" + value + "&" + mask);
    }
  }
  const ctx = {
    console, document: { getElementById: id => els[id], createElement: () => new El() },
    navigator: { userAgent: opts.ua ?? "Mozilla/5.0 (Windows NT 10.0) Chrome/140" },
    crypto: webcrypto, TextEncoder, Uint8Array, String, Math, JSON, Promise, Error, parseInt, setTimeout,
    __flashHooks: opts.hooks,
    __flashDeps: {
      fetchFn: async url => url.endsWith("manifest.json")
        ? { ok: true, json: async () => manifest }
        : { ok: true, arrayBuffer: async () => bin.buffer.slice(bin.byteOffset, bin.byteOffset + bin.length) },
      confirmFn: m => { calls.confirm.push(m); return opts.confirm ?? true; },
      serial: opts.serial ||
        { requestPort: async o => { calls.requestPort = o; return { fake: "port" }; } },
      loadEsptool: async () => ({ ESPLoader: FakeLoader, Transport: FakeTransport }),
      usb: opts.usb,
    },
  };
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  await vm.runInContext(`(async () => { ${src} })()`, ctx);
  await new Promise(r => setTimeout(r, 10)); // manifest fetch settles
  return { ctx, els, calls, manifest };
}

test("manifest loads, flash button enables, md5 vectors", async () => {
  const { ctx, els } = await makePage();
  assert.equal(els.flashBtn.disabled, false);
  assert.match(els.fwInfo.textContent, /Version test1/);
  assert.equal(ctx.__flash.md5hex(""), "d41d8cd98f00b204e9800998ecf8427e");
  assert.equal(ctx.__flash.md5hex("abc"), "900150983cd24fb0d6963f7d28e17f72");
  assert.equal(ctx.__flash.md5hex("The quick brown fox jumps over the lazy dog"),
    "9e107d9d372bb6826bd81d3542a419d6");
});

test("happy path: verify sha, chip guard, writeFlash 0x0, progress, reset", async () => {
  const { ctx, els, calls } = await makePage();
  await ctx.__flash.flashFirmware();
  assert.equal(JSON.stringify(calls.requestPort), JSON.stringify({ filters: [{ usbVendorId: 0x303a }] }));
  assert.equal(calls.loaderOpts.baudrate, 460800);
  assert.equal(calls.writeFlash.fileArray[0].address, 0);
  assert.equal(calls.writeFlash.fileArray[0].data, "FAKEFIRMWARE1234");
  assert.equal(calls.writeFlash.eraseAll, false);
  assert.equal(calls.writeFlash.compress, true);
  assert.equal(typeof calls.writeFlash.calculateMD5Hash, "function");
  assert.equal(els.bar.value, 100);
  assert.equal(JSON.stringify(calls.after), JSON.stringify(["hard_reset", true]));
  assert.match(els.status.textContent, /Done/);
  assert.equal(calls.disconnected, true);
});

test("after flashing: clears the forced download flag, then pulses RTS with DTR off", async () => {
  const { ctx, els, calls } = await makePage();
  await ctx.__flash.flashFirmware();
  assert.deepEqual(calls.reset, ["reg 6000812c=0&1", "DTR=false", "RTS=true", "hard_reset"]);
  assert.match(els.status.textContent, /restarting.*Connect/);
});

test("after flashing: the reset still runs if the flag write gets no reply", async () => {
  const { ctx, els, calls } = await makePage({ writeRegFail: true });
  await ctx.__flash.flashFirmware();
  assert.deepEqual(calls.reset, ["DTR=false", "RTS=true", "hard_reset"]);
  assert.match(els.status.textContent, /Done/);
});

test("after flashing: a failed restart still reports the verified flash as done", async () => {
  const { ctx, els, calls } = await makePage({ resetFail: true });
  await ctx.__flash.flashFirmware();
  assert.ok(calls.writeFlash);
  assert.match(els.status.textContent, /^Done.*tap RESET or replug/);
  assert.doesNotMatch(els.status.textContent, /Failed/);
  assert.equal(els.flashBtn.disabled, false);
});

test("erase-all requires confirm text and passes through", async () => {
  const { ctx, els, calls } = await makePage();
  els.eraseAll.checked = true;
  await ctx.__flash.flashFirmware();
  assert.match(calls.confirm[0], /ERASE ALL/);
  assert.equal(calls.writeFlash.eraseAll, true);
});

test("cancel confirm: nothing flashed", async () => {
  const { ctx, els, calls } = await makePage({ confirm: false });
  await ctx.__flash.flashFirmware();
  assert.equal(calls.writeFlash, null);
  assert.match(els.status.textContent, /Cancelled/);
});

test("sha mismatch aborts before port picker", async () => {
  const { ctx, els, calls } = await makePage({ badSha: true });
  await ctx.__flash.flashFirmware();
  assert.equal(calls.requestPort, null);
  assert.match(els.status.textContent, /SHA-256 mismatch/);
});

test("wrong chip aborts, nothing written", async () => {
  const { ctx, els, calls } = await makePage({ chip: "ESP32-D0WDQ6 (revision v1.0)" });
  await ctx.__flash.flashFirmware();
  assert.equal(calls.writeFlash, null);
  assert.match(els.status.textContent, /Wrong chip/);
});

test("connect failure shows BOOT tip", async () => {
  const { ctx, els } = await makePage({ connectFail: true });
  await ctx.__flash.flashFirmware();
  assert.match(els.log.textContent, /hold BOOT/);
});

function fakeUsbDevice(inFrames = []) {
  const calls = { control: [], out: [], claimed: [] };
  const queue = inFrames.map(f => new Uint8Array(f));
  const device = {
    vendorId: 0x303a, productId: 0x1001, configuration: null,
    async open() { this.configuration = { interfaces: [
      { interfaceNumber: 0, alternates: [{ interfaceClass: 2, endpoints: [] }] },
      { interfaceNumber: 1, alternates: [{ interfaceClass: 10, endpoints: [
        { direction: "in", type: "bulk", endpointNumber: 1 },
        { direction: "out", type: "bulk", endpointNumber: 2 }] }] },
    ] }; },
    async selectConfiguration() {},
    async claimInterface(n) { calls.claimed.push(n); },
    async releaseInterface() {}, async close() { calls.closed = true; },
    async controlTransferOut(setup, data) { calls.control.push([setup, data]); },
    async transferOut(ep, data) { calls.out.push([ep, [...data]]); },
    async transferIn() {
      const f = queue.shift();
      if (!f) { await new Promise(r => setTimeout(r, 20)); return { data: new DataView(new ArrayBuffer(0)) }; }
      return { data: new DataView(f.buffer, f.byteOffset, f.byteLength) };
    },
  };
  return { device, calls, queue };
}

test("WebUSBTransport: claim CDC, line coding, DTR/RTS, SLIP write/read", async () => {
  const { ctx } = await makePage();
  // frame: C0 01 DB DC 02 DB DD C0  -> packet [01 C0 02 DB]
  const { device, calls } = fakeUsbDevice([[0xc0, 0x01, 0xdb, 0xdc, 0x02, 0xdb, 0xdd, 0xc0]]);
  const t = new ctx.__flash.WebUSBTransport(device);
  assert.equal(t.getPid(), 0x1001);
  await t.connect(115200);
  assert.deepEqual(calls.claimed, [0, 1]);
  const lc = calls.control.find(c => c[0].request === 0x20);
  assert.equal(lc[1].getUint32(0, true), 115200);
  await t.setDTR(true); await t.setRTS(true);
  const cl = calls.control.filter(c => c[0].request === 0x22).at(-1);
  assert.equal(cl[0].value, 3);
  await t.write(new Uint8Array([0x01, 0xc0, 0xdb]));
  assert.deepEqual(calls.out[0], [2, [0xc0, 0x01, 0xdb, 0xdc, 0xdb, 0xdd, 0xc0]]);
  let pkt = null;
  for await (const p of t.read(500)) pkt = [...p];
  assert.deepEqual(pkt, [0x01, 0xc0, 0x02, 0xdb]);
  await t.disconnect();
  assert.equal(calls.closed, true);
});

test("Android auto -> experimental WebUSB flash flow", async () => {
  const { device } = fakeUsbDevice();
  const usb = { requestDevice: async o => { usb.filters = o.filters; return device; } };
  const { ctx, els, calls } = await makePage({
    ua: "Mozilla/5.0 (Linux; Android 14) Chrome/140 Mobile", usb });
  await ctx.__flash.flashFirmware();
  assert.equal(JSON.stringify(usb.filters), JSON.stringify([{ vendorId: 0x303a }]));
  assert.equal(calls.writeFlash.fileArray[0].address, 0);
  assert.match(els.log.textContent, /Experimental WebUSB/);
  assert.match(els.log.textContent, /ROM download mode/);
  assert.match(els.status.textContent, /Done/);
});

test("flashing releases the page's own serial session first", async () => {
  let released = 0;
  const { ctx } = await makePage({ hooks: { releaseSerial: async () => { released++; } } });
  await ctx.__flash.flashFirmware();
  assert.equal(released, 1);
});

test("boot mode (Web Serial): 1200-baud touch on the picked port", async () => {
  const touched = [];
  const port = {
    open: async o => touched.push(["open", o.baudRate]),
    setSignals: async x => touched.push(["signals", x.dataTerminalReady, x.requestToSend]),
    close: async () => touched.push(["close"]),
  };
  const serial = { requestPort: async () => port };
  const { ctx, els } = await makePage({ serial });
  await ctx.__flash.bootMode();
  // Compare fields: vm-realm objects have foreign prototypes.
  assert.equal(touched[0][0], "open");
  assert.equal(touched[0][1], 1200);
  assert.equal(touched[1][0], "signals");
  assert.equal(touched[1][1], true);
  assert.equal(touched[1][2], false);
  assert.equal(touched[2][0], "close");
  assert.match(els.status.textContent, /boot mode/i);
});

test("boot mode: open() throwing (board rebooted mid-open) is still a sent touch", async () => {
  // Windows: the 1200-baud line coding reboots the board before open()
  // returns, so open() throws - the touch was still sent.
  const port = {
    open: async () => { throw new Error("Failed to open serial port"); },
    close: async () => {},
  };
  const serial = { requestPort: async () => port };
  const { ctx, els } = await makePage({ serial });
  await ctx.__flash.bootMode();
  assert.match(els.log.textContent, /port dropped while opening/);
  assert.match(els.status.textContent, /boot mode/i);
});

test("boot mode (WebUSB): SET_LINE_CODING 1200", async () => {
  const { device, calls } = fakeUsbDevice();
  const usb = { requestDevice: async () => device };
  const { ctx, els } = await makePage({
    ua: "Mozilla/5.0 (Linux; Android 14) Chrome/140 Mobile", usb });
  await ctx.__flash.bootMode();
  const lc = calls.control.find(c => c[0].request === 0x20);
  assert.equal(lc[1].getUint32(0, true), 1200);
  assert.match(els.status.textContent, /boot mode/i);
});

test("WebUSBTransport implements every transport.* esptool-js calls", async () => {
  const bundle = readFileSync(path.join(here, "../../webui-usb/esptool-js.bundle.js"), "utf8");
  const called = [...new Set([...bundle.matchAll(/transport\.([A-Za-z_][A-Za-z0-9_]*)/g)].map(m => m[1]))];
  assert.ok(called.includes("newRead"), "bundle must call newRead (regression guard)");
  const { ctx } = await makePage();
  const { device } = fakeUsbDevice();
  const t = new ctx.__flash.WebUSBTransport(device);
  for (const name of called)
    assert.ok(name in t, `WebUSBTransport missing transport.${name} used by esptool-js`);
  for (const name of ["readLoop","rawRead","flushOutput","waitForUnlock","sleep",
                      "slipWriter","appendArray","hexify","returnTrace","detectPanicHandler"])
    assert.equal(typeof t[name], "function", `missing ${name}`);
  for (const prop of ["baudrate","tracing","slipReaderEnabled","buffer","traceLog"])
    assert.ok(prop in t, `missing property ${prop}`);
});

test("WebUSBTransport: esptool connect/sync sequence over mock device", async () => {
  const { ctx } = await makePage();
  // ROM boot log, then SLIP sync response packet [01 08 02 00 00 00 00 00]
  const boot = [...new TextEncoder().encode("boot:0x1 (POWERON),boot:0x13 (SPI_FAST_FLASH_BOOT)\r\nwaiting for download\r\n")];
  const syncResp = [0xc0, 0x01, 0x08, 0x02, 0x00, 0x00, 0x00, 0x00, 0xc0];
  const { device, calls, queue } = fakeUsbDevice([boot]);
  const t = new ctx.__flash.WebUSBTransport(device);
  await t.connect(115200, {}); // loader passes serialOptions too
  assert.equal(t.baudrate, 115200);
  // usbJTAGSerialReset sequence
  await t.setRTS(false); await t.sleep(10); await t.setRTS(false);
  // _connectAttempt: inWaiting + newRead for boot log
  await new Promise(r => setTimeout(r, 30));
  const waiting = t.inWaiting();
  assert.ok(waiting > 0);
  const log = await t.newRead(waiting, 1000);
  assert.match(String.fromCharCode(...log), /waiting for download/);
  // sync command write + readPacket via read().next()
  await t.flushInput();
  queue.push(new Uint8Array(syncResp));
  await t.write(new Uint8Array([0x00, 0x08, 0x24, 0x00]));
  const { value } = await t.read(1000).next();
  assert.deepEqual([...value], [0x01, 0x08, 0x02, 0x00, 0x00, 0x00, 0x00]);
  // baud-change path: disconnect + reconnect must work
  await t.disconnect();
  await t.connect(460800, {});
  assert.equal(t.baudrate, 460800);
  await t.disconnect();
  // newRead timeout returns empty, read timeout throws (sync retry path)
  const { device: d2 } = fakeUsbDevice();
  const t2 = new ctx.__flash.WebUSBTransport(d2);
  await t2.connect(115200);
  assert.equal((await t2.newRead(1, 60)).length, 0);
  await assert.rejects(t2.read(60).next(), /No serial data received/);
  await t2.disconnect();
});
