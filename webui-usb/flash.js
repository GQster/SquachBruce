// SquachBruce browser flasher — shared by flash.html (standalone page) and the
// Flash tab in index.html. Call initFlasher() once per page.
//   flash.html:  initFlasher()                       // root=document, no prefix
//   Flash tab:   initFlasher(panelFlash, "fl_")      // scoped to the panel, ids fl_*
// Test hook: set globalThis.__flashDeps {loadEsptool, fetchFn, confirmFn,
// serial, usb} before calling, then drive globalThis.__flash.flashFirmware().
export function initFlasher(root = document, prefix = "", hooks = {}) {
  // SquachBruce browser flasher: Web Serial + esptool-js (self-hosted bundle).
  // hooks.releaseSerial lets the embedding page close its own serial session
  // first - the Flash tab shares the board's single USB port with Connect.
  // Test hook: tests inject globalThis.__flashDeps {loadEsptool, fetchFn,
  // confirmFn, serial} and drive flashFirmware() with mocks.
  const $ = id => (root.getElementById ? root.getElementById(prefix + id)
                                       : root.querySelector("#" + prefix + id));
  const deps = globalThis.__flashDeps || {};
  const releaseSerial = deps.releaseSerial || hooks.releaseSerial || null;
  const fetchFn = deps.fetchFn || ((...a) => fetch(...a));
  const confirmFn = deps.confirmFn || (m => confirm(m));
  let manifest = null, busy = false;
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  // Auto boot mode: Arduino-ESP32's USB CDC reboots into the ROM download mode
  // when the host sets a 1200-baud line coding (the "1200-baud touch"). That
  // works from the running app, so BOOT/RESET buttons are not needed - the board
  // just re-enumerates and we re-acquire its port/device.
  const autoBootWanted = () => !!($("autoBoot") && $("autoBoot").checked);

  async function waitSerialPort(serial, timeoutMs = 8000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      await sleep(250);
      let ports = [];
      try { ports = await serial.getPorts(); } catch { ports = []; }
      for (const p of ports) {
        const info = (p.getInfo && p.getInfo()) || {};
        if (info.usbVendorId !== undefined && info.usbVendorId !== 0x303a) continue;
        try { await p.open({ baudRate: 115200 }); await p.close(); return p; } catch {}
      }
    }
    return null;
  }

  // After the touch the board re-enumerates as the ROM loader. Prefer a device
  // that is clearly not our app: the ROM exposes a vendor-specific (JTAG)
  // interface, and the app's product name is "SquachBruce" (USB_PRODUCT).
  async function waitUsbDevice(usb, timeoutMs = 8000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      await sleep(250);
      let devices = [];
      try { devices = await usb.getDevices(); } catch { devices = []; }
      const candidates = [];
      for (const d of devices) {
        if (d.vendorId !== 0x303a) continue;
        try {
          await d.open();
          if (!d.configuration) await d.selectConfiguration(1);
          const jtag = d.configuration.interfaces.some(
            i => i.alternates.some(a => a.interfaceClass === 0xff));
          await d.close();
          candidates.push({ d, jtag, app: /squachbruce/i.test(d.productName || "") });
        } catch {}
      }
      const best = candidates.find(c => c.jtag) ||
        candidates.find(c => !c.app) || null;
      if (best) return best.d;
    }
    return null;
  }

  async function bootModeSerial(serial, port) {
    log("USB touch: asking the board to reboot into boot mode…");
    try {
      await port.open({ baudRate: 1200 });
      try {
        if (port.setSignals) await port.setSignals({ dataTerminalReady: true, requestToSend: false });
      } catch {}
      await port.close();
    } catch (e) {
      // Expected on Windows: the board reboots as soon as the 1200-baud line
      // coding arrives, so the port disappears mid-open and open() throws.
      // The touch still happened - just wait for the re-enumerated port.
      log("USB touch sent (port dropped while opening, expected): " +
          ((e && e.message) || e));
    }
    setStatus("Waiting for the board to re-appear in boot mode…");
    const again = await waitSerialPort(serial);
    if (again) log("Board re-acquired in boot mode.", "ok");
    return again;
  }

  async function bootModeUsb(usb, device) {
    log("USB touch: asking the board to reboot into boot mode…");
    try {
      // Reuse the transport: it claims the CDC interfaces (the Android kernel
      // CDC driver otherwise owns them and a bare control transfer fails) and
      // sends SET_LINE_CODING(1200) + SET_CONTROL_LINE_STATE.
      const t = new WebUSBTransport(device);
      await t.connect(1200);
      await t.disconnect();
    } catch (e) {
      // The link may drop mid-transfer because the board already rebooted:
      // treat it like a sent touch and wait for the re-enumerated device.
      log("USB touch sent (link dropped, expected): " + ((e && e.message) || e));
      try { await device.close(); } catch {}
    }
    setStatus("Waiting for the board to re-appear in boot mode…");
    const again = await waitUsbDevice(usb);
    if (again) log("Board re-acquired in boot mode.", "ok");
    return again;
  }

  function log(msg, cls) {
    const el = $("log");
    const line = document.createElement("div");
    if (cls) line.className = cls;
    line.textContent = msg;
    el.appendChild(line);
    el.scrollTop = el.scrollHeight;
  }
  function setStatus(msg, cls) { const s = $("status"); s.textContent = msg; s.className = cls || "muted"; }
  function isAndroid() { return /Android/i.test(navigator.userAgent || ""); }

  async function loadManifest() {
    const r = await fetchFn("firmware/manifest.json", { cache: "no-cache" });
    if (!r.ok) throw new Error("manifest fetch failed: " + r.status);
    manifest = await r.json();
    $("fwInfo").innerHTML = "";
    const lines = [
      `Version ${manifest.version} · ${manifest.date} · ${manifest.chip}`,
      `${manifest.file} · ${(manifest.size / 1048576).toFixed(2)} MB · flash at 0x${(manifest.address || 0).toString(16)}`,
      `SHA-256 ${manifest.sha256}`,
    ];
    for (const t of lines) { const d = document.createElement("div"); d.textContent = t; $("fwInfo").appendChild(d); }
    $("flashBtn").disabled = false;
    return manifest;
  }

  async function sha256Hex(buf) {
    const digest = await crypto.subtle.digest("SHA-256", buf);
    return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, "0")).join("");
  }

  // Compact MD5 over a binary string (esptool-js verify callback).
  function md5hex(bstr) {
    const S = [7,12,17,22,7,12,17,22,7,12,17,22,7,12,17,22,5,9,14,20,5,9,14,20,5,9,14,20,5,9,14,20,
               4,11,16,23,4,11,16,23,4,11,16,23,4,11,16,23,6,10,15,21,6,10,15,21,6,10,15,21,6,10,15,21];
    const K = []; for (let i = 0; i < 64; i++) K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296);
    const bytes = []; for (let i = 0; i < bstr.length; i++) bytes.push(bstr.charCodeAt(i) & 0xff);
    const bitLen = bytes.length * 8;
    bytes.push(0x80); while (bytes.length % 64 !== 56) bytes.push(0);
    for (let i = 0; i < 8; i++) bytes.push(Math.floor(bitLen / 2 ** (8 * i)) & 0xff);
    let a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476;
    const rot = (x, c) => (x << c) | (x >>> (32 - c));
    for (let off = 0; off < bytes.length; off += 64) {
      const M = []; for (let i = 0; i < 16; i++)
        M[i] = bytes[off + 4*i] | (bytes[off + 4*i+1] << 8) | (bytes[off + 4*i+2] << 16) | (bytes[off + 4*i+3] << 24);
      let A = a0, B = b0, C = c0, D = d0;
      for (let i = 0; i < 64; i++) {
        let F, g;
        if (i < 16) { F = (B & C) | (~B & D); g = i; }
        else if (i < 32) { F = (D & B) | (~D & C); g = (5*i + 1) % 16; }
        else if (i < 48) { F = B ^ C ^ D; g = (3*i + 5) % 16; }
        else { F = C ^ (B | ~D); g = (7*i) % 16; }
        F = (F + A + K[i] + M[g]) | 0;
        A = D; D = C; C = B;
        B = (B + rot(F, S[i])) | 0;
      }
      a0 = (a0 + A) | 0; b0 = (b0 + B) | 0; c0 = (c0 + C) | 0; d0 = (d0 + D) | 0;
    }
    return [a0, b0, c0, d0].map(w => [0,8,16,24].map(s => ((w >>> s) & 0xff).toString(16).padStart(2, "0")).join("")).join("");
  }

  function u8ToBstr(u8) {
    let s = ""; const CH = 0x8000;
    for (let i = 0; i < u8.length; i += CH) s += String.fromCharCode.apply(null, u8.subarray(i, i + CH));
    return s;
  }


  // ---- Experimental WebUSB transport (Android Chrome) ----
  // Implements the esptool-js Transport interface over USB CDC-ACM bulk
  // endpoints: SLIP framing on bulk IN/OUT, CDC SET_LINE_CODING (0x20)
  // and SET_CONTROL_LINE_STATE (0x22, DTR=bit0 RTS=bit1) control transfers
  // for baud + reset/download-mode signalling. ROM USB-Serial/JTAG
  // (VID 303A PID 1001) is the target; hold BOOT while plugging in.
  class WebUSBTransport {
    // Full esptool-js 0.5.7 Transport interface. The loader calls:
    // connect(baud, serialOptions), disconnect, read(timeout) [async gen],
    // newRead(n, timeout), write, flushInput, inWaiting, setDTR, setRTS,
    // getPid, getInfo, hexConvert, trace, and reads .baudrate/.tracing.
    // (audited against the bundled esptool-js source; conformance test
    // extracts transport.* calls from the bundle and asserts each exists)
    constructor(device, tracing = false, slipReaderEnabled = true) {
      this.device = device; this.tracing = tracing;
      this.slipReaderEnabled = slipReaderEnabled;
      this.baudrate = 0; this.traceLog = ""; this.lastTraceTime = Date.now();
      this.buffer = new Uint8Array(0); // raw bytes received, not yet consumed
      this.SLIP_END = 0xc0; this.SLIP_ESC = 0xdb;
      this.SLIP_ESC_END = 0xdc; this.SLIP_ESC_ESC = 0xdd;
      this._DTR_state = false; this._dtr = false; this._rts = false;
      this._reading = false; this._ctrlIf = null; this._dataIf = null;
      this._epIn = null; this._epOut = null; this._waiters = [];
      this.reader = undefined;
    }
    getPid() { return this.device.productId; }
    getInfo() { return `VID 0x${(this.device.vendorId||0).toString(16)} PID 0x${(this.device.productId||0).toString(16)}`; }
    trace(msg) {
      const t = `TRACE ${(Date.now() - this.lastTraceTime).toFixed(3)} ${msg}`;
      if (this.tracing) console.log(t);
      this.traceLog += t + "\n";
    }
    async returnTrace() {
      try { await navigator.clipboard.writeText(this.traceLog); } catch {}
    }
    hexify(u8) {
      return Array.from(u8).map(b => b.toString(16).padStart(2, "0")).join("").padEnd(16, " ");
    }
    hexConvert(u8, flag = true) {
      if (flag && u8.length > 16) {
        let out = "", rest = u8;
        while (rest.length > 0) {
          const chunk = rest.slice(0, 16);
          const ascii = String.fromCharCode(...chunk).split("")
            .map(c => (c === " " || (c >= " " && c <= "~" && c !== "  ")) ? c : ".").join("");
          rest = rest.slice(16);
          out += `\n    ${this.hexify(chunk.slice(0, 8))} ${this.hexify(chunk.slice(8))} | ${ascii}`;
        }
        return out;
      }
      return this.hexify(u8);
    }
    appendArray(a, b) { const o = new Uint8Array(a.length + b.length); o.set(a); o.set(b, a.length); return o; }
    slipWriter(data) {
      const out = [this.SLIP_END];
      for (const b of data) {
        if (b === this.SLIP_ESC) out.push(this.SLIP_ESC, this.SLIP_ESC_ESC);
        else if (b === this.SLIP_END) out.push(this.SLIP_ESC, this.SLIP_ESC_END);
        else out.push(b);
      }
      out.push(this.SLIP_END);
      return new Uint8Array(out);
    }
    async connect(baud = 115200, _serialOptions = {}) {
      this.baudrate = baud;
      this.buffer = new Uint8Array(0);
      this._ctrlIf = null; this._dataIf = null; this._epIn = null; this._epOut = null;
      if (!this.device.opened) await this.device.open();
      if (!this.device.configuration) await this.device.selectConfiguration(1);
      for (const iface of this.device.configuration.interfaces) {
        for (const alt of iface.alternates) {
          if (alt.interfaceClass === 2 && this._ctrlIf === null) this._ctrlIf = iface.interfaceNumber;
          if (alt.interfaceClass === 10) {
            this._dataIf = iface.interfaceNumber;
            for (const ep of alt.endpoints) {
              if (ep.direction === "in" && ep.type === "bulk") this._epIn = ep.endpointNumber;
              if (ep.direction === "out" && ep.type === "bulk") this._epOut = ep.endpointNumber;
            }
          }
        }
      }
      if (this._dataIf === null || this._epIn === null || this._epOut === null)
        throw new Error("No USB CDC data interface found — is the board in download mode? Hold BOOT while plugging in.");
      if (this._ctrlIf !== null) await this.device.claimInterface(this._ctrlIf);
      await this.device.claimInterface(this._dataIf);
      await this._setLineCoding(baud);
      await this._setControlLines();
      this._reading = true;
      this._readLoop();
    }
    async _setLineCoding(baud) {
      if (this._ctrlIf === null) return;
      const data = new DataView(new ArrayBuffer(7));
      data.setUint32(0, baud, true); data.setUint8(4, 0); data.setUint8(5, 0); data.setUint8(6, 8);
      await this.device.controlTransferOut(
        { requestType: "class", recipient: "interface", request: 0x20, value: 0, index: this._ctrlIf }, data);
    }
    async _setControlLines() {
      if (this._ctrlIf === null) return;
      const value = (this._dtr ? 1 : 0) | (this._rts ? 2 : 0);
      await this.device.controlTransferOut(
        { requestType: "class", recipient: "interface", request: 0x22, value, index: this._ctrlIf });
    }
    async setDTR(state) { this._DTR_state = !!state; this._dtr = this._DTR_state; await this._setControlLines(); }
    // esptool-js Transport.setRTS also re-applies DTR; our control transfer
    // always sends both bits, which is equivalent.
    async setRTS(state) { this._rts = !!state; await this._setControlLines(); }
    _wake() { const w = this._waiters.splice(0); w.forEach(fn => fn()); }
    async _readLoop() {
      while (this._reading) {
        try {
          const r = await this.device.transferIn(this._epIn, 4096);
          if (r.status === "stall") {
            try { await this.device.clearHalt("in", this._epIn); } catch {}
            continue;
          }
          if (r.data && r.data.byteLength) {
            this.buffer = this.appendArray(this.buffer,
              new Uint8Array(r.data.buffer, r.data.byteOffset, r.data.byteLength));
            this._wake();
          }
        } catch (e) {
          if (this._reading) { this._readError = e; this._wake(); }
          break;
        }
      }
    }
    inWaiting() { return this.buffer.length; }
    async flushInput() { this.buffer = new Uint8Array(0); }
    async flushOutput() { this.buffer = new Uint8Array(0); }
    async waitForUnlock(_ms) {}
    async sleep(ms) { return new Promise(r => setTimeout(r, ms)); }
    async write(data) {
      const framed = this.slipWriter(data);
      if (this.tracing) this.trace(`Write ${framed.length} bytes: ${this.hexConvert(framed)}`);
      for (let i = 0; i < framed.length; i += 4096) {
        let r = await this.device.transferOut(this._epOut, framed.subarray(i, i + 4096));
        if (r && r.status === "stall") {
          try { await this.device.clearHalt("out", this._epOut); } catch {}
          r = await this.device.transferOut(this._epOut, framed.subarray(i, i + 4096));
        }
        if (r && r.status && r.status !== "ok")
          throw new Error(`USB write failed (${r.status})`);
      }
    }
    // Wait until at least one raw byte is buffered or the deadline passes.
    async _waitData(deadline) {
      while (!this.buffer.length && this._reading && Date.now() < deadline)
        await new Promise(r => { this._waiters.push(r); setTimeout(r, Math.min(50, Math.max(1, deadline - Date.now()))); });
      return this.buffer.length > 0;
    }
    // esptool-js Transport.newRead(n, timeout): return up to n raw bytes,
    // waiting for data to arrive; shorter/empty on timeout or disconnect.
    // The loader calls this directly in _connectAttempt to read the boot
    // log, and its own read() uses it internally — missing it was the
    // Android "this.transport.newRead is not a function" failure.
    async newRead(n, timeout = 1000) {
      const deadline = Date.now() + timeout;
      while (this.buffer.length < n && this._reading && Date.now() < deadline) {
        const before = this.buffer.length;
        if (!await this._waitData(deadline)) break;
        if (this.buffer.length === before) break;
      }
      const out = this.buffer.slice(0, n);
      this.buffer = this.buffer.slice(out.length);
      return out;
    }
    // Raw chunk stream (library readLoop equivalent): yields buffered raw
    // bytes as they arrive until timeout/disconnect.
    async *readLoop(timeout = 1000) {
      const deadline = Date.now() + timeout;
      while (this._reading && Date.now() < deadline) {
        if (!await this._waitData(deadline)) break;
        const chunk = this.buffer; this.buffer = new Uint8Array(0);
        yield chunk;
      }
    }
    detectPanicHandler(u8) {
      const t = new TextDecoder("utf-8").decode(u8);
      const m = t.match(/G?uru Meditation Error: (?:Core \d panic'ed \(([a-zA-Z ]*)\))?/) ||
                t.match(/F?atal exception \(\d+\): (?:([a-zA-Z ]*)?.*epc)?/);
      if (m) throw new Error("Guru Meditation Error detected" + ((m[1] || m[2]) ? ` (${m[1] || m[2]})` : ""));
    }
    // SLIP packet reader: yields one unescaped packet, then returns (the
    // loader calls .next() once per packet). Bytes after the packet stay
    // buffered for the next call. Throws on timeout like esptool-js's
    // Transport.read so sync retries proceed instead of hanging.
    async *read(timeout = 1000) {
      const deadline = Date.now() + timeout;
      let frame = null, esc = false, gotPacket = false;
      while (true) {
        if (!this.buffer.length) {
          if (!await this._waitData(deadline)) {
            const msg = frame === null
              ? (gotPacket ? "Serial data stream stopped: Possible serial noise or corruption."
                           : "No serial data received.")
              : "Packet content transfer stopped";
            this.trace(msg);
            throw new Error(msg);
          }
        }
        const chunk = this.buffer; this.buffer = new Uint8Array(0);
        this.trace(`Read ${chunk.length} bytes: ${this.hexConvert(chunk)}`);
        for (let i = 0; i < chunk.length; i++) {
          const b = chunk[i];
          if (frame === null) {
            // Skip boot-log/noise bytes before the SLIP start marker
            // (more forgiving than esptool-js, which throws here; the
            // ROM prints boot text on the same CDC endpoint).
            if (b === this.SLIP_END) frame = [];
          } else if (esc) {
            esc = false;
            if (b === this.SLIP_ESC_END) frame.push(this.SLIP_END);
            else if (b === this.SLIP_ESC_ESC) frame.push(this.SLIP_ESC);
            else {
              const rest = chunk.slice(i + 1);
              this.detectPanicHandler(new Uint8Array([...chunk, ...rest]));
              throw new Error(`Invalid SLIP escape (0xdb, 0x${b.toString(16)})`);
            }
          } else if (b === this.SLIP_ESC) {
            esc = true;
          } else if (b === this.SLIP_END) {
            if (frame.length) {
              // Keep bytes after this packet for the next read() call.
              this.buffer = this.appendArray(chunk.slice(i + 1), this.buffer);
              const pkt = new Uint8Array(frame);
              this.trace(`Received full packet: ${this.hexConvert(pkt)}`);
              yield pkt;
              return;
            }
            frame = []; // empty frame: consecutive END markers
          } else {
            frame.push(b);
          }
        }
      }
    }
    async *rawRead(timeout = 1000) {
      const deadline = Date.now() + timeout;
      while (this._reading && Date.now() < deadline) {
        if (!await this._waitData(deadline)) break;
        const chunk = this.buffer; this.buffer = new Uint8Array(0);
        if (this.tracing) this.trace(`Read ${chunk.length} bytes: ${this.hexConvert(chunk)}`);
        yield chunk;
      }
    }
    async disconnect() {
      this._reading = false;
      this._wake();
      try { if (this._dataIf !== null) await this.device.releaseInterface(this._dataIf); } catch {}
      try { if (this._ctrlIf !== null) await this.device.releaseInterface(this._ctrlIf); } catch {}
      try { await this.device.close(); } catch {}
      this.reader = undefined;
      // Reset interface state so connect() works again (esptool-js
      // disconnects and reconnects when changing baud rate).
      this._ctrlIf = null; this._dataIf = null; this._epIn = null; this._epOut = null;
    }
  }

  async function flashFirmware() {
    if (busy) return;
    const sel = ($("transportSel") && $("transportSel").value) || "auto";
    const useUsb = sel === "webusb" || (sel === "auto" && isAndroid());
    const serial = deps.serial || navigator.serial;
    const usb = deps.usb || navigator.usb;
    if (useUsb && !usb) { setStatus("WebUSB unavailable in this browser.", "bad"); return; }
    if (!useUsb && !serial) { setStatus("Web Serial unavailable — use Chrome or Edge on a PC, or WebUSB (experimental).", "bad"); return; }
    if (useUsb) log("Experimental WebUSB transport: hold BOOT while plugging in if connect fails. PC Web Serial is the supported path.", "warn");
    if (!manifest) { setStatus("Firmware manifest not loaded yet.", "bad"); return; }
    const eraseAll = $("eraseAll").checked;
    const baud = parseInt($("baud").value, 10);
    const ok = confirmFn(`Flash SquachBruce ${manifest.version} to the ESP32-S3 you pick next?` +
      (eraseAll ? "\n\nERASE ALL is on: settings and files on the board will be wiped." : "\n\nSettings/files are kept (erase-all is off)."));
    if (!ok) { setStatus("Cancelled."); return; }
    busy = true; $("flashBtn").disabled = true;
    const bar = $("bar"); bar.hidden = false; bar.value = 0;
    let transport = null;
    try {
      // The page's Connect session holds the same USB port the flasher needs.
      if (releaseSerial) {
        try { await releaseSerial(); } catch (e) { log("Could not release the serial session: " + ((e && e.message) || e), "warn"); }
      }
      setStatus("Downloading firmware…");
      const r = await fetchFn("firmware/" + manifest.file);
      if (!r.ok) throw new Error("firmware download failed: " + r.status);
      const buf = await r.arrayBuffer();
      if (buf.byteLength !== manifest.size) throw new Error(`size mismatch: got ${buf.byteLength}, manifest says ${manifest.size}`);
      const sha = await sha256Hex(buf);
      if (sha !== manifest.sha256) throw new Error("SHA-256 mismatch — download corrupted, not flashing.");
      log(`Firmware verified (SHA-256 ok, ${(buf.byteLength/1048576).toFixed(2)} MB).`, "ok");

      const { ESPLoader, Transport } = deps.loadEsptool
        ? await deps.loadEsptool()
        : await import("./esptool-js.bundle.js");
      if (useUsb) {
        setStatus("Pick the board (USB)…");
        const filters = $("showAll").checked ? [] : [{ vendorId: 0x303a }];
        let device = await usb.requestDevice({ filters });
        if (autoBootWanted()) {
          device = await bootModeUsb(usb, device);
          if (!device) {
            // Re-enumeration was not visible automatically: one tap in the
            // picker (the board is already in boot mode), no board buttons.
            setStatus("Pick the ESP32 port in boot mode…");
            device = await usb.requestDevice({ filters });
          }
        }
        transport = new WebUSBTransport(device);
        log("USB device: " + transport.getInfo() + (device.productId === 0x1001 ? " (ROM download mode)" : " (not ROM PID 0x1001 - hold BOOT while plugging in if connect fails)"));
      } else {
        setStatus("Pick the board's port…");
        const filters = $("showAll").checked ? [] : [{ usbVendorId: 0x303a }];
        let port = await serial.requestPort(filters.length ? { filters } : undefined);
        if (autoBootWanted()) {
          port = await bootModeSerial(serial, port);
          if (!port) {
            // Re-enumeration was not visible automatically: one tap in the
            // picker (the board is already in boot mode), no board buttons.
            setStatus("Pick the ESP32 port in boot mode…");
            port = await serial.requestPort(filters.length ? { filters } : undefined);
          }
        }
        transport = new Transport(port, true);
      }
      const terminal = { clean() {}, writeLine: d => log(d), write: d => log(d) };
      const loader = new ESPLoader({ transport, baudrate: baud, romBaudrate: 115200, terminal });
      setStatus("Connecting…");
      const chip = await loader.main();
      log("Chip: " + chip);
      if (!/ESP32-S3/.test(chip)) throw new Error(`Wrong chip: ${chip}. This firmware is ESP32-S3 only — nothing was written.`);
      setStatus(eraseAll ? "Erasing + flashing…" : "Flashing…");
      await loader.writeFlash({
        fileArray: [{ data: u8ToBstr(new Uint8Array(buf)), address: manifest.address || 0 }],
        flashSize: "keep", flashMode: "keep", flashFreq: "keep",
        eraseAll, compress: true,
        reportProgress: (i, written, total) => { bar.value = total ? Math.round(100 * written / total) : 0; },
        calculateMD5Hash: md5hex,
      });
      bar.value = 100;
      log("Written and MD5-verified in flash.", "ok");
      await loader.after("hard_reset", true);
      setStatus("Done — board resetting. Unplug, then plug into your phone.", "ok");
      log("Done. Open the SquachBruce page and Connect USB.", "ok");
    } catch (e) {
      const msg = (e && e.message) || String(e);
      setStatus("Failed: " + msg, "bad");
      log("Failed: " + msg, "bad");
      if (/connect|sync|timeout|Failed to execute/i.test(msg))
        log("Tip: hold BOOT, tap RESET (or replug while holding BOOT), release BOOT, retry. Close serial monitors using the port.", "warn");
    } finally {
      if (transport) { try { await transport.disconnect(); } catch {} }
      busy = false; $("flashBtn").disabled = false;
    }
  }

  $("flashBtn").onclick = flashFirmware;
  loadManifest().catch(e => { setStatus("Manifest failed: " + e.message, "bad"); log("Could not load firmware/manifest.json: " + e.message, "bad"); });
  globalThis.__flash = { flashFirmware, loadManifest, md5hex, sha256Hex, WebUSBTransport, get manifest() { return manifest; } };

}
