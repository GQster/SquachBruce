"use strict";
const $ = id => document.getElementById(id);
const logEl = $("log");
function log(line, cls) {
  const div = document.createElement("div");
  if (cls) div.className = cls;
  div.textContent = line;
  logEl.appendChild(div);
  while (logEl.childNodes.length > 400) logEl.removeChild(logEl.firstChild);
  logEl.scrollTop = logEl.scrollHeight;
}

// ---- tooltips: hover/focus on desktop, long-press or ? Tips tap on touch ----
const tipEl = document.createElement("div");
tipEl.id = "tipbubble";
tipEl.setAttribute("role", "tooltip");
tipEl.style.display = "none";
if (document.body) document.body.appendChild(tipEl);
let tipShown = null, tipHideTimer = null, pressTimer = null, pressEl = null;
let pressX = 0, pressY = 0, longPressShown = false, suppressClick = false, tipsMode = false;
const LONG_PRESS_MS = 450;
function tipTargetOf(target) {
  if (!target || !target.closest) return null;
  const el = target.closest("[data-tip]");
  return el && el.getAttribute && el.getAttribute("data-tip") ? el : null;
}
// Disabled form controls swallow events; hit-test the point as a fallback.
function tipTargetFromEvent(e) {
  const direct = tipTargetOf(e.target);
  if (direct) return direct;
  if (typeof document.elementFromPoint !== "function") return null;
  try { return tipTargetOf(document.elementFromPoint(e.clientX || 0, e.clientY || 0)); }
  catch { return null; }
}
function showTip(el) {
  if (!el || !el.getAttribute || !el.getAttribute("data-tip")) return;
  if (tipHideTimer) { clearTimeout(tipHideTimer); tipHideTimer = null; }
  tipShown = el;
  tipEl.textContent = el.getAttribute("data-tip");
  tipEl.style.display = "block";
  const r = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
  const vw = (typeof window !== "undefined" && window.innerWidth) || 360;
  const vh = (typeof window !== "undefined" && window.innerHeight) || 640;
  const tw = Math.min(tipEl.offsetWidth || 240, vw - 12);
  const th = tipEl.offsetHeight || 44;
  let left = 6, top = 6;
  if (r) {
    left = Math.max(6, Math.min(r.left + r.width / 2 - tw / 2, vw - tw - 6));
    top = r.bottom + 8;
    if (top + th > vh - 6) top = Math.max(6, r.top - th - 8);
  }
  tipEl.style.left = left + "px";
  tipEl.style.top = top + "px";
  tipEl.style.maxWidth = (vw - 16) + "px";
}
function hideTip() {
  if (tipHideTimer) { clearTimeout(tipHideTimer); tipHideTimer = null; }
  tipShown = null;
  tipEl.style.display = "none";
}
function scheduleHideTip(ms) {
  if (tipHideTimer) clearTimeout(tipHideTimer);
  tipHideTimer = setTimeout(() => { tipHideTimer = null; hideTip(); }, ms || 2500);
}
function cancelPress() {
  if (pressTimer) { clearTimeout(pressTimer); pressTimer = null; }
  pressEl = null;
  longPressShown = false;
}
function setTipsMode(on) {
  tipsMode = !!on;
  if (document.body) setClass(document.body, "tips-on", tipsMode);
  setPressed($("tips"), tipsMode);
  if (tipsMode) showTip($("tips")); else hideTip();
}
if ($("tips")) $("tips").onclick = () => setTipsMode(!tipsMode);
// Mobile header: one Connect button opens a sheet holding transport +
// connect / show-all / demo. Tips mode intercepts [data-tip] clicks in the
// capture phase, so these handlers simply don't fire while tips is on.
const connectSheet = $("connectSheet"), connectMenuBtn = $("connectMenuBtn");
function setConnectSheet(open) {
  if (!connectSheet || !connectMenuBtn) return;
  connectSheet.hidden = !open;
  connectMenuBtn.setAttribute("aria-expanded", open ? "true" : "false");
}
if (connectMenuBtn) connectMenuBtn.onclick = () => setConnectSheet(connectSheet.hidden);
if (typeof document !== "undefined" && document.addEventListener)
  document.addEventListener("click", e => {
    if (!connectSheet || connectSheet.hidden) return;
    if (connectMenuBtn.contains(e.target) || connectSheet.contains(e.target)) return;
    setConnectSheet(false);
  });
if ($("sysFlash")) $("sysFlash").onclick = () => showTab("Flash");
if (document.addEventListener) {
  document.addEventListener("pointerover", e => {
    if (e.pointerType === "touch") return;
    const el = tipTargetFromEvent(e);
    if (el) showTip(el);
    else if (!pressEl) hideTip();
  });
  document.addEventListener("pointerout", e => {
    if (e.pointerType === "touch" || pressEl) return;
    const to = tipTargetOf(e.relatedTarget);
    if (!to || to !== tipShown) hideTip();
  });
  document.addEventListener("focusin", e => {
    const el = tipTargetOf(e.target);
    if (el && el.matches && el.matches(":focus-visible")) showTip(el);
  });
  document.addEventListener("focusout", () => { if (!pressEl && !tipsMode) hideTip(); });
  document.addEventListener("pointerdown", e => {
    suppressClick = false;
    const el = tipTargetFromEvent(e);
    if (tipsMode) {
      // Show immediately: disabled controls may never deliver a click event.
      if (el) { showTip(el); scheduleHideTip(4000); } else hideTip();
      return;
    }
    if (e.pointerType !== "touch" && e.pointerType !== "pen") return;
    if (!el) { hideTip(); return; }
    if (pressTimer) clearTimeout(pressTimer);
    pressEl = el; longPressShown = false;
    pressX = e.clientX || 0; pressY = e.clientY || 0;
    pressTimer = setTimeout(() => {
      pressTimer = null; longPressShown = true; suppressClick = true;
      showTip(el);
      if (navigator.vibrate) { try { navigator.vibrate(10); } catch {} }
    }, LONG_PRESS_MS);
  });
  document.addEventListener("pointermove", e => {
    if (!pressEl) return;
    if (Math.abs((e.clientX || 0) - pressX) > 10 || Math.abs((e.clientY || 0) - pressY) > 10) cancelPress();
  });
  const endPress = () => {
    if (pressTimer) { clearTimeout(pressTimer); pressTimer = null; }
    const wasLong = longPressShown;
    pressEl = null; longPressShown = false;
    if (wasLong) scheduleHideTip(2500);
  };
  document.addEventListener("pointerup", endPress);
  document.addEventListener("pointercancel", () => { suppressClick = false; cancelPress(); });
  document.addEventListener("contextmenu", e => {
    if (longPressShown || suppressClick) { if (e.preventDefault) e.preventDefault(); }
  });
  document.addEventListener("click", e => {
    const el = tipTargetFromEvent(e);
    if (suppressClick) {
      suppressClick = false;
      if (e.preventDefault) e.preventDefault();
      if (e.stopPropagation) e.stopPropagation();
      return;
    }
    if (tipsMode && el && el.id !== "tips") {
      if (e.preventDefault) e.preventDefault();
      if (e.stopPropagation) e.stopPropagation();
      showTip(el);
      scheduleHideTip(4000);
    } else if (tipShown && (!tipsMode || !el || el.id === "tips")) {
      hideTip();
    }
  }, true);
  document.addEventListener("keydown", e => {
    if (e.key === "Escape") { suppressClick = false; cancelPress(); hideTip(); }
  });
}
if (typeof window !== "undefined" && window.addEventListener) {
  window.addEventListener("scroll", () => { if (!pressEl) hideTip(); }, true);
  window.addEventListener("resize", () => { if (!pressEl) hideTip(); });
}

// ---- base64 (pure JS; free-form args travel encoded, see DETECTOR.md) ----
const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
function b64encodeBytes(bytes) {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i], b = bytes[i + 1], c = bytes[i + 2];
    out += B64[a >> 2] + B64[((a & 3) << 4) | ((b || 0) >> 4)] +
      (b === undefined ? "=" : B64[((b & 15) << 2) | ((c || 0) >> 6)]) +
      (c === undefined ? "=" : B64[c & 63]);
  }
  return out;
}
function b64decodeBytes(s) {
  const clean = String(s || "").replace(/=+$/, "");
  const out = [];
  let acc = 0, bits = 0;
  for (const ch of clean) {
    const v = B64.indexOf(ch);
    if (v < 0) throw new Error("bad base64");
    acc = (acc << 6) | v; bits += 6;
    if (bits >= 8) { bits -= 8; out.push((acc >> bits) & 255); }
  }
  return new Uint8Array(out);
}
const b64enc = str => b64encodeBytes(new TextEncoder().encode(String(str)));
const b64dec = s => new TextDecoder().decode(b64decodeBytes(s));

// ---- About: per-tool how-to at the bottom of the page ----
// [what, [steps], output, limits]. Detail lives here so the chrome
// above stays terse. Keyed by menu label / panel label / tab name.
const ABOUT = {
"Detector": ["Passive WiFi + BLE scan for trackers and surveillance gear (Flock/ALPR, Axon, Meta glasses, AirTags, Tile/Samsung/Google tags, skimmers, drones) using SquachWatch signatures. Drones broadcasting Remote ID (ASTM F3411/OpenDroneID over BLE, WiFi beacon or WiFi NAN) are decoded: serial, position, altitude, speed, heading and operator position.",
  ["Start scan on the Detector tab.", "Filter Med + High unless hunting something faint.", "Tap a row to Hunt it; walk and watch RSSI rise toward the device.", "On a phone, tap \uD83C\uDF19 Hide screen to pocket it: the screen blacks out, scanning keeps running, and a long hold (~1.3s) anywhere unlocks back here.", "Export history (JSON/CSV) or GPS-tag from the Detector tab."],
  "Type = matched signature, Conf = match confidence, RSSI closer to 0 = stronger. HIGH rows are the ones to act on. DRONE rows with Remote ID show the drone serial, live position/altitude/speed/heading and the operator (or takeoff) position, with map links; updates arrive about once a second while it moves. The Show chips filter the list by category; two of them — Networks and Computers — are off by default and, when turned on, tell the board to also report ordinary WiFi access points (Networks) and nearby WiFi client devices like phones and laptops (Computers), not just surveillance gear. They are opt-in because together they can be a lot of traffic.",
  "LOW matches use shared module-vendor address blocks and false-positive on ordinary dev boards. Passive only: it hears beacons, it cannot see silent devices. Computers is best-effort by vendor OUI from the client's probe/data frames: modern phones and laptops randomize their MAC, so many show as “random MAC” and cannot be attributed to a maker — it is a class hint, not identity. Networks lists every AP the board hears; in a dense area that is a long list. Remote ID is unauthenticated — a transmitter can claim any identity or position. 2.4 GHz only: 5 GHz Remote ID and BLE long-range coded PHY are not heard. Operator position may be the takeoff point, not the pilot, on broadcast modules. Hide screen (pocket mode) is phone-only and keeps the page awake with a screen Wake Lock so reads don't gap; if the lock is denied it still blacks out. It cannot keep scanning once the phone truly sleeps or the browser closes — the web has no background USB; that would need a native app or an on-board session log."],
"Sniffer": ["Counts WiFi frames in promiscuous mode: packets, beacons, EAPOL, handshakes, deauths.",
  ["WiFi → Sniffer.", "Watch counters; channel hops 1–13.", "Back to stop."],
  "Handshakes = distinct APs with a full EAPOL M1–M4 exchange seen. A deauth counter climbing fast means someone is deauthing nearby.",
  "Counters only here — no pcap capture in this panel. Only sniff networks you own or may test."],
"Channel Analyzer": ["Per-channel WiFi load sweep, channels 1–11.",
  ["WiFi → Channel Analyzer.", "Read the bars; pick a quiet channel for your own AP.", "Back to stop."],
  "Bar = load, yellow tick = recent peak, number = strongest RSSI on that channel.",
  "Load is frame-count based, not true spectrum occupancy; non-WiFi interference is invisible."],
"Logic Analyzer": ["Multi-channel digital logic capture on up to 4 GPIO probes via the ESP32-S3 RMT peripheral (the capture runs without the CPU in the loop).",
  ["Wire your probe GPIOs to the signals first \u2014 a shared ground is required.", "Wire Tools \u2192 Logic Analyzer, then pick the channel pins, sample resolution and depth on the tool screen.", "Or drive it over USB: wire la capture <res> <depth> <pin1> <pin2> <pin3> <pin4>, then wire la dump; wire la status reports the session.", "Streams to a SUMP/OLS client such as PulseView/sigrok over the serial link."],
  "Each channel records edge timings into its own buffer; depth is symbols per channel (1024/2048/4096) and resolution is the RMT tick rate.",
  "Needs physical probes on the pins you pick \u2014 there is no built-in signal source, so nothing is captured until wires are connected. Pins are user-selected (default -1 = choose them in the session). 3.3 V logic only: never feed 5 V into a GPIO. It runs as a native on-device tool driven through the screen view, not a dedicated panel yet."],
"Evil Portal": ["Fake captive-portal AP that records credentials people type into it.",
  ["WiFi → Evil Portal, pick a template/SSID on the tool screen.", "Panel shows clients, victims and captured credentials live.", "Back, then Exit Portal, to stop."],
  "Clients = devices joined to the fake AP; victims = submitted the form; credentials are masked per the board setting.",
  "Only ever run this on your own devices/networks with permission — harvesting real credentials is illegal. Captures stay on the board/USB, nothing is uploaded."],
"BLE Scan": ["Live list of nearby Bluetooth LE advertisers.",
  ["Bluetooth → BLE Scan.", "Sorted strongest-first; walk to find a device by RSSI.", "Back to stop."],
  "Name (if advertised), address, RSSI. Entries expire after ~15 s unseen.",
  "Many phones randomize BLE addresses, so the same device may reappear under new addresses."],
"SDR Spectrum": ["Receive-only software-defined radio spectrum view (ESP32-S3 SDR).",
  ["WiFi → SDR → Spectrum (panel also shows on the RF tab).", "− Freq / + Freq steps 0.1 MHz.", "Back to stop."],
  "Top graph = live spectrum, below = waterfall history. Peaks are transmissions near the tuned frequency.",
  "Receive-only, narrow and noisy compared with a real SDR (HackRF etc.). No transmit."],
"Spectrum": ["Spectrum/RSSI view for the RF module (CC1101 if fitted).",
  ["RF → Spectrum.", "Watch for peaks at the tuned frequency.", "Back to stop."],
  "Peaks = RF energy. Without a CC1101 module this shows little.",
  "Needs RF hardware wired and pins set in System → Advanced → Device pins."],
"Wifi Atks": ["Bruce WiFi attack menu: deauth, beacon spam, karma, probe attacks and similar.",
  ["WiFi → Wifi Atks, pick a target/attack on the tool screen.", "Back stops and returns."],
  "Tool screen text shows targets and attack state.",
  "Attacks disrupt real networks. Only use on networks you own or are authorized to test; deauth is illegal against others in many places."],
"NetCut": ["ARP-spoofing tool to cut/limit other clients on a LAN you are joined to.",
  ["Join the WiFi network first (WiFi → Connect to Wifi).", "WiFi → NetCut, pick a client.", "Back restores and exits."],
  "Lists LAN clients and their cut/limited state.",
  "Disrupts other people's connectivity — own network only."],
"Responder": ["LLMNR/NBT-NS/mDNS poisoner that captures authentication hashes from Windows clients on the LAN.",
  ["Join the target LAN first.", "WiFi → Responder.", "Captured hashes show on the tool screen / files.", "Back to stop."],
  "Each capture is a NetNTLM hash you can crack offline.",
  "Credential capture — authorized testing only."],
"Scan Hosts": ["ARP scan of the joined WiFi network.",
  ["Connect to WiFi first.", "WiFi → Scan Hosts."],
  "IP/MAC list of live hosts on the subnet.",
  "Only sees the local broadcast domain."],
"Brucegotchi": ["Pwnagotchi-style passive handshake hunter with a face.",
  ["WiFi → Brucegotchi.", "Leave it running near WiFi traffic.", "Back to stop."],
  "Captured handshakes are saved to storage for offline cracking.",
  "Capturing handshakes from networks you don't own is unauthorized access prep in many jurisdictions."],
"WiFite": ["Automated WiFi auditing: finds targets and attacks WPS/handshakes.",
  ["WiFi → WiFite, pick a target.", "Let it run; Back to stop."],
  "Progress and any recovered keys on the tool screen.",
  "Own/authorized networks only."],
"BLE Spam": ["Floods BLE advertisements that trigger pairing popups on nearby phones (Apple/Android/Windows).",
  ["Bluetooth → BLE Spam, pick a payload.", "Back to stop."],
  "Nearby devices show pairing prompts; nothing pairs.",
  "Annoying and can crash older devices. Don't run it around other people."],
"BLE Suite": ["BLE recon/attack toolkit: scan, spoof, flood and related tests.",
  ["Bluetooth → BLE Suite, pick a tool.", "Back returns."],
  "Per-tool results on the tool screen.",
  "Only test BLE devices you own."],
"Bad BLE": ["BLE keyboard (BadUSB over Bluetooth): types Ducky scripts into a paired host.",
  ["Bluetooth → Bad BLE, pair with the host.", "Pick a script from storage.", "Back to stop."],
  "Host receives keystrokes as if from a keyboard.",
  "Only run scripts on your own machines."],
"iBeacon": ["Broadcasts an iBeacon advertisement.",
  ["Bluetooth → iBeacon.", "Back to stop."],
  "Nearby scanners see the beacon UUID/RSSI.",
  "Harmless; range is a few tens of metres."],
"Ninebot": ["Ninebot scooter BLE interaction (lock/unlock/info on supported models).",
  ["Bluetooth → Ninebot, pick a nearby scooter.", "Back to stop."],
  "Scooter state on the tool screen.",
  "Only your own scooter."],
"Scan/copy": ["Sub-GHz scan and copy: listens for a remote signal and can replay it (CC1101).",
  ["RF → Scan/copy, trigger the remote near the board.", "Save or replay from the tool screen.", "Back to stop."],
  "Decoded protocol/frequency and saved captures.",
  "Needs CC1101. Replaying other people's remotes (garages, gates) is illegal. Rolling codes won't replay usefully."],
"Record RAW": ["Records raw sub-GHz RF and replays it (CC1101).",
  ["RF → Record RAW, trigger the transmitter.", "Save, then replay from the menu.", "Back to stop."],
  "Raw capture file on storage.",
  "Needs CC1101; same legality limits as Scan/copy."],
"ProtoPirate": ["Sub-GHz protocol decoder for common remote protocols (CC1101).",
  ["RF → ProtoPirate.", "Trigger a remote; read the decode.", "Back to stop."],
  "Protocol, frequency and payload fields.",
  "Needs CC1101."],
"Custom SubGhz": ["Send a custom sub-GHz signal with set frequency/modulation (CC1101).",
  ["RF → Custom SubGhz, set parameters on the tool screen.", "Transmit, Back to stop."],
  "Transmission state on the tool screen.",
  "Transmitting on licensed/regulated bands can be illegal; stay in ISM bands and power limits."],
"Bruteforce": ["Brute-forces fixed-code sub-GHz remotes (CC1101).",
  ["RF → Bruteforce, pick protocol/frequency.", "Let it run; Back to stop."],
  "Current code being tried.",
  "Trying codes against other people's doors/gates is attempted break-in. Own hardware only."],
"Jammer": ["RF jammer for the configured band (CC1101).",
  ["RF → Jammer.", "Back to stop immediately."],
  "Jamming state on the tool screen.",
  "Jamming is illegal almost everywhere and blocks emergency/safety signals. Don't use it."],
"Connect to Wifi": ["Joins the board to a WiFi network, for the tools that need one (Scan Hosts, SSH, SOCKS4 Proxy).",
  ["First add the network and its password in System → Saved WiFi networks.", "WiFi → Connect to Wifi, then tap the network in the list."],
  "The network name and the board's address show in System info.",
  "A network that isn't saved asks for its password on the board itself, which this page can't fill in. Back cancels."],
"Start WiFi AP": ["Starts the board's own access point (Bruce AP config page).",
  ["WiFi → Start WiFi AP.", "Join the AP from a phone/PC; credentials are in System."],
  "AP SSID/password on the tool screen.",
  "Uses the radio: detector and WiFi tools stop while the AP runs."],
"Target Atks": ["Scans for WiFi networks and opens a menu of tests for the one you pick.",
  ["WiFi → Wifi Atks → Target Atks.", "Pick your own network from the list.", "Back to leave."],
  "The network list, then the tests for that network.",
  "Only for networks and devices you own or may test. It transmits, so it can disturb others nearby."],
"Karma Attack": ["Answers devices that look for WiFi networks they remember, to see whether yours would join a fake one.",
  ["WiFi → Wifi Atks → Karma Attack.", "Back to stop."],
  "Status and counts as screen text.",
  "Only for networks and devices you own or may test. It transmits, so it can disturb others nearby."],
"Beacon SPAM": ["Fills the list of WiFi networks nearby with made-up names.",
  ["WiFi → Wifi Atks → Beacon SPAM.", "Back to stop."],
  "Status as screen text; the names show up in other devices' WiFi lists.",
  "Only for networks and devices you own or may test. It transmits, so it can disturb others nearby."],
"Deauth Flood": ["Kicks devices off the WiFi networks nearby, to see how they react and reconnect.",
  ["WiFi → Wifi Atks → Deauth Flood.", "Back to stop."],
  "Status and counts as screen text.",
  "It hits every network in range, not only yours, and that is illegal in most places. Use it only where all networks are yours."],
"Enhanced Deauth": ["The same kick-off test, but for one device, one network or a saved list.",
  ["WiFi → Wifi Atks → Enhanced Deauth.", "Back to leave."],
  "A menu of the three kinds, then status as screen text.",
  "Only for networks and devices you own or may test. It transmits, so it can disturb others nearby."],
"Noise Jam": ["Transmits noise on one WiFi channel, which blocks the signals there.",
  ["WiFi → SDR → Noise Jam.", "Back to stop."], "Status as screen text.", "Jamming is illegal in most countries, including the US, even as a test. It also hits every other device nearby."],
"Tone Jam": ["Transmits one steady tone on one WiFi channel, which blocks the signals there.",
  ["WiFi → SDR → Tone Jam.", "Back to stop."], "Status as screen text.", "Jamming is illegal in most countries, including the US, even as a test. It also hits every other device nearby."],
"Sweep Jam": ["Transmits a tone that moves across the band, which blocks the signals there.",
  ["WiFi → SDR → Sweep Jam.", "Back to stop."], "Status as screen text.", "Jamming is illegal in most countries, including the US, even as a test. It also hits every other device nearby."],
"Record IQ": ["Records the raw radio signal of one channel to a file. It only listens.",
  ["WiFi → SDR → Record IQ, then pick a channel.", "Back to stop."],
  "Recording status; the file is on the SD card.",
  "Needs an SD card slot wired to the board, otherwise it says “No SD card”."],
"Play IQ": ["Transmits a recorded radio signal file again.",
  ["WiFi → SDR → Play IQ, then pick a file.", "Back to stop."],
  "Status as screen text.",
  "Needs an SD card slot wired to the board. Only for networks and devices you own or may test. It transmits, so it can disturb others nearby."],
"TX Power": ["Sets how strongly the SDR tools transmit.",
  ["WiFi → SDR → TX Power, then pick a level."],
  "The menu comes back; the level counts from the next start.",
  "Higher power reaches further and disturbs more devices."],
"Freq": ["Sets the frequency the SDR tools use: a WiFi channel or your own value in MHz.",
  ["WiFi → SDR → Freq, then pick WiFi channel or Custom MHz."],
  "The row shows the frequency in use.",
  "A custom value has to be typed on the board itself, which this page can't do yet; Back cancels."],
"Gain": ["Sets how sensitive the SDR receiver is.",
  ["WiFi → SDR → Gain. Auto is a good start."],
  "The row shows the setting in use.",
  "Too much gain makes strong signals look distorted."],
"Rate": ["Sets how many samples per second the SDR takes. More samples show a wider piece of the band.",
  ["WiFi → SDR → Rate, then pick one."],
  "The row shows the rate in use.",
  "Higher rates make bigger recordings."],
"RSSI Spectrum": ["Signal strength bars for the common remote-control and sensor frequencies.",
  ["RF → RSSI Spectrum.", "Press a remote and watch which bar rises.", "Back to stop."],
  "One bar per frequency; a taller bar is a stronger signal.",
  "Only listens. Needs a CC1101 radio module wired to the board."],
"SquareWave Spec": ["Shows the on/off pulses of a remote as a moving line.",
  ["RF → SquareWave Spec.", "Press the remote and watch the line.", "Back to stop."],
  "High and low pulses over time.",
  "Only listens and does not decode. Needs an RF receiver module wired to the board."],
"Spectogram": ["A waterfall of radio activity: frequency from left to right, time from top to bottom.",
  ["RF → Spectogram, then pick a range.", "Press a remote and look for a bright streak.", "Back to stop."],
  "Brighter means stronger.",
  "Only listens. Needs a CC1101 radio module wired to the board."],
"Listen": ["Listens on one remote-control frequency (433.92 MHz at start) and reports the pulses it hears.",
  ["RF → Listen.", "Up and Down change the frequency by 0.1 MHz, Select starts.", "Back to stop."],
  "“Waiting for a pulse”, then the pulse rate in Hz.",
  "Only listens. Needs a CC1101 radio module wired to the board. The beep needs a speaker."],
"Turn Off WiFi": ["Leaves the network or stops the board's own access point, and switches the WiFi radio off.",
  ["WiFi → Turn Off WiFi. The row only shows while WiFi is on."],
  "The menu comes back with Connect to Wifi and Start WiFi AP again.",
  "Anything using WiFi stops. Saved networks and passwords are kept."],
"AP info": ["Details about the network the board is connected to right now. It is not a list of nearby networks.",
  ["Connect to a network first; the row only shows then.", "WiFi → AP info.", "Back to leave."],
  "Name, saved password, internet yes/no, signal, addresses, channel, maker and security type.",
  "Shows that network's password in plain text, so mind who can see the screen."],
"Listen TCP": ["Waits for another device to connect to a port on the board and shows the text it sends.",
  ["Connect to WiFi first.", "WiFi → Listen TCP, then enter a port number on the board.", "Connect the other device to the address and port shown.", "Back to stop."],
  "The board's address and port, then incoming text as it arrives.",
  "The port has to be typed on the board itself, which this page can't do yet; Back cancels. One connection at a time, not encrypted."],
"Client TCP": ["Connects to a server's address and port and shows the text it sends back.",
  ["Connect to WiFi first.", "WiFi → Client TCP, then enter the address and port on the board.", "Back to disconnect."],
  "Text from the server as it arrives.",
  "The address has to be typed on the board itself, which this page can't do yet; Back cancels. Not encrypted. Only servers you own or may test."],
"SOCKS4 Proxy": ["Lets other devices on your network send their traffic through the board (port 1080).",
  ["Connect to WiFi first.", "WiFi → SOCKS4 Proxy.", "Enter the address shown, port 1080, as SOCKS4 proxy on the other device.", "Back to stop."],
  "The board's address, then a line for each connection and where it goes.",
  "No password and no encryption: anyone on that network can use it. One connection at a time, so it is slow."],
"TelNET": ["Logs in to a device that offers Telnet, an old remote command line without encryption.",
  ["Connect to WiFi first.", "WiFi → TelNET, then enter the server and port (normally 23) on the board.", "Back to end the session."],
  "The other device's prompt and answers as text.",
  "Everything is typed on the board itself, which this page can't do yet; Back cancels. Passwords travel unencrypted. Only devices you own or may use."],
"SSH": ["Logs in to a computer over SSH, an encrypted remote command line.",
  ["Connect to WiFi first.", "WiFi → SSH, then enter host, port (normally 22), user and password on the board.", "Back to end the session."],
  "The other computer's answers as text.",
  "Everything is typed on the board itself, which this page can't do yet; Back cancels. Password login only, no key files. Only computers you own or may use."],
"Jam Detect": ["Warns when someone is kicking devices off WiFi nearby (a deauth flood).",
  ["WiFi → Jam Detect and leave it running.", "Back to stop."],
  "Kick-off messages per second for each channel. ATTACK with the channel number shows when a channel reaches 10 per second.",
  "It listens to channels 1–11 in turn, so short bursts can be missed. It does not detect plain radio noise. The board leaves its WiFi network while this runs."],
"Wireguard": ["Connects the board to your WireGuard VPN using a settings file.",
  ["Put your wg.conf on an SD card.", "Connect to WiFi first.", "WiFi → Wireguard and wait for “Connected”."],
  "The tunnel address and the server it is connected to.",
  "Needs an SD card slot wired to the board; without one it cannot load the file. The keys are printed on the USB connection (Terminal tab) while it reads the file."],
"WiFi Pass Recovery": ["Checks a list of passwords against a saved WiFi handshake, on the board itself. It records nothing.",
  ["Needs a word list in /wordlists and a handshake file in /BrucePCAP/handshakes.", "WiFi → WiFi Pass Recovery, pick the list, then the file.", "Select to stop."],
  "Progress, and the password if it was in the list.",
  "Very slow, about 13 tries a second, so only short lists make sense. Only for networks you own or may test."],
"Disconnect": ["Ends the board's Bluetooth keyboard connection and switches Bluetooth off.",
  ["Bluetooth → Disconnect. The row only shows while a computer or phone is connected."],
  "The Bluetooth menu comes back without this row.",
  "Only ends the board's own connection, not other people's devices."],
"Media Cmds": ["Turns the board into a Bluetooth remote: play, pause, next, previous, volume, mute, screenshot.",
  ["Bluetooth → Media Cmds.", "On your phone or computer, open the Bluetooth settings and pair with the board.", "Tap a command in the list.", "Back to stop."],
  "The command list appears once a device is paired. The device reacts to each tap.",
  "Only for your own devices."],
"BLE Keyboard": ["Turns the board into a Bluetooth keyboard: arrows, function keys, number pad and shortcuts.",
  ["Bluetooth → BLE Keyboard.", "On your computer or phone, open the Bluetooth settings and pair with the board.", "Pick a group, then a key.", "Start Queue collects keys, Send Queue sends them all. Exit Keyboard stops."],
  "Groups of keys to tap; the paired device receives each key.",
  "Typing a whole message (Keyboard) uses the board's own typing screen, which this page can't fill in yet. Only for your own devices."],
"Presenter mode": ["Turns the board into a remote for slides, with a slide counter and a timer.",
  ["Bluetooth → Presenter mode.", "On your computer, open the Bluetooth settings and pair with the board.", "The first press starts the timer. After that Down or Select goes forward, Up goes back.", "Back to stop."],
  "Slide number and time since the start.",
  "The slide number only counts your presses, so it is off if you also change slides on the computer."],
"WiFi": ["WiFi tools menu.",
  ["Tap a tool to launch it in this view.", "Back = one level, Home = WiFi root."],
  "Running tool replaces the menu in this card; panels for Sniffer/Channel/Evil Portal/SDR.",
  "One radio owner at a time: launching a tool stops the detector scan."],
"Bluetooth": ["Bluetooth LE tools menu.",
  ["Tap a tool to launch it in this view.", "Back = one level, Home = Bluetooth root."],
  "BLE Scan has a live panel; other tools show native screen text.",
  "BLE and WiFi share the radio; tools stop the detector."],
"RF": ["Sub-GHz RF tools menu (CC1101) plus the SDR panel.",
  ["Tap a tool to launch it in this view.", "Back = one level, Home = RF root."],
  "SDR spectrum panel shows here; RF tools show native screen text.",
  "Most RF tools need a CC1101 module wired; pins in System → Advanced."],
"Crack": ["Capture a WiFi handshake or PMKID from a target AP, then crack it right here (common list or your own wordlist, via WebCrypto) or export .hc22000 for hashcat on a PC. The board only captures.",
  ["Scan APs, then tap the target (it stays highlighted once selected).", "Start capture; turn on Deauth only if no handshake shows up — it kicks real clients, but WPA3/PMF (802.11w) APs ignore it, and a client on 5 GHz is invisible to this 2.4 GHz-only board.", "When a handshake/PMKID is ready: check common passwords, run a wordlist in-browser, or Export .hc22000 for hashcat.", "A focused wordlist is practical on a phone; rockyou-scale wants a PC GPU."],
  "Live status: beacons heard, EAPOL frames, M1/M2, PMKID, handshake ready, deauth frames sent, and the .hc22000 line.",
  "Deauth disrupts real clients: only use it on your own or authorized networks. Only one tool can use the WiFi radio at a time, so the detector stops while capturing. The quick check is only as good as its short list; a real wordlist + GPU is what cracks a decent password."],
"System": ["Board info, all settings (incl. former Config menu), files and power.",
  ["Load settings, edit, Save settings.", "Files section: browse/edit/upload/download.", "Power buttons ask before anything destructive."],
  "Settings round-trip to the board config; passwords only with Show passwords.",
  "USB access = full control. Factory reset and power actions are confirmed in the page."],
"Terminal": ["Raw Bruce CLI over USB, with the JSON protocol log.",
  ["Type a command (help, sys info, detector status…), Enter.", "↑/↓ walks history."],
  "Every line to/from the board, newest at the bottom.",
  "Raw CLI can change anything the menus can — same trust as physical access."],
"Files": ["File manager for LittleFS (and SD if mounted), inside System.",
  ["Tap a folder to open, Edit/Download/Rename/Delete per file.", "Upload from this phone/PC; editor saves back to the board."],
  "Sizes in bytes; editor shows text files up to 256 KB.",
  "Writes are refused while a menu tool runs. SD needs a card slot wired."],
};
const ABOUT_ALIAS = { "BLE": "Bluetooth", "Radio Frequency": "RF",
  "SDR": "SDR Spectrum", "SDR/Spectrum": "SDR Spectrum", "Main Menu": "WiFi" };
let aboutLabel = "Detector";
function aboutFor(label) {
  // Same row name in two menus ("Spectrum"): the menu's title decides. "Freq: 2437" looks up "Freq".
  const inMenu = ABOUT_ALIAS[((menuSnap && menuSnap.title) || "") + "/" + label];
  const plain = String(label || "").split(":")[0];
  const key = inMenu || (ABOUT[label] ? label : ABOUT_ALIAS[label] || plain);
  if (key && ABOUT[key]) return { title: key, ...{ a: ABOUT[key] } };
  return { title: label || "SquachBruce", a: [
    "Bruce tool: " + (label || "—") + ".",
    ["Tap it to launch in this view.", "Back leaves to the parent menu; Home returns to the category root."],
    "Output shows as native screen text above (or a dedicated panel where one exists).",
    "One radio owner at a time: launching stops the detector. Only test hardware/networks you own or may test."] };
}
function updateAbout(label) {
  if (label) aboutLabel = label;
  const { title, a } = aboutFor(aboutLabel);
  $("aboutSummary").textContent = "About: " + title;
  const body = $("aboutBody");
  body.innerHTML = "";
  const p = document.createElement("p"); p.textContent = a[0]; body.appendChild(p);
  const ol = document.createElement("ol");
  for (const step of a[1]) { const li = document.createElement("li"); li.textContent = step; ol.appendChild(li); }
  body.appendChild(ol);
  const out = document.createElement("p"); out.textContent = "Output: " + a[2]; body.appendChild(out);
  const lim = document.createElement("p"); lim.textContent = "Limits: " + a[3]; body.appendChild(lim);
}

// ---- tabs ----
const TABS = ["Detector", "WiFi", "Bluetooth", "RF", "Signal", "Crack", "System", "Terminal", "Flash"];
const CATEGORIES = ["WiFi", "Bluetooth", "RF"];
// Main-menu label / submenu title per category tab (firmware: BleMenu
// is "BLE" in the main menu, "Bluetooth" as a title; RF title is
// "Radio Frequency ...").
const CAT_MENU = { WiFi: { label: "WiFi", title: "WiFi" },
  Bluetooth: { label: "BLE", title: "Bluetooth" },
  RF: { label: "RF", title: "Radio Frequency", suffix: true } };  // " (CC1101)" etc.
// Category entry labels ("WiFi"/"BLE"/"RF"). The board reports the
// just-selected submenu as `running` for one transient frame; such a value
// is navigation, not a running tool (RC-A), so it must not flip the page
// into the native screen-mirror view.
const CATEGORY_MENU_LABELS = new Set(Object.values(CAT_MENU).map(c => c.label));
let currentTab = "Detector";
let flashInited = false;    // flash.js initialised lazily on first Flash-tab open
let pendingCategory = "";   // category root we are navigating the board to
let menuUnanswered = 0;     // `menu get` sent while waiting, with no menu back
function categoryOfTitle(title) {
  for (const c of CATEGORIES)
    // Only RF's root carries a suffix. "WiFi Pass Recovery" is a submenu, not the root.
    if (title === CAT_MENU[c].title ||
        (CAT_MENU[c].suffix && String(title || "").startsWith(CAT_MENU[c].title + " ")))
      return c;
  return "";
}
function atCategoryRoot(cat) {
  return !!(menuSnap && menuSnap.active && categoryOfTitle(menuSnap.title) === cat &&
    navPath[navPath.length - 1] === menuSnap.title &&
    !navPath.some(t => categoryOfTitle(t) && categoryOfTitle(t) !== cat));
}
function inCategory(cat) {
  // Browsing/running somewhere under this category (breadcrumb-based).
  if (navPath.some(t => categoryOfTitle(t) === cat)) return true;
  const eff = effectiveTool();
  if (eff && TOOLS[eff].cat === cat) return true;
  return false;
}
// Navigate the board menu to a category root. Browsing elsewhere:
// home first, then select the category when the main-menu snapshot
// arrives (advanceCategoryNav). A running tool in another category
// is stopped first. Already inside the category: leave it alone.
function goCategory(cat, forceRoot) {
  if (!connectedNow()) return;
  replayTarget = null;   // a tab switch / Home supersedes any in-flight Back-landing replay
  if (!forceRoot && inCategory(cat) && !pendingCategory) {
    send("menu get"); send("tool status"); return;
  }
  if (atCategoryRoot(cat) && !menuRunning && !effectiveTool()) {
    pendingCategory = ""; send("menu get"); return;
  }
  pendingCategory = cat;
  const eff = effectiveTool();
  if (eff) send("tool stop");
  send("menu home");   // unwinds tool/submenus to the main menu
  send("menu get");    // force a main-menu snapshot: `menu home` may be a
                       // no-op (already home) and then streams nothing, so
                       // advanceCategoryNav would never get its cue.
  send("tool status");
}
function advanceCategoryNav(j) {
  // Resilience to real firmware menu flow: Bruce's loopOptions runs a
  // chosen item inline then returns to its caller, so exiting a submenu
  // item (or a tool) pops all the way to the Main Menu, not to the parent
  // submenu. The category tabs never show the raw Main Menu, so whenever it
  // turns up here with nothing running, climb straight back into the active
  // category's root -- Back/exit then always lands on a usable menu.
  if (!pendingCategory && j.active && j.type === 0 &&
      CATEGORIES.includes(currentTab) && !menuRunning && !effectiveTool())
    pendingCategory = currentTab;
  if (!pendingCategory || !j.active) return;
  const cat = pendingCategory;
  if (categoryOfTitle(j.title) === cat) { pendingCategory = ""; return; }
  if (j.title !== "Main Menu") return;
  const item = (j.options || []).find(o => o.label === CAT_MENU[cat].label);
  if (item) send("menu select " + item.n + " " + j.seq);
  else pendingCategory = "";
}
// Does a live menu title correspond to a recorded path step? (category-aware: RF's
// root title carries a suffix, so compare by category there, exact title otherwise.)
function titleIsPathStep(target, title) {
  if (isMainMenuLabel(target)) return isMainMenuLabel(title);
  const tc = categoryOfTitle(target);
  if (tc) return categoryOfTitle(title) === tc;
  return String(title || "").trim() === String(target || "").trim();
}
// Arm a Back-landing replay. The real firmware's loopOptions pops ALL the way to the
// Main Menu when a tool exits (HW-confirmed), so to land Back on the submenu a tool was
// launched from (e.g. WiFi > Wifi Atks > Karma), we must walk the board back down that
// recorded chain. Only arm when the chain starts at the real Main Menu and is deeper
// than a category root -- the plain category re-entry (advanceCategoryNav) already covers
// the shallow case, and the demo board never emits a "Main Menu" title, so its tests are
// untouched.
function armReplay() {
  pendingCategory = "";
  replayTarget = (CATEGORIES.includes(currentTab) && launchNavPath.length >= 3 &&
    isMainMenuLabel(launchNavPath[0])) ? [...launchNavPath] : null;
}
// Drive one step of the replay against a fresh active snapshot: find how deep we are on
// the target chain and `menu select` the item that opens the next step. Returns true
// while the replay owns this snapshot (so the plain category re-entry stands down).
// Guards: arrived -> done; fell off the recorded path, or the next item is gone after a
// reshape -> give up and leave the board on the valid menu it's on (never a dead/tool
// state, never the raw Main Menu once category re-entry takes over).
function advanceReplay(j) {
  if (!replayTarget) return false;
  if (!j || !j.active) return true;   // own transient dispatch frames (shown as "waiting")
  let depth = -1;
  for (let i = 0; i < replayTarget.length; i++)
    if (titleIsPathStep(replayTarget[i], j.title)) depth = i;
  if (depth === replayTarget.length - 1) { replayTarget = null; return true; }  // arrived
  if (depth < 0) { replayTarget = null; return false; }  // off the path -> category re-entry copes
  const nextTitle = replayTarget[depth + 1];
  const cat = categoryOfTitle(nextTitle);
  const wantLabel = cat ? CAT_MENU[cat].label : nextTitle;
  const item = (j.options || []).find(o => o.label === wantLabel && o.enabled);
  if (item) { send("menu select " + item.n + " " + j.seq); return true; }
  replayTarget = null; return false;   // item gone (reshape): stop on this valid menu
}
function showTab(name) {
  currentTab = name;
  // P1 (RC-A): drop any stale native menu/screen state so a previous tab's
  // tool mirror can't flash before this tab's fresh snapshot lands. A genuinely
  // running panel is in toolState and survives; goCategory re-syncs the menu.
  menuRunning = ""; clearNativeConfirm(); clearPendingPanel(); screenState.lines = []; screenState.texts = [];
  for (const t of TABS) {
    $("tab" + t).className = t === name ? "active" : "";
    $("tab" + t).ariaPressed = t === name ? "true" : "false";
    $("panel" + t).className = "panel" + (t === name ? " active" : "");
  }
  if (CATEGORIES.includes(name)) {
    // The one unified card lives in the active category tab.
    $("catSlot" + name).appendChild($("navCard"));
    if (connectedNow()) goCategory(name, false);
  }
  updateScreenStream();  // stream on in category tabs, off elsewhere
  if (CATEGORIES.includes(name) && connectedNow() && screenOn) send("screen get");
  if (name === "System" && connectedNow()) { send("sys info"); fsList(); }
  if (name === "Crack" && connectedNow()) send("crack status");
  // Flash tab: lazy-init the shared flasher (flash.js) in-place the first time
  // the tab is opened — keeps esptool-js and the manifest fetch off first paint.
  if (name === "Flash" && !flashInited) {
    flashInited = true;
    Promise.resolve().then(() => import("./flash.js"))
      .then(m => m.initFlasher($("panelFlash"), "fl_", {
      // The Flash tab shares the board's single USB port with the Connect
      // session: close it before the flasher touches/opens the port.
      releaseSerial: async () => { if (connectedNow()) await cleanupConnection("flash"); },
    }))
      .catch(e => { flashInited = false; const s = $("fl_status");
        if (s) { s.textContent = "Flasher failed to load: " + e.message; s.className = "bad"; } });
  }
  if (name === "Signal") { updateSignalUi(); renderSignal(); updateSigGraph(); }
  if (!CATEGORIES.includes(name)) updateAbout(name);
  else if (!menuRunning && !effectiveTool()) updateAbout(name);
  updateNavUi();
}
for (const t of TABS) $("tab" + t).onclick = () => showTab(t);

let device = null, epIn = null, epOut = null, reading = false, lastHuntMs = 0;
let serialPort = null, serialReader = null, serialWriter = null;
let transportKind = null; // "webusb" | "webserial" | null
let connectionSeq = 0;    // stale read loops must not clear a newer connection
const detections = new Map(); // mac+type -> detection
const history = [];           // phone-side detection history (offload)
const HISTORY_CAP = 50000;    // oldest record drops past this (history.shift)
// Running stats, kept O(1) per event so renderStats stays cheap at HISTORY_CAP:
// recomputing over every retained record on each detect would stutter the phone.
// Only "detect" records count (not "lost"). Events count repeats; unique counts
// distinct mac|type still in the retained window.
const statType = {};          // type -> detect events (with repeats)
const statTypeUniq = {};      // type -> distinct mac|type count
const statConf = {};          // conf -> detect events
const statKey = {};           // "mac|type" -> refcount in the window
let statEvents = 0;           // total detect events retained
let statUniq = 0;             // distinct mac|type retained
function statsAdd(rec) {
  if (rec.ev !== "detect") return;
  statEvents++;
  statType[rec.type] = (statType[rec.type] || 0) + 1;
  statConf[rec.conf] = (statConf[rec.conf] || 0) + 1;
  const k = rec.mac + "|" + rec.type;
  statKey[k] = (statKey[k] || 0) + 1;
  if (statKey[k] === 1) { statUniq++; statTypeUniq[rec.type] = (statTypeUniq[rec.type] || 0) + 1; }
}
function statsRemove(rec) {
  if (rec.ev !== "detect") return;
  statEvents--;
  if ((statType[rec.type] -= 1) <= 0) delete statType[rec.type];
  if ((statConf[rec.conf] -= 1) <= 0) delete statConf[rec.conf];
  const k = rec.mac + "|" + rec.type;
  if ((statKey[k] -= 1) <= 0) {
    delete statKey[k]; statUniq--;
    if ((statTypeUniq[rec.type] -= 1) <= 0) delete statTypeUniq[rec.type];
  }
}
function statsReset() {
  for (const o of [statType, statTypeUniq, statConf, statKey]) for (const k in o) delete o[k];
  statEvents = 0; statUniq = 0;
}
const huntPoints = [];        // {t, rssi} for the hunt graph
let gpsPos = null, gpsWatch = null;
const pending = new Map();    // cmd -> [resolve] for request/reply flows
function connectedNow() { return !!(device || serialPort || demoBoard); }
// ---- active-state UI (green = on/selected; reflects real state) ----
let scanRunning = false, huntMacActive = null;
function setClass(el, cls, on) {
  const parts = (el.className || "").split(/\s+/).filter(x => x && x !== cls);
  if (on) parts.push(cls);
  el.className = parts.join(" ");
}
function setPressed(el, on) { setClass(el, "state-on", !!on); el.ariaPressed = on ? "true" : "false"; }
// Screen Wake Lock: keep the phone awake while a board is connected, so a scan
// of any kind isn't cut short by the screen sleeping (which also drops the
// serial link). Secure context + a user gesture (Connect) are required; the
// OS releases it when the tab is hidden, so re-acquire when it's visible again.
let wakeLockSentinel = null;
async function acquireWakeLock() {
  try {
    if (wakeLockSentinel || !navigator.wakeLock) return;
    wakeLockSentinel = await navigator.wakeLock.request("screen");
    wakeLockSentinel.addEventListener("release", () => { wakeLockSentinel = null; });
  } catch (e) { /* denied (tab hidden / unsupported) — ignore */ }
}
async function releaseWakeLock() {
  const w = wakeLockSentinel; wakeLockSentinel = null;
  try { if (w) await w.release(); } catch (e) {}
}
function refreshWakeLock(on) { if (on) acquireWakeLock(); else releaseWakeLock(); }
if (document.addEventListener) document.addEventListener("visibilitychange", () => {
  if (!document.hidden && (device || serialPort || pocketOpen)) acquireWakeLock();
});

// ---- Pocket mode: mobile-only full-black "Hide screen" overlay ----------
// Phone in a pocket: the screen wastes battery and accidental taps hit the
// controls. "Hide screen" blacks the display (OLED ≈ zero draw) while the
// detector keeps scanning underneath; a screen Wake Lock stops Android from
// freezing the page. One long press (~1.3s) anywhere unlocks back to the exact
// prior tab. A 2nd finger / palm, drift, or an early release never unlock.
let pocketOpen = false;
let pocketReturnTab = null;
let pocketHintTimer = null;
let pocketHoldMs = 1300;                 // hold time to unlock (overridable in tests)
const POCKET_MOVE_TOL = 26;              // px of finger drift that cancels a press
let pocketPressId = null, pocketHoldTimer = null, pocketPressStart = 0;
let pocketPressX = 0, pocketPressY = 0, pocketRaf = 0;

function pocketNow() {
  return (typeof performance === "object" && performance && performance.now)
    ? performance.now() : Date.now();
}
function isMobileDevice() {
  const touch = ("ontouchstart" in window) || (navigator.maxTouchPoints || 0) > 0;
  const small = (window.innerWidth || 0) <= 820 ||
    (typeof window.matchMedia === "function" && window.matchMedia("(max-width: 820px)").matches);
  const uaMobile = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || "");
  return (touch && small) || uaMobile;   // touch + small screen, and/or a mobile UA
}
function revealPocketButton() {
  const b = $("hideScreenBtn");
  if (b) b.hidden = !isMobileDevice();   // desktop never shows it
}
function updatePocketStatus() {
  const s = $("pocketStatus");
  if (!s) return;
  const n = history.length;
  s.textContent = (scanRunning ? "\u25CF " : "\u25CB ") + n + (n === 1 ? " hit" : " hits");
}
function setPocketRing(frac) {
  const r = $("pocketRing");
  if (!r) return;
  if (frac <= 0) { r.style.background = "transparent"; return; }
  r.style.background = "conic-gradient(#1f7a3d " + Math.min(360, frac * 360) + "deg, #10301d 0)";
}
function openPocket() {
  if (pocketOpen) return;
  pocketOpen = true;
  pocketReturnTab = currentTab;
  const ov = $("pocketOverlay");
  if (ov) { ov.hidden = false; ov.className = (ov.className || "").replace(/\bdim\b/, "").trim(); }
  if (document.body) document.body.style.overflow = "hidden";
  acquireWakeLock();                     // keep the page alive so scanning doesn't gap
  updatePocketStatus();
  if (pocketHintTimer) clearTimeout(pocketHintTimer);
  pocketHintTimer = setTimeout(() => {   // fade the hint, then pure black
    const o = $("pocketOverlay");
    if (o && pocketOpen) o.className = ((o.className || "") + " dim").trim();
  }, 2000);
}
function closePocket() {
  if (!pocketOpen) return;
  pocketOpen = false;
  cancelPocketPress();
  if (pocketHintTimer) { clearTimeout(pocketHintTimer); pocketHintTimer = null; }
  const ov = $("pocketOverlay");
  if (ov) { ov.hidden = true; ov.className = (ov.className || "").replace(/\bdim\b/, "").trim(); }
  if (document.body) document.body.style.overflow = "";
  refreshWakeLock(!!(device || serialPort));   // drop the lock unless a board needs it
  if (pocketReturnTab) { showTab(pocketReturnTab); pocketReturnTab = null; }  // exact prior tab
}
function pocketHoldTick() {
  if (pocketPressId === null) return;
  const frac = Math.min(1, (pocketNow() - pocketPressStart) / pocketHoldMs);
  setPocketRing(frac);
  if (frac < 1 && typeof requestAnimationFrame === "function")
    pocketRaf = requestAnimationFrame(pocketHoldTick);
}
function pocketPressDown(id, x, y) {
  if (!pocketOpen) return;
  if (pocketPressId !== null) { cancelPocketPress(); return; }   // 2nd finger / palm: no unlock
  pocketPressId = id;
  pocketPressStart = pocketNow();
  pocketPressX = x || 0; pocketPressY = y || 0;
  if (pocketHoldTimer) clearTimeout(pocketHoldTimer);
  pocketHoldTimer = setTimeout(() => { pocketHoldTimer = null; closePocket(); }, pocketHoldMs);
  pocketHoldTick();
}
function pocketPressMove(id, x, y) {
  if (pocketPressId === null || id !== pocketPressId) return;
  if (Math.hypot((x || 0) - pocketPressX, (y || 0) - pocketPressY) > POCKET_MOVE_TOL)
    cancelPocketPress();                 // drifted too far: cancel (treat as a swipe, not a hold)
}
function pocketPressUp(id) {
  if (id !== pocketPressId) return;
  cancelPocketPress();                   // released before the threshold: cancel
}
function cancelPocketPress() {
  pocketPressId = null;
  if (pocketHoldTimer) { clearTimeout(pocketHoldTimer); pocketHoldTimer = null; }
  if (pocketRaf && typeof cancelAnimationFrame === "function") cancelAnimationFrame(pocketRaf);
  pocketRaf = 0;
  setPocketRing(0);
}
revealPocketButton();
if ($("hideScreenBtn")) $("hideScreenBtn").onclick = openPocket;
if (typeof window !== "undefined" && window.addEventListener)
  window.addEventListener("resize", revealPocketButton);
(function wirePocketOverlay() {
  const ov = $("pocketOverlay");
  if (!ov || !ov.addEventListener) return;   // fake DOM (tests) drives the handlers directly
  ov.addEventListener("pointerdown", e => pocketPressDown(e.pointerId, e.clientX, e.clientY));
  ov.addEventListener("pointermove", e => pocketPressMove(e.pointerId, e.clientX, e.clientY));
  ov.addEventListener("pointerup", e => pocketPressUp(e.pointerId));
  ov.addEventListener("pointercancel", e => pocketPressUp(e.pointerId));
  ov.addEventListener("contextmenu", e => e.preventDefault());
  ov.addEventListener("dblclick", e => e.preventDefault());
  ov.addEventListener("touchmove", e => e.preventDefault(), { passive: false });
})();
// ---- WiFi / BLE tabs (Detector and Signal) ----
// When both radios fit in the board's memory they both run, and a tab only picks
// the list on screen. When they don't, the board runs one and the open tab decides
// which: opening the other tab swaps it. `info` is the board's own report of what
// is on, so the tab always settles on the radio that is really scanning.
const RADIO_NAME = { wifi: "WiFi", ble: "BLE" };
function makeRadioTabs(prefix, running, swap, onShow) {
  const r = { view: "wifi", info: null, want: null, err: "" };
  const up = kind => !!(r.info && r.info[kind + "Up"]);
  const single = () => running() && up("wifi") !== up("ble");
  const follow = () => { if (!r.want && single()) r.view = up("wifi") ? "wifi" : "ble"; };
  const note = () => {
    if (r.want) return "Switching to " + RADIO_NAME[r.want] + "…";
    if (!single()) return r.err;
    const on = up("wifi") ? "wifi" : "ble", off = on === "wifi" ? "ble" : "wifi";
    return r.err ? r.err + " Still scanning " + RADIO_NAME[on] + "."
      : "The board can't fit both radios in memory right now, so only " + RADIO_NAME[on] +
        " is scanning. Open the " + RADIO_NAME[off] + " tab to switch.";
  };
  r.paint = () => {
    for (const kind of ["wifi", "ble"]) {
      const tab = $(prefix + (kind === "wifi" ? "TabWifi" : "TabBle"));
      setClass(tab, "active", r.view === kind);
      tab.setAttribute("aria-selected", r.view === kind ? "true" : "false");
    }
    const text = note();
    $(prefix + "RadioNote").textContent = text;
    $(prefix + "RadioNote").hidden = !text;
    onShow();
  };
  r.count = (kind, n) => single() && !up(kind) ? "off" : String(n);
  r.open = kind => {
    const needSwap = single() && (!up(kind) || !!r.want);
    r.err = ""; r.view = kind;
    if (needSwap) { r.want = kind; swap(kind); }
    r.paint();
  };
  r.report = info => {
    if (!running()) r.want = null;
    // Both off while running is the middle of a swap: wait for the next report.
    if (running() && info && !info.wifiUp && !info.bleUp) return;
    r.info = info || null;
    if (r.want && up(r.want)) r.want = null;
    follow(); r.paint();
  };
  r.fail = why => {
    if (!r.want) return;
    r.err = "Couldn't switch to " + RADIO_NAME[r.want] + ": " + why + ".";
    r.want = null; follow(); r.paint();
  };
  r.setError = text => { r.err = text; r.paint(); };
  r.reset = () => { r.info = null; r.want = null; r.err = ""; r.paint(); };
  $(prefix + "TabWifi").onclick = () => r.open("wifi");
  $(prefix + "TabBle").onclick = () => r.open("ble");
  return r;
}
const detRadio = makeRadioTabs("det", () => scanRunning,
  kind => send("detector radio " + kind), () => render());
function updateScanUi() {
  const connected = connectedNow();
  const on = scanRunning && connected;
  const scan = $("scanToggle");
  setPressed(scan, on);
  scan.textContent = on ? "■ Stop" : "▶ Start scan";
  scan.setAttribute("data-tip", on
    ? "Stop scanning and free the radio for other board tools."
    : "Start scanning WiFi + BLE full-time (channel hops 1–13). Stops the board's AP config page.");
  const hunting = !!(huntMacActive && connected);
  setPressed($("hunt"), hunting);
  $("hunt").textContent = hunting ? "Hunting " + huntMacActive : "Hunt";
  setPressed($("huntoff"), connected && !hunting);
}
function updateToggleUi() {
  setClass($("gpsLabel"), "toggle-on", $("gpsToggle").checked);
  setClass($("alertLabel"), "toggle-on", $("alertToggle").checked);
  setClass($("cfgFullLabel"), "toggle-on", $("cfgFull").checked);
}
function updateSelectUi() {
  setClass($("filter"), "state-on", connectedNow());
  setClass($("transport"), "state-on", $("transport").value !== "auto" || connectedNow());
  setClass($("fsSelect"), "state-on", connectedNow());
}
function resetActiveUi() {
  scanRunning = false; huntMacActive = null;
  updateScanUi(); updateSelectUi();
  setPressed($("connect"), false); setPressed($("demo"), false);
}
// Momentary press flash for touch (CSS :active covers mouse/keyboard).
if (document.addEventListener) {
  document.addEventListener("pointerdown", e => {
    const b = e.target && e.target.closest ? e.target.closest("button") : null;
    if (b && !b.disabled) setClass(b, "pressed", true);
  });
  for (const ev of ["pointerup", "pointercancel", "pointerleave"])
    document.addEventListener(ev, e => {
      const b = e.target && e.target.closest ? e.target.closest("button") : null;
      if (b) setClass(b, "pressed", false);
    });
}
setInterval(() => { if (lastHuntMs && Date.now() - lastHuntMs > 3000) { $("huntfill").style.width = "0%"; $("huntval").textContent = "— (no signal)"; lastHuntMs = 0; } }, 1000);

const CONNECTED_IDS = ["scanToggle","clear","filter","huntmac","hunt","huntoff",
  "menuRefresh","navBack","navHome","navUp","navDown","navSel","navReboot",
  "screenToggle","toolStop","sdrFreqDown","sdrFreqUp",
  "fsSelect","fsUp","fsRefresh","fsNewName","fsMkdir","fsUpload",
  "sysRefresh","sysReboot","cfgLoad","cfgSave","cfgBright","cfgDimmer","cfgTmz","cfgDst",
  "cfgClock24","cfgSound","cfgSoundVol","cfgWifiStart","cfgStartup","cfgDev","cfgMenuStyle",
  "cfgInstantBoot","cfgKeyboardLang","cfgNtp","cfgBleName","cfgRotation",
  "cfgBadLayout","cfgBadDelay","cfgBadOutput",
  "bleApiToggle","appStoreBtn","serialUsbBtn","serialUartBtn","factoryResetBtn",
  "powerSleep","powerDeepSleep","powerOff",
  "cfgTheme","cfgPri","cfgSec","cfgBg","wifiSsid","wifiPwd","wifiAdd",
  "apSsid","apPwd","apSave","webuiUser","webuiPwd","webuiSave","termInput","termSend",
  "crackScan","crackStart","crackStop","crackDeauth","sigToggle","sigClear",
  "wfRescan","wfStop","wfAuto","wfPixie","wfBrute","wfPin"];
function setUi(connected) {
  for (const id of CONNECTED_IDS) $(id).disabled = !connected;
  for (const inp of document.querySelectorAll(".pinField, .menuToggle"))
    inp.disabled = !connected;
  const ledOff = !connected || !(cfgLoaded && cfgLoaded.hasLed);
  for (const id of ["cfgLedColor","cfgLedBright","cfgLedBlink","cfgLedEffect",
      "cfgLedSpeed","cfgLedDir"]) if ($(id)) $(id).disabled = ledOff;
  if (!connected) { $("editor").disabled = true; $("editorSave").disabled = true; }
  $("connect").disabled = connected;
  $("connectAll").disabled = connected;
  $("transport").disabled = connected;
  $("demo").disabled = connected && !demoBoard;
  setPressed($("connect"), connected && !demoBoard);
  setPressed($("demo"), !!demoBoard);
  if (!connected) { scanRunning = false; huntMacActive = null; crackRunning = false; sigRunning = false;
    menuSeq = 0; menuUnanswered = 0;
    detRadio.reset(); sigRadio.reset(); resetScreenToolUi(); }
  updateScanUi(); updateSelectUi(); updateToggleUi(); updateNavUi(); updateCrackUi(); updateSignalUi();
  refreshWakeLock(!!(device || serialPort)); // keep the phone awake on a real board
  $("conn").textContent = demoBoard ? "simulated board"
    : connected ? "connected via " + (transportKind === "webserial" ? "Web Serial" : "WebUSB")
    : "not connected";
  // Reflect connection state on the single Connect button; close the sheet once linked.
  if ($("connectMenuBtn")) {
    const linked = connected || !!demoBoard;
    $("connectMenuBtn").textContent = demoBoard ? "🧪 Demo ▾" : connected ? "🔌 Connected ▾" : "🔌 Connect ▾";
    setClass($("connectMenuBtn"), "linked", linked);
    setClass($("connectMenuBtn"), "primary", !linked);
    if (linked) setConnectSheet(false);
  }
}

async function send(line) {
  if (demoBoard) { log("> " + line); demoCommand(line); return; }
  const bytes = new TextEncoder().encode(line + "\n");
  if (transportKind === "webserial") {
    if (!serialWriter) return;
    log("> " + line);
    await serialWriter.write(bytes);
    return;
  }
  if (!device || epOut == null) return;
  log("> " + line);
  await device.transferOut(epOut, bytes);
}
// Send and wait for the reply object with matching cmd (files/cfg flows).
function request(line, cmd, timeoutMs) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      const arr = pending.get(cmd) || [];
      pending.set(cmd, arr.filter(x => x !== entry));
      reject(new Error("timeout waiting for " + cmd));
    }, timeoutMs || 8000);
    const entry = j => { clearTimeout(timer); resolve(j); };
    if (!pending.has(cmd)) pending.set(cmd, []);
    pending.get(cmd).push(entry);
    send(line).catch(e => { clearTimeout(timer); reject(e); });
  });
}
function resolvePending(j) {
  if (!j.cmd) return false;
  const arr = pending.get(j.cmd);
  if (arr && arr.length) { arr.shift()(j); return true; }
  return false;
}

// ---- detector rendering + phone offload ----
// Remote ID detail block for DRONE rows: serial, position, motion,
// operator position, map links. All values via textContent (untrusted
// broadcast data), links only from numeric coordinates.
function ridDetail(r) {
  const div = document.createElement("div");
  div.className = "rid";
  const line = (txt) => { const e = document.createElement("div"); e.textContent = txt; div.appendChild(e); return e; };
  const span = (txt) => { const e = document.createElement("span"); e.textContent = txt; return e; };
  const mapLink = (lat, lon, label) => {
    const a = document.createElement("a");
    a.href = "https://www.google.com/maps?q=" + lat + "," + lon;
    a.target = "_blank"; a.rel = "noopener";
    a.textContent = label;
    a.onclick = ev => ev.stopPropagation(); // don't trigger row hunt
    return a;
  };
  const num = v => typeof v === "number" && isFinite(v);
  if (r.id) line("ID " + r.id + (r.source ? " · " + r.source : ""));
  if (r.selfId) line("“" + r.selfId + "”");
  if (num(r.lat) && num(r.lon)) {
    const e = line("");
    e.appendChild(span("Drone ")); e.appendChild(mapLink(r.lat, r.lon, r.lat.toFixed(6) + ", " + r.lon.toFixed(6)));
    const bits = [];
    if (num(r.altM)) bits.push("alt " + r.altM.toFixed(0) + " m");
    if (num(r.heightM)) bits.push("hgt " + r.heightM.toFixed(0) + " m");
    if (num(r.speedMs)) bits.push(r.speedMs.toFixed(1) + " m/s");
    if (num(r.headingDeg)) bits.push("hdg " + r.headingDeg + "°");
    if (r.status === 2) bits.push("airborne");
    else if (r.status === 1) bits.push("ground");
    else if (r.status === 3) bits.push("EMERGENCY");
    if (bits.length) e.appendChild(span(" · " + bits.join(" · ")));
  }
  if (num(r.opLat) && num(r.opLon)) {
    const kind = r.opLocType === 1 ? "Operator" : r.opLocType === 2 ? "Fixed operator" : "Takeoff";
    const e = line("");
    e.appendChild(span(kind + " ")); e.appendChild(mapLink(r.opLat, r.opLon, r.opLat.toFixed(6) + ", " + r.opLon.toFixed(6)));
    if (num(r.opAltM)) e.appendChild(span(" · alt " + r.opAltM.toFixed(0) + " m"));
  }
  if (r.operatorId) line("Operator ID " + r.operatorId);
  return div;
}

// ---- Detection categories: group the firmware's DetectionType names into the
// kinds a user thinks in (Flock, Cameras, Tags, Drones, …). Used by the display
// filter (#typeFilters) and the alert rules. Everything is always logged and
// exported; the filter only changes which rows are shown.
const DET_CATS = {
  "Flock":   ["FLOCK"],
  "Cameras": ["CAMERA", "AXON", "ALPR", "RING"],
  "Tags":    ["AIRTAG", "SAMSUNG_TAG", "GOOGLE_TAG", "TILE"],
  "Drones":  ["DRONE"],
  "Attacks": ["DEAUTH", "EVIL TWIN", "HACKER", "SKIMMER"],
  "Glasses/Audio": ["META", "LISTENER", "RAVEN"],
  "Beacons": ["IBEACON", "LORAWAN"],
  "Networks": ["NETWORK"],
  "Computers": ["COMPUTER"],
  "Other":   ["UNKNOWN", "MY ALERT"],
};
// Opt-in categories: the board only reports these while on (default off), so they
// don't drown the surveillance list. Toggling the chip also flips board reporting.
const DET_REPORT_CATS = { "Networks": "networks", "Computers": "computers" };
const TYPE_TO_CAT = (() => { const m = {}; for (const c in DET_CATS) for (const t of DET_CATS[c]) m[t] = c; return m; })();
const DET_CAT_NAMES = Object.keys(DET_CATS);
function typeToCat(type) { return TYPE_TO_CAT[String(type || "").toUpperCase()] || "Other"; }
const catShown = {};                              // category -> shown in the list (default all on)
for (const c of DET_CAT_NAMES) catShown[c] = true;
for (const c in DET_REPORT_CATS) catShown[c] = false; // opt-in categories start off
const CONF_RANK = { low: 0, med: 1, high: 2 };
function buildTypeFilters() {
  const box = $("typeFilters");
  if (!box) return;
  for (const c of DET_CAT_NAMES) {
    const chip = document.createElement("button");
    chip.id = "catchip_" + c;
    chip.className = "chip" + (catShown[c] ? " on" : "");
    chip.textContent = c;
    const reportCat = DET_REPORT_CATS[c];
    chip.setAttribute("data-tip", reportCat
      ? (c === "Networks"
          ? "Also show nearby WiFi networks (access points), not just surveillance gear. Off by default; turning it on tells the board to report every AP it hears."
          : "Also show nearby computers/phones (WiFi clients), by vendor OUI. Off by default. Best-effort only: many phones/laptops randomize their MAC, so they show as ‘random MAC’ and can't be identified.")
      : "Toggle showing " + c + " in the list below (still logged either way).");
    chip.onclick = () => {
      catShown[c] = !catShown[c];
      setClass(chip, "on", catShown[c]);
      // Opt-in categories also switch board reporting on/off.
      if (reportCat && connectedNow()) send("detector report " + reportCat + " " + (catShown[c] ? "on" : "off"));
      render();
    };
    box.appendChild(chip);
  }
}
// Sync an opt-in chip to the board's reported state (from detector status).
function setReportChip(cat, on) {
  catShown[cat] = on;
  const chip = $("catchip_" + cat);
  if (chip) setClass(chip, "on", on);
}
// ---- Alert rules: {cat, minConf}. Fire vibrate/notify when a detection matches
// any rule (its category, at that confidence or better) and alerts are on.
let alertRules = [{ cat: "Any", minConf: "high" }];
function populateAlertCat() {
  const sel = $("alertCat");
  if (!sel) return;
  sel.innerHTML = ["Any", ...DET_CAT_NAMES].map(c => `<option value="${c}">${c}</option>`).join("");
}
function renderAlertRules() {
  const box = $("alertRules");
  if (!box) return;
  box.innerHTML = "";
  alertRules.forEach((r, i) => {
    const pill = document.createElement("button");
    pill.className = "arule";
    pill.textContent = "✕ " + r.cat + " · " + (r.minConf === "high" ? "high only" : r.minConf + "+");
    pill.setAttribute("data-tip", "Remove this alert rule.");
    pill.onclick = () => { alertRules.splice(i, 1); renderAlertRules(); };
    box.appendChild(pill);
  });
}
function addAlertRule() {
  const cat = ($("alertCat") && $("alertCat").value) || "Any";
  const minConf = ($("alertConf") && $("alertConf").value) || "high";
  if (!alertRules.some(r => r.cat === cat && r.minConf === minConf)) { alertRules.push({ cat, minConf }); renderAlertRules(); }
}
function matchesAlertRules(d) {
  const conf = CONF_RANK[d.conf] ?? 0;
  const cat = typeToCat(d.type);
  return alertRules.some(r => (r.cat === "Any" || r.cat === cat) && conf >= (CONF_RANK[r.minConf] ?? 2));
}
function render() {
  const all = [...detections.values()];
  const kindOf = d => d.ble ? "ble" : "wifi";
  const inTab = all.filter(d => kindOf(d) === detRadio.view);
  const counts = {}; for (const c of DET_CAT_NAMES) counts[c] = 0;
  for (const d of inTab) counts[typeToCat(d.type)]++;
  for (const c of DET_CAT_NAMES) { const chip = $("catchip_" + c); if (chip) chip.textContent = c + (counts[c] ? " " + counts[c] : ""); }
  const shown = all.filter(d => catShown[typeToCat(d.type)]);
  const rows = shown.filter(d => kindOf(d) === detRadio.view).sort((a,b) => (b._t||0) - (a._t||0));
  const elsewhere = shown.length - rows.length;
  for (const [kind, id] of [["wifi", "detWifiCount"], ["ble", "detBleCount"]])
    $(id).textContent = detRadio.count(kind, shown.filter(d => kindOf(d) === kind).length);
  const tb = $("rows");
  tb.innerHTML = "";
  if (!rows.length) {
    tb.innerHTML = '<tr><td colspan="6" class="status">' +
      (inTab.length ? "All " + inTab.length + " detection(s) hidden by the Show filter."
        : elsewhere ? "No " + RADIO_NAME[detRadio.view] + " detections yet. " + elsewhere + " on the " +
          RADIO_NAME[detRadio.view === "wifi" ? "ble" : "wifi"] + " tab."
        : "No detections yet.") +
      '</td></tr>';
    return;
  }
  for (const d of rows) {
    const tr = document.createElement("tr");
    const name = [d.name, d.vendor].filter(Boolean).join(" · ");
    tr.innerHTML =
      `<td><b></b>${d.ble ? ' <span class="status">BLE</span>' : ' <span class="status">ch' + (Number(d.ch)||0) + '</span>'}</td>` +
      `<td><span class="badge ${["high","med","low"].includes(d.conf)?d.conf:"low"}">${["high","med","low"].includes(d.conf)?d.conf:"?"}</span></td>` +
      `<td>${Number(d.rssi)||0} dBm</td><td></td>` +
      `<td class="mac"></td><td>${Number(d.seen)||1}×</td>`;
    tr.children[0].querySelector("b").textContent = d.type;
    tr.children[3].textContent = name || "—";
    if (d.rid) tr.children[3].appendChild(ridDetail(d.rid));
    tr.children[4].textContent = d.mac;
    tr.setAttribute("data-tip", "Tap to hunt " + d.mac + " — locks RSSI tracking onto this device.");
    if (huntMacActive && d.mac && d.mac.toUpperCase() === huntMacActive) tr.className = "hunted";
    tr.onclick = () => { $("huntmac").value = d.mac; $("hunt").click(); };
    tb.appendChild(tr);
  }
  if (pocketOpen) updatePocketStatus();   // keep the dim pocket-mode count live
}
function recordHistory(ev, d) {
  const rec = { ts: new Date().toISOString(), ev, mac: d.mac, type: d.type,
    conf: d.conf, rssi: d.rssi, peak: d.peak, ch: d.ch, ble: !!d.ble,
    name: d.name || "", vendor: d.vendor || "", seen: d.seen || 1 };
  if (d.rid) {
    rec.rid = d.rid;
    rec.ridId = d.rid.id || ""; rec.ridSource = d.rid.source || "";
    rec.ridLat = d.rid.lat; rec.ridLon = d.rid.lon; rec.ridAltM = d.rid.altM;
    rec.ridSpeedMs = d.rid.speedMs; rec.ridHeadingDeg = d.rid.headingDeg;
    rec.ridOpLat = d.rid.opLat; rec.ridOpLon = d.rid.opLon;
    rec.ridOperatorId = d.rid.operatorId || "";
  }
  if ($("gpsToggle").checked && gpsPos) { rec.lat = gpsPos.lat; rec.lon = gpsPos.lon; rec.acc = gpsPos.acc; }
  history.push(rec); statsAdd(rec);
  if (history.length > HISTORY_CAP) statsRemove(history.shift());
  renderStats();
  if (ev === "detect" && $("alertToggle").checked && matchesAlertRules(d)) {
    if (navigator.vibrate) navigator.vibrate([120, 60, 120]);
    if (typeof Notification !== "undefined" && Notification.permission === "granted")
      new Notification(String(d.conf || "").toUpperCase() + " " + d.type,
        { body: (d.name || d.vendor || d.mac) + " " + d.rssi + " dBm" });
  }
}
function renderStats() {
  if (!history.length) { $("stats").textContent = "No history yet this session."; return; }
  // Aggregates are maintained incrementally (statsAdd/Remove); render is O(#types).
  // Labels keep unique devices separate from events (repeats) so the counts can't be
  // misread: e.g. "IBEACON 393 unique · 3721 events".
  const types = Object.keys(statType).sort();
  const confs = Object.keys(statConf).sort();
  $("stats").textContent =
    statUniq + " unique devices · " + statEvents + " detect events" +
    (types.length ? " · by type: " + types.map(t =>
      t + " " + (statTypeUniq[t] || 0) + " unique · " + statType[t] + " events").join(", ") : "") +
    (confs.length ? " · by conf: " + confs.map(c =>
      c + " " + statConf[c] + " events").join(", ") : "") +
    " · window " + history[0].ts + " → " + history[history.length-1].ts;
}
function download(name, text, type) {
  const blob = new Blob([text], { type });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}
const CSV_COLS = ["ts","ev","mac","type","conf","rssi","peak","ch","ble","name","vendor","seen","lat","lon","acc","ridId","ridSource","ridLat","ridLon","ridAltM","ridSpeedMs","ridHeadingDeg","ridOpLat","ridOpLon","ridOperatorId"];
$("exportJson").onclick = () => download("bruce-history.json", JSON.stringify(history, null, 2), "application/json");
$("exportCsv").onclick = () => {
  const esc = v => '"' + String(v === undefined ? "" : v).replace(/"/g, '""') + '"';
  download("bruce-history.csv",
    CSV_COLS.join(",") + "\n" + history.map(r => CSV_COLS.map(c => esc(r[c])).join(",")).join("\n"),
    "text/csv");
};
$("clearHistory").onclick = () => { history.length = 0; statsReset(); renderStats(); };

// ---- Map viewer: one point per MAC, plotted by GPS tag. Tileless (no network,
// no location leak); data is the live history or a locally-parsed JSON/CSV export. ----
const MAP_NUM = new Set(["rssi","peak","ch","seen","lat","lon","acc","ridLat","ridLon",
  "ridAltM","ridSpeedMs","ridHeadingDeg","ridOpLat","ridOpLon"]);
function parseHistoryJSON(text) {
  const data = JSON.parse(text);
  if (!Array.isArray(data)) throw new Error("not a history array");
  return data;
}
function parseCsvLine(line) {              // RFC4180-ish: quoted fields, "" escapes a quote
  const out = []; let cur = "", q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) {
      if (c === '"') { if (line[i + 1] === '"') { cur += '"'; i++; } else q = false; }
      else cur += c;
    } else if (c === '"') q = true;
    else if (c === ",") { out.push(cur); cur = ""; }
    else cur += c;
  }
  out.push(cur);
  return out;
}
function parseHistoryCSV(text) {
  const lines = text.split(/\r?\n/).filter(l => l.length);
  if (!lines.length) return [];
  const header = parseCsvLine(lines[0]);
  const recs = [];
  for (let i = 1; i < lines.length; i++) {
    const f = parseCsvLine(lines[i]); const r = {};
    header.forEach((h, j) => {
      const v = f[j] === undefined ? "" : f[j];
      if (v === "") r[h] = undefined;
      else if (MAP_NUM.has(h)) { const n = Number(v); r[h] = Number.isNaN(n) ? v : n; }
      else if (h === "ble") r[h] = v === "true" || v === "1";
      else r[h] = v;
    });
    recs.push(r);
  }
  return recs;
}
// Collapse detect records to one aggregate per MAC. Position = the GPS fix of the
// strongest-RSSI tagged detection; MACs never GPS-tagged are counted, not placed.
function aggregateByMac(records) {
  const byMac = new Map();
  for (const r of records || []) {
    if (r.ev !== "detect" || !r.mac) continue;
    let a = byMac.get(r.mac);
    if (!a) { a = { mac: r.mac, types: new Set(), count: 0, name: "", vendor: "",
      peak: -999, first: r.ts, last: r.ts, lat: undefined, lon: undefined, _posRssi: -Infinity };
      byMac.set(r.mac, a); }
    a.count++;
    if (r.type) a.types.add(r.type);
    if (r.name && !a.name) a.name = r.name;
    if (r.vendor && !a.vendor) a.vendor = r.vendor;
    const rssi = typeof r.rssi === "number" ? r.rssi : -999;
    const pk = typeof r.peak === "number" ? r.peak : rssi;
    if (pk > a.peak) a.peak = pk;
    if (r.ts && r.ts < a.first) a.first = r.ts;
    if (r.ts && r.ts > a.last) a.last = r.ts;
    if (typeof r.lat === "number" && typeof r.lon === "number" && rssi > a._posRssi) {
      a._posRssi = rssi; a.lat = r.lat; a.lon = r.lon;
    }
  }
  const mapped = [], unmapped = [];
  for (const a of byMac.values()) {
    a.type = [...a.types].join(",") || "?";
    (a.lat !== undefined ? mapped : unmapped).push(a);
  }
  return { mapped, unmapped, total: byMac.size, noGpsCount: unmapped.length };
}
// Dots are coloured by device type, grouped into the detector's own categories so
// related types share a hue; the legend lists the categories present.
const MAP_CAT_COLOR = {
  "Flock": "#ff5a3c", "Cameras": "#f6c945", "Tags": "#38bdf8", "Drones": "#a855f7",
  "Attacks": "#ef4444", "Glasses/Audio": "#22d3ee", "Beacons": "#84cc16", "Other": "#9aa6b2" };
function typeCat(type) { return TYPE_TO_CAT[String(type || "").toUpperCase().split(",")[0]] || "Other"; }
function typeColor(type) { return MAP_CAT_COLOR[typeCat(type)] || MAP_CAT_COLOR.Other; }
// Heatmap colour scale: dark blue (1 ping) -> blue -> cyan -> green -> yellow -> orange ->
// red (busiest), on a log scale since ping counts span ~1-160. heatT() maps a count to 0..1.
const HEAT_STOPS = [
  [0.00, [10, 32, 96]],    // dark blue = 1 ping
  [0.22, [30, 110, 240]],  // blue
  [0.42, [34, 211, 238]],  // cyan
  [0.58, [34, 197, 94]],   // green
  [0.74, [234, 179, 8]],   // yellow
  [0.88, [249, 115, 22]],  // orange
  [1.00, [239, 68, 68]]];  // red = busiest
function heatT(count, maxCount) {
  return Math.log(Math.max(1, count)) / Math.log(Math.max(2, maxCount));
}
function heatColor(t) {
  t = Math.max(0, Math.min(1, t));
  for (let i = 1; i < HEAT_STOPS.length; i++) {
    if (t <= HEAT_STOPS[i][0]) {
      const [s0, c0] = HEAT_STOPS[i - 1], [s1, c1] = HEAT_STOPS[i];
      const f = s1 === s0 ? 0 : (t - s0) / (s1 - s0);
      const ch = k => Math.round(c0[k] + (c1[k] - c0[k]) * f);
      return "rgb(" + ch(0) + "," + ch(1) + "," + ch(2) + ")";
    }
  }
  return "rgb(239,68,68)";
}
function heatGradientCss() {
  return "linear-gradient(to right," + HEAT_STOPS.map(s =>
    "rgb(" + s[1][0] + "," + s[1][1] + "," + s[1][2] + ") " + Math.round(s[0] * 100) + "%").join(",") + ")";
}

// Web Mercator world pixels (tile size 256, continuous zoom) so the dots and the
// opt-in OpenStreetMap tile layer share one coordinate system for pan/zoom.
const TILE = 256;
function lonToWorldX(lon, z) { return (lon + 180) / 360 * TILE * Math.pow(2, z); }
function latToWorldY(lat, z) {
  const s = Math.max(-0.9999, Math.min(0.9999, Math.sin(lat * Math.PI / 180)));
  return (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * TILE * Math.pow(2, z);
}
function worldXToLon(x, z) { return x / (TILE * Math.pow(2, z)) * 360 - 180; }
function worldYToLat(y, z) {
  const n = Math.PI - 2 * Math.PI * y / (TILE * Math.pow(2, z));
  return 180 / Math.PI * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
}

let mapRecords = null;      // null = use the live history
let mapMode = "dots";       // dots | count | heat
let mapStreet = false;      // opt-in OSM tile background (off = tileless, no network)
let mapPlaced = [];         // last projected points (screen px), for tap hit-testing
let mapView = null;         // { z, cx, cy }; null => auto-fit to the data on next render
const mapTiles = new Map(); // "z/x/y" -> Image | "err"
function mapSource() { return mapRecords || history; }
function mapCanvasSize() { const cv = $("mapCanvas"); return [(cv && cv.width) || 800, (cv && cv.height) || 460]; }

function mapFit(pts) {        // pick center + zoom so all points fit the canvas
  const [W, H] = mapCanvasSize();
  if (!pts.length) { mapView = { z: 13, cx: 0, cy: 20 }; return; }
  let a = Infinity, b = -Infinity, c = Infinity, d = -Infinity;
  for (const p of pts) { a = Math.min(a, p.lat); b = Math.max(b, p.lat); c = Math.min(c, p.lon); d = Math.max(d, p.lon); }
  const cx = (c + d) / 2, cy = (a + b) / 2;
  if (a === b && c === d) { mapView = { z: 16, cx, cy }; return; }
  let z = 19;
  for (; z > 2; z--) {
    const w = Math.abs(lonToWorldX(d, z) - lonToWorldX(c, z));
    const h = Math.abs(latToWorldY(a, z) - latToWorldY(b, z));
    if (w <= W - 60 && h <= H - 60) break;
  }
  mapView = { z, cx, cy };
}
function mapOrigin() {        // world-pixel coord of the canvas top-left at the current view
  const [W, H] = mapCanvasSize(); const z = mapView.z;
  return [lonToWorldX(mapView.cx, z) - W / 2, latToWorldY(mapView.cy, z) - H / 2];
}
function mapProject(lat, lon) {
  const [ox, oy] = mapOrigin(); const z = mapView.z;
  return { x: lonToWorldX(lon, z) - ox, y: latToWorldY(lat, z) - oy };
}
function mapUnproject(sx, sy) {
  const [ox, oy] = mapOrigin(); const z = mapView.z;
  return { lat: worldYToLat(sy + oy, z), lon: worldXToLon(sx + ox, z) };
}
function mapPanBy(dx, dy) {    // drag: content follows the pointer
  if (!mapView) return;
  const [ox, oy] = mapOrigin(); const z = mapView.z; const [W, H] = mapCanvasSize();
  mapView.cx = worldXToLon(ox - dx + W / 2, z);
  mapView.cy = worldYToLat(oy - dy + H / 2, z);
  renderMap();
}
function mapZoomAt(dz, sx, sy) {   // zoom keeping the geo point under (sx,sy) fixed
  if (!mapView) return;
  const [W, H] = mapCanvasSize();
  if (sx === undefined) { sx = W / 2; sy = H / 2; }
  const before = mapUnproject(sx, sy);
  mapView.z = Math.max(2, Math.min(19, mapView.z + dz));
  const after = mapProject(before.lat, before.lon);
  mapPanBy(sx - after.x, sy - after.y);   // re-center (also re-renders)
}
function mapTileUrl(z, x, y) { return "https://tile.openstreetmap.org/" + z + "/" + x + "/" + y + ".png"; }
function drawMapTiles(ctx, W, H) {   // only when the user opts into the street map
  if (typeof Image === "undefined") return;             // headless/test env: skip
  const z = Math.max(1, Math.min(19, Math.round(mapView.z)));
  const scale = Math.pow(2, mapView.z - z);             // integer-z tiles into a fractional-z view
  const [ox, oy] = mapOrigin();
  const n = Math.pow(2, z);
  const zx = ox / scale, zy = oy / scale;               // canvas top-left in integer-z world px
  const x0 = Math.floor(zx / TILE), x1 = Math.floor((zx + W / scale) / TILE);
  const y0 = Math.floor(zy / TILE), y1 = Math.floor((zy + H / scale) / TILE);
  for (let tx = x0; tx <= x1; tx++) for (let ty = y0; ty <= y1; ty++) {
    if (ty < 0 || ty >= n) continue;
    const wx = ((tx % n) + n) % n;                       // wrap longitude
    const key = z + "/" + wx + "/" + ty;
    let img = mapTiles.get(key);
    if (img === undefined) {
      img = new Image(); img.crossOrigin = "anonymous";
      mapTiles.set(key, img);
      img.onload = () => { if (mapStreet) renderMap(); };
      img.onerror = () => mapTiles.set(key, "err");
      img.src = mapTileUrl(z, wx, ty);
    }
    if (img === "err" || !img.complete || !img.naturalWidth) continue;
    ctx.drawImage(img, tx * TILE * scale - ox, ty * TILE * scale - oy, TILE * scale, TILE * scale);
  }
}
function renderMap() {
  const cv = $("mapCanvas"); if (!cv || !cv.getContext) return;
  resizeMapCanvas();                               // keep the backing store == display size (crisp zoom)
  const ctx = cv.getContext("2d"); const [W, H] = mapCanvasSize();
  const agg = aggregateByMac(mapSource());
  if (!mapView) mapFit(agg.mapped.concat(gpsPos ? [gpsPos] : []));
  ctx.clearRect(0, 0, W, H); ctx.fillStyle = "#070b10"; ctx.fillRect(0, 0, W, H);
  if ($("mapSummary")) $("mapSummary").textContent =
    agg.mapped.length + " mapped" +
    (agg.noGpsCount ? " · " + agg.noGpsCount + " without GPS" : "") +
    (mapRecords ? " · loaded file" : " · live");
  if (mapStreet) drawMapTiles(ctx, W, H);
  mapPlaced = agg.mapped.map(a => { const q = mapProject(a.lat, a.lon); return { ...a, x: q.x, y: q.y }; });
  if (!agg.mapped.length) {
    ctx.fillStyle = "#8b98a5"; ctx.font = "14px sans-serif"; ctx.textAlign = "center";
    ctx.fillText(agg.total ? agg.total + " devices seen, but none are GPS-tagged." : "No data yet.", W / 2, H / 2 - 8);
    ctx.fillText("Turn on “GPS-tag detections” while scanning, or load an export with GPS.", W / 2, H / 2 + 14);
    renderMapLegend([]); return;
  }
  const maxCount = Math.max(1, ...mapPlaced.map(p => p.count));
  if (mapMode === "heat") {
    for (const p of mapPlaced) {
      const t = heatT(p.count, maxCount);           // log-scaled: 1 ping -> 0 (dark blue), max -> 1 (red)
      ctx.globalAlpha = 0.55; ctx.fillStyle = heatColor(t);
      ctx.beginPath(); ctx.arc(p.x, p.y, 14 + 20 * t, 0, Math.PI * 2); ctx.fill();
    }
    ctx.globalAlpha = 1;
  } else {
    for (const p of mapPlaced) {
      const r = 5 + 6 * (p.count / maxCount);
      ctx.fillStyle = typeColor(p.type);
      ctx.beginPath(); ctx.arc(p.x, p.y, r, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = "#0b0f14"; ctx.lineWidth = 1; ctx.stroke();
      if (mapMode === "count") {
        ctx.font = "11px sans-serif"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
        ctx.lineWidth = 3; ctx.strokeStyle = "#0b0f14";   // dark halo so it reads over street tiles
        ctx.strokeText(String(p.count), p.x, p.y - r - 7);
        ctx.fillStyle = "#e7edf3"; ctx.fillText(String(p.count), p.x, p.y - r - 7);
      }
    }
  }
  if (gpsPos) {                                   // my location: a cyan ring + crosshair
    const q = mapProject(gpsPos.lat, gpsPos.lon);
    ctx.strokeStyle = "#38bdf8"; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(q.x, q.y, 7, 0, Math.PI * 2); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(q.x - 11, q.y); ctx.lineTo(q.x + 11, q.y);
    ctx.moveTo(q.x, q.y - 11); ctx.lineTo(q.x, q.y + 11); ctx.stroke();
  }
  if (mapStreet) {                                // tile attribution
    ctx.fillStyle = "#8b98a5"; ctx.font = "10px sans-serif"; ctx.textAlign = "right"; ctx.textBaseline = "alphabetic";
    ctx.fillText("© OpenStreetMap contributors", W - 4, H - 4);
  }
  renderMapLegend(agg.mapped);
}
function renderMapLegend(mapped) {
  const el = $("mapLegend"); if (!el) return;
  if (!mapped.length) { el.innerHTML = ""; return; }
  if (mapMode === "heat") {                          // gradient bar, 1 ping .. busiest
    const maxCount = Math.max(1, ...mapped.map(p => p.count || 1));
    el.innerHTML = '<span class="lg">1 ping</span>' +
      '<i class="heatbar" style="background:' + heatGradientCss() + '"></i>' +
      '<span class="lg">' + maxCount + " ping" + (maxCount === 1 ? "" : "s") + "</span>";
    return;
  }
  const cats = [...new Set(mapped.map(p => typeCat(p.type)))];
  el.innerHTML = cats.map(c =>
    '<span class="lg"><i class="sw" style="background:' + MAP_CAT_COLOR[c] + '"></i>' + c + "</span>").join("");
}
function mapCardFor(p) {
  $("mapCard").textContent = p.type + " · " + (p.name || p.vendor || p.mac) +
    " · " + p.count + " ping" + (p.count === 1 ? "" : "s") + " · peak " + p.peak + " dBm" +
    " · " + p.mac + " · " + p.first + " → " + p.last;
}
function mapTapAt(sx, sy) {                        // nearest dot within a small radius
  let best = null, bestD = 22 * 22;
  for (const p of mapPlaced) {
    const d = (p.x - sx) * (p.x - sx) + (p.y - sy) * (p.y - sy);
    if (d < bestD) { bestD = d; best = p; }
  }
  if (best) mapCardFor(best);
}
function setMapMode(m) {
  mapMode = m;
  setPressed($("mapModeDots"), m === "dots");
  setPressed($("mapModeCount"), m === "count");
  setPressed($("mapModeHeat"), m === "heat");
  renderMap();
}
function setMapSource(records, live) {
  mapRecords = records; mapView = null;         // refit the view to the new data
  setPressed($("mapUseLive"), live); if ($("mapCard")) $("mapCard").textContent = "";
  renderMap();
}
function setMapStreet(on) {
  mapStreet = on;
  const b = $("mapStreetToggle");
  if (b) { b.textContent = "Street: " + (on ? "on" : "off"); setPressed(b, on); }
  renderMap();
}
// One upload button: sniff JSON (starts with [ or {) vs CSV. All parsed in-browser.
function parseHistoryAuto(text) {
  const t = String(text || "").replace(/^\uFEFF/, "").trimStart();
  return (t[0] === "[" || t[0] === "{") ? parseHistoryJSON(t) : parseHistoryCSV(t);
}
function loadMapFile(file) {
  if (!file) return;
  const rd = new FileReader();
  rd.onload = () => {
    try { setMapSource(parseHistoryAuto(String(rd.result)), false); }
    catch (err) { if ($("mapSummary")) $("mapSummary").textContent = "Couldn't read that file: " + err.message; }
  };
  rd.readAsText(file);
}
function resizeMapCanvas() {   // match the canvas backing store to its on-screen size
  const cv = $("mapCanvas"); if (!cv) return;
  const w = cv.clientWidth, h = cv.clientHeight;
  if (w > 0 && h > 0 && (cv.width !== w || cv.height !== h)) { cv.width = w; cv.height = h; }
}
function openMap() {
  const ov = $("mapOverlay"); if (!ov) return;
  ov.hidden = false;
  resizeMapCanvas(); mapView = null;            // fresh fit each time it opens
  renderMap();
}
function closeMap() { const ov = $("mapOverlay"); if (ov) ov.hidden = true; }
if ($("openMap")) $("openMap").onclick = openMap;
if ($("mapClose")) $("mapClose").onclick = closeMap;
$("mapUseLive").onclick = () => setMapSource(null, true);
$("mapModeDots").onclick = () => setMapMode("dots");
$("mapModeCount").onclick = () => setMapMode("count");
$("mapModeHeat").onclick = () => setMapMode("heat");
$("mapStreetToggle").onclick = () => setMapStreet(!mapStreet);
$("mapZoomIn").onclick = () => mapZoomAt(1);
$("mapZoomOut").onclick = () => mapZoomAt(-1);
$("mapReset").onclick = () => { mapView = null; renderMap(); };
if ($("mapLoadBtn")) $("mapLoadBtn").onclick = () => $("mapLoadFile").click();
$("mapLoadFile").onchange = e => loadMapFile(e.target.files && e.target.files[0]);
// Pointer: drag to pan, two-finger pinch to zoom, a tap (little movement) hit-tests.
(function mapPointerSetup() {
  const cv = $("mapCanvas"); if (!cv) return;
  const active = new Map(); let lastX = 0, lastY = 0, moved = 0, pinch = 0;
  const kx = () => { const r = cv.getBoundingClientRect(); return cv.width / (r.width || cv.width); };
  const ky = () => { const r = cv.getBoundingClientRect(); return cv.height / (r.height || cv.height); };
  const toX = cxp => { const r = cv.getBoundingClientRect(); return (cxp - r.left) * kx(); };
  const toY = cyp => { const r = cv.getBoundingClientRect(); return (cyp - r.top) * ky(); };
  cv.onpointerdown = e => {
    active.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (cv.setPointerCapture) { try { cv.setPointerCapture(e.pointerId); } catch (_) {} }
    lastX = e.clientX; lastY = e.clientY; moved = 0;
    if (active.size === 2) { const a = [...active.values()]; pinch = Math.hypot(a[0].x - a[1].x, a[0].y - a[1].y); }
  };
  cv.onpointermove = e => {
    if (!active.has(e.pointerId)) return;
    active.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (active.size === 2) {
      const a = [...active.values()]; const dist = Math.hypot(a[0].x - a[1].x, a[0].y - a[1].y);
      if (pinch > 0 && Math.abs(dist - pinch) > 2) {
        mapZoomAt(Math.log2(dist / pinch), toX((a[0].x + a[1].x) / 2), toY((a[0].y + a[1].y) / 2));
        pinch = dist;
      }
      return;
    }
    const dx = (e.clientX - lastX) * kx(), dy = (e.clientY - lastY) * ky();
    lastX = e.clientX; lastY = e.clientY; moved += Math.abs(dx) + Math.abs(dy);
    mapPanBy(dx, dy);
  };
  const up = e => {
    if (!active.has(e.pointerId)) return;
    active.delete(e.pointerId); pinch = 0;
    if (moved < 6) mapTapAt(toX(e.clientX), toY(e.clientY));   // a tap, not a drag
  };
  cv.onpointerup = up; cv.onpointercancel = up;
  cv.onwheel = e => { if (e.preventDefault) e.preventDefault();
    mapZoomAt(e.deltaY < 0 ? 0.5 : -0.5, toX(e.clientX), toY(e.clientY)); };
})();
if (typeof window !== "undefined" && window.addEventListener)
  window.addEventListener("resize", () => {
    const ov = $("mapOverlay"); if (ov && !ov.hidden) { resizeMapCanvas(); renderMap(); }
  });
setMapMode("dots"); setPressed($("mapUseLive"), true);
$("gpsToggle").onchange = e => { updateToggleUi();
  if (e.target.checked) {
    if (!navigator.geolocation) { $("gpsStatus").textContent = "geolocation unavailable"; e.target.checked = false; return; }
    $("gpsStatus").textContent = "locating…";
    gpsWatch = navigator.geolocation.watchPosition(
      p => { gpsPos = { lat: p.coords.latitude, lon: p.coords.longitude, acc: p.coords.accuracy };
             $("gpsStatus").textContent = gpsPos.lat.toFixed(5) + "," + gpsPos.lon.toFixed(5); },
      err => { $("gpsStatus").textContent = "GPS error: " + err.message; },
      { enableHighAccuracy: true });
  } else {
    if (gpsWatch !== null && navigator.geolocation) navigator.geolocation.clearWatch(gpsWatch);
    gpsWatch = null; gpsPos = null; $("gpsStatus").textContent = "off";
  }
};
$("alertToggle").onchange = e => { updateToggleUi();
  if (e.target.checked && typeof Notification !== "undefined" && Notification.permission === "default")
    Notification.requestPermission();
};
$("alertAddRule").onclick = addAlertRule;
buildTypeFilters(); populateAlertCat(); renderAlertRules();
function drawHuntGraph() {
  const cv = $("huntgraph");
  if (!cv.getContext) return;
  const ctx = cv.getContext("2d");
  if (!ctx) return;
  const W = cv.width, H = cv.height;
  ctx.fillStyle = "#070b10"; ctx.fillRect(0, 0, W, H);
  ctx.strokeStyle = "#1f2937";
  for (const dbm of [-90, -70, -50]) {
    const y = H - (dbm + 100) / 70 * H;
    ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke();
    ctx.fillStyle = "#8b98a5"; ctx.fillText(dbm + "", 4, y - 3);
  }
  if (huntPoints.length < 2) return;
  const now = Date.now(), span = 60000;
  ctx.strokeStyle = "#22c55e"; ctx.lineWidth = 2; ctx.beginPath();
  let started = false;
  for (const p of huntPoints) {
    const x = W - (now - p.t) / span * W;
    const y = H - Math.max(0, Math.min(100, (p.rssi + 100) / 70 * 100)) / 100 * H;
    if (!started) { ctx.moveTo(x, y); started = true; } else ctx.lineTo(x, y);
  }
  ctx.stroke(); ctx.lineWidth = 1;
}

// ---- Category tabs: ONE unified view ----
// The card moves into the active WiFi/Bluetooth/RF tab. Breadcrumb/
// title/state header + one control bar + one content area that swaps
// in place: menu list -> dedicated panel (channel/sniffer/
// evilportal/ble/sdr) -> native tool-screen text. Each fact is shown
// once: breadcrumb = where, title = what, one short state line.
let menuSnap = null;
let menuRunning = "";
let navPath = [];   // menu titles from Main Menu to current parent menu
let launchNavPath = [];   // navPath snapshot captured when a tool was launched (its parent chain)
let replayTarget = null;  // title chain to walk the board back down after a tool exits
const isMainMenuLabel = label => String(label || "").trim().toLowerCase() === "main menu";
const isBackLabel = label => String(label || "").trim().toLowerCase() === "back";
const isFilesLabel = label => String(label || "").trim().toLowerCase() === "files";
const isConfigLabel = label => String(label || "").trim().toLowerCase() === "config";
const isDetectorLabel = label => String(label || "").trim().toLowerCase() === "detector";
// Display-only filter: "Main Menu"/"Back" (buttons cover them) and
// "Files"/"Config" (System tab covers them) are hidden in every menu;
// "Detector" is hidden in the WiFi menu (it has its own tab).
// Firmware indices are kept verbatim for select.
const isNavHiddenLabel = (label, title) => isMainMenuLabel(label) ||
  isBackLabel(label) || isFilesLabel(label) || isConfigLabel(label) ||
  (isDetectorLabel(label) && String(title || "").trim() === "WiFi");
function trackNavPath(title) {
  if (!title) return;
  if (isMainMenuLabel(title)) { navPath = [title]; return; }
  const i = navPath.indexOf(title);
  if (i >= 0) navPath = navPath.slice(0, i + 1);   // went back up
  else navPath.push(title);                        // descended
}
// Tapping a submenu makes the board emit a brief {active:false, running:<label>}
// dispatch frame before the submenu's own {active:true} snapshot arrives. A real
// screen-only tool (BLE Spam, ...) stays in that running-no-active state. The two are
// indistinguishable in a single snapshot, so the purple screen mirror is shown only
// after the state survives a short confirm (a submenu resolves to an active menu long
// before that). On a slow/dropped stream the confirm also re-polls so the blink can't
// strand the mirror. Demo emits no dispatch frame, so it confirms immediately.
let nativeConfirmed = false;
let nativeTimers = [];
// When we launch a tool that HAS a panel (e.g. Karma), the board spends a few seconds
// in WiFi/AP setup before the first panel frame, and its menu snapshot reports the
// template name as `running` (not a label the page maps to the panel). The short
// native-confirm grace is built for sub-second submenu blinks, so without this the
// page would flash the purple mirror for ~1.5-4.5s mid-launch. While a launch is
// pending we show "waiting" instead of purple, until the first frame, a start refusal,
// or a backstop deadline. HW-measured first Karma frame: ~2.2-5.2s after dispatch.
let pendingPanel = "";
let pendingPanelUntil = 0;
function clearPendingPanel() { pendingPanel = ""; pendingPanelUntil = 0; }
function clearNativeConfirm() {
  nativeConfirmed = false;
  nativeTimers.forEach(clearTimeout);
  nativeTimers = [];
}
function armNativeConfirm() {
  if (nativeConfirmed || nativeTimers.length) return;
  nativeTimers.push(setTimeout(() => {
    if (connectedNow() && menuRunning && !(menuSnap && menuSnap.active)) send("menu get");
    nativeTimers.push(setTimeout(() => {
      nativeTimers = [];
      if (menuRunning && !(menuSnap && menuSnap.active)) { nativeConfirmed = true; updateNavUi(); }
    }, 400));
  }, 300));
}
function navMode() {
  if (!connectedNow()) return "off";
  if (effectiveTool()) return "tool";
  // RC-A: an active (tappable) menu always wins over a stray `running`, so the
  // purple screen mirror is never shown while a usable menu is available.
  if (menuSnap && menuSnap.active) return "menu";
  // Walking the board back down to a submenu after a tool exit: transient dispatch
  // frames between the descent selects wait, never flash the purple mirror.
  if (replayTarget) return "waiting";
  // A pending panel launch (tool started, first frame not in yet) waits, never purple.
  if (pendingPanel && Date.now() < pendingPanelUntil) return "waiting";
  // A running-no-active state shows as "waiting" (keeps the prior rows, watchdog re-polls)
  // until it is confirmed a real screen-only tool. Demo has no dispatch blink.
  if (menuRunning) return (demoBoard || nativeConfirmed) ? "native" : "waiting";
  return "waiting";
}
function updateNavUi() {
  const mode = navMode(), eff = effectiveTool();
  const runningLabel = eff ? TOOLS[eff].label : menuRunning;
  const crumb = [...navPath];
  if ((mode === "tool" || mode === "native") &&
      runningLabel && crumb[crumb.length - 1] !== runningLabel)
    crumb.push(runningLabel);
  $("navCrumb").textContent = crumb.join(" › ");
  $("menuTitle").textContent =
    mode === "tool" || mode === "native" ? runningLabel
    : menuSnap && menuSnap.title ? menuSnap.title
    : CATEGORIES.includes(currentTab) ? currentTab : "Menu";
  // One state line, one fact: running tool, or nothing.
  $("menuState").textContent = !connectedNow() ? "not connected"
    : mode === "tool" || mode === "native"
      ? "▶ running" + (toolState.hint ? " · " + toolState.hint : "")
    : mode === "waiting" ? (
        pendingPanel && TOOLS[pendingPanel] ? "▶ starting " + TOOLS[pendingPanel].label + "…"
      : menuUnanswered >= 5
        ? "⚠ the board isn't answering: unplug it, plug it back in, then Connect" : "waiting…")
    : toolStartErr ? "⚠ " + toolStartErr
    : scanRunning ? "▶ detector scanning" : "";
  $("menuList").style.display = mode === "menu" || mode === "waiting" || mode === "off" ? "block" : "none";
  for (const [name, t] of Object.entries(TOOLS))
    $(t.panel).style.display = mode === "tool" && eff === name ? "block" : "none";
  $("navScreen").style.display = mode === "native" && screenOn ? "block" : "none";
  $("toolStop").style.display = mode === "tool" ? "" : "none";
  setPressed($("toolStop"), false);
  $("screenToggle").style.display = mode === "native" ? "" : "none";
  // P4/P5: the directional + Select keys and the Reboot recovery show only
  // while a native screen tool is running (where they do something / are needed).
  for (const id of ["navUp", "navDown", "navSel", "navReboot"])
    $(id).style.display = mode === "native" ? "" : "none";
  $("screenToggle").textContent = "🖥 Screen text: " + (screenOn ? "on" : "off");
  setPressed($("screenToggle"), screenOn && connectedNow());
  $("screenState").textContent = "";
  // About follows the running tool, else the menu cursor, else tab.
  if (CATEGORIES.includes(currentTab) &&
      (mode === "tool" || mode === "native"))
    updateAbout(runningLabel);
}
// The board streams menu changes from one task and answers `menu get` from another,
// so an older reply can land after a newer event. Taking it would leave the page on a
// menu the board has already left. A big step back means the board restarted.
let menuSeq = 0;
function staleMenu(j) {
  if (typeof j.seq !== "number") return false;
  if (j.seq < menuSeq && menuSeq - j.seq <= 20) return true;
  menuSeq = j.seq;
  return false;
}
// "waiting…" is normal for a moment while the board changes menus. If it lasts, the
// update was lost: ask again, which is all the Refresh button does.
let waitingTicks = 0;
function menuWatchdog() {
  // A pending panel launch is an expected multi-second wait, not a lost menu reply:
  // don't poll or count it toward the "board isn't answering" warning.
  if (!connectedNow() || !CATEGORIES.includes(currentTab) || navMode() !== "waiting"
      || (pendingPanel && Date.now() < pendingPanelUntil)) {
    waitingTicks = 0;
    return;
  }
  if (++waitingTicks % 2) return;
  menuUnanswered++;
  send("menu get");
  updateNavUi();
}
setInterval(menuWatchdog, 1000);
function renderMenu(j) {
  menuUnanswered = 0;
  if (staleMenu(j)) return;
  menuSnap = j;
  // RC-A: treat `running` as a real native tool only when there is no active
  // menu and it is not a category entry label (a transient dispatch frame).
  menuRunning = (j.active || CATEGORY_MENU_LABELS.has(j.running)) ? "" : (j.running || "");
  if (menuRunning && !demoBoard && !replayTarget) armNativeConfirm(); else clearNativeConfirm();
  if (j.active) trackNavPath(j.title);
  else if (!navPath.length && j.title) trackNavPath(j.title);
  const list = $("menuList");
  list.innerHTML = "";
  if (j.active) {
    // "Main Menu"/"Back" entries are hidden (Back/Home buttons cover
    // them) but the firmware index o.n is kept verbatim for select.
    for (const o of (j.options || []).filter(o => !isNavHiddenLabel(o.label, j.title))) {
      const btn = document.createElement("button");
      btn.className = "menuitem" + (o.n === j.index ? " cursor" : "");
      btn.textContent = (o.n === j.index ? "▶ " : "") + o.label + (o.selected ? " ✓" : "");
      btn.disabled = !o.enabled || !connectedNow();
      btn.ariaPressed = o.n === j.index ? "true" : "false";
      btn.setAttribute("data-tip", o.enabled
        ? "Open “" + o.label + "” on the board (stops the detector)."
        : "Disabled on the board right now.");
      btn.onpointerover = () => updateAbout(o.label);
      btn.onfocus = () => updateAbout(o.label);
      btn.onclick = () => { updateAbout(o.label); launchMenuItem(o.label, o.n, j.seq); };
      list.appendChild(btn);
    }
  } else if (!j.running) {
    const div = document.createElement("div");
    div.className = "status";
    div.textContent = "No menu yet.";
    list.appendChild(div);
  }
  // P3 (RC-C): re-issue a tap that was rejected for a stale seq, once, against
  // this fresh snapshot (match by label -- indices shift on reshape, RC-RESHAPE).
  if (selectRetry && j.active) {
    const again = (j.options || []).find(o => o.label === selectRetry && o.enabled);
    selectRetry = ""; lastSelect = null;   // one-shot: never auto-retry a retry
    // Fall through (don't return) so advanceCategoryNav/updateNavUi still run on
    // this snapshot -- the retry's own snapshot follows immediately.
    if (again) send("menu select " + again.n + " " + j.seq);
  }
  if (!advanceReplay(j)) advanceCategoryNav(j);
  updateNavUi();
}
$("menuRefresh").onclick = () => send("menu get");
$("navBack").onclick = () => {
  // A running tool must be stopped, not Esc'd: a panel tool has its own
  // stop, and a native (screen-only) tool ignores a single Esc entirely
  // (only a full home-unwind stops it). Plain menus still step up one
  // level; if that pops to the Main Menu, advanceCategoryNav re-enters the
  // category, so Back never strands you on the raw main menu or a tool.
  const mode = navMode();
  // Back during a pending panel launch aborts the tool that's starting up.
  if (pendingPanel) { clearPendingPanel(); armReplay(); send("tool stop"); updateNavUi(); return; }
  // Exiting a tool: the board unwinds to the Main Menu, so arm the replay that walks it
  // back down to the submenu the tool was launched from (Back-landing).
  if (mode === "tool") { armReplay(); send("tool stop"); }
  else if (mode === "native") { armReplay(); send("menu home"); }
  else send("menu back");
};
$("navHome").onclick = () => {
  if (CATEGORIES.includes(currentTab)) goCategory(currentTab, true);
  else send("menu home");
};
// P4 (RC-D): drive a running native screen tool from the page -- the firmware
// injects Prev/Next on `menu up`/`down` and Sel on a bare `menu select`, so a
// screen tool (Sniffer menu, WiFite, BLE Spam, ...) is operable, not view-only.
$("navUp").onclick = () => send("menu up");
$("navDown").onclick = () => send("menu down");
$("navSel").onclick = () => send("menu select");
// Karma channel control deferred to slice 1b: under auto-hop a manual step doesn't
// stick (HW-measured: channel stays put), so it needs the Options auto/manual toggle.
// P5 (RC-JAM): remote recovery for a wedged tool, right in the category tab.
$("navReboot").onclick = () => { if (confirm("Reboot the board?")) send("sys reboot"); };

// ---- Tool-screen text (tft_logger binlog) + dedicated tool panels ----
// Protocol: `screen stream on|off`, `screen get` ->
// {ok,cmd:"screen.get",seq,w,h,data:<b64 binlog>}; unsolicited
// {ev:"screen",seq,w,h,data} <=4Hz when changed. Binlog packets are
// Bruce tft_logger packets [0xAA, size, fn, ...uint16BE fields...],
// fn codes 0-21 + 99 (SCREEN_INFO). Parser/renderer ported from
// embedded_resources/web_interface/index.js renderTFT/byteToObject,
// adapted: fn18 images render as placeholders (no file fetch over
// USB), fn19 DRAWPIXEL is handled (the reference keysMap omits it and
// would throw), coordinate fields are read signed (off-screen draws),
// malformed packets are skipped/resynced instead of aborting the frame.
const BINLOG_KEYS = {
  0: ["fg"], 1: ["x","y","w","h","fg"], 2: ["x","y","w","h","fg"],
  3: ["x","y","w","h","r","fg"], 4: ["x","y","w","h","r","fg"],
  5: ["x","y","r","fg"], 6: ["x","y","r","fg"],
  7: ["x","y","x2","y2","x3","y3","fg"], 8: ["x","y","x2","y2","x3","y3","fg"],
  9: ["x","y","rx","ry","fg"], 10: ["x","y","rx","ry","fg"],
  11: ["x","y","x1","y1","fg"],
  12: ["x","y","r","ir","startAngle","endAngle","fg","bg"],
  13: ["x","y","bx","by","wd","fg","bg"],
  14: ["x","y","size","fg","bg","txt"], 15: ["x","y","size","fg","bg","txt"],
  16: ["x","y","size","fg","bg","txt"], 17: ["x","y","size","fg","bg","txt"],
  18: ["x","y","center","ms","fs","file"], 19: ["x","y","fg"],
  20: ["x","y","h","fg"], 21: ["x","y","w","fg"], 99: ["w","h","rotation"],
};
const BINLOG_SIGNED = new Set(["x","y","x1","y1","x2","y2","x3","y3","w","h",
  "r","rx","ry","ir","bx","by","wd","center","ms"]);
function parseBinlog(data) {
  const ops = [];
  let off = 0, errors = 0;
  while (off < data.length) {
    if (data[off] !== 0xAA) {           // resync to next packet header
      const next = data.indexOf(0xAA, off + 1);
      errors++;
      if (next < 0) break;
      off = next;
      continue;
    }
    if (off + 3 > data.length) { errors++; break; }   // truncated header
    const size = data[off + 1], fn = data[off + 2];
    if (size < 3 || off + size > data.length) { errors++; break; }
    const keys = BINLOG_KEYS[fn];
    if (!keys) { errors++; off += size; continue; }   // unknown fn: skip
    let pos = off + 3, left = size - 3, ok = true;
    const op = { fn };
    for (const key of keys) {
      if (key === "txt" || key === "file") {
        op[key] = new TextDecoder().decode(data.subarray(pos, pos + left));
        pos += left; left = 0;
      } else if (key === "rotation" || key === "fs") {
        if (left < 1) { ok = false; break; }
        op[key] = data[pos++]; left -= 1;
      } else {
        if (left < 2) { ok = false; break; }
        let v = (data[pos] << 8) | data[pos + 1];
        pos += 2; left -= 2;
        if (BINLOG_SIGNED.has(key) && v > 32767) v -= 65536;
        op[key] = v;
      }
    }
    if (ok) ops.push(op); else errors++;
    off += size;
  }
  return { ops, errors };
}
const color565css = v => {
  const n = Number(v) || 0;
  return "rgb(" + Math.round(((n >> 11) & 31) * 255 / 31) + "," +
    Math.round(((n >> 5) & 63) * 255 / 63) + "," +
    Math.round((n & 31) * 255 / 31) + ")";
};
let screenOn = true;            // native screen-text toggle (default on)
let screenStreamSent = false;   // firmware stream currently enabled by us
const screenState = { seq: -1, w: 240, h: 135, frames: 0, texts: [], lines: [], errors: 0 };
function updateScreenStream() {
  // Stream only while a category tab is visible: the native text is the
  // content for panel-less tools, and frames keep screenState fresh so
  // launching one shows its screen immediately. Off = no USB overhead.
  const want = connectedNow() && CATEGORIES.includes(currentTab) && screenOn &&
    !document.hidden;
  if (want && !screenStreamSent) {
    screenStreamSent = true;
    screenState.seq = -1;       // accept the next frame whatever its seq
    send("screen stream on");
  } else if (!want && screenStreamSent) {
    screenStreamSent = false;
    if (connectedNow()) send("screen stream off");
  }
  updateNavUi();
}
if (document.addEventListener)
  document.addEventListener("visibilitychange", updateScreenStream);
$("screenToggle").onclick = () => {
  screenOn = !screenOn;
  updateScreenStream();
  if (screenOn && connectedNow()) send("screen get");
};
// Extract crisp text lines from draw ops: text ops (fn14-17) grouped
// into rows by y, segments ordered by x; images become placeholders;
// wide short filled rects become progress bars. Shapes/pixels are
// dropped on purpose — readable text beats a blurry scaled canvas.
function screenLinesFromOps(ops) {
  const items = [];
  for (const o of ops) {
    if (o.fn >= 14 && o.fn <= 17) {
      const txt = String(o.txt || "").replaceAll("\\n", " ").replace(/[\r\n]+/g, " ").trim();
      if (!txt) continue;
      const size = Math.max(1, o.size || 1);
      const approxW = txt.length * (size === 3 ? 13.5 : size === 2 ? 9 : 4.5 * size);
      const x = o.fn === 14 ? o.x - approxW / 2 : o.fn === 15 ? o.x - approxW : o.x;
      items.push({ y: o.y || 0, x, size, fg: o.fg, bg: o.bg, txt });
    } else if (o.fn === 18) {
      const name = String(o.file || "image").split("/").pop() || "image";
      items.push({ y: o.y || 0, x: o.x || 0, size: 1, fg: null, bg: null,
        txt: "🖼 " + name });
    } else if (o.fn === 2 && o.w >= 24 && o.h >= 4 && o.h <= 16 &&
               o.w < screenState.w && o.y > 20) {
      items.push({ y: o.y || 0, x: o.x || 0, size: 1, bar: Math.min(100,
        Math.round(o.w / Math.max(1, screenState.w) * 100)) });
    }
  }
  items.sort((a, b) => a.y - b.y || a.x - b.x);
  const lines = [];
  for (const it of items) {
    const last = lines[lines.length - 1];
    const tol = Math.max(5, (it.size || 1) * 5);
    if (last && Math.abs(it.y - last.y) <= tol && !it.bar && !last.bar) {
      last.segments.push(it);
      last.size = Math.max(last.size, it.size || 1);
    } else if (it.bar) {
      if (!lines.some(l => l.bar && Math.abs(l.y - it.y) <= 5))
        lines.push({ y: it.y, size: 1, bar: it.bar, segments: [] });
    } else {
      lines.push({ y: it.y, size: it.size || 1, segments: [it] });
    }
  }
  for (const l of lines) {
    l.segments.sort((a, b) => a.x - b.x);
    // Drop exact duplicate segments (redrawn text in one frame).
    l.segments = l.segments.filter((seg, i) =>
      i === 0 || seg.txt !== l.segments[i - 1].txt);
    l.text = l.bar ? "" : l.segments.map(seg => seg.txt).join("  ");
  }
  return lines.filter((l, i) => l.bar || (l.text &&
    (i === 0 || l.text !== lines[i - 1].text))).slice(0, 40);
}
function segStyle(seg) {
  // Bright bg (highlight/header bar) -> dark text on a colored chip.
  // Dark bg -> fg color, unless fg is near-black (invisible on dark).
  const lum = v => { const n = Number(v) || 0;
    return 0.299 * ((n >> 11) & 31) / 31 + 0.587 * ((n >> 5) & 63) / 63 +
           0.114 * (n & 31) / 31; };
  if (seg.bg !== null && seg.bg !== undefined && seg.bg !== seg.fg && lum(seg.bg) > 0.35)
    return { chip: true, background: color565css(seg.bg),
      color: lum(seg.fg) > 0.6 ? "#fff" : "#052e12" };
  if (seg.fg === null || seg.fg === undefined || lum(seg.fg) < 0.12) return {};
  return { color: color565css(seg.fg) };
}
function renderScreenText() {
  const box = $("screenLines");
  box.innerHTML = "";
  if (!screenState.lines.length) {
    const div = document.createElement("div");
    div.className = "status";
    div.textContent = screenState.frames
      ? "No screen text."
      : "Waiting…";
    box.appendChild(div);
    return;
  }
  screenState.lines.forEach((l, i) => {
    const div = document.createElement("div");
    div.className = "screenline" + (i === 0 && !l.bar ? " head" : "");
    if (l.size >= 3) div.style.fontSize = "24px";
    else if (l.size === 2) div.style.fontSize = "20px";
    if (l.bar) {
      const bar = document.createElement("div");
      bar.className = "screenbar";
      const fill = document.createElement("div");
      fill.style.width = l.bar + "%";
      bar.appendChild(fill);
      div.appendChild(bar);
    } else {
      for (const seg of l.segments) {
        const span = document.createElement("span");
        const st = segStyle(seg);
        span.className = "seg" + (st.chip ? " chip" : "");
        if (st.color) span.style.color = st.color;
        if (st.background) span.style.background = st.background;
        span.textContent = seg.txt;
        div.appendChild(span);
      }
    }
    box.appendChild(div);
  });
}
function handleScreen(j, force) {
  if (!j || j.ok === false) {
    if (j && j.error) $("screenState").textContent = "screen: " + j.error;
    return;
  }
  const seq = typeof j.seq === "number" ? j.seq : null;
  if (!force && seq !== null && screenState.seq >= 0 && seq <= screenState.seq)
    return;  // stale/duplicate streamed frame
  let bytes;
  try { bytes = b64decodeBytes(j.data || ""); }
  catch { $("screenState").textContent = "screen: bad base64 frame"; return; }
  if (j.w > 0 && j.h > 0) { screenState.w = j.w; screenState.h = j.h; }
  const { ops, errors } = parseBinlog(bytes);
  screenState.lines = screenLinesFromOps(ops);
  screenState.texts = screenState.lines.filter(l => l.text).map(l => l.text);
  renderScreenText();
  if (seq !== null) screenState.seq = Math.max(screenState.seq, seq);
  screenState.frames++;
  screenState.errors += errors;
  $("screenState").textContent = "";
  updateNavUi();
}

// ---- dedicated tool panels ----
// `tool status|start <sdr|channel|sniffer|evilportal|ble>|stop|
//  set <key> <value>`; panel data arrives as {ev:"tool",tool,running,...}.
const TOOLS = {
  sdr:        { label: "SDR Spectrum",     cat: "RF",        panel: "toolPanelSdr" },
  channel:    { label: "Channel Analyzer", cat: "WiFi",      panel: "toolPanelChannel" },
  sniffer:    { label: "Sniffer",          cat: "WiFi",      panel: "toolPanelSniffer" },
  evilportal: { label: "Evil Portal",      cat: "WiFi",      panel: "toolPanelEvilportal" },
  ble:        { label: "BLE Scan",         cat: "Bluetooth", panel: "toolPanelBle" },
  wifite:     { label: "WiFite",           cat: "WiFi",      panel: "toolPanelWifite" },
  karma:      { label: "Karma Attack",     cat: "WiFi",      panel: "toolPanelKarma" },
};
// Menu labels that map onto a dedicated panel (auto-show on menu launch,
// even before the first panel event arrives).
const MENU_TOOL_PANELS = { "Sniffer": "sniffer", "Evil Portal": "evilportal",
  "BLE Scan": "ble", "SDR Spectrum": "sdr", "Channel Analyzer": "channel",
  "WiFite": "wifite", "Karma Attack": "karma" };
// P2 (RC-B): menu labels whose panel is a tool_stream ENGINE. The native menu
// tool produces no panel data and `tool start` is refused while it runs, so the
// page launches the engine with `tool start` INSTEAD of `menu select`. BLE Scan
// (native scan -> tappable results menu) and SDR/Evil Portal (publish-hook
// panels fed by their native tool) deliberately stay on menu-launch.
const MENU_ENGINE_PANELS = { "Sniffer": "sniffer", "Channel Analyzer": "channel",
  "WiFite": "wifite" };
// P5 (RC-JAM): confirm before tools the headless board can't finish. TYPING_LABELS ask
// for text on the board's own keyboard (Back cancels); JAM_LABELS can need a Reboot.
const TYPING_LABELS = new Set(["Listen TCP", "Client TCP", "TelNET", "SSH"]);
const JAM_LABELS = new Set(["Wireguard", "Bad BLE"]);
let lastSelect = null;   // {label,seq} of the last menu.select, for P3 retry
let selectRetry = "";    // label to re-select once a fresh snapshot lands (P3)
let toolStartErr = "";   // last `tool start` failure, surfaced in the menu state
// Launch a menu item: engine panels via `tool start`, JAM tools behind a
// confirm, everything else a normal seq-guarded `menu select`.
function launchMenuItem(label, n, seq) {
  toolStartErr = "";
  launchNavPath = [...navPath];   // remember the menu this tool was launched from (Back-landing)
  const eng = MENU_ENGINE_PANELS[label];
  if (eng) {
    // P2: run the engine, then pull tool status so a refusal (e.g. low RAM, or
    // a menu tool still running) surfaces instead of a silently empty panel.
    lastSelect = null; send("tool start " + eng); send("tool status"); return;
  }
  // Karma is a publish-hook panel: arm the dashboard, then run the Bruce tool
  // from the menu (its template picker + dashboard then render natively, not
  // as the purple screen mirror).
  if (MENU_TOOL_PANELS[label] === "karma") {
    lastSelect = { label, seq };
    pendingPanel = "karma"; pendingPanelUntil = Date.now() + 15000; // no purple during setup
    send("tool start karma"); send("menu select " + n + " " + seq);
    updateNavUi();
    return;
  }
  if (TYPING_LABELS.has(label) &&
      !confirm(label + " asks you to type on the board itself, which this page " +
               "can't do yet. Back cancels it. Open it anyway?")) return;
  if (JAM_LABELS.has(label) &&
      !confirm(label + " needs on-device buttons and can hang the headless " +
               "board (use Reboot to recover). Launch anyway?")) return;
  lastSelect = { label, seq };
  send("menu select " + n + " " + seq);
}
const toolState = { tool: "", running: false, hint: "", data: {} };
let waterfallRows = 0;
function effectiveTool() {
  if (toolState.running && TOOLS[toolState.tool]) return toolState.tool;
  return MENU_TOOL_PANELS[menuRunning] || "";
}
function resetScreenToolUi() {
  screenStreamSent = false;
  screenState.seq = -1; screenState.frames = 0; screenState.texts = [];
  screenState.lines = [];
  toolState.tool = ""; toolState.running = false; toolState.hint = "";
  toolState.data = {}; waterfallRows = 0; menuRunning = ""; navPath = [];
  launchNavPath = []; replayTarget = null;   // stale-path guard across disconnect/reset
  renderScreenText();
}
$("toolStop").onclick = () => { armReplay(); send("tool stop"); };
// WiFite panel actions (tool set select|attack|pin|rescan|stop).
$("wfRescan").onclick = () => send("tool set rescan");
$("wfStop").onclick = () => send("tool set stop");
$("wfAuto").onclick = () => send("tool set attack auto");
$("wfPixie").onclick = () => send("tool set attack pixie");
$("wfBrute").onclick = () => send("tool set attack bruteforce");
$("wfPin").onclick = () => {
  const pin = prompt("WPS PIN (8 digits):", "12345670");
  if (pin && /^\d{8}$/.test(pin)) send("tool set pin " + pin);
};
$("sdrFreqDown").onclick = () => send("tool set freq_down 1");
$("sdrFreqUp").onclick = () => send("tool set freq_up 1");

const clamp100 = v => Math.max(0, Math.min(100, Number(v) || 0));

// ---- Signal strength monitor (standalone tab, driven by `tool start signal`) ----
// Firmware streams {ev:"tool",tool:"signal",running,scanning,wifi:[{mac,ssid,ch,rssi,age}],
// ble:[{mac,name,rssi,age}]} at 2 Hz. Lock = client-side: pin to top + highlight.
const sigLock = { wifi: new Set(), ble: new Set() };
let sigData = { wifi: [], ble: [], scanning: false };
let sigRunning = false;
const sigRssiPct = rssi => clamp100(Math.round((Number(rssi) + 100) * (100 / 70))); // -100..-30 -> 0..100
// Live chart of every locked signal's RSSI over the last 60 s (same idea as the
// hunt graph, one coloured line per locked signal, WiFi + BLE together).
const sigHistory = new Map();   // mac -> [{t, rssi}] (locked signals only)
const sigMeta = new Map();      // mac -> {name, kind} for the legend
const sigColorIdx = new Map();  // mac -> stable palette slot
const SIG_COLORS = ["#4ade80","#60a5fa","#f472b6","#fbbf24","#22d3ee","#f87171","#a78bfa","#34d399","#fb923c","#e879f9"];
function sigColor(mac) {
  if (!sigColorIdx.has(mac)) sigColorIdx.set(mac, sigColorIdx.size % SIG_COLORS.length);
  return SIG_COLORS[sigColorIdx.get(mac)];
}
function lockedMacs() { return [...sigLock.wifi, ...sigLock.ble]; }
// Tell the board which signals are locked so it always streams their RSSI, even
// when they drop below the top-20-by-strength cap — otherwise the chart gaps as a
// device moves out of range (exactly what you want to watch). "none" clears pins.
function sendSigPins() {
  if (!sigRunning || !connectedNow()) return;
  const macs = lockedMacs();
  send("tool set pins " + (macs.length ? macs.join(",") : "none"));
}
function pruneSigHistory() {
  const locked = new Set(lockedMacs());
  for (const mac of [...sigHistory.keys()]) if (!locked.has(mac)) {
    sigHistory.delete(mac); sigColorIdx.delete(mac); sigMeta.delete(mac);
  }
}
function sampleSigHistory() {
  const now = Date.now();
  const find = mac => (sigData.wifi || []).find(r => r.mac === mac) ||
                      (sigData.ble || []).find(r => r.mac === mac);
  for (const kind of ["wifi", "ble"]) for (const mac of sigLock[kind]) {
    const r = find(mac);
    if (!r) continue;   // absent this tick (older firmware, or dropped entirely) — leave a gap
    sigMeta.set(mac, { name: kind === "wifi" ? (r.ssid || "(hidden)") : (r.name || "(unnamed)"), kind });
    const arr = sigHistory.get(mac) || [];
    arr.push({ t: now, rssi: Number(r.rssi) });
    while (arr.length && now - arr[0].t > 60000) arr.shift();
    sigHistory.set(mac, arr);
  }
  pruneSigHistory();
}
function drawSigGraph() {
  const cv = $("sigGraph"); if (!cv || !cv.getContext) return;
  const ctx = cv.getContext("2d"); if (!ctx) return;
  const W = cv.width, H = cv.height;
  ctx.fillStyle = "#070b10"; ctx.fillRect(0, 0, W, H);
  ctx.lineWidth = 1;
  for (const dbm of [-90, -70, -50, -30]) {
    const y = H - (dbm + 100) / 70 * H;
    ctx.strokeStyle = "#1f2937"; ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke();
    ctx.fillStyle = "#8b98a5"; ctx.fillText(dbm + "", 4, y - 3);
  }
  const now = Date.now(), span = 60000;
  for (const [mac, arr] of sigHistory) {
    if (!arr.length) continue;
    ctx.strokeStyle = sigColor(mac); ctx.lineWidth = 2; ctx.beginPath();
    let started = false;
    for (const p of arr) {
      const x = W - (now - p.t) / span * W;
      const y = H - sigRssiPct(p.rssi) / 100 * H;
      if (!started) { ctx.moveTo(x, y); started = true; } else ctx.lineTo(x, y);
    }
    ctx.stroke();
    const last = arr[arr.length - 1];
    const lx = W - (now - last.t) / span * W, ly = H - sigRssiPct(last.rssi) / 100 * H;
    ctx.fillStyle = sigColor(mac); ctx.beginPath(); ctx.arc(lx, ly, 3, 0, Math.PI * 2); ctx.fill();
  }
  ctx.lineWidth = 1;
}
function renderSigLegend() {
  const box = $("sigLegend"); if (!box) return;
  const macs = lockedMacs();
  box.innerHTML = "";
  if (!macs.length) { box.textContent = "Lock a signal (tap a row) to chart its strength here."; return; }
  for (const mac of macs) {
    const meta = sigMeta.get(mac) || {};
    const hist = sigHistory.get(mac);
    const dbm = hist && hist.length ? hist[hist.length - 1].rssi + " dBm" : "…";
    const lg = document.createElement("span"); lg.className = "lg";
    const sw = document.createElement("span"); sw.className = "sw"; sw.style.background = sigColor(mac);
    const tx = document.createElement("span");
    tx.textContent = (meta.kind === "ble" ? "🔵 " : "📶 ") + (meta.name || mac) + " · " + dbm;
    lg.appendChild(sw); lg.appendChild(tx); box.appendChild(lg);
  }
}
function updateSigGraph() { drawSigGraph(); renderSigLegend(); }
function renderSignalList(kind) {
  const rows = Array.isArray(sigData[kind]) ? [...sigData[kind]] : [];
  const locks = sigLock[kind];
  rows.sort((a, b) => {
    const la = locks.has(a.mac), lb = locks.has(b.mac);
    if (la !== lb) return la ? -1 : 1;                 // locked rows pinned to top
    return (Number(b.rssi) || -999) - (Number(a.rssi) || -999);
  });
  const box = $(kind === "wifi" ? "sigWifiList" : "sigBleList");
  box.innerHTML = "";
  if (!rows.length) {
    const ph = document.createElement("div"); ph.className = "status";
    ph.textContent = sigRunning ? "Scanning…" : "—";
    box.appendChild(ph);
  }
  for (const r of rows) {
    const locked = locks.has(r.mac);
    const row = document.createElement("div");
    row.className = "sigrow" + (locked ? " locked" : "");
    const nm = document.createElement("span"); nm.className = "nm";
    nm.textContent = (locked ? "🔒 " : "") +
      (kind === "wifi" ? (r.ssid || "(hidden)") : (r.name || "(unnamed)"));
    const rssi = document.createElement("span"); rssi.className = "rssi";
    rssi.textContent = (Number(r.rssi) || 0) + " dBm";
    const mac = document.createElement("span"); mac.className = "mac";
    mac.textContent = (r.mac || "") + (kind === "wifi" && r.ch ? "  ch " + r.ch : "");
    const bar = document.createElement("div"); bar.className = "sigbar";
    const fill = document.createElement("i"); fill.style.width = sigRssiPct(r.rssi) + "%";
    bar.appendChild(fill);
    row.appendChild(nm); row.appendChild(rssi); row.appendChild(mac); row.appendChild(bar);
    row.onclick = () => {
      if (locks.has(r.mac)) locks.delete(r.mac); else locks.add(r.mac);
      sendSigPins();
      renderSignal(); pruneSigHistory(); updateSigGraph();
    };
    box.appendChild(row);
  }
  $(kind === "wifi" ? "sigWifiCount" : "sigBleCount").textContent =
    sigRadio.count(kind, rows.length) + (locks.size ? " · " + locks.size + " locked" : "");
}
function renderSignal() { renderSignalList("wifi"); renderSignalList("ble"); }
function updateSignalUi() {
  $("sigToggle").textContent = sigRunning ? "■ Stop signal scan" : "▶ Start signal scan";
  setPressed($("sigToggle"), sigRunning && connectedNow());
  $("sigStatus").textContent = !connectedNow() ? "Connect to scan."
    : sigRunning
      ? (sigData.scanning ? "▶ scanning…" : "▶ monitoring") +
        " · WiFi " + (sigData.wifi || []).length + " · BLE " + (sigData.ble || []).length
    : "Idle. Tap Start to scan WiFi + BLE signal strength.";
}
function handleSignalEvent(j) {
  const wasRunning = sigRunning;
  sigRunning = !!j.running;
  if (j.running) {
    toolStartErr = "";
    scanRunning = false; updateScanUi();               // arbitration: detector stopped
    sigData = { wifi: Array.isArray(j.wifi) ? j.wifi : [],
                ble: Array.isArray(j.ble) ? j.ble : [], scanning: !!j.scanning };
  }
  if (j.running && !wasRunning) sendSigPins();          // resync locks to the fresh panel
  if (j.running) sampleSigHistory();
  sigRadio.report(j.radio);
  updateSignalUi();
  renderSignal();
  updateSigGraph();
}
if ($("sigToggle")) $("sigToggle").onclick = () => {
  if (sigRunning) return send("tool stop");
  sigRadio.setError("");
  return send("tool start signal " + sigRadio.view);
};
if ($("sigClear")) $("sigClear").onclick = () => {
  sigLock.wifi.clear(); sigLock.ble.clear();
  sigHistory.clear(); sigColorIdx.clear(); sigMeta.clear();
  sigData = { wifi: [], ble: [], scanning: false };
  if (sigRunning) send("tool set clear");
  sendSigPins();   // locks cleared -> unpin everything on the board
  renderSignal(); updateSignalUi(); updateSigGraph();
};
// WiFi / BLE sub-tabs inside the Signal panel (one list at a time — fits mobile).
const sigRadio = makeRadioTabs("sig", () => sigRunning,
  kind => send("tool set radio " + kind), () => {
    $("sigWifiPane").hidden = sigRadio.view !== "wifi";
    $("sigBlePane").hidden = sigRadio.view !== "ble";
  });
function renderSdr(j) {
  const bins = (Array.isArray(j.bins) ? j.bins : []).map(clamp100);
  if (typeof j.freqMHz === "number")
    $("sdrFreq").textContent = j.freqMHz.toFixed(2) + " MHz";
  const cv = $("sdrSpectrum");
  if (cv.getContext) {
    const ctx = cv.getContext("2d");
    if (ctx) {
      const W = cv.width, H = cv.height;
      ctx.fillStyle = "#070b10"; ctx.fillRect(0, 0, W, H);
      ctx.strokeStyle = "#1f2937";
      for (const pct of [25, 50, 75]) {
        const y = H - pct / 100 * H;
        ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke();
      }
      if (bins.length) {
        ctx.strokeStyle = "#22c55e"; ctx.lineWidth = 2; ctx.beginPath();
        bins.forEach((v, i) => {
          const x = bins.length > 1 ? i / (bins.length - 1) * W : 0;
          const y = H - v / 100 * H;
          if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        });
        ctx.stroke(); ctx.lineWidth = 1;
      }
    }
  }
  const wf = $("sdrWaterfall");
  if (wf.getContext && bins.length) {
    const ctx = wf.getContext("2d");
    if (ctx) {
      if (ctx.drawImage) ctx.drawImage(wf, 0, 1);  // scroll history down
      const bw = wf.width / bins.length;
      bins.forEach((v, i) => {
        ctx.fillStyle = "hsl(" + Math.round(240 - v * 2.4) + ",90%," +
          Math.round(6 + v * 0.5) + "%)";
        ctx.fillRect(i * bw, 0, Math.ceil(bw), 1);
      });
      waterfallRows++;
    }
  }
  const peak = bins.length ? Math.max(...bins) : 0;
  $("sdrStatus").textContent = bins.length + " bins · peak " + Math.round(peak) +
    "% · waterfall " + waterfallRows + " rows";
}
function renderChannel(j) {
  const load = Array.isArray(j.load) ? j.load : [];
  const peak = Array.isArray(j.peak) ? j.peak : [];
  const rssi = Array.isArray(j.rssi) ? j.rssi : [];
  const box = $("channelBars");
  box.innerHTML = "";
  for (let i = 0; i < 11; i++) {
    const row = document.createElement("div");
    row.className = "chanrow";
    const lab = document.createElement("span");
    lab.textContent = "ch " + (i + 1) + (j.ch === i + 1 ? " ▶" : "");
    const bar = document.createElement("div");
    bar.className = "chanbar";
    const fill = document.createElement("div");
    fill.className = "chanload";
    fill.style.width = clamp100(load[i]) + "%";
    const tick = document.createElement("div");
    tick.className = "chanpeak";
    tick.style.left = clamp100(peak[i]) + "%";
    bar.appendChild(fill); bar.appendChild(tick);
    const val = document.createElement("span");
    val.textContent = Math.round(clamp100(load[i])) + "% · pk " +
      Math.round(clamp100(peak[i])) + "% · " + (Number(rssi[i]) || 0) + " dBm";
    row.appendChild(lab); row.appendChild(bar); row.appendChild(val);
    box.appendChild(row);
  }
  $("channelStatus").textContent = "ch " + (j.ch || "?");
}
function renderSniffer(j) {
  const stats = [["Packets", j.packets], ["EAPOL", j.eapol],
    ["Handshakes", j.handshakes], ["Deauth", j.deauth],
    ["Beacons", j.beacons], ["Channel", j.channel], ["Mode", j.mode]];
  const box = $("snifferStats");
  box.innerHTML = "";
  for (const [label, value] of stats) {
    const div = document.createElement("div");
    div.className = "stat";
    const b = document.createElement("b");
    b.textContent = value === undefined || value === null ? "—" : String(value);
    const span = document.createElement("span");
    span.textContent = label;
    div.appendChild(b); div.appendChild(span);
    box.appendChild(div);
  }
  $("snifferStatus").textContent = "ch " + (j.channel ?? "?") + " · mode " +
    (j.mode || "?");
}
function renderEvilportal(j) {
  $("evilTitle").textContent = "Evil Portal" + (j.ssid ? " · " + j.ssid : "");
  $("evilStatus").textContent = "SSID " + (j.ssid || "—") + " · clients " +
    (j.clients ?? 0) + " · victims " + (j.victims ?? 0);
  const box = $("evilCreds");
  box.innerHTML = "";
  const creds = Array.isArray(j.creds) ? j.creds : [];
  if (!creds.length) {
    const div = document.createElement("div");
    div.className = "status"; div.textContent = "None yet.";
    box.appendChild(div);
    return;
  }
  for (const c of creds) {
    const row = document.createElement("div");
    row.className = "listrow";
    const a = document.createElement("span"); a.textContent = c.ssid || "";
    const b = document.createElement("span"); b.className = "mac";
    b.textContent = c.password || "";
    row.appendChild(a); row.appendChild(b);
    box.appendChild(row);
  }
}
function renderBle(j) {
  const devices = (Array.isArray(j.devices) ? [...j.devices] : [])
    .sort((a, b) => (Number(b.rssi) || 0) - (Number(a.rssi) || 0));
  const box = $("bleList");
  box.innerHTML = "";
  if (!devices.length) {
    const div = document.createElement("div");
    div.className = "status"; div.textContent = "No devices heard yet.";
    box.appendChild(div);
  }
  for (const d of devices) {
    const row = document.createElement("div");
    row.className = "listrow";
    const a = document.createElement("span");
    a.textContent = d.name || "(unnamed)";
    const b = document.createElement("span"); b.className = "mac";
    b.textContent = (d.mac || "") + "  " + (Number(d.rssi) || 0) + " dBm";
    row.appendChild(a); row.appendChild(b);
    box.appendChild(row);
  }
  $("bleStatus").textContent = devices.length + " devices";
}
function renderWifite(j) {
  const targets = Array.isArray(j.targets) ? j.targets : [];
  const sel = typeof j.sel === "number" ? j.sel : -1;
  const busy = !!j.busy;
  const stopping = !!j.stopping;
  const active = busy || stopping;   // a job is running or tearing down
  $("wfStatus").textContent = stopping
    ? "■ stopping…"
    : busy ? "▶ " + (j.mode || "attack") + "…"
    : j.scanning ? "Scanning for WPS networks…"
    : targets.length
      ? targets.length + " network" + (targets.length === 1 ? "" : "s") +
        " — tap one, then pick an attack"
      : "No WPS networks found yet. Tap Rescan.";
  const errBox = $("wfError");
  if (errBox) {
    errBox.textContent = j.error || "";
    errBox.style.display = j.error ? "" : "none";
  }
  const tb = $("wfRows");
  tb.innerHTML = "";
  if (!targets.length) {
    const tr = document.createElement("tr");
    tr.innerHTML = '<td colspan="6" class="status">No networks yet.</td>';
    tb.appendChild(tr);
  }
  targets.forEach((t, i) => {
    const tr = document.createElement("tr");
    tr.innerHTML = "<td></td><td></td><td></td><td></td><td></td><td></td>";
    tr.children[0].textContent = t.ssid || "<hidden>";
    tr.children[1].textContent = t.wps ? "YES" : "—";
    tr.children[2].textContent = t.locked > 0 ? "LOCK" : t.locked === 0 ? "open" : "?";
    tr.children[3].textContent = Number(t.cli) || 0;
    tr.children[4].textContent = Number(t.ch) || 0;
    tr.children[5].textContent = String(Number(t.rssi) || 0);
    if (i === sel) tr.className = "sel";
    // Select by BSSID (not row index): the list reorders during scan, so an
    // index could retarget the attack to a different AP by the time it lands.
    tr.onclick = () => { if (!active && t.mac) send("tool set select " + t.mac); };
    tb.appendChild(tr);
  });
  const haveSel = sel >= 0 && sel < targets.length;
  $("wfActions").style.display = haveSel ? "" : "none";
  const canAttack = haveSel && !active && connectedNow();
  for (const id of ["wfAuto", "wfPixie", "wfBrute", "wfPin"]) $(id).disabled = !canAttack;
  // Stop cancels whichever job is live -- a scan OR an attack (firmware `tool set
  // stop` cancels either); disabled only while a teardown is already in flight.
  $("wfStop").style.display = (busy || stopping || j.scanning) ? "" : "none";
  $("wfStop").disabled = !((busy || j.scanning) && !stopping && connectedNow());
  $("wfStop").textContent = j.scanning && !busy ? "■ Stop scan" : "■ Stop attack";
  $("wfRescan").disabled = active || !connectedNow();
  $("wfResult").textContent = j.result ? "Result: " + j.result : "";
  const log = Array.isArray(j.log) ? j.log : [];
  const box = $("wfLog");
  const atBottom = box.scrollTop + (box.clientHeight || 0) >= (box.scrollHeight || 0) - 4;
  box.textContent = log.join("\n");
  if (atBottom) box.scrollTop = box.scrollHeight || 0;
}
function renderKarma(j) {
  const stats = [
    ["Probes", j.probes], ["Clients", j.clients], ["Networks", j.networks],
    ["Pending", j.pending], ["Queue", j.queue], ["Beacons", j.beacons],
    ["Karma resp", j.karma], ["Clones", j.clones], ["Portals", j.portals],
    ["Live portals", j.activePortals], ["Handshakes", j.handshakes], ["PMKID", j.pmkid],
  ];
  const box = $("karmaStats");
  box.innerHTML = "";
  for (const [label, value] of stats) {
    const div = document.createElement("div");
    div.className = "stat";
    const b = document.createElement("b");
    b.textContent = value === undefined || value === null ? "—" : String(value);
    const span = document.createElement("span");
    span.textContent = label;
    div.appendChild(b); div.appendChild(span);
    box.appendChild(div);
  }
  // Slice 1b: live channel + hop mode + pause, driven by the Options controls below.
  kChan = Number(j.channel) || 0;
  kHopAuto = !!j.autoHop;
  kPaused = !!j.paused;
  // A live captive portal pins the radio to its channel to keep serving clients, so the
  // firmware ignores manual channel steps while one is up — show that instead of looking broken.
  const portalLock = Number(j.activePortals) > 0;
  if ($("karmaHop")) { $("karmaHop").textContent = "Hop: " + (kHopAuto ? "auto" : "manual"); setPressed($("karmaHop"), kHopAuto); }
  if ($("karmaChan")) $("karmaChan").textContent = kChan ? ("ch " + kChan + (portalLock ? " 🔒" : "")) : "ch —";
  const stepOff = kHopAuto || portalLock || !connectedNow();   // a manual step only sticks in Manual hop with no live portal
  if ($("karmaChUp")) $("karmaChUp").disabled = stepOff || kChan >= 13;
  if ($("karmaChDown")) $("karmaChDown").disabled = stepOff || kChan <= 1;
  if ($("karmaPause")) { $("karmaPause").textContent = kPaused ? "Resume" : "Pause"; setPressed($("karmaPause"), kPaused); }
  const bits = [];
  if (j.mode) bits.push(j.mode);
  if (portalLock) bits.push("channel locked to portal");
  else if (kHopAuto && j.hopMs) bits.push("hop " + j.hopMs + "ms");
  if (j.tmpl) bits.push("portal: " + j.tmpl);
  if (j.bssid) bits.push("BSSID " + j.bssid);
  $("karmaStatus").textContent = bits.join(" · ");
}
// Karma Options (slice 1b): auto/manual hop, manual channel stepper, pause — over `tool set`.
let kChan = 0, kHopAuto = true, kPaused = false;
$("karmaHop").onclick = () => send("tool set hop " + (kHopAuto ? "manual" : "auto"));
$("karmaChUp").onclick = () => { if (kChan >= 1 && kChan < 13) send("tool set channel " + (kChan + 1)); };
$("karmaChDown").onclick = () => { if (kChan > 1) send("tool set channel " + (kChan - 1)); };
$("karmaPause").onclick = () => send("tool set pause " + (kPaused ? "off" : "on"));
const TOOL_RENDERERS = { sdr: renderSdr, channel: renderChannel,
  sniffer: renderSniffer, evilportal: renderEvilportal, ble: renderBle,
  wifite: renderWifite, karma: renderKarma };
function handleToolEvent(j) {
  if (j.tool === "signal") { handleSignalEvent(j); return; }  // standalone tab, not a category panel
  if (!TOOLS[j.tool]) return;
  if (j.running && sigRunning) { sigRunning = false; updateSignalUi(); }  // arbitration stopped signal
  toolState.tool = j.tool;
  toolState.running = !!j.running;
  if (j.hint) toolState.hint = cleanHint(j.hint);
  if (j.running) {
    if (pendingPanel === j.tool) clearPendingPanel();  // first frame in: stop waiting
    toolStartErr = "";                      // the engine is live; clear any error
    toolState.data[j.tool] = j;
    scanRunning = false; updateScanUi();   // arbitration: detector stopped
    TOOL_RENDERERS[j.tool](j);
  }
  updateNavUi();
}
function cleanHint(h) {
  return String(h || "").replace(/ in Navigator/g, "")
    .replace(/\(demo\);? ?/g, "").replace(/detector stopped;? ?/g, "")
    .replace(/radio owned by [^;]+;? ?/g, "").replace(/tool stopped;? ?/g, "")
    .replace(/no tool running;? ?/g, "").trim();
}
function handleToolReply(j) {
  resolvePending(j);
  if (!j.ok) {
    toolState.hint = j.error || j.hint || "";
    // P2: a `tool start` refusal (low RAM, menu tool running, ...) stays visible
    // in the menu state line, not just the terminal log.
    if (j.cmd === "tool.start") { toolStartErr = j.error || "tool start failed"; clearPendingPanel(); }
    if (j.cmd === "tool.start" && currentTab === "Signal")
      sigRadio.setError("Couldn't start: " + (j.error || "tool start failed") + ".");
    if (j.cmd === "tool.set" && sigRadio.want) {
      sigRadio.fail(j.error || "not enough memory");
      send("tool status");                 // the panel may have stopped altogether
    }
    log("error: " + (j.error || "tool command failed"), "err");
    updateNavUi();
    return;
  }
  if (j.hint) toolState.hint = cleanHint(j.hint);
  if (TOOLS[j.tool]) toolState.tool = j.tool;
  if (typeof j.running === "boolean") {
    toolState.running = j.running;
    // The board confirms a stop with this reply only, never with an event.
    if (sigRunning && !(j.tool === "signal" && j.running)) {
      sigRunning = false; sigRadio.report(null); updateSignalUi(); renderSignal();
    }
    if (j.running) { scanRunning = false; updateScanUi(); }
  }
  if (j.tool === "sdr" && typeof j.freqMHz === "number")
    $("sdrFreq").textContent = j.freqMHz.toFixed(2) + " MHz";
  updateNavUi();
}

// ---- Crack tab: AP scan, capture, .hc22000 export, quick check ----
// Protocol (docs/DETECTOR.md): crack scan|start <bssid> <channel>
// <deauth on|off> [b64ssid]|stop|status|deauth on|off|export. The firmware
// captures M1/M2/PMKID; the page formats the hashcat line, downloads it and
// runs a WebCrypto quick check for trivial passwords (real cracking = PC).
const DEMO_APS = [
  { ssid:"HomeWiFi", bssid:"AA:BB:CC:DD:EE:01", rssi:-42, channel:6, auth:"wpa2" },
  { ssid:"CoffeeShop", bssid:"AA:BB:CC:DD:EE:03", rssi:-67, channel:11, auth:"wpa2" },
  { ssid:"Neighbor", bssid:"AA:BB:CC:DD:EE:04", rssi:-78, channel:1, auth:"wpa/wpa2" },
];
// Real M2 handshake for SSID "HomeWiFi" / password "sunshine" (verified
// PBKDF2 + HMAC-SHA1), so demo export and quick check are honest.
const DEMO_HC22000 = "WPA*02*abfd39b4d8d5c1256addfe48e568f7b7*aabbccddee01*aabbccddee02*486f6d6557694669*000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f*0203005f02010a00100000000000000001202122232425262728292a2b2c2d2e2f303132333435363738393a3b3c3d3e3f0000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000*02";
const CRACK_COMMON_PASSWORDS = [
  "12345678", "password", "123456789", "1234567890", "qwerty123",
  "password1", "11111111", "00000000", "admin123", "iloveyou",
  "sunshine", "princess", "dragon12", "football", "baseball",
  "abc12345", "password123", "letmein1", "qwertyuiop", "welcome1",
];
let crackTarget = null, crackRunning = false, crackLine = "", crackFilename = "handshake.hc22000";
let crackWordRunning = false, crackWordCancel = false;
function crackSetStatus(text) { $("crackStatus").textContent = text; }
function crackFileName() {
  if (crackFilename) return crackFilename;
  const b = crackTarget ? crackTarget.bssid.replace(/:/g, "").toLowerCase() : "capture";
  const s = (crackTarget && crackTarget.ssid ? crackTarget.ssid : "HIDDEN").replace(/[^\w.-]+/g, "_");
  return "HS_" + b + "_" + s + ".hc22000";
}
function updateCrackCmd() {
  const f = crackFileName();
  $("crackCmd").textContent =
    "hashcat -m 22000 " + f + " rockyou.txt\n" +
    "hashcat -m 22000 " + f + " rockyou.txt -r rules/best64.rule\n" +
    "hashcat -m 22000 " + f + " -a 3 ?d?d?d?d?d?d?d?d\n" +
    "hashcat -m 22000 " + f + " --show";
}
function updateCrackUi() {
  const connected = connectedNow();
  $("crackScan").disabled = !connected;
  $("crackStart").disabled = !connected || !crackTarget || crackRunning;
  $("crackStop").disabled = !connected || !crackRunning;
  $("crackExport").disabled = !crackLine;
  $("crackCheck").disabled = !crackLine;
  $("crackRunWordlist").disabled = !crackLine || crackWordRunning;
  $("crackStopWordlist").disabled = !crackWordRunning;
  setPressed($("crackRunWordlist"), crackWordRunning);
  $("crackDeauth").disabled = !connected;
  setPressed($("crackStart"), crackRunning);
  setPressed($("crackStop"), false);
  setClass($("crackDeauthLabel"), "toggle-on", $("crackDeauth").checked);
  $("crackStart").textContent = crackRunning ? "● Capturing" : "▶ Start capture";
  $("crackTarget").textContent = crackTarget
    ? "Target: " + (crackTarget.ssid || "(hidden)") + " · " + crackTarget.bssid +
      " · ch " + crackTarget.channel + " · " + (crackTarget.auth || "?")
    : "No target selected.";
}
function renderCrackAps(aps) {
  const box = $("crackApList");
  box.innerHTML = "";
  if (!aps.length) {
    const div = document.createElement("div");
    div.className = "status"; div.textContent = "No APs found.";
    box.appendChild(div);
    return;
  }
  for (const ap of aps) {
    const btn = document.createElement("button");
    btn._bssid = ap.bssid;
    // Keep the chosen AP highlighted (green cursor) across re-renders, not
    // just while pressed: selection must stay visible once tapped.
    btn.className = "menuitem" + (crackTarget && crackTarget.bssid === ap.bssid ? " cursor" : "");
    btn.textContent = (ap.ssid || "(hidden)") + " · " + ap.bssid + " · " +
      ap.rssi + " dBm · ch " + ap.channel + " · " + ap.auth;
    btn.setAttribute("data-tip", "Use " + (ap.ssid || "this hidden AP") + " (" +
      ap.bssid + ", ch " + ap.channel + ") as the capture target.");
    btn.onclick = () => {
      crackTarget = ap;
      for (const b of box.children)
        if (b.tagName === "button")
          b.className = "menuitem" + (b._bssid === ap.bssid ? " cursor" : "");
      updateCrackUi();
    };
    box.appendChild(btn);
  }
}
function renderCrackStats(j) {
  const rows = [["Beacons", j.beacons], ["Data frames", j.data], ["EAPOL", j.eapol],
    ["M1", j.m1 ? "yes" : "no"], ["M2", j.m2 ? "yes" : "no"],
    ["PMKID", j.pmkid ? "yes" : "no"],
    ["Handshake", j.handshake ? "ready" : "waiting"], ["Deauth sent", j.deauthSent]];
  const box = $("crackStats");
  box.innerHTML = "";
  for (const [label, value] of rows) {
    const div = document.createElement("div");
    div.className = "stat";
    const b = document.createElement("b");
    b.textContent = value === undefined || value === null ? "—" : String(value);
    const span = document.createElement("span");
    span.textContent = label;
    div.appendChild(b); div.appendChild(span);
    box.appendChild(div);
  }
}
function renderCrack(j) {
  if (typeof j.running === "boolean") crackRunning = j.running;
  if (j.beacons !== undefined) renderCrackStats(j);
  const hadLine = !!crackLine;
  if (j.hash !== undefined) crackLine = j.hash || "";
  if (!hadLine && crackLine) {
    $("crackHashText").value = crackLine;
    $("crackCheckResult").textContent = "Capture ready: run the quick check or export.";
  }
  const state = [];
  if (typeof j.running === "boolean") state.push(j.running ? "capturing on ch " + j.channel : "stopped");
  if (typeof j.deauth === "boolean") state.push("deauth " + (j.deauth ? "ON" : "off"));
  if (j.handshake) state.push("handshake ready");
  else if (j.pmkid) state.push("PMKID ready");
  // Diagnose a stalled capture using the data-frame counter.
  if (j.running && !j.handshake && !j.pmkid && typeof j.data === "number") {
    if (j.beacons > 0 && j.data === 0)
      state.push("⚠ no 2.4 GHz client data — clients likely on 5 GHz (this board is 2.4 GHz-only) or none; no handshake possible");
    else if (j.data > 0 && j.eapol === 0)
      state.push("client data seen but no EAPOL — AP may use PMF/802.11w (deauth ignored); force/await a real reconnect");
  }
  crackSetStatus(state.join(" · ") || "Idle.");
  updateCrackUi();
}
function handleCrackReply(j) {
  resolvePending(j);
  if (!j.ok) {
    crackSetStatus(j.error || "crack command failed");
    log("error: " + (j.error || "crack command failed"), "err");
    return;
  }
  if (j.cmd === "crack.scan") {
    renderCrackAps(Array.isArray(j.aps) ? j.aps : []);
    $("crackScanStatus").textContent = (j.count || 0) + " APs";
    send("detector status");   // scanning stops the detector; refresh its UI
    return;
  }
  if (j.cmd === "crack.start") {
    crackRunning = true;
    crackFilename = "";
    if (crackTarget) crackTarget = { ...crackTarget, ssid: j.ssid || crackTarget.ssid,
      channel: j.channel || crackTarget.channel };
    $("crackCheckResult").textContent = "Waiting for a handshake…";
    updateCrackCmd();
  }
  if (j.cmd === "crack.stop") { crackRunning = false; send("crack status"); }
  if (j.cmd === "crack.export" && j.hash) {
    crackLine = j.hash;
    crackFilename = j.filename || crackFilename;
    $("crackHashText").value = crackLine;
    $("crackCheckResult").textContent = "Exported " + crackFilename + ".";
    updateCrackCmd();
    download(crackFilename, crackLine + "\n", "text/plain");
  }
  if (j.cmd === "crack.deauth") {
    $("crackDeauth").checked = !!j.deauth;
  }
  renderCrack(j);
}

// Quick check: .hc22000 -> PBKDF2(SSID) -> PTK/MIC (or PMKID) via WebCrypto.
function crackBytesHex(bytes) {
  return [...bytes].map(v => v.toString(16).padStart(2, "0")).join("");
}
function crackHexBytes(hex) {
  const clean = String(hex || "");
  if (clean.length % 2 || /[^0-9a-fA-F]/.test(clean)) throw new Error("bad hex");
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  return out;
}
function crackMinMax(a, b) {
  for (let i = 0; i < Math.min(a.length, b.length); i++)
    if (a[i] !== b[i]) return a[i] < b[i] ? [a, b] : [b, a];
  return a.length <= b.length ? [a, b] : [b, a];
}
function parseHc22000(line) {
  const f = String(line || "").trim().split("*");
  if (f.length < 6 || f[0] !== "WPA") return null;
  try {
    if (f[1] === "02" && f.length >= 8 && f[7].length)
      return { kind: "eapol", mic: f[2].toLowerCase(), ap: crackHexBytes(f[3]),
        sta: crackHexBytes(f[4]), ssid: f[5], anonce: crackHexBytes(f[6]),
        eapol: crackHexBytes(f[7]) };
    if (f[1] === "01" && f.length >= 6 && f[2].length)
      return { kind: "pmkid", pmkid: f[2].toLowerCase(), ap: crackHexBytes(f[3]),
        sta: crackHexBytes(f[4]), ssid: f[5] };
  } catch { return null; }
  return null;
}
async function crackPmk(pw, salt) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(pw),
    "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt, iterations: 4096, hash: "SHA-1" }, key, 256);
  return new Uint8Array(bits);
}
async function crackHmac(keyBytes, data) {
  const key = await crypto.subtle.importKey("raw", keyBytes,
    { name: "HMAC", hash: "SHA-1" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, data));
}
function crackPtkMsg(c) {
  const snonce = c.eapol.slice(17, 49);   // key nonce inside the EAPOL frame
  const [ap, sta] = crackMinMax(c.ap, c.sta);
  const [an, sn] = crackMinMax(c.anonce, snonce);
  const label = new TextEncoder().encode("Pairwise key expansion");
  const out = new Uint8Array(label.length + 1 + 12 + 64 + 1);
  out.set(label, 0);
  out.set(ap, label.length + 1);
  out.set(sta, label.length + 7);
  out.set(an, label.length + 13);
  out.set(sn, label.length + 45);
  return out;   // trailing 0x00 separator is already zero
}
async function crackTryPassword(c, pw) {
  const pmk = await crackPmk(pw, crackHexBytes(c.ssid));
  if (c.kind === "pmkid") {
    const data = new Uint8Array(5 + 12);
    data.set(new TextEncoder().encode("PMKID"), 0);
    data.set(c.ap, 5); data.set(c.sta, 11);
    const mac = await crackHmac(pmk, data);
    return crackBytesHex(mac.slice(0, 16)) === c.pmkid;
  }
  const ptk = await crackHmac(pmk, crackPtkMsg(c));   // PRF-512 block 0
  const mic = await crackHmac(ptk.slice(0, 16), c.eapol);
  return crackBytesHex(mic.slice(0, 16)) === c.mic;
}
$("crackScan").onclick = () => send("crack scan");
$("crackStart").onclick = () => {
  if (!crackTarget) return;
  send("crack start " + crackTarget.bssid + " " + (crackTarget.channel || 1) + " " +
    ($("crackDeauth").checked ? "on" : "off") + " " + b64enc(crackTarget.ssid || ""));
};
$("crackStop").onclick = () => send("crack stop");
$("crackExport").onclick = () => send("crack export");
$("crackDeauth").onchange = () => {
  updateCrackUi();
  if (crackRunning) send("crack deauth " + ($("crackDeauth").checked ? "on" : "off"));
};
$("crackCopyCmd").onclick = async () => {
  try {
    if (!navigator.clipboard) throw new Error("clipboard unavailable");
    await navigator.clipboard.writeText($("crackCmd").textContent);
    $("crackCopyStatus").textContent = "copied";
  } catch {
    $("crackCopyStatus").textContent = "select the command text and copy manually";
  }
};
$("crackCheck").onclick = async () => {
  const out = $("crackCheckResult");
  const c = parseHc22000(crackLine);
  if (!c) { out.textContent = "Capture a handshake first."; return; }
  if (!(typeof crypto !== "undefined" && crypto.subtle)) {
    out.textContent = "WebCrypto unavailable (needs HTTPS).";
    return;
  }
  const extra = $("crackPw").value.trim();
  const list = extra && !CRACK_COMMON_PASSWORDS.includes(extra)
    ? [extra, ...CRACK_COMMON_PASSWORDS] : CRACK_COMMON_PASSWORDS;
  for (let i = 0; i < list.length; i++) {
    out.textContent = "checking " + (i + 1) + "/" + list.length + "…";
    let hit = false;
    try { hit = await crackTryPassword(c, list[i]); }
    catch (e) { out.textContent = "check failed: " + e.message; return; }
    if (hit) { out.textContent = '✔ "' + list[i] + '" matches the capture!'; return; }
  }
  out.textContent = "✘ No common password matched. Try a wordlist below, or export the .hc22000 for hashcat.";
};
// Wordlist (dictionary) attack: same WebCrypto PMK/PTK/MIC check as the
// quick check, over a user-supplied wordlist file (streamed line-by-line,
// so the whole file never has to fit in memory) or a pasted list -- so any
// device can crack without a PC. Only 8..63-char lines (valid WPA PSKs) are
// tried; progress updates ~20x and yields so the UI stays live and Stop works.
async function* crackCandidates() {
  const paste = $("crackWordPaste").value || "";
  if (paste.trim()) {
    for (const line of paste.split(/\r?\n/)) {
      const w = line.replace(/\r$/, "");
      if (w.length >= 8 && w.length <= 63) yield w;
    }
    return;
  }
  const f = $("crackWordlist").files && $("crackWordlist").files[0];
  if (!f) return;
  const reader = f.stream().getReader();
  const dec = new TextDecoder();
  let buf = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let nl;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const w = buf.slice(0, nl).replace(/\r$/, "");
      buf = buf.slice(nl + 1);
      if (w.length >= 8 && w.length <= 63) yield w;
    }
  }
  const last = (buf + dec.decode()).replace(/\r$/, "");
  if (last.length >= 8 && last.length <= 63) yield last;
}
async function crackRunWordlistAttack() {
  if (crackWordRunning) return;
  const out = $("crackWordProgress");
  const c = parseHc22000(crackLine);
  if (!c) { out.textContent = "Capture a handshake first."; return; }
  if (!(typeof crypto !== "undefined" && crypto.subtle)) {
    out.textContent = "WebCrypto unavailable (needs HTTPS)."; return;
  }
  if (!($("crackWordPaste").value || "").trim() &&
      !($("crackWordlist").files && $("crackWordlist").files[0])) {
    out.textContent = "Pick a wordlist file or paste candidates first."; return;
  }
  crackWordRunning = true; crackWordCancel = false; updateCrackUi();
  const t0 = Date.now();
  let tried = 0, found = null;
  try {
    for await (const pw of crackCandidates()) {
      if (crackWordCancel) break;
      let hit = false;
      try { hit = await crackTryPassword(c, pw); }
      catch (e) { out.textContent = "check failed: " + e.message; return; }
      tried++;
      if (hit) { found = pw; break; }
      if (tried % 20 === 0) {
        const rate = tried / Math.max(0.001, (Date.now() - t0) / 1000);
        out.textContent = "tried " + tried + " · " + rate.toFixed(0) + "/s…";
        await new Promise(r => setTimeout(r, 0)); // repaint + let Stop land
      }
    }
    if (found !== null) {
      out.textContent = '✔ FOUND after ' + tried + ': "' + found + '"';
      $("crackCheckResult").textContent = out.textContent;
    } else if (crackWordCancel) {
      out.textContent = "Stopped after " + tried + " candidates.";
    } else if (tried === 0) {
      out.textContent = "No 8–63 char candidates in that wordlist.";
    } else {
      out.textContent = "✘ Not found in " + tried + " candidates.";
    }
  } finally {
    crackWordRunning = false; updateCrackUi();
  }
}
$("crackRunWordlist").onclick = crackRunWordlistAttack;
$("crackStopWordlist").onclick = () => { crackWordCancel = true; };
$("crackWordlist").onchange = () => updateCrackUi();
updateCrackCmd();

// ---- Files ----
let fsCwd = "/";
let editorFile = null; // {fs, path}
const fsName = () => $("fsSelect").value;
function fsJoin(dir, name) { return (dir === "/" ? "" : dir) + "/" + name; }
async function fsList() {
  if (!connectedNow()) return;
  $("fsPath").textContent = fsCwd;
  try {
    const j = await request("files list " + fsName() + " " + b64enc(fsCwd), "files.list");
    if (!j.ok) { $("fsStatus").textContent = j.error; renderFsRows([]); return; }
    $("fsStatus").textContent = j.entries.length + " entries" + (j.truncated ? " (truncated)" : "");
    renderFsRows(j.entries);
  } catch (e) { $("fsStatus").textContent = e.message; }
}
function renderFsRows(entries) {
  const tb = $("fsRows");
  tb.innerHTML = "";
  if (!entries.length) {
    tb.innerHTML = '<tr><td colspan="3" class="status">Empty.</td></tr>';
    return;
  }
  const sorted = [...entries].sort((a,b) => (b.dir - a.dir) || a.name.localeCompare(b.name));
  for (const e of sorted) {
    const tr = document.createElement("tr");
    tr.innerHTML = "<td></td><td></td><td></td>";
    const nameBtn = document.createElement("button");
    nameBtn.textContent = (e.dir ? "📁 " : "📄 ") + e.name;
    nameBtn.setAttribute("data-tip", e.dir ? "Open folder " + e.name + "." : "Open " + e.name + " in the editor.");
    nameBtn.onclick = () => {
      if (e.dir) { fsCwd = fsJoin(fsCwd, e.name); fsList(); }
      else fsEdit(fsJoin(fsCwd, e.name));
    };
    tr.children[0].appendChild(nameBtn);
    tr.children[1].textContent = e.dir ? "—" : e.size + " B";
    const acts = tr.children[2];
    const mk = (label, fn, tip) => { const b = document.createElement("button"); b.textContent = label;
      b.setAttribute("data-tip", tip); b.onclick = fn; acts.appendChild(b); };
    if (!e.dir) {
      mk("Edit", () => fsEdit(fsJoin(fsCwd, e.name)), "Open this file in the editor below.");
      mk("Download", () => fsDownload(fsJoin(fsCwd, e.name)), "Download this file to this phone/PC (up to 4 MB).");
    }
    mk("Rename", async () => {
      const nn = prompt("New name for " + e.name, e.name);
      if (!nn) return;
      const j = await request("files rename " + fsName() + " " + b64enc(fsJoin(fsCwd, e.name)) +
        " " + b64enc(fsJoin(fsCwd, nn)), "files.rename");
      $("fsStatus").textContent = j.ok ? "renamed" : j.error;
      fsList();
    }, "Rename this " + (e.dir ? "folder" : "file") + " on the board.");
    mk("Delete", async () => {
      if (!confirm("Delete " + e.name + (e.dir ? " and everything in it" : "") + "?")) return;
      const j = await request("files delete " + fsName() + " " + b64enc(fsJoin(fsCwd, e.name)), "files.delete");
      $("fsStatus").textContent = j.ok ? "deleted" : j.error;
      fsList();
    }, "Delete this " + (e.dir ? "folder and its contents" : "file") + " from the board (asks first).");
    tb.appendChild(tr);
  }
}
async function fsReadAll(path, cap) {
  const chunks = [];
  let offset = 0, size = 0;
  for (;;) {
    const j = await request("files read " + fsName() + " " + b64enc(path) + " " + offset + " 384", "files.read");
    if (!j.ok) throw new Error(j.error);
    size = j.size;
    if (size > cap) throw new Error("file is " + size + " B, cap here is " + cap + " B");
    const data = b64decodeBytes(j.data || "");
    chunks.push(data);
    offset += data.length;
    if (j.eof || data.length === 0) break;
  }
  const out = new Uint8Array(offset);
  let pos = 0;
  for (const c of chunks) { out.set(c, pos); pos += c.length; }
  return out;
}
async function fsDownload(path) {
  try {
    $("fsStatus").textContent = "downloading " + path + "…";
    const data = await fsReadAll(path, 4 * 1024 * 1024);
    download(path.split("/").pop() || "file", data, "application/octet-stream");
    $("fsStatus").textContent = "downloaded " + data.length + " B";
  } catch (e) { $("fsStatus").textContent = e.message; }
}
async function fsEdit(path) {
  try {
    const data = await fsReadAll(path, 256 * 1024);
    editorFile = { fs: fsName(), path };
    $("editorPath").textContent = fsName() + ":" + path + " (" + data.length + " B)";
    $("editor").value = new TextDecoder().decode(data);
    $("editor").disabled = false;
    $("editorSave").disabled = false;
    $("editorStatus").textContent = "";
  } catch (e) { $("editorStatus").textContent = e.message; }
}
async function fsWriteAll(fs, path, bytes) {
  let j = await request("files write_begin " + fs + " " + b64enc(path) + " " + bytes.length, "files.write_begin");
  if (!j.ok) throw new Error(j.error);
  try {
    for (let off = 0; off < bytes.length; off += 384) {
      j = await request("files write_chunk " + b64encodeBytes(bytes.subarray(off, off + 384)), "files.write_chunk");
      if (!j.ok) throw new Error(j.error);
    }
    j = await request("files write_end", "files.write_end");
    if (!j.ok) throw new Error(j.error);
  } catch (e) {
    await request("files write_abort", "files.write_abort").catch(() => {});
    throw e;
  }
}
$("editorSave").onclick = async () => {
  if (!editorFile) return;
  try {
    $("editorStatus").textContent = "saving…";
    await fsWriteAll(editorFile.fs, editorFile.path, new TextEncoder().encode($("editor").value));
    $("editorStatus").textContent = "saved";
    fsList();
  } catch (e) { $("editorStatus").textContent = e.message; }
};
$("fsRefresh").onclick = fsList;
$("fsSelect").onchange = () => { updateSelectUi(); fsCwd = "/"; fsList(); };
$("fsUp").onclick = () => {
  if (fsCwd !== "/") fsCwd = fsCwd.slice(0, fsCwd.lastIndexOf("/")) || "/";
  fsList();
};
$("fsMkdir").onclick = async () => {
  const name = $("fsNewName").value.trim();
  if (!name) return;
  const j = await request("files mkdir " + fsName() + " " + b64enc(fsJoin(fsCwd, name)), "files.mkdir");
  $("fsStatus").textContent = j.ok ? "created" : j.error;
  $("fsNewName").value = "";
  fsList();
};
$("fsUpload").onchange = async e => {
  const f = e.target.files && e.target.files[0];
  if (!f) return;
  try {
    $("fsStatus").textContent = "uploading " + f.name + "…";
    const bytes = new Uint8Array(await f.arrayBuffer());
    await fsWriteAll(fsName(), fsJoin(fsCwd, f.name), bytes);
    $("fsStatus").textContent = "uploaded " + bytes.length + " B";
    fsList();
  } catch (err) { $("fsStatus").textContent = err.message; }
};

// ---- System + settings ----
function fmtBytes(n) {
  if (n === undefined || n === null) return "—";
  const u = ["B","KB","MB","GB"]; let i = 0;
  while (n >= 1024 && i < 3) { n /= 1024; i++; }
  return n.toFixed(i ? 1 : 0) + " " + u[i];
}
function renderSys(j) {
  const rows = [
    ["Version", j.version + " (" + j.commit + ")"], ["Device", j.device],
    ["Chip", j.chip + " rev " + j.chipRev + ", " + j.cores + " cores @ " + j.cpuMHz + " MHz"],
    ["Flash", fmtBytes(j.flash)],
    ["Heap", fmtBytes(j.heapFree) + " free / " + fmtBytes(j.heapTotal)],
    ["PSRAM", fmtBytes(j.psramFree) + " free / " + fmtBytes(j.psramTotal)],
    // P7 (RC-MEM): BLE tools need a >48 KiB DMA-capable block; it fragments
    // down after a few BLE tool cycles. Flag when it nears the gate so the
    // "BLE stopped working" state is visible and the fix (reboot) is obvious.
    ["Largest DMA block", fmtBytes(j.dmaLargest) +
      (j.dmaLargest < 50176 ? "  ⚠ low — BLE tools may fail; reboot to restore" : "")],
    ["Uptime", Math.floor(j.uptimeMs / 1000) + " s"],
    ["Last restart", j.resetReason || "—"],
    ["Battery", j.battery === null ? "no gauge on this board" : j.battery + "%"],
    ["LittleFS", fmtBytes(j.littlefs.used) + " / " + fmtBytes(j.littlefs.total)],
    ["SD", j.sd.mounted ? fmtBytes(j.sd.used) + " / " + fmtBytes(j.sd.total) : "not mounted"],
    ["WiFi", j.wifi.mode + (j.wifi.ssid ? " · " + j.wifi.ssid : "") +
      (j.wifi.ip ? " · " + j.wifi.ip : "") + (j.wifi.rssi ? " · " + j.wifi.rssi + " dBm" : "")],
    ["MAC", j.wifi.mac],
    ["Detector", j.detector.running ? "scanning (" + j.detector.mode + ", ch " + j.detector.channel + ")" : "stopped"],
    ["AP config page (WebUI)", j.webui ? "running" : "off"],
    ["BLE", j.ble ? "connected/active" : "off"],
    ["BLE API", j.bleApi ? "on" : "off"],
    ["Menu", j.menuActive ? "active" : j.running ? "tool running: " + j.running : "—"],
  ];
  const div = $("sysInfo");
  div.innerHTML = "";
  const table = document.createElement("table");
  for (const [k, v] of rows) {
    const tr = document.createElement("tr");
    tr.innerHTML = "<td></td><td></td>";
    tr.children[0].textContent = k;
    tr.children[1].textContent = v;
    table.appendChild(tr);
  }
  div.appendChild(table);
  $("sysStatus").textContent = "";
}
$("sysRefresh").onclick = () => send("sys info");
$("sysReboot").onclick = () => { if (confirm("Reboot the board?")) send("sys reboot"); };

const rgb565ToHex = v => {
  const r = ((v >> 11) & 31) * 255 / 31, g = ((v >> 5) & 63) * 255 / 63, b = (v & 31) * 255 / 31;
  return "#" + [r, g, b].map(x => Math.round(x).toString(16).padStart(2, "0")).join("");
};
const hexToRgb565 = hex => {
  const n = parseInt(hex.slice(1), 16);
  return (((n >> 16) & 255) >> 3 << 11) | (((n >> 8) & 255) >> 2 << 5) | ((n & 255) >> 3);
};
let cfgLoaded = null;
function renderCfg(j) {
  cfgLoaded = j;
  $("cfgBright").value = j.bright; $("cfgDimmer").value = j.dimmerSet;
  $("cfgTmz").value = j.tmz; $("cfgDst").value = String(j.dst);
  $("cfgClock24").value = String(j.clock24hr); $("cfgSound").value = String(j.soundEnabled === 1 || j.soundEnabled === true);
  $("cfgSoundVol").value = j.soundVolume;
  $("cfgWifiStart").value = String(j.wifiAtStartup === 1 || j.wifiAtStartup === true);
  const startupSel = $("cfgStartup");
  startupSel.innerHTML = "";
  for (const name of ["", ...(j.startupApps || ["WebUI","Clock","Sniffer","Wardriving"])]) {
    const o = document.createElement("option");
    o.value = name; o.textContent = name || "(main menu)";
    startupSel.appendChild(o);
  }
  startupSel.value = j.startupApp || "";
  $("cfgInstantBoot").value = String(!!j.instantBoot);
  $("cfgKeyboardLang").value = j.keyboardLang || "QWERTY";
  $("cfgNtp").value = String(j.automaticTimeUpdateViaNTP !== false);
  $("cfgBleName").value = j.bleName || "";
  $("cfgWifiMac").value = j.wifiMac || "";
  $("cfgEvilNames").value = (j.evilWifiNames || []).join(", ");
  $("cfgRfModule").value = String(j.rfModule ?? 0);
  $("cfgRfFreq").value = j.rfFreq ?? 433.92;
  $("cfgRfFixed").checked = !!j.rfFxdFreq;
  $("cfgRotation").value = String(j.rotation ?? 1);
  $("cfgBadLayout").value = j.badUSBBLEKeyboardLayout ?? 0;
  $("cfgBadDelay").value = j.badUSBBLEKeyDelay ?? 10;
  $("cfgBadOutput").value = String(j.badUSBBLEShowOutput !== false);
  // LED: fields only live when the board has an RGB LED.
  const led = j.led || {};
  $("ledState").textContent = j.hasLed ? "" : "No RGB LED on this board.";
  for (const id of ["cfgLedColor","cfgLedBright","cfgLedBlink","cfgLedEffect","cfgLedSpeed","cfgLedDir"])
    $(id).disabled = !j.hasLed || !connectedNow();
  if (j.hasLed) {
    $("cfgLedColor").value = "#" + (led.color >>> 0).toString(16).padStart(6, "0");
    $("cfgLedBright").value = led.bright; $("cfgLedBlink").value = String(!!led.blink);
    $("cfgLedEffect").value = String(led.effect); $("cfgLedSpeed").value = led.effectSpeed;
    $("cfgLedDir").value = String(led.effectDirection || 1);
  }
  // Hide/show main-menu apps (disabledMenus).
  const mt = $("menuToggles"); mt.innerHTML = "";
  for (const name of (j.menuItems || [])) {
    const label = document.createElement("label");
    label.className = "toggle";
    label.setAttribute("data-tip", "Show " + name + " in the board main menu.");
    const cb = document.createElement("input");
    cb.type = "checkbox"; cb.className = "menuToggle"; cb.value = name;
    cb.checked = !(j.disabledMenus || []).includes(name);
    cb.disabled = !connectedNow();
    label.appendChild(cb);
    label.appendChild(document.createTextNode(name));
    mt.appendChild(label);
  }
  renderPinFields(j.pins || {});
  $("cfgDev").value = String(j.devMode === 1 || j.devMode === true);
  $("cfgMenuStyle").value = String(j.mainMenuStyle);
  $("cfgTheme").value = j.themePath;
  $("cfgPri").value = rgb565ToHex(j.priColor);
  $("cfgSec").value = rgb565ToHex(j.secColor);
  $("cfgBg").value = rgb565ToHex(j.bgColor);
  $("apSsid").value = j.wifiAp.ssid;
  $("apPwd").value = j.wifiAp.pwd === "***" ? "" : j.wifiAp.pwd;
  $("webuiUser").value = j.webUI.user;
  $("webuiPwd").value = j.webUI.pwd === "***" ? "" : j.webUI.pwd;
  const wl = $("wifiList");
  wl.innerHTML = "";
  if (!j.wifi.length) wl.textContent = "No saved networks.";
  for (const w of j.wifi) {
    const row = document.createElement("div");
    row.className = "row";
    const span = document.createElement("span");
    span.textContent = w.ssid + "  ·  " + (w.pwd || "(open)");
    const btn = document.createElement("button");
    btn.textContent = "Remove";
    btn.setAttribute("data-tip", "Remove saved network " + w.ssid + " from the board.");
    btn.onclick = async () => {
      const r = await request("cfg wifi_remove " + b64enc(w.ssid), "cfg.wifi_remove");
      $("cfgStatus").textContent = r.ok ? "removed " + w.ssid : r.error;
      $("cfgLoad").click();
    };
    row.appendChild(span); row.appendChild(btn);
    wl.appendChild(row);
  }
  $("cfgStatus").textContent = "loaded" + (j.full ? " (passwords shown)" : " (passwords redacted)");
}
const PIN_BUSES = [["cc1101","CC1101"],["nrf24","NRF24"],["pn532","PN532"],
  ["sdcard","SD card"],["spi","SPI"],["i2c","I2C"],["uart","UART"],
  ["gps","GPS"],["badusb","BadUSB"]];
function renderPinFields(pins) {
  const box = $("pinFields"); box.innerHTML = "";
  const grid = document.createElement("div"); grid.className = "grid";
  const add = (key, label, value) => {
    const lab = document.createElement("label");
    lab.className = "field"; lab.textContent = label;
    lab.setAttribute("data-tip", "GPIO for " + label + " (-1 = unused). Applies on Save settings; reboot to take effect.");
    const inp = document.createElement("input");
    inp.type = "number"; inp.min = -1; inp.max = 48; inp.value = value;
    inp.className = "pinField"; inp.dataset.pinKey = key;
    inp.disabled = !connectedNow();
    inp.setAttribute("data-tip", lab.getAttribute("data-tip"));
    lab.appendChild(inp); grid.appendChild(lab);
  };
  for (const [bus, label] of PIN_BUSES) {
    const b = pins[bus] || {};
    for (const field of Object.keys(b)) add("pin_" + bus + "_" + field, label + " " + field, b[field]);
  }
  for (const [key, label] of [["pin_irtx","IR TX"],["pin_irrx","IR RX"],
      ["pin_rftx","RF TX"],["pin_rfrx","RF RX"],["pin_buzzer","Buzzer"],
      ["pin_ibutton","iButton"]]) {
    const src = { pin_irtx:"irTx", pin_irrx:"irRx", pin_rftx:"rfTx",
      pin_rfrx:"rfRx", pin_buzzer:"buzzer", pin_ibutton:"iButton" }[key];
    add(key, label, pins[src] ?? -1);
  }
  box.appendChild(grid);
}
$("bleApiToggle").onclick = async () => {
  // The board then answers over Bluetooth only, so this page cannot turn it off again.
  if ($("bleApiToggle").ariaPressed !== "true" &&
      !confirm("Turn on the BLE API? The board will only answer over Bluetooth, so this page " +
               "loses it until you unplug the board and plug it back in.")) return;
  const r = await request("sys bleapi toggle", "sys.bleapi");
  $("cfgStatus").textContent = r.ok ? "BLE API " + (r.bleApi ? "on" : "off") : r.error;
  setPressed($("bleApiToggle"), !!(r.ok && r.bleApi));
};
$("appStoreBtn").onclick = async () => {
  const r = await request("sys appstore", "sys.appstore");
  $("cfgStatus").textContent = r.ok ? "app store installed" : r.error;
};
$("serialUsbBtn").onclick = () => send("sys serial usb");
$("serialUartBtn").onclick = () => {
  if (confirm("Switch serial to UART? This page will stop hearing the board."))
    send("sys serial uart");
};
$("factoryResetBtn").onclick = () => {
  if (confirm("Factory reset? Config is backed up and the board restarts."))
    send("sys factory_reset");
};
$("powerSleep").onclick = () => send("sys power sleep");
$("powerDeepSleep").onclick = () => {
  if (confirm("Deep sleep until wake pin/reset?")) send("sys power deepsleep");
};
$("powerOff").onclick = () => {
  if (confirm("Power off the board?")) send("sys power off");
};
$("cfgFull").onchange = updateToggleUi;
$("cfgLoad").onclick = () => send("cfg get" + ($("cfgFull").checked ? " full" : ""));
$("cfgSave").onclick = async () => {
  const sets = [
    ["bright", $("cfgBright").value], ["dimmerSet", $("cfgDimmer").value],
    ["tmz", $("cfgTmz").value], ["dst", $("cfgDst").value],
    ["clock24hr", $("cfgClock24").value], ["soundEnabled", $("cfgSound").value],
    ["soundVolume", $("cfgSoundVol").value], ["wifiAtStartup", $("cfgWifiStart").value],
    ["startupApp", $("cfgStartup").value], ["devMode", $("cfgDev").value],
    ["mainMenuStyle", $("cfgMenuStyle").value], ["themePath", $("cfgTheme").value],
    ["instantBoot", $("cfgInstantBoot").value],
    ["keyboardLang", $("cfgKeyboardLang").value],
    ["automaticTimeUpdateViaNTP", $("cfgNtp").value],
    ["bleName", $("cfgBleName").value], ["rotation", $("cfgRotation").value],
    ["wifiMac", $("cfgWifiMac").value.trim()],
    ["evilWifiNames", $("cfgEvilNames").value.trim()],
    ["rfModule", $("cfgRfModule").value], ["rfFreq", $("cfgRfFreq").value],
    ["rfFxdFreq", $("cfgRfFixed").checked ? "1" : "0"],
    ["badUSBBLEKeyboardLayout", $("cfgBadLayout").value],
    ["badUSBBLEKeyDelay", $("cfgBadDelay").value],
    ["badUSBBLEShowOutput", $("cfgBadOutput").value],
    ["disabledMenus", [...document.querySelectorAll(".menuToggle")]
      .filter(cb => !cb.checked).map(cb => cb.value).join(",")],
  ];
  if (cfgLoaded && cfgLoaded.hasLed) sets.push(
    ["ledColor", String(parseInt($("cfgLedColor").value.slice(1), 16))],
    ["ledBright", $("cfgLedBright").value], ["ledBlinkEnabled", $("cfgLedBlink").value],
    ["ledEffect", $("cfgLedEffect").value], ["ledEffectSpeed", $("cfgLedSpeed").value],
    ["ledEffectDirection", $("cfgLedDir").value]);
  for (const inp of document.querySelectorAll(".pinField"))
    sets.push([inp.dataset.pinKey, inp.value]);
  try {
    for (const [k, v] of sets) {
      const r = await request("cfg set " + k + " " + b64enc(v), "cfg.set");
      if (!r.ok) throw new Error(k + ": " + r.error);
    }
    const r = await request("cfg colors " + hexToRgb565($("cfgPri").value) + " " +
      hexToRgb565($("cfgSec").value) + " " + hexToRgb565($("cfgBg").value), "cfg.colors");
    if (!r.ok) throw new Error(r.error);
    $("cfgStatus").textContent = "saved";
    $("cfgLoad").click();
  } catch (e) { $("cfgStatus").textContent = e.message; }
};
$("wifiAdd").onclick = async () => {
  const r = await request("cfg wifi_add " + b64enc($("wifiSsid").value) + " " + b64enc($("wifiPwd").value), "cfg.wifi_add");
  $("cfgStatus").textContent = r.ok ? "saved network" : r.error;
  if (r.ok) $("cfgLoad").click();
};
$("apSave").onclick = async () => {
  const r = await request("cfg ap " + b64enc($("apSsid").value) + " " + b64enc($("apPwd").value), "cfg.ap");
  $("cfgStatus").textContent = r.ok ? "AP creds saved" : r.error;
};
$("webuiSave").onclick = async () => {
  const r = await request("cfg webui " + b64enc($("webuiUser").value) + " " + b64enc($("webuiPwd").value), "cfg.webui");
  $("cfgStatus").textContent = r.ok ? "login saved" : r.error;
};

// ---- Terminal ----
const termHistory = [];
let termHistIdx = -1;
function termSubmit() {
  const v = $("termInput").value.trim();
  if (!v) return;
  termHistory.push(v);
  termHistIdx = termHistory.length;
  $("termInput").value = "";
  send(v);
}
$("termSend").onclick = termSubmit;
$("termInput").onkeydown = e => {
  if (e.key === "Enter") termSubmit();
  else if (e.key === "ArrowUp") {
    if (termHistIdx > 0) $("termInput").value = termHistory[--termHistIdx];
    e.preventDefault();
  } else if (e.key === "ArrowDown") {
    if (termHistIdx < termHistory.length - 1) $("termInput").value = termHistory[++termHistIdx];
    else { termHistIdx = termHistory.length; $("termInput").value = ""; }
    e.preventDefault();
  }
};
$("termClear").onclick = () => { logEl.innerHTML = ""; };

// ---- Terminal command reference (mirrored in commands.html; a
// conformance test keeps both copies and the firmware registrations
// in sync). Tap = insert into the input, never auto-run. ----
/*COMMAND_REFERENCE_START*/
const COMMAND_REFERENCE = [
 [
  "Detector (JSON replies)",
  [
   [
    "detector start",
    "Start WiFi+BLE detection scan; stops the AP config page."
   ],
   [
    "detector stop",
    "Stop scanning."
   ],
   [
    "detector status",
    "Scan state, channel, count, hunt target (default if omitted)."
   ],
   [
    "detector list",
    "All current detections as JSON."
   ],
   [
    "detector clear",
    "Clear the detection list."
   ],
   [
    "detector filter <high|med|low>",
    "Minimum confidence kept/shown."
   ],
   [
    "detector hunt <AA:BB:CC:DD:EE:FF|off>",
    "Track one MAC: live RSSI events. Starts scan if needed.",
    "detector hunt AA:BB:CC:DD:EE:FF"
   ],
   [
    "detector radio <wifi|ble>",
    "Which radio to run when both don't fit in memory. No effect while both are on.",
    "detector radio ble"
   ],
   [
    "detector stream <on|off>",
    "Unsolicited detect/lost/hunt JSON events on/off."
   ]
  ]
 ],
 [
  "Crack (JSON replies)",
  [
   [
    "crack scan",
    "Scan nearby APs (ssid/bssid/rssi/channel/auth JSON). Stops the detector scan."
   ],
   [
    "crack start <bssid> <channel> <deauth on|off> [b64ssid]",
    "Capture a target AP's M1/M2 handshake and PMKID. Deauth is off unless 'on'.",
    "crack start AA:BB:CC:DD:EE:01 6 off"
   ],
   [
    "crack stop",
    "Stop capturing (keeps the captured material for export)."
   ],
   [
    "crack status",
    "Capture state, counters, M1/M2/PMKID flags and the .hc22000 line."
   ],
   [
    "crack deauth <on|off>",
    "Toggle deauth bursts while a capture runs."
   ],
   [
    "crack export",
    "Return the .hc22000 line + filename (the page downloads it)."
   ]
  ]
 ],
 [
  "System / menu / tool panels (JSON replies)",
  [
   [
    "sys info",
    "Version, chip, heap/PSRAM, storage, WiFi, detector, menu state."
   ],
   [
    "sys reboot",
    "Restart the board."
   ],
   [
    "sys power <sleep|deepsleep|off>",
    "Sleep (wakes on sys info), deep sleep, or power off."
   ],
   [
    "sys bleapi <on|off|toggle>",
    "Toggle the BLE API."
   ],
   [
    "sys serial <usb|uart>",
    "Dev mode only. uart moves CLI off USB — this page goes silent."
   ],
   [
    "sys factory_reset",
    "Reset config + pins to defaults and restart."
   ],
   [
    "sys appstore",
    "Install/check the JS app store."
   ],
   [
    "menu get",
    "Current menu snapshot (title, items, cursor, seq) as JSON."
   ],
   [
    "menu up|down",
    "Move menu cursor one step.",
    "menu up"
   ],
   [
    "menu select [n [seq]]",
    "Select highlighted item, or item n (seq guards stale menus)."
   ],
   [
    "menu back",
    "Back exactly one level / exit tool to parent menu."
   ],
   [
    "menu home",
    "Unwind to the main menu."
   ],
   [
    "menu goto <n> [seq]",
    "Move cursor to item n without selecting."
   ],
   [
    "menu stream <on|off>",
    "Unsolicited menu-change JSON events on/off."
   ],
   [
    "tool status",
    "Which panel tool owns the radio, if any."
   ],
   [
    "tool start <sdr|channel|sniffer|evilportal|ble|signal> [wifi|ble]",
    "Arm/start a panel tool; stops the detector. wifi|ble: signal only, the radio to run if both don't fit.",
    "tool start channel"
   ],
   [
    "tool stop",
    "Stop the panel tool, free the radio."
   ],
   [
    "tool set <key> <value>",
    "Panel option, e.g. channel dwell/mode, sniffer channel, signal radio wifi|ble."
   ],
   [
    "screen get",
    "One tool-screen frame (base64 draw log) as JSON."
   ],
   [
    "screen stream <on|off>",
    "Stream tool-screen frames (max ~4 Hz, on change)."
   ]
  ]
 ],
 [
  "Files API (JSON replies, base64 paths)",
  [
   [
    "files list <littlefs|sd> <b64path>",
    "List a directory. Root '/' is Lw== .",
    "files list littlefs Lw=="
   ],
   [
    "files stat <littlefs|sd> <b64path>",
    "Exists/type/size for a path."
   ],
   [
    "files mkdir <littlefs|sd> <b64path>",
    "Create a directory. Refused while a tool runs."
   ],
   [
    "files delete <littlefs|sd> <b64path>",
    "Delete a file/directory. Refused while a tool runs."
   ],
   [
    "files rename <littlefs|sd> <b64old> <b64new>",
    "Rename/move. Refused while a tool runs."
   ],
   [
    "files read <littlefs|sd> <b64path> <offset> <len<=384>",
    "Read a chunk; data returns base64."
   ],
   [
    "files write <littlefs|sd> <b64path> <b64data<=384B>",
    "Write a whole small file. Refused while a tool runs."
   ],
   [
    "files write_begin <littlefs|sd> <b64path> <total>",
    "Start a chunked upload (max 4 MiB)."
   ],
   [
    "files write_chunk <b64data<=384B>",
    "Send the next upload chunk."
   ],
   [
    "files write_end",
    "Finish chunked upload."
   ],
   [
    "files write_abort",
    "Abort chunked upload and delete the partial file."
   ]
  ]
 ],
 [
  "Settings API (JSON replies, base64 values)",
  [
   [
    "cfg get [full]",
    "All settings as JSON. full reveals passwords."
   ],
   [
    "cfg set <key> <b64value>",
    "Set one setting key (see System tab for keys)."
   ],
   [
    "cfg wifi_list [full]",
    "Saved WiFi networks. full reveals passwords."
   ],
   [
    "cfg wifi_add <b64ssid> <b64pwd>",
    "Save a WiFi network."
   ],
   [
    "cfg wifi_remove <b64ssid>",
    "Forget a saved WiFi network."
   ],
   [
    "cfg ap <b64ssid> <b64pwd>",
    "Set AP SSID/password (password 8-63 chars)."
   ],
   [
    "cfg webui <b64user> <b64pwd>",
    "Set WebUI login."
   ],
   [
    "cfg colors <pri565> <sec565> <bg565>",
    "UI colors as RGB565 numbers."
   ],
   [
    "settings get|set|wifi_list|wifi_add|wifi_remove|ap|webui|colors ...",
    "Same JSON API as cfg (alias: set).",
    "settings get"
   ]
  ]
 ],
 [
  "General / info / power",
  [
   [
    "help",
    "Built-in command summary. Aliases: ?, halp."
   ],
   [
    "info",
    "Version, commit, SDK, MAC, WiFi/IP, device. Aliases: !, device_info."
   ],
   [
    "uptime",
    "Time since boot."
   ],
   [
    "date",
    "Current date/time."
   ],
   [
    "free",
    "Free heap (and PSRAM)."
   ],
   [
    "i2c",
    "Scan the I2C bus for modules."
   ],
   [
    "clock",
    "Print current time / show clock."
   ],
   [
    "tone [frequency] [duration_ms]",
    "Square-wave tone (buzzer). Alias: beep.",
    "tone 1000 200"
   ],
   [
    "power <off|reboot|sleep>",
    "Power management.",
    "power reboot"
   ],
   [
    "poweroff | reboot | sleep",
    "Same actions as top-level commands.",
    "reboot"
   ],
   [
    "settings [name] [value]",
    "Show all settings, one setting, or set it. Alias: set.",
    "settings"
   ],
   [
    "factory_reset",
    "Reset bruce.conf to defaults."
   ],
   [
    "optionsJSON",
    "Current menu options as JSON."
   ],
   [
    "display <start|stop|status|dump|info>",
    "Display draw-log control/dump (default: dump).",
    "display status"
   ],
   [
    "nav <next|prev|esc|up|down|select|nextpage|prevpage> [duration_ms]",
    "Inject a button press. Aliases: navigate, navigation.",
    "nav next"
   ],
   [
    "options [n]",
    "List menu options, or run option n. Alias: option.",
    "options"
   ],
   [
    "loader list",
    "List launchable apps/menus."
   ],
   [
    "loader open <appname>",
    "Launch an app/menu by name, e.g. loader open WiFi.",
    "loader open WiFi"
   ]
  ]
 ],
 [
  "WiFi / WebUI",
  [
   [
    "wifi on",
    "Join a known network, else start AP mode."
   ],
   [
    "wifi off",
    "Disconnect WiFi."
   ],
   [
    "wifi add <ssid> <password>",
    "Save a WiFi network."
   ],
   [
    "webui [-noAp]",
    "Start Bruce AP WebUI (radio). -noAp = station mode. ESC quits; detector stops."
   ],
   [
    "arp",
    "ARP-scan hosts on the joined network."
   ],
   [
    "listen",
    "Listen on the default TCP port (needs WiFi)."
   ],
   [
    "sniffer",
    "Legacy raw sniffer (blocking). Prefer: tool start sniffer."
   ]
  ]
 ],
 [
  "Storage (classic, SD if present else LittleFS)",
  [
   [
    "ls [path]",
    "List files. Alias: dir.",
    "ls /"
   ],
   [
    "cat <path>",
    "Print a file. Alias: type."
   ],
   [
    "md5 <path>",
    "MD5 of a file."
   ],
   [
    "crc32 <path>",
    "CRC32 of a file."
   ],
   [
    "rm <path>",
    "Delete a file. Alias: del."
   ],
   [
    "md <path>",
    "Create directory. Alias: mkdir."
   ],
   [
    "rmdir <path>",
    "Remove directory."
   ],
   [
    "storage list [path]",
    "List files.",
    "storage list /"
   ],
   [
    "storage read <path>",
    "Print a file."
   ],
   [
    "storage remove <path>",
    "Delete a file."
   ],
   [
    "storage write <path> [size]",
    "Write file; payload follows over serial."
   ],
   [
    "storage ymodem <path>",
    "Receive a file via YModem (128-byte blocks)."
   ],
   [
    "storage rename <path> <newName>",
    "Rename a file."
   ],
   [
    "storage copy <path> <newName>",
    "Copy a file."
   ],
   [
    "storage mkdir <path>",
    "Create directory."
   ],
   [
    "storage rmdir <path>",
    "Remove directory."
   ],
   [
    "storage md5 <path>",
    "MD5 of a file."
   ],
   [
    "storage crc32 <path>",
    "CRC32 of a file."
   ],
   [
    "storage stat <path>",
    "File info."
   ],
   [
    "storage free <sd|littlefs>",
    "Total/used/free space.",
    "storage free littlefs"
   ]
  ]
 ],
 [
  "GPIO / wire buses",
  [
   [
    "gpio mode <pin> <mode>",
    "Set pin mode (0=input, 1=output; usable pins only)."
   ],
   [
    "gpio set <pin> <0|1>",
    "Drive a pin low/high."
   ],
   [
    "gpio read <pin>",
    "Read a pin level."
   ],
   [
    "wire uart begin [baud] [rx] [tx]",
    "Open UART (defaults from pin config)."
   ],
   [
    "wire uart send <text...>",
    "Send text over UART."
   ],
   [
    "wire uart read [timeout_ms]",
    "Read from UART."
   ],
   [
    "wire uart end",
    "Close UART."
   ],
   [
    "wire uart status",
    "UART state."
   ],
   [
    "wire i2c scan [sda] [scl]",
    "Scan I2C bus."
   ],
   [
    "wire i2c read <addr> <reg> [sda] [scl] [-sys]",
    "Read an I2C register. -sys = system bus."
   ],
   [
    "wire i2c write <addr> <reg> <value> [sda] [scl] [-sys]",
    "Write an I2C register. -sys = system bus."
   ],
   [
    "wire spi begin [sck] [miso] [mosi] [cs] [freq]",
    "Open SPI (defaults from pin config)."
   ],
   [
    "wire spi xfer <bytes>",
    "SPI transfer."
   ],
   [
    "wire spi flashid",
    "Read SPI flash ID."
   ],
   [
    "wire spi end",
    "Close SPI."
   ],
   [
    "wire jtag idcode [tck] [tms] [tdi] [tdo]",
    "Read JTAG IDCODE."
   ],
   [
    "wire cont test <pin_a> [pin_b]",
    "Continuity test (pin_b omitted = vs GND)."
   ]
  ]
 ],
 [
  "IR (needs IR hardware wired)",
  [
   [
    "ir rx [-raw]",
    "Receive/decode an IR signal to serial."
   ],
   [
    "ir tx <protocol> <address> <command>",
    "Send a decoded IR signal."
   ],
   [
    "ir tx_raw <frequency> <samples>",
    "Send raw IR timings."
   ],
   [
    "ir tx_from_file <path> [hideDefaultUI]",
    "Send an IR file from storage."
   ],
   [
    "ir tx_from_buffer",
    "Send IR file; payload follows over serial."
   ],
   [
    "IRSend <json>",
    "Tasmota-style IR JSON, e.g. IRSend {\"Protocol\":\"NEC\",\"Bits\":32,\"Data\":\"0x20DF10EF\"}.",
    "IRSend {\"Protocol\":\"NEC\",\"Bits\":32,\"Data\":\"0x20DF10EF\"}"
   ]
  ]
 ],
 [
  "RF / sub-GHz (needs CC1101 etc. wired)",
  [
   [
    "rf rx [frequency_hz] [-raw]",
    "Receive/decode RF. Alias: subghz rx.",
    "rf rx 433920000"
   ],
   [
    "rf tx [key] [frequency_hz] [te] [count]",
    "Transmit a decoded RF code. Alias: subghz tx."
   ],
   [
    "rf txp <protocol> [frequency_hz] [bits] [key] [te] [repeat]",
    "Transmit by protocol name."
   ],
   [
    "rf scan <start_hz> <stop_hz>",
    "Scan a frequency range."
   ],
   [
    "rf tx_from_file <path> [hideDefaultUI]",
    "Transmit a .sub file."
   ],
   [
    "rf tx_from_buffer",
    "Transmit .sub data; payload follows over serial."
   ],
   [
    "rf mfcodes add <entry>",
    "Add a manufacturer code entry."
   ],
   [
    "rf mfcodes list",
    "List manufacturer codes."
   ],
   [
    "rf mfcodes clear",
    "Clear manufacturer codes."
   ],
   [
    "rf keeloqtx <manufacturer> [frequency_hz] [button] [serial] [counter] [repeat]",
    "Transmit a KeeLoq code."
   ],
   [
    "RfSend <json>",
    "Tasmota-style RF JSON, e.g. RfSend {\"Data\":\"0x447503\",\"Bits\":24,\"Protocol\":1,\"Pulse\":174,\"Repeat\":10}.",
    "RfSend {\"Data\":\"0x447503\",\"Bits\":24,\"Protocol\":1,\"Pulse\":174,\"Repeat\":10}"
   ]
  ]
 ],
 [
  "RFID / NFC (needs PN532 etc. wired)",
  [
   [
    "rfid read [timeout_ms]",
    "Read a tag/card. Alias: nfc read.",
    "rfid read"
   ],
   [
    "rfid write [timeout_ms]",
    "Write to a tag/card."
   ],
   [
    "rfid clone [timeout_ms]",
    "Clone a tag/card."
   ],
   [
    "rfid emulate [t4t|felica] [url|text <value>]",
    "Emulate a tag (T4T can carry inline NDEF)."
   ],
   [
    "rfid erase",
    "Erase a tag/card."
   ],
   [
    "rfid info",
    "Reader/tag info."
   ],
   [
    "rfid save [filename] [format]",
    "Save last dump (defaults: rfid_dump, bruce)."
   ],
   [
    "rfid loadfile [path]",
    "Load a dump file."
   ],
   [
    "rfid ndef [url|text] [value...]",
    "Write an NDEF record."
   ],
   [
    "rfid reset",
    "Reset the RFID module."
   ],
   [
    "rfid autotest [mode] [timeout_ms]",
    "Reader self-test. Alias: test."
   ]
  ]
 ],
 [
  "BadUSB / JavaScript / crypto",
  [
   [
    "badusb run_from_file <script.txt>",
    "Type a Ducky script over USB HID. Alias: bu.",
    "badusb run_from_file /HelloWorld.txt"
   ],
   [
    "badusb run_from_buffer",
    "Type a Ducky script; payload follows over serial."
   ],
   [
    "js <path>",
    "Run a Bruce JS script file. Aliases: run, interpret, interpreter."
   ],
   [
    "js run_from_file <path>",
    "Run a Bruce JS script file."
   ],
   [
    "js run_from_buffer <size>",
    "Run JS; <size> bytes of script follow over serial."
   ],
   [
    "js exit",
    "Stop the JS interpreter."
   ],
   [
    "decrypt <path> <password>",
    "Decrypt a file and print plaintext."
   ],
   [
    "encrypt <path> <password>",
    "Encrypt a file."
   ],
   [
    "crypto decrypt_from_file <path> <password>",
    "Decrypt a file and print plaintext."
   ],
   [
    "crypto encrypt_to_file <path> <password>",
    "Encrypt a file to storage."
   ],
   [
    "crypto type_from_file <path> <password>",
    "Decrypt and type the plaintext over USB HID."
   ]
  ]
 ],
 [
  "Screen / sound",
  [
   [
    "screen brightness <0-255>",
    "Backlight/UI brightness. Aliases: screen br, screen bright."
   ],
   [
    "screen color rgb <r> <g> <b>",
    "UI main color (not saved)."
   ],
   [
    "screen color hex <RRGGBB>",
    "UI main color (not saved)."
   ]
  ]
 ]
];
/*COMMAND_REFERENCE_END*/
function cmdInsertText(entry) { return entry[2] || entry[0]; }
function renderCmdRef(filter) {
  const q = (filter || "").trim().toLowerCase();
  const list = $("cmdList");
  list.innerHTML = "";
  let shown = 0, total = 0;
  for (const [cat, entries] of COMMAND_REFERENCE) {
    const hits = entries.filter(e => !q ||
      (cat + " " + e[0] + " " + e[1]).toLowerCase().includes(q));
    total += entries.length;
    if (!hits.length) continue;
    const sec = document.createElement("details");
    sec.className = "cmdsec";
    sec.open = !!q; // filtering auto-expands matches; browsing starts collapsed
    const h = document.createElement("summary");
    h.className = "cmdcat";
    h.textContent = cat + " (" + hits.length + ")";
    h.dataset.tip = "Show or hide the " + cat + " commands.";
    sec.appendChild(h);
    list.appendChild(sec);
    for (const e of hits) {
      shown++;
      const b = document.createElement("button");
      b.className = "cmditem";
      b.dataset.insert = cmdInsertText(e);
      const code = document.createElement("code");
      code.textContent = e[0];
      const desc = document.createElement("span");
      desc.textContent = e[1];
      b.appendChild(code); b.appendChild(desc);
      b.onclick = () => {
        $("termInput").value = b.dataset.insert;
        for (const other of list.querySelectorAll(".cmditem"))
          other.className = "cmditem";
        b.className = "cmditem state-on";
        if ($("termInput").focus) $("termInput").focus();
      };
      sec.appendChild(b);
    }
  }
  $("cmdCount").textContent = q ? "(" + shown + " of " + total + ")" : "(" + total + ")";
}
renderCmdRef("");
$("cmdSearch").oninput = () => renderCmdRef($("cmdSearch").value);


// ---- incoming line routing ----
function handleLine(line) {
  let j;
  try { j = JSON.parse(line); } catch {
    log(line);
    // Menu tools say why they refused only on their own screen, which this board does
    // not have. Without this a refusal looks like a tap that did nothing.
    const err = /^ERR: (.+)/.exec(line);
    if (err) { toolStartErr = err[1].trim(); updateNavUi(); }
    return;
  }
  // Screen frames / panel events are big; log a summary, not the payload.
  if (j.ev === "screen" || j.cmd === "screen.get")
    log("[screen seq=" + j.seq + " " + j.w + "x" + j.h + " b64 " +
        String(j.data || "").length + " chars]");
  else if (j.ev === "tool")
    log("[tool " + j.tool + (j.running ? " running" : " stopped") + "]");
  else if (j.ev === "crack")
    log("[crack " + (j.running ? "capturing" : "stopped") +
        (j.handshake ? " handshake" : j.pmkid ? " pmkid" : "") + "]");
  else log(line);
  if (j.ev === "detect" || j.ev === "lost") {
    const key = j.mac + "|" + j.type;
    if (j.ev === "detect") { j._t = Date.now(); detections.set(key, j); }
    else detections.delete(key);
    recordHistory(j.ev, j);
    render();
  } else if (j.ev === "hunt") {
    const pct = Math.max(0, Math.min(100, (j.rssi + 100) / 70 * 100));
    $("huntfill").style.width = pct + "%";
    $("huntval").textContent = j.mac + "  " + j.rssi + " dBm";
    huntMacActive = String(j.mac).toUpperCase(); scanRunning = true; updateScanUi();
    if ($("huntBox")) $("huntBox").open = true;   // pop the hunt panel open while tracking
    if ($("huntSummary")) $("huntSummary").textContent = " · " + j.rssi + " dBm";
    lastHuntMs = Date.now();
    huntPoints.push({ t: Date.now(), rssi: j.rssi });
    while (huntPoints.length && Date.now() - huntPoints[0].t > 60000) huntPoints.shift();
    drawHuntGraph();
  } else if (j.ev === "menu") {
    renderMenu(j);
  } else if (j.ev === "screen") {
    handleScreen(j, false);
  } else if (j.ev === "tool") {
    handleToolEvent(j);
  } else if (j.ev === "crack") {
    renderCrack(j);
  } else if (j.cmd && j.cmd.startsWith("crack.")) {
    handleCrackReply(j);
  } else if (j.cmd === "screen.get") {
    resolvePending(j);
    handleScreen(j, true);   // explicit request: render even if seq repeats
  } else if (j.cmd && j.cmd.startsWith("screen.")) {
    resolvePending(j);
    if (!j.ok) { log("error: " + j.error, "err"); $("screenState").textContent = "screen: " + j.error; }
  } else if (j.cmd && j.cmd.startsWith("tool.")) {
    handleToolReply(j);
  } else if (Array.isArray(j.detections)) {
    detections.clear();
    for (const d of j.detections) { d._t = Date.now() - (d.ageMs||0); detections.set(d.mac+"|"+d.type, d); }
    render();
  } else if (j.cmd === "sys.info") {
    resolvePending(j);
    if (j.ok) { renderSys(j);
      if (j.detector) { scanRunning = !!j.detector.running; updateScanUi(); }
      setPressed($("bleApiToggle"), !!j.bleApi);
    } else $("sysStatus").textContent = j.error;
  } else if (j.cmd === "cfg.get") {
    resolvePending(j);
    if (j.ok) renderCfg(j); else $("cfgStatus").textContent = j.error;
  } else if (typeof j.seq === "number" && Array.isArray(j.options)) {
    renderMenu(j); // menu get reply
  } else if (j.cmd && /^(files|cfg|menu|sys)\./.test(j.cmd)) {
    resolvePending(j);
    if (!j.ok) {
      log("error: " + j.error, "err");
      if (j.cmd.startsWith("menu.")) {
        // P3 (RC-C): a tap on a reshaping menu is rejected with a stale seq.
        // Remember the label so the next fresh snapshot re-issues it once,
        // instead of silently dropping the tap (the "many clicks" symptom).
        if (j.cmd === "menu.select" && lastSelect && /stale seq/i.test(j.error || ""))
          selectRetry = lastSelect.label;
        send("menu get"); // resync after a rejected nav
      }
    } else if (j.cmd.startsWith("menu.")) {
      // Navigation (select/back/home/goto) is reported by the menu event
      // stream once the board finishes switching. Firing `menu get` here
      // races that switch: the nav reply is sent BEFORE loopTask changes
      // menus, so the get can read the pre-switch menu and land AFTER the
      // stream's fresh one, overwriting it (stuck on the old/native view).
      // So only refresh the detector after a nav; other menu commands
      // (e.g. menu.stream) still pull a snapshot.
      if (/^menu\.(select|back|home|goto)$/.test(j.cmd)) send("detector status");
      else send("menu get");
    }
  } else if ("ok" in j) {
    // detector ok replies carry no state; refresh status so UI never goes stale.
    if (!j.ok && j.error) log("error: " + j.error, "err");
    if (!j.ok && j.cmd === "start")
      detRadio.setError("Couldn't start: the board is out of radio memory. Reboot it from the System tab, then try again.");
    if (!j.ok && j.cmd === "radio") detRadio.fail(j.error || "not enough memory");
    else if (!j.ok && /^detector start\|/.test(j.error || ""))
      detRadio.fail("this firmware is too old, update it in the Flash tab");
    send("detector status");
  } else if ("running" in j) {
    if (["high","med","low"].includes(j.filter)) $("filter").value = j.filter;
    if (typeof j.reportNetworks === "boolean" || typeof j.reportComputers === "boolean") {
      if (typeof j.reportNetworks === "boolean") setReportChip("Networks", j.reportNetworks);
      if (typeof j.reportComputers === "boolean") setReportChip("Computers", j.reportComputers);
      render();
    }
    scanRunning = !!j.running;
    huntMacActive = j.hunting && j.huntMac ? String(j.huntMac).toUpperCase() : null;
    updateScanUi(); updateSelectUi(); detRadio.report(j.radio);
  }
}

// ---------- Demo mode: in-page simulated board ----------
// Speaks the exact firmware JSON-lines protocol (detector + sys/menu/
// files/cfg shapes mirrored by tests/sim/simulator.py) and feeds every
// line through handleLine(), so all tabs are testable with no hardware:
// tap Demo, or open the page with ?demo=1.
let demoBoard = null, demoTimer = null;
const DEMO_CONF = { low: 0, med: 1, high: 2 };
const DEMO_SCENARIO = [
  { at:0,     life:90000, gap:30000, mac:"B8:27:EB:11:22:33", type:"FLOCK",     conf:"high", rssi:-58, ch:6,  ble:false, name:"Flock-1234",   vendor:"Flock Safety" },
  { at:800,   life:60000, gap:25000, mac:"7C:2F:80:44:55:66", type:"AIRTAG",    conf:"med",  rssi:-71, ch:0,  ble:true,  name:"",             vendor:"Apple" },
  { at:1600,  life:75000, gap:20000, mac:"38:47:12:AA:10:01", type:"META",      conf:"med",  rssi:-66, ch:0,  ble:true,  name:"",             vendor:"Luxottica" },
  { at:2400,  life:50000, gap:30000, mac:"C8:5B:76:20:30:40", type:"TILE",      conf:"med",  rssi:-78, ch:0,  ble:true,  name:"Tile",         vendor:"Tile" },
  { at:3200,  life:80000, gap:35000, mac:"00:25:DF:AA:BB:CC", type:"AXON",      conf:"high", rssi:-64, ch:0,  ble:true,  name:"Axon Body 3",  vendor:"Axon" },
  { at:4500,  life:40000, gap:25000, mac:"98:D3:31:55:66:77", type:"SKIMMER",   conf:"low",  rssi:-83, ch:0,  ble:true,  name:"HC-05",        vendor:"Skim-HC05" },
  { at:6000,  life:70000, gap:30000, mac:"00:11:22:77:88:99", type:"CAMERA",    conf:"low",  rssi:-80, ch:11, ble:false, name:"cam-front",    vendor:"Generic OUI" },
  { at:7500,  life:30000, gap:40000, mac:"DE:AD:BE:EF:00:02", type:"DEAUTH",    conf:"high", rssi:-69, ch:6,  ble:false, name:"",             vendor:"Deauth flood" },
  { at:9000,  life:65000, gap:30000, mac:"02:11:22:33:44:55", type:"EVIL TWIN", conf:"high", rssi:-62, ch:1,  ble:false, name:"HomeWiFi",     vendor:"Evil twin?" },
  { at:11000, life:55000, gap:28000, mac:"9C:8E:CD:12:34:56", type:"RING",      conf:"med",  rssi:-74, ch:0,  ble:true,  name:"",             vendor:"Ring" },
  { at:13000, life:90000, gap:35000, mac:"60:60:1F:0A:0B:0C", type:"DRONE",     conf:"high", rssi:-70, ch:0,  ble:true,  name:"1581F5FKD229400QZ0F7", vendor:"RemoteID", rid:true },
  // Opt-in categories (only emit while the matching report flag is on; see `gate`).
  { at:2000,  life:999000, gap:4000,  mac:"A0:91:A2:11:22:33", type:"NETWORK",  conf:"high", rssi:-55, ch:6,  ble:false, name:"HomeWiFi",  vendor:"Netgear",    gate:"networks" },
  { at:2600,  life:999000, gap:4000,  mac:"D8:0D:17:AB:CD:EF", type:"NETWORK",  conf:"high", rssi:-72, ch:11, ble:false, name:"xfinitywifi", vendor:"TP-Link",  gate:"networks" },
  { at:3400,  life:999000, gap:4000,  mac:"F0:18:98:44:55:66", type:"COMPUTER", conf:"high", rssi:-60, ch:1,  ble:false, name:"",           vendor:"Apple",     gate:"computers" },
  { at:4200,  life:999000, gap:4000,  mac:"DA:A1:19:77:88:99", type:"COMPUTER", conf:"high", rssi:-79, ch:6,  ble:false, name:"",           vendor:"random MAC",gate:"computers" },
];
const DEMO_MENUS = {
  "Main Menu": { type: 0, items: ["WiFi", "BLE", "RF", "NRF24", "IR", "RFID", "Files", "Config"] },
  "WiFi": { type: 1, items: ["Detector", "Wifi Atks", "Evil Portal", "Sniffer", "Channel Analyzer", "SDR", "Config", "Main Menu"] },
  "Wifi Atks": { type: 1, items: ["Target Atks", "Beacon SPAM", "Deauth Flood", "Karma Attack", "Back"] },
  "Bluetooth": { type: 1, items: ["BLE Scan", "BLE Spam", "BLE Suite", "Main Menu"] },
  "Radio Frequency": { type: 1, items: ["Scan/copy", "Record RAW", "Spectrum", "Bruteforce", "Jammer", "Config", "Main Menu"] },
  "NRF24": { type: 1, items: ["NRF24 Scan", "Main Menu"] },
  "IR": { type: 1, items: ["IR RX", "IR TX", "Main Menu"] },
  "RFID": { type: 1, items: ["Read Tag", "Main Menu"] },
  "Files": { type: 1, items: ["LittleFS", "SD Card", "Main Menu"] },
  "Config": { type: 1, items: ["Display & UI", "WiFi Config", "Power Menu", "Back"] },
  "SDR": { type: 1, items: ["Spectrum", "Back"] },
};
const DEMO_MENU_ALIAS = { "BLE": "Bluetooth", "RF": "Radio Frequency" };
function demoObj(sim) {
  const o = { mac:sim.mac, type:sim.type, conf:sim.conf, rssi:Math.round(sim.rssi),
    peak:Math.round(sim.peak), ch:sim.ch, ble:sim.ble, name:sim.name, vendor:sim.vendor,
    seen:sim.seen, ageMs:Math.max(0, demoBoard.elapsed - sim.lastSeen) };
  if (sim.rid) {
    // Simulated Remote ID track: slow circle, operator fixed nearby.
    const t = demoBoard.elapsed / 1000;
    o.rid = { source:"ble", id:"1581F5FKD229400QZ0F7", idType:1, uaType:2,
      selfId:"demo survey flight", operatorId:"FA3OPERATOR1", status:2,
      lat:40.7484405 + 0.0012 * Math.sin(t / 18), lon:-73.9856644 + 0.0016 * Math.cos(t / 18),
      altM:118 + 6 * Math.sin(t / 9), heightM:61.5, speedMs:6.25, vspeedMs:0,
      headingDeg:Math.round((215 + t * 3) % 360), timestampSec:t % 3600,
      opLocType:1, opLat:40.7479, opLon:-73.9862, opAltM:12.5 };
  }
  return o;
}
function demoVisible(sim) { return DEMO_CONF[sim.conf] >= DEMO_CONF[demoBoard.filter]; }
function demoEmit(obj) { handleLine(JSON.stringify(obj)); }
function demoEvent(ev, sim) {
  if (demoBoard.stream && demoVisible(sim)) demoEmit({ ev, ...demoObj(sim) });
}
function demoRadio(on, owner) {                // the demo board always fits both radios
  return { bleUp:on, wifiUp:on, canRun:"both", owner:on ? owner : "none", reason:"ok",
    dmaLargest:on ? 5876 : 59380 };
}
function demoStatus() {
  const b = demoBoard;
  const s = { running:b.running, mode:b.running ? "full" : "stopped",
    channel:b.running ? b.channel : 0, filter:b.filter,
    reportNetworks:!!b.reportNetworks, reportComputers:!!b.reportComputers,
    count:[...b.store.values()].filter(demoVisible).length, hunting:!!b.huntMac };
  if (b.huntMac) s.huntMac = b.huntMac;
  s.radio = demoRadio(b.running, "detector");
  return s;
}
function demoCrackBody() {
  const c = demoBoard.crack;
  return { running:c.running, bssid:c.bssid, ssid:c.ssid, channel:c.channel,
    deauth:c.deauth, beacons:c.beacons, data:c.data, eapol:c.eapol, m1:c.m1, m2:c.m2,
    pmkid:c.pmkid, handshake:c.m1 && c.m2, deauthSent:c.deauthSent,
    hash:c.m1 && c.m2 ? DEMO_HC22000 : "" };
}
function demoMenuObj(ev) {
  const b = demoBoard, m = DEMO_MENUS[b.menuTitle];
  const o = {};
  if (ev) o.ev = "menu";
  o.seq = b.menuSeq; o.type = m.type; o.title = b.menuTitle;
  o.index = b.menuActive ? b.menuIndex : -1;
  o.active = b.menuActive; o.running = b.menuRunning;
  o.options = m.items.map((label, n) => ({ n, label, enabled: true, selected: false }));
  return o;
}
function demoMenuChanged() {
  demoBoard.menuSeq++;
  demoBoard.screenDirty = true;
  if (demoBoard.menuStream) demoEmit(demoMenuObj(true));
  demoMaybeScreen();
}
// Demo menu stack: Back pops exactly one level (or exits a running
// tool to its parent menu); Home clears the stack to the Main Menu.
// Mirrors firmware semantics (single-consumption Esc vs home unwind).
function demoGoBack() {
  const b = demoBoard;
  if (b.toolRunning) {
    demoEmit({ ev: "tool", tool: b.tool, running: false });
    b.toolRunning = false;
    b.menuActive = true; b.menuRunning = "";   // parent menu = menuTitle
  } else if (!b.menuActive && b.menuRunning) {
    b.menuActive = true; b.menuRunning = "";   // tool -> parent menu
  } else {
    const parent = (b.menuStack || []).pop();
    if (parent) { b.menuTitle = parent.title; b.menuIndex = parent.index; }
    else { b.menuTitle = "Main Menu"; b.menuIndex = 0; }
    b.menuActive = true; b.menuRunning = "";
  }
  demoMenuChanged();
}
function demoGoHome() {
  const b = demoBoard;
  if (b.toolRunning) demoEmit({ ev: "tool", tool: b.tool, running: false });
  b.toolRunning = false;
  b.menuStack = [];
  b.menuTitle = "Main Menu"; b.menuIndex = 0;
  b.menuActive = true; b.menuRunning = "";
  demoMenuChanged();
}
function demoSelect(n) {
  const b = demoBoard, label = DEMO_MENUS[b.menuTitle].items[n];
  if (label === "Spectrum" && b.menuTitle === "SDR") { demoStartTool("sdr"); return; }
  if (MENU_TOOL_PANELS[label]) { demoStartTool(MENU_TOOL_PANELS[label]); return; }
  if (label === "Main Menu") { demoGoHome(); return; }
  if (label === "Back") { demoGoBack(); return; }
  if (DEMO_MENUS[label] || DEMO_MENU_ALIAS[label]) {
    // navigation keeps the detector running
    (b.menuStack ||= []).push({ title: b.menuTitle, index: n });
    b.menuTitle = DEMO_MENU_ALIAS[label] || label;
    b.menuIndex = 0; b.menuActive = true; b.menuRunning = "";
  } else {
    if (b.running && label !== "Detector") b.running = false; // arbitration
    b.menuActive = false; b.menuRunning = label;
    if (label === "Detector") b.running = true;
  }
  demoMenuChanged();
}

// ---- demo tool-screen frames + tool panels (simulated, clearly fake) ----
function demoPkt(fn, fields, extra) {
  const tail = extra ? (typeof extra === "string"
    ? new TextEncoder().encode(extra) : extra) : new Uint8Array(0);
  const out = new Uint8Array(3 + fields.length * 2 + tail.length);
  out[0] = 0xAA; out[1] = out.length; out[2] = fn;
  fields.forEach((v, i) => { out[3 + i * 2] = (v >> 8) & 255; out[4 + i * 2] = v & 255; });
  out.set(tail, 3 + fields.length * 2);
  return out;
}
function demoToolData(name) {
  const b = demoBoard, t = b.toolTick;
  if (name === "sdr") {
    const bins = [];
    for (let i = 0; i < 128; i++) {
      const peak1 = 82 * Math.exp(-Math.pow(i - (42 + 12 * Math.sin(t / 6)), 2) / 30);
      const peak2 = 52 * Math.exp(-Math.pow(i - 96, 2) / 18);
      bins.push(Math.max(0, Math.min(100, Math.round(
        9 + 5 * Math.sin(i / 5 + t) + peak1 + peak2))));
    }
    return { freqMHz: b.sdrFreq, bins };
  }
  if (name === "channel") {
    const load = [], rssi = [];
    for (let i = 0; i < 11; i++) {
      const v = Math.max(2, Math.min(98, Math.round(
        14 + 68 * Math.exp(-Math.pow(i - 5, 2) / 7) * (0.72 + 0.28 * Math.sin(t / 4)) +
        22 * Math.exp(-Math.pow(i - 0, 2) / 3) + 6 * Math.sin(i * 2 + t))));
      load.push(v);
      b.channelPeak[i] = Math.max(v, Math.round(b.channelPeak[i] * 0.96));
      rssi.push(-96 + Math.round(v * 0.52));
    }
    return { ch: (t % 11) + 1, load, peak: [...b.channelPeak], rssi };
  }
  if (name === "sniffer") {
    const c = b.sniffer;
    return { packets: c.packets, eapol: c.eapol, handshakes: c.handshakes,
      deauth: c.deauth, channel: (t % 13) + 1, mode: "hop", beacons: c.beacons };
  }
  if (name === "evilportal") {
    const creds = [];
    if (t >= 8) creds.push({ ssid: "HomeWiFi", password: "demo-password-1" });
    if (t >= 16) creds.push({ ssid: "CoffeeShop", password: "demo-password-2" });
    return { ssid: "FreeWiFi", clients: Math.min(5, Math.floor(t / 3)),
      victims: Math.min(3, Math.floor(t / 6)), creds };
  }
  if (name === "ble") {
    const base = [
      ["Demo AirTag", "7C:2F:80:44:55:66", -58], ["Demo Watch", "38:47:12:AA:10:01", -66],
      ["", "C8:5B:76:20:30:40", -74], ["Demo Speaker", "00:25:DF:AA:BB:CC", -81],
      ["Demo Tag", "9C:8E:CD:12:34:56", -88],
    ];
    const devices = base.slice(0, t >= 6 ? 5 : 3).map(([name, mac, r], i) =>
      ({ name, mac, rssi: r + Math.round(4 * Math.sin(t / 3 + i * 2)) }));
    return { devices };
  }
  if (name === "wifite") {
    const wf = b.wf || { sel: -1, busy: false, mode: "scan", result: "", error: "", log: [] };
    const base = [
      ["1008 Tremont 4", "AA:BB:CC:00:11:01", 6, -52, true, 0, 2, "Netgear"],
      ["verizon_home", "AA:BB:CC:00:11:02", 11, -67, true, 1, 0, "Verizon"],
      ["xfinitywifi", "AA:BB:CC:00:11:03", 1, -74, false, -1, 5, "Comcast"],
      ["<hidden>", "AA:BB:CC:00:11:04", 3, -83, true, 0, 0, ""],
    ];
    const n = wf.busy ? base.length : Math.min(base.length, 1 + Math.floor(t / 2));
    const targets = base.slice(0, n).map(([ssid, mac, ch, rssi, wps, locked, cli, manuf], i) =>
      ({ mac, ssid: ssid === "<hidden>" ? "" : ssid, ch,
         rssi: rssi + Math.round(3 * Math.sin(t / 3 + i)), wps, locked, cli,
         manuf: manuf || undefined }));
    return { mode: wf.mode, scanning: !wf.busy && n < base.length, busy: wf.busy,
      stopping: false, sel: wf.sel, result: wf.result, error: wf.error || "",
      targets, log: wf.log.slice(-40) };
  }
  if (name === "karma") {
    return {
      mode: "FULL", paused: false, channel: (t % 13) + 1, autoHop: true, hopMs: 2000,
      bssid: "DE:AD:BE:EF:00:" + (t % 16).toString(16).toUpperCase().padStart(2, "0"),
      tmpl: "Router Update",
      probes: 40 + t * 7, clients: Math.min(24, Math.floor(t / 2)),
      networks: Math.min(12, 2 + Math.floor(t / 4)), pending: Math.min(4, Math.floor(t / 8)),
      queue: t % 5, beacons: t * 12, karma: Math.floor(t * 1.5),
      clones: Math.min(6, Math.floor(t / 5)), portals: Math.min(3, Math.floor(t / 9)),
      activePortals: t > 9 ? 1 : 0, handshakes: Math.min(8, Math.floor(t / 3)),
      pmkid: Math.min(5, Math.floor(t / 6)),
    };
  }
  if (name === "signal") {
    const wifi = [
      ["HomeWiFi", "AA:BB:CC:11:22:33", 6, -42], ["CoffeeShop", "DE:AD:BE:EF:00:01", 11, -61],
      ["", "12:34:56:78:9A:BC", 1, -70], ["Neighbor-5G", "90:A2:DA:11:22:33", 36, -83],
    ].map(([ssid, mac, ch, r], i) =>
      ({ mac, ssid, ch, rssi: r + Math.round(5 * Math.sin(t / 3 + i)), age: 200 + i * 150 }));
    const ble = [
      ["Demo AirTag", "7C:2F:80:44:55:66", -55], ["Demo Watch", "38:47:12:AA:10:01", -68],
      ["", "C8:5B:76:20:30:40", -79],
    ].map(([name, mac, r], i) =>
      ({ mac, name, rssi: r + Math.round(4 * Math.sin(t / 3 + i * 2)), age: 150 + i * 120 }));
    return { scanning: (t % 2) === 0, radio: demoRadio(true, "signal"), wifi, ble };
  }
  return {};
}
function demoEmitTool() {
  const b = demoBoard;
  if (!b.toolRunning) return;
  demoEmit({ ev: "tool", tool: b.tool, running: true, ...demoToolData(b.tool) });
}
function demoScreenBytes() {
  const b = demoBoard, pkts = [];
  const GREEN = 0x07E0, WHITE = 0xFFFF, BLACK = 0, YELLOW = 0xFFE0, CYAN = 0x07FF;
  const text = (x, y, txt, fg, bg, fn) =>
    pkts.push(demoPkt(fn || 16, [x, y, 1, fg === undefined ? WHITE : fg,
      bg === undefined ? BLACK : bg], txt));
  pkts.push(demoPkt(99, [240, 135], new Uint8Array([0])));  // SCREEN_INFO
  pkts.push(demoPkt(0, [BLACK]));                            // fill screen
  pkts.push(demoPkt(2, [0, 0, 240, 18, GREEN]));             // header bar
  if (b.toolRunning) {
    const label = TOOLS[b.tool] ? TOOLS[b.tool].label : b.tool;
    text(6, 5, label + " (demo)", BLACK, GREEN);
    const d = demoToolData(b.tool);
    if (b.tool === "sdr") {
      text(6, 26, d.freqMHz.toFixed(2) + " MHz", YELLOW);
      d.bins.forEach((v, i) => {
        if (i % 2) return;
        const h = Math.round(v / 100 * 62);
        pkts.push(demoPkt(2, [8 + i * 1.75, 118 - h, 2, h, GREEN]));
      });
    } else if (b.tool === "channel") {
      text(6, 26, "scanning ch " + d.ch, YELLOW);
      d.load.forEach((v, i) => {
        const h = Math.round(v / 100 * 62);
        pkts.push(demoPkt(2, [14 + i * 19, 118 - h, 12, h, CYAN]));
        text(16 + i * 19, 121, String(i + 1), WHITE);
      });
    } else if (b.tool === "sniffer") {
      text(6, 28, "packets " + d.packets + "  eapol " + d.eapol, WHITE);
      text(6, 46, "handshakes " + d.handshakes + "  deauth " + d.deauth, WHITE);
      text(6, 64, "beacons " + d.beacons + "  ch " + d.channel + " " + d.mode, CYAN);
    } else if (b.tool === "evilportal") {
      text(6, 28, "SSID " + d.ssid, YELLOW);
      text(6, 46, "clients " + d.clients + "  victims " + d.victims, WHITE);
      text(6, 64, "creds captured " + d.creds.length, CYAN);
    } else if (b.tool === "ble") {
      d.devices.slice(0, 5).forEach((dev, i) =>
        text(6, 28 + i * 17, (dev.name || dev.mac) + " " + dev.rssi + "dBm", WHITE));
    }
    // fn18 image: page must show a placeholder, not fetch it.
    pkts.push(demoPkt(18, [188, 22, 0, 0], new Uint8Array([1, ...new TextEncoder().encode("/img/logo.png")])));
  } else if (!b.menuActive && b.menuRunning) {
    text(6, 5, b.menuRunning + " (demo)", BLACK, GREEN);
    text(6, 34, "running...", WHITE);
    text(6, 54, "Back/Home to leave", CYAN);
  } else {
    text(6, 5, b.menuTitle + " (demo)", BLACK, GREEN);
    DEMO_MENUS[b.menuTitle].items.forEach((label, i) => {
      const y = 28 + i * 17;
      if (i === b.menuIndex) pkts.push(demoPkt(2, [4, y - 2, 180, 15, GREEN]));
      text(10, y, label, i === b.menuIndex ? BLACK : WHITE,
        i === b.menuIndex ? GREEN : BLACK);
    });
  }
  text(234, 122, "DEMO", YELLOW, BLACK, 15);
  const total = pkts.reduce((a, p) => a + p.length, 0);
  const out = new Uint8Array(total);
  let pos = 0;
  for (const p of pkts) { out.set(p, pos); pos += p.length; }
  return out;
}
function demoMaybeScreen() {
  const b = demoBoard;
  if (!b || !b.screenStream || !b.screenDirty) return;
  b.screenDirty = false;
  b.screenSeq++;
  demoEmit({ ev: "screen", seq: b.screenSeq, w: 240, h: 135,
    data: b64encodeBytes(demoScreenBytes()) });
}
function demoStartTool(name) {
  const b = demoBoard;
  b.running = false;                 // arbitration: detector stops
  b.tool = name; b.toolRunning = true; b.toolTick = 0;
  b.channelPeak = Array(11).fill(0);
  b.sniffer = { packets: 0, eapol: 0, handshakes: 0, deauth: 0, beacons: 0 };
  b.wf = { sel: -1, busy: false, mode: "scan", result: "", error: "", log: [], attackTick: 0 };
  b.menuActive = false; b.menuRunning = TOOLS[name].label;
  demoEmitTool();
  demoMenuChanged();                 // also marks screen dirty + emits
}
function demoStopTool() {
  // Stop returns to the tool's parent menu, not home (menuTitle still
  // holds the menu the tool was launched from).
  const b = demoBoard;
  if (b.toolRunning) demoEmit({ ev: "tool", tool: b.tool, running: false });
  b.toolRunning = false;
  b.menuActive = true; b.menuRunning = "";
  demoMenuChanged();
}
function demoNormalize(p) {
  const parts = [];
  for (const part of String(p).split("/")) {
    if (part === "..") { if (!parts.length) return null; parts.pop(); }
    else if (part && part !== ".") parts.push(part);
  }
  return "/" + parts.join("/");
}
function demoCfgObj(full) {
  const c = demoBoard.cfg, red = p => full ? p : (p ? "***" : "");
  return { ok:true, cmd:"cfg.get", full:!!full, bright:c.bright, dimmerSet:c.dimmerSet,
    tmz:c.tmz, dst:c.dst, clock24hr:c.clock24hr, soundEnabled:c.soundEnabled,
    soundVolume:c.soundVolume, wifiAtStartup:c.wifiAtStartup, startupApp:c.startupApp,
    devMode:c.devMode, mainMenuStyle:c.mainMenuStyle, priColor:c.priColor,
    secColor:c.secColor, bgColor:c.bgColor, themePath:c.themePath,
    wifiAp:{ ssid:c.apSsid, pwd:red(c.apPwd) }, webUI:{ user:c.webuiUser, pwd:red(c.webuiPwd) },
    wifi:Object.entries(c.wifi).map(([ssid, pwd]) => ({ ssid, pwd:red(pwd) })),
    instantBoot:c.instantBoot, keyboardLang:c.keyboardLang,
    automaticTimeUpdateViaNTP:c.automaticTimeUpdateViaNTP,
    badUSBBLEKeyboardLayout:c.badUSBBLEKeyboardLayout,
    badUSBBLEKeyDelay:c.badUSBBLEKeyDelay, badUSBBLEShowOutput:c.badUSBBLEShowOutput,
    bleName:c.bleName, wifiMac:c.wifiMac, evilWifiNames:c.evilWifiNames,
    rfModule:c.rfModule, rfFreq:c.rfFreq, rfFxdFreq:c.rfFxdFreq, rotation:c.rotation, hasLed:c.hasLed, led:c.led,
    startupApps:["WebUI","Clock","Sniffer","Wardriving"],
    menuItems:["WiFi","BLE","RF","NRF24","IR","RFID","Files","Config"],
    pins:c.pins, disabledMenus:c.disabledMenus };
}
function demoCommand(line) {
  const b = demoBoard, t = line.trim().split(/\s+/);
  const reply = obj => queueMicrotask(() => { if (demoBoard === b) demoEmit(obj); });
  const err = (cmd, error) => reply({ ok:false, cmd, error });
  const head = (t[0] || "").toLowerCase(), sub = (t[1] || "").toLowerCase();

  if (head === "detector") {
    const arg = t[2] || "";
    const toolBlock = () => {
      if (!b.menuActive && b.menuRunning && b.menuRunning !== "Detector") {
        reply({ ok:false, error:"tool running: " + b.menuRunning + " (back/home first)" });
        return true;
      }
      return false;
    };
    if (sub === "start") {
      if (toolBlock()) return;
      b.running = true;
      reply({ ok:true, cmd:"start" }); reply(demoStatus());
    } else if (sub === "radio") {
      if (!/^(wifi|ble)$/i.test(arg)) { reply({ ok:false, error:"radio wifi|ble" }); return; }
      reply({ ok:true, cmd:"radio" }); reply(demoStatus());
    } else if (sub === "stop") { b.running = false; reply({ ok:true, cmd:"stop" }); }
    else if (sub === "status" || sub === "") reply(demoStatus());
    else if (sub === "list") {
      const snap = [...b.store.values()].filter(demoVisible)
        .sort((a, c) => c.lastSeen - a.lastSeen).map(demoObj);
      reply({ detections: snap });
    } else if (sub === "clear") {
      b.store.clear();
      for (const s of b.script) if (s.present) { s.present = false; s.nextAt = b.elapsed + 600; }
      reply({ ok:true, cmd:"clear" });
    } else if (sub === "filter") {
      const a = arg.toLowerCase();
      if (a === "high") b.filter = "high";
      else if (a === "med" || a === "medium") b.filter = "med";
      else if (a === "low" || a === "all") b.filter = "low";
      else { reply({ ok:false, error:"filter high|med|low" }); return; }
      reply(demoStatus());
    } else if (sub === "report") {
      const cat = arg.toLowerCase(), a = (t[3] || "").toLowerCase();
      const on = a === "on" || a === "true" || a === "1";
      const off = a === "off" || a === "false" || a === "0";
      if ((!on && !off) || (cat !== "networks" && cat !== "computers")) {
        reply({ ok:false, error:"report networks|computers on|off" }); return;
      }
      if (cat === "networks") b.reportNetworks = on; else b.reportComputers = on;
      reply(demoStatus());
    } else if (sub === "hunt") {
      if (arg === "off" || arg === "") {
        b.huntMac = null; reply({ ok:true, cmd:"hunt", hunting:false }); return;
      }
      if (!/^([0-9a-fA-F]{1,2}:){5}[0-9a-fA-F]{1,2}$/.test(arg)) {
        reply({ ok:false, error:"hunt AA:BB:CC:DD:EE:FF|off" }); return;
      }
      if (!b.running && toolBlock()) return;
      b.huntMac = arg.toUpperCase();
      if (!b.running) b.running = true;
      reply(demoStatus());
    } else if (sub === "stream") {
      const a = arg.toLowerCase();
      if (a !== "on" && a !== "off") { reply({ ok:false, error:"stream on|off" }); return; }
      b.stream = a === "on";
      reply({ ok:true, cmd:"stream", stream:b.stream });
    } else reply({ ok:false, error:"detector start|stop|status|list|clear|radio <wifi|ble>|filter <high|med|low>|report <networks|computers> <on|off>|hunt <mac|off>|stream <on|off>" });
    return;
  }

  if (head === "sys") {
    if (sub === "power") {
      const a = (t[2] || "").toLowerCase();
      if (!["sleep","deepsleep","off"].includes(a))
        return err("sys.power", "sys power sleep|deepsleep|off");
      if (a === "sleep") b.cfg.sleeping = true;
      return reply({ ok:true, cmd:"sys.power", action:a });
    }
    if (sub === "bleapi") {
      const a = (t[2] || "").toLowerCase();
      if (a === "on") b.cfg.bleApi = true;
      else if (a === "off") b.cfg.bleApi = false;
      else if (a === "toggle" || a === "") b.cfg.bleApi = !b.cfg.bleApi;
      else return err("sys.bleapi", "sys bleapi on|off|toggle");
      return reply({ ok:true, cmd:"sys.bleapi", bleApi:b.cfg.bleApi });
    }
    if (sub === "serial") {
      if (!b.cfg.devMode) return err("sys.serial", "dev mode off");
      const a = (t[2] || "").toLowerCase();
      if (!["usb","uart"].includes(a)) return err("sys.serial", "sys serial usb|uart");
      return reply({ ok:true, cmd:"sys.serial", serial:a });
    }
    if (sub === "factory_reset")
      return reply({ ok:true, cmd:"sys.factory_reset" });
    if (sub === "appstore")
      return reply({ ok:true, cmd:"sys.appstore", installed:true });
    if (sub === "reboot") {
      reply({ ok:true, cmd:"sys.reboot" });
      b.running = false; b.menuTitle = "Main Menu"; b.menuIndex = 0;
      b.menuStack = [];
      b.menuActive = true; b.menuRunning = ""; b.bootMs = b.elapsed;
      b.toolRunning = false; b.screenDirty = true;
      demoMenuChanged();
      return;
    }
    if (sub !== "info" && sub !== "")
      return err("sys", "sys info|reboot|power <sleep|deepsleep|off>|bleapi <on|off|toggle>|serial <usb|uart>|factory_reset|appstore");
    b.cfg.sleeping = false;
    const used = Object.values(b.files).reduce((a, f) => a + (f.data ? f.data.length : 0), 0);
    reply({ ok:true, cmd:"sys.info", version:"dev", commit:"Homebrew",
      device:"ESP32-S3 DevkitC (demo)", chip:"ESP32-S3", chipRev:2, cores:2, cpuMHz:240,
      flash:16777216, heapTotal:327680, heapFree:180000, psramTotal:8388608, psramFree:7000000,
      dmaLargest:90000, uptimeMs:b.elapsed - b.bootMs + 5000, resetReason:"power on", battery:null,
      littlefs:{ mounted:true, total:10485760, used:used + 200000 },
      sd:{ mounted:false, total:0, used:0 },
      wifi:{ mode:b.running ? "off" : "off", ssid:"", ip:"", rssi:0, mac:"AA:BB:CC:DD:EE:FF" },
      detector:demoStatus(), webui:false, ble:false, bleApi:b.cfg.bleApi,
      sleeping:b.cfg.sleeping,
      menuActive:b.menuActive, running:b.menuRunning });
    return;
  }

  if (head === "menu") {
    if (sub === "get" || sub === "") return reply(demoMenuObj(false));
    if (sub === "stream") {
      const a = (t[2] || "").toLowerCase();
      if (a !== "on" && a !== "off") return err("menu.stream", "menu stream on|off");
      b.menuStream = a === "on";
      return reply({ ok:true, cmd:"menu.stream", stream:b.menuStream });
    }
    if (sub === "up" || sub === "down") {
      if (b.menuActive) {
        const n = DEMO_MENUS[b.menuTitle].items.length;
        b.menuIndex = (b.menuIndex + (sub === "up" ? n - 1 : 1)) % n;
        demoMenuChanged();
      }
      return reply({ ok:true, cmd:"menu." + sub });
    }
    if (sub === "back" || sub === "home") {
      if (b.menuRunning === "Detector") b.running = false;
      if (sub === "back") demoGoBack();   // one level / tool -> parent
      else demoGoHome();                  // straight to Main Menu
      return reply({ ok:true, cmd:"menu." + sub });
    }
    if (sub === "goto" || sub === "select") {
      if (t[2] === undefined) {
        if (sub === "goto") return err("menu.goto", "menu goto <n> [seq]");
        if (b.menuActive) demoSelect(b.menuIndex);
        return reply({ ok:true, cmd:"menu.select" });
      }
      const n = parseInt(t[2], 10);
      if (!b.menuActive) return err("menu." + sub, "no active menu (tool running: " + b.menuRunning + ")");
      if (t[3] !== undefined && parseInt(t[3], 10) !== b.menuSeq)
        return err("menu." + sub, "stale seq, menu changed");
      const items = DEMO_MENUS[b.menuTitle].items;
      if (!(n >= 0 && n < items.length)) return err("menu." + sub, "index out of range or disabled");
      if (sub === "goto") { b.menuIndex = n; demoMenuChanged(); return reply({ ok:true, cmd:"menu.goto", n }); }
      const label = items[n];
      demoSelect(n);
      return reply({ ok:true, cmd:"menu.select", n, label });
    }
    return err("menu", "menu get|up|down|select [n [seq]]|back|home|goto <n> [seq]|stream on|off");
  }

  if (head === "files") {
    const cmd = "files." + sub;
    if (sub === "write_chunk") {
      if (!b.writeSession) return err(cmd, "no write session");
      let data; try { data = b64decodeBytes(t[2] || ""); } catch { return err(cmd, "bad base64 or chunk >384B"); }
      if (data.length > 384) return err(cmd, "bad base64 or chunk >384B");
      if (b.writeSession.written + data.length > b.writeSession.total)
        return err(cmd, "chunk exceeds declared total");
      b.writeSession.chunks.push(data);
      b.writeSession.written += data.length;
      return reply({ ok:true, cmd, written:b.writeSession.written });
    }
    if (sub === "write_end" || sub === "write_abort") {
      if (!b.writeSession) return err(cmd, "no write session");
      const s = b.writeSession; b.writeSession = null;
      if (sub === "write_abort") { delete b.files[s.path]; return reply({ ok:true, cmd, path:s.path }); }
      if (s.written !== s.total) return err(cmd, "incomplete: " + s.written + " bytes, file kept");
      const data = new Uint8Array(s.total);
      let pos = 0; for (const c of s.chunks) { data.set(c, pos); pos += c.length; }
      b.files[s.path] = { data };
      return reply({ ok:true, cmd, path:s.path, size:s.written });
    }
    const fs = (t[2] || "").toLowerCase();
    if (fs === "sd") return err(cmd, "sd not mounted");
    if (fs !== "littlefs") return err(cmd, "fs must be littlefs|sd");
    let path;
    try { path = demoNormalize(b64dec(t[3] || "")); } catch { return err(cmd, "bad base64 path"); }
    if (!path) return err(cmd, "path escapes root or invalid");
    const mutating = ["mkdir","delete","rename","write","write_begin"].includes(sub);
    if (mutating && !b.menuActive && b.menuRunning)
      return err(cmd, "tool running (" + b.menuRunning + "), writes refused");
    if (path === "/" && !["list","stat"].includes(sub)) return err(cmd, "refusing operation on /");
    const isDir = p => p === "/" || (b.files[p] && b.files[p].dir) ||
      Object.keys(b.files).some(k => k.startsWith(p + "/"));
    if (sub === "list") {
      if (!isDir(path)) return err(cmd, "not a directory: " + path);
      const prefix = path === "/" ? "/" : path + "/";
      const seen = new Map();
      for (const [p, f] of Object.entries(b.files)) {
        if (!p.startsWith(prefix) || p === path) continue;
        const rest = p.slice(prefix.length);
        const name = rest.split("/")[0];
        if (!seen.has(name))
          seen.set(name, { name, dir: rest.includes("/") || !!f.dir, size: f.data ? f.data.length : 0 });
      }
      return reply({ ok:true, cmd, fs, path, entries:[...seen.values()], truncated:false });
    }
    if (sub === "stat") {
      if (path !== "/" && !b.files[path] && !isDir(path)) return err(cmd, "not found: " + path);
      const f = b.files[path];
      return reply({ ok:true, cmd, fs, path, dir:isDir(path), size:f && f.data ? f.data.length : 0 });
    }
    if (sub === "mkdir") {
      if (b.files[path]) return err(cmd, "already exists: " + path);
      b.files[path] = { dir:true };
      return reply({ ok:true, cmd, path });
    }
    if (sub === "delete") {
      if (!b.files[path] && !isDir(path)) return err(cmd, "not found: " + path);
      for (const p of Object.keys(b.files)) if (p === path || p.startsWith(path + "/")) delete b.files[p];
      return reply({ ok:true, cmd, path });
    }
    if (sub === "rename") {
      let np; try { np = demoNormalize(b64dec(t[4] || "")); } catch { return err(cmd, "bad base64 path"); }
      if (!np || np === "/") return err(cmd, "path escapes root or invalid");
      if (!b.files[path]) return err(cmd, "not found: " + path);
      if (b.files[np]) return err(cmd, "target exists: " + np);
      for (const p of Object.keys(b.files)) {
        if (p === path || p.startsWith(path + "/")) {
          b.files[np + p.slice(path.length)] = b.files[p];
          delete b.files[p];
        }
      }
      return reply({ ok:true, cmd, path:np });
    }
    if (sub === "read") {
      const f = b.files[path];
      if (!f || !f.data) return err(cmd, "not a file: " + path);
      const offset = parseInt(t[4] || "0", 10), len = parseInt(t[5] || "384", 10);
      if (!(offset >= 0) || !(len > 0 && len <= 384)) return err(cmd, "offset>=0, 1<=len<=384");
      const data = f.data.subarray(offset, offset + len);
      return reply({ ok:true, cmd, path, offset, size:f.data.length,
        eof: offset + data.length >= f.data.length, data:b64encodeBytes(data) });
    }
    if (sub === "write") {
      let data; try { data = b64decodeBytes(t[4] || ""); } catch { return err(cmd, "bad base64 or data >384B"); }
      if (data.length > 384) return err(cmd, "bad base64 or data >384B");
      b.files[path] = { data };
      return reply({ ok:true, cmd, path, size:data.length });
    }
    if (sub === "write_begin") {
      if (b.writeSession) return err(cmd, "write session already open");
      const total = parseInt(t[4] || "-1", 10);
      if (!(total >= 0 && total <= 4194304)) return err(cmd, "total 0..4194304");
      b.writeSession = { path, total, written:0, chunks:[] };
      return reply({ ok:true, cmd, path, total });
    }
    return err("files", "files list|stat|mkdir|delete|rename|read|write|write_begin|write_chunk|write_end|write_abort");
  }

  if (head === "cfg" || (head === "settings" && ["get","set","wifi_list","wifi_add","wifi_remove","ap","webui","colors"].includes(sub))) {
    const c = b.cfg, cmd = "cfg." + sub;
    if (sub === "get" || sub === "") return reply(demoCfgObj((t[2] || "").toLowerCase() === "full"));
    if (sub === "set") {
      let v; try { v = b64dec(t[3] || ""); } catch { return err("cfg.set", "bad base64 value"); }
      const key = t[2] || "";
      const numKeys = { bright:[0,100], dimmerSet:[0,60], soundVolume:[0,100], mainMenuStyle:[0,1] };
      const boolKeys = ["dst","clock24hr","soundEnabled","wifiAtStartup","devMode"];
      if (numKeys[key]) {
        const n = parseInt(v, 10);
        if (!(n >= numKeys[key][0] && n <= numKeys[key][1])) return err("cfg.set", "unknown key or bad value: " + key);
        c[key] = n;
      } else if (boolKeys.includes(key)) {
        if (!["true","false","1","0","on","off"].includes(v.toLowerCase()))
          return err("cfg.set", "unknown key or bad value: " + key);
        const bv = ["true","1","on"].includes(v.toLowerCase());
        c[key] = ["soundEnabled","wifiAtStartup","devMode"].includes(key) ? (bv ? 1 : 0) : bv;
      } else if (key === "tmz") {
        const f = parseFloat(v);
        if (!(f >= -12 && f <= 14)) return err("cfg.set", "tmz -12..14");
        c.tmz = f;
      } else if (key === "startupApp") {
        if (v && !["WebUI","Clock","Sniffer","Wardriving"].includes(v))
          return err("cfg.set", "unknown startupApp (empty = main menu)");
        c.startupApp = v;
      } else if (key === "themePath") c.themePath = v;
      else if (["priColor","secColor","bgColor"].includes(key)) {
        const n = parseInt(v, 10);
        if (!(n >= 0 && n <= 65535)) return err("cfg.set", key + " 0..65535 (RGB565)");
        c[key] = n;
      } else if (["instantBoot","automaticTimeUpdateViaNTP","badUSBBLEShowOutput"].includes(key)) {
        if (!["true","false","1","0","on","off"].includes(v.toLowerCase()))
          return err("cfg.set", "unknown key or bad value: " + key);
        const bv = ["true","1","on"].includes(v.toLowerCase());
        c[key] = key === "instantBoot" ? (bv ? 1 : 0) : bv;
      } else if (key === "keyboardLang") {
        if (!["QWERTY","AZERTY","QWERTZ"].includes(v))
          return err("cfg.set", "keyboardLang QWERTY|AZERTY|QWERTZ");
        c.keyboardLang = v;
      } else if (["badUSBBLEKeyboardLayout","badUSBBLEKeyDelay","rotation"].includes(key)) {
        const hi = { badUSBBLEKeyboardLayout:20, badUSBBLEKeyDelay:1000, rotation:3 }[key];
        const n = parseInt(v, 10);
        if (!(n >= 0 && n <= hi)) return err("cfg.set", "unknown key or bad value: " + key);
        c[key] = n;
      } else if (key === "bleName") {
        if (!v || v.length > 30) return err("cfg.set", "bleName 1..30 chars");
        c.bleName = v;
      } else if (key === "wifiMac") {
        if (v && v.length !== 17) return err("cfg.set", "wifiMac bad MAC");
        c.wifiMac = v;
      } else if (key === "evilWifiNames") {
        c.evilWifiNames = v.split(",").map(x => x.trim()).filter(Boolean);
      } else if (key === "rfModule" && (v === "0" || v === "1")) c.rfModule = Number(v);
      else if (key === "rfFreq" && Number(v) >= 300 && Number(v) <= 928) c.rfFreq = Number(v);
      else if (key === "rfFxdFreq") c.rfFxdFreq = v === "1" || v === "true";
      else if (key.startsWith("pin_")) {
        const n = parseInt(v, 10), rest = key.slice(4);
        const singles = { irtx:"irTx", irrx:"irRx", rftx:"rfTx", rfrx:"rfRx",
          buzzer:"buzzer", ibutton:"iButton" };
        if (!(n >= -1 && n <= 48)) return err("cfg.set", "bad pin key/value: " + key);
        if (singles[rest]) c.pins[singles[rest]] = n;
        else if (rest.includes("_")) {
          const i = rest.lastIndexOf("_"), bus = rest.slice(0, i), field = rest.slice(i + 1);
          if (!c.pins[bus] || typeof c.pins[bus] !== "object" || !(field in c.pins[bus]))
            return err("cfg.set", "bad pin key/value: " + key);
          c.pins[bus][field] = n;
        } else return err("cfg.set", "bad pin key/value: " + key);
      }
      else if (key === "disabledMenus") c.disabledMenus = v ? v.split(",").map(s => s.trim()).filter(Boolean) : [];
      else return err("cfg.set", "unknown key or bad value: " + key);
      return reply({ ok:true, cmd:"cfg.set", key });
    }
    if (sub === "wifi_list") {
      const full = (t[2] || "").toLowerCase() === "full";
      return reply({ ok:true, cmd, wifi:Object.entries(c.wifi)
        .map(([ssid, pwd]) => ({ ssid, pwd: full ? pwd : (pwd ? "***" : "") })) });
    }
    if (["wifi_add","wifi_remove","ap","webui"].includes(sub)) {
      let x, y = "";
      try { x = b64dec(t[2] || ""); if (sub !== "wifi_remove") y = b64dec(t[3] || ""); }
      catch { return err(cmd, "bad base64 arg1"); }
      if (sub === "wifi_add") {
        if (!x || x.length > 32) return err(cmd, "SSID 1..32 chars");
        if (y.length > 63) return err(cmd, "password <=63 chars");
        c.wifi[x] = y;
      } else if (sub === "wifi_remove") {
        if (!(x in c.wifi)) return err(cmd, "unknown SSID");
        delete c.wifi[x];
      } else if (sub === "ap") {
        if (!x || x.length > 32) return err(cmd, "SSID 1..32 chars");
        if (y.length < 8 || y.length > 63) return err(cmd, "AP password 8..63 chars");
        c.apSsid = x; c.apPwd = y;
      } else {
        if (!x || x.length > 32) return err(cmd, "user 1..32 chars");
        if (!y || y.length > 63) return err(cmd, "password 1..63 chars");
        c.webuiUser = x; c.webuiPwd = y;
      }
      return reply({ ok:true, cmd });
    }
    if (sub === "colors") {
      const [pri, sec, bg] = [t[2], t[3], t[4]].map(v => parseInt(v, 10));
      if (![pri, sec, bg].every(n => n >= 0 && n <= 65535))
        return err(cmd, "cfg colors <pri565> <sec565> <bg565>");
      c.priColor = pri; c.secColor = sec; c.bgColor = bg;
      return reply({ ok:true, cmd });
    }
    return err("cfg", "cfg get [full]|set <key> <b64>|wifi_list [full]|wifi_add|wifi_remove|ap|webui|colors");
  }

  if (head === "screen") {
    if (sub === "stream") {
      const a = (t[2] || "").toLowerCase();
      if (a !== "on" && a !== "off") return err("screen.stream", "screen stream on|off");
      b.screenStream = a === "on";
      if (b.screenStream) { b.screenDirty = true; queueMicrotask(() => { if (demoBoard === b) demoMaybeScreen(); }); }
      return reply({ ok:true, cmd:"screen.stream", stream:b.screenStream });
    }
    if (sub === "get" || sub === "") {
      b.screenSeq++; b.screenDirty = false;
      return reply({ ok:true, cmd:"screen.get", seq:b.screenSeq, w:240, h:135,
        data:b64encodeBytes(demoScreenBytes()) });
    }
    return err("screen", "screen stream on|off|get");
  }

  if (head === "tool") {
    const hint = () => "";
    if (sub === "status" || sub === "")
      return reply({ ok:true, cmd:"tool.status", tool:b.tool,
        running:b.toolRunning, hint:hint() });
    if (sub === "start") {
      const name = (t[2] || "").toLowerCase();
      if (name === "signal") {               // standalone tab: no menu/screen machinery
        b.running = false; b.tool = "signal"; b.toolRunning = true; b.toolTick = 0;
        reply({ ok:true, cmd:"tool.start", tool:"signal", running:true, hint:"" });
        demoEmitTool();
        return;
      }
      if (!TOOLS[name])
        return err("tool.start", "tool start <sdr|channel|sniffer|evilportal|ble|signal>");
      reply({ ok:true, cmd:"tool.start", tool:name, running:true,
        hint:"" });
      demoStartTool(name);
      return;
    }
    if (sub === "stop") {
      const was = b.tool, wasRunning = b.toolRunning || (!b.menuActive && !!b.menuRunning);
      reply({ ok:true, cmd:"tool.stop", tool:was, running:false,
        hint:"" });
      if (b.toolRunning) demoStopTool();
      else if (!b.menuActive && b.menuRunning) demoGoBack();
      return;
    }
    if (sub === "set") {
      const key = (t[2] || "").toLowerCase();
      if (b.toolRunning && b.tool === "wifite") {
        const wf = b.wf, arg = (t[3] || "");
        if (key === "select") {
          // accept a BSSID (preferred) or a bare index, like the firmware
          if (/^[0-9A-Fa-f:]{17}$/.test(arg)) {
            const idx = demoToolData("wifite").targets
              .findIndex(x => x.mac.toUpperCase() === arg.toUpperCase());
            wf.sel = idx; wf.error = idx < 0 ? "no such target" : "";
          } else { wf.sel = parseInt(arg, 10); if (!(wf.sel >= 0)) wf.sel = -1; wf.error = ""; }
        } else if (key === "attack") {
          if (wf.sel < 0) { wf.error = "select a target first"; return err("tool.set", wf.error); }
          wf.mode = arg || "auto"; wf.busy = true; wf.result = ""; wf.error = ""; wf.attackTick = 0;
          wf.log.push("[" + wf.mode + "] queued");
        } else if (key === "pin") {
          if (wf.sel < 0) { wf.error = "select a target first"; return err("tool.set", wf.error); }
          if (!/^\d{8}$/.test(arg)) return err("tool.set", "pin must be 8 digits");
          wf.mode = "verifypin"; wf.busy = true; wf.result = ""; wf.error = ""; wf.attackTick = 0;
          wf.log.push("verify PIN " + arg);
        } else if (key === "rescan" || key === "scan") {
          wf.busy = false; wf.mode = "scan"; wf.sel = -1; wf.result = ""; wf.error = ""; wf.log = []; b.toolTick = 0;
        } else if (key === "stop" || key === "stop_attack") {
          wf.busy = false; wf.mode = "idle"; wf.log.push("stopped");
        } else if (key === "clear") {
          wf.sel = -1; wf.result = ""; wf.error = ""; wf.log = [];
        } else return err("tool.set", "wifite set select|attack|pin|rescan|stop|clear");
        reply({ ok:true, cmd:"tool.set", tool:"wifite", running:true });
        demoEmitTool();
        return;
      }
      const val = parseFloat(t[3] || "1");
      if (!b.toolRunning || b.tool !== "sdr" || !["freq_up","freq_down"].includes(key) ||
          !(val > 0))
        return err("tool.set", "tool set <freq_up|freq_down> <steps> (sdr panel only, demo)");
      b.sdrFreq = Math.max(300, Math.min(928,
        Math.round((b.sdrFreq + (key === "freq_up" ? 0.1 : -0.1) * val) * 100) / 100));
      reply({ ok:true, cmd:"tool.set", tool:"sdr", running:true, freqMHz:b.sdrFreq });
      demoEmitTool();
      b.screenDirty = true; demoMaybeScreen();
      return;
    }
    return err("tool", "tool status|start <sdr|channel|sniffer|evilportal|ble>|stop|set <key> <value>");
  }

  if (head === "crack") {
    const c = b.crack;
    if (sub === "scan" || sub === "") {
      return reply({ ok:true, cmd:"crack.scan", count:DEMO_APS.length, aps:DEMO_APS });
    }
    if (sub === "start") {
      const bssid = (t[2] || "").toUpperCase();
      const channel = parseInt(t[3] || "1", 10);
      const want = (t[4] || "").toLowerCase();
      if (!/^([0-9A-F]{2}:){5}[0-9A-F]{2}$/.test(bssid) || !(channel >= 1 && channel <= 196))
        return err("crack.start", "crack start <bssid> <channel> <deauth on|off> [b64ssid]");
      if (!["on","off"].includes(want)) return err("crack.start", "deauth on|off");
      let ssid = "";
      try { ssid = t[5] ? b64dec(t[5]) : ""; } catch { return err("crack.start", "bad base64 ssid"); }
      b.running = false;                       // arbitration: detector stops
      Object.assign(c, { running:true, bssid, ssid, channel, deauth:want === "on",
        beacons:0, data:0, eapol:0, m1:false, m2:false, pmkid:false, deauthSent:0, tick:0 });
      return reply({ ok:true, cmd:"crack.start", bssid:t[2], ssid, channel,
        deauth:want === "on" });
    }
    if (sub === "stop") {
      c.running = false; c.deauth = false;
      return reply({ ok:true, cmd:"crack.stop", running:false });
    }
    if (sub === "status") return reply({ ok:true, cmd:"crack.status", ...demoCrackBody() });
    if (sub === "deauth") {
      const v = (t[2] || "").toLowerCase();
      if (!["on","off"].includes(v)) return err("crack.deauth", "crack deauth on|off");
      c.deauth = v === "on";
      return reply({ ok:true, cmd:"crack.deauth", deauth:c.deauth });
    }
    if (sub === "export") {
      const hash = c.m1 && c.m2 ? DEMO_HC22000 : "";
      if (!hash) return err("crack.export", "nothing captured");
      return reply({ ok:true, cmd:"crack.export",
        filename:"HS_aabbccddee01_HomeWiFi.hc22000", hash });
    }
    return err("crack", "crack scan|start <bssid> <channel> <deauth on|off> [b64ssid]|stop|status|deauth on|off|export");
  }

  // Unknown command: SimpleCLI error line (non-JSON), like firmware.
  queueMicrotask(() => { if (demoBoard === b) log('ERROR: unknown command "' + t[0] + '"'); });
}
function demoTick(ms) {
  const b = demoBoard;
  if (!b) return;
  for (let step = 0; step < ms; step += 250) {
   if (b.running) {
    b.elapsed += 250;
    b.channel = (b.channel % 13) + 1;
    for (const s of b.script) {
      const key = s.mac + "|" + s.type;
      // Opt-in categories only stream while their report flag is on.
      const gateOn = !s.gate || (s.gate === "networks" ? b.reportNetworks : b.reportComputers);
      if (!gateOn) {
        if (s.present) {
          s.present = false; s.nextAt = b.elapsed + 1000;
          const sim = b.store.get(key); b.store.delete(key);
          if (sim) demoEvent("lost", sim);
        }
        continue;
      }
      if (!s.present && b.elapsed >= s.nextAt) {
        s.present = true; s.lostAt = b.elapsed + s.life;
        const sim = { ...s, peak:s.rssi, seen:1, lastSeen:b.elapsed };
        b.store.set(key, sim);
        demoEvent("detect", sim);
      } else if (s.present && b.elapsed >= s.lostAt) {
        s.present = false; s.nextAt = b.elapsed + s.gap;
        const sim = b.store.get(key);
        b.store.delete(key);
        if (sim) demoEvent("lost", sim);
      } else if (s.present) {
        const sim = b.store.get(key);
        if (sim) {
          sim.rssi = s.rssi + 6 * Math.sin(b.elapsed / 3000 + s.phase)
                 + 2 * Math.sin(b.elapsed / 700 + s.phase * 3);
          sim.peak = Math.max(sim.peak, sim.rssi);
          sim.lastSeen = b.elapsed;
          if (b.elapsed % 2000 < 250) sim.seen++;
          if (sim.rid && b.elapsed % 1000 < 250) demoEvent("detect", sim);
        }
      }
    }
    if (b.huntMac && b.stream) {
      const sim = [...b.store.values()].find(x => x.mac === b.huntMac);
      if (sim) demoEmit({ ev:"hunt", mac:b.huntMac, rssi:Math.round(sim.rssi) });
    }
   }
   if (b.toolRunning) {
     b.toolTick++;
     if (b.tool === "sniffer") {
       const c = b.sniffer;
       c.packets += 37 + (b.toolTick % 5) * 3;
       c.beacons += 12;
       if (b.toolTick % 3 === 0) c.eapol++;
       if (b.toolTick % 7 === 0) c.deauth++;
       c.handshakes = Math.floor(c.packets / 900);
     }
     if (b.tool === "wifite" && b.wf && b.wf.busy) {
       const wf = b.wf;
       wf.attackTick++;
       if (wf.attackTick === 1) wf.log.push("[" + wf.mode + "] starting on target " + wf.sel);
       else if (wf.attackTick === 2) wf.log.push("[" + wf.mode + "] WPS M1..M4 exchange");
       else if (wf.attackTick === 3) wf.log.push("[" + wf.mode + "] deriving PIN");
       else if (wf.attackTick >= 4) {
         if (wf.mode === "bruteforce") { wf.result = ""; wf.log.push("no PIN recovered (demo)"); }
         else { wf.result = "WPS PIN: 12345670"; wf.log.push("recovered: " + wf.result); }
         wf.busy = false; wf.mode = "idle";
       }
     }
     demoEmitTool();
     b.screenDirty = true;
   }
   if (b.crack.running) {
     b.crack.tick++;
     b.crack.beacons += 9;
     b.crack.data += 4;
     if (b.crack.tick >= 3) b.crack.m1 = true;
     if (b.crack.tick >= 6) b.crack.m2 = true;
     b.crack.eapol = (b.crack.m1 ? 1 : 0) + (b.crack.m2 ? 1 : 0);
     if (b.crack.deauth) b.crack.deauthSent += 5;
     if (b.crack.tick % 4 === 0) demoEmit({ ev:"crack", ...demoCrackBody() });
   }
   demoMaybeScreen();
  }
}
async function startDemo() {
  if (demoBoard || device || serialPort) return;
  demoBoard = { running:false, elapsed:0, bootMs:0, channel:1, filter:"med", stream:true,
    reportNetworks:false, reportComputers:false,
    huntMac:null, store:new Map(),
    menuTitle:"Main Menu", menuIndex:0, menuActive:true, menuRunning:"", menuSeq:1, menuStream:false,
    menuStack:[],
    tool:"", toolRunning:false, toolTick:0, sdrFreq:433.92,
    crack:{ running:false, bssid:"", ssid:"", channel:0, deauth:false, beacons:0,
      data:0, eapol:0, m1:false, m2:false, pmkid:false, deauthSent:0, tick:0 },
    channelPeak:Array(11).fill(0),
    sniffer:{ packets:0, eapol:0, handshakes:0, deauth:0, beacons:0 },
    screenStream:false, screenSeq:0, screenDirty:true,
    writeSession:null,
    files:{ "/bruce.conf":{ data:new TextEncoder().encode('{\n  "wifiAp": {"ssid":"BruceNet"}\n}\n') },
            "/notes.txt":{ data:new TextEncoder().encode("demo notes\nplug in the real board for real files\n") },
            "/scripts":{ dir:true },
            "/scripts/hello.js":{ data:new TextEncoder().encode('display.println("hello");\n') } },
    cfg:{ bright:100, dimmerSet:60, tmz:-5, dst:false, clock24hr:true, soundEnabled:1,
      soundVolume:100, wifiAtStartup:0, startupApp:"", devMode:0, mainMenuStyle:0,
      priColor:0xF800, secColor:0x07E0, bgColor:0, themePath:"",
      apSsid:"BruceNet", apPwd:"brucenet", webuiUser:"admin", webuiPwd:"bruce",
      wifi:{ "HomeWiFi":"demo-password" }, disabledMenus:[],
      instantBoot:0, keyboardLang:"QWERTY", automaticTimeUpdateViaNTP:true,
      badUSBBLEKeyboardLayout:0, badUSBBLEKeyDelay:10, badUSBBLEShowOutput:true,
      bleName:"Keyboard_DEMO", wifiMac:"", evilWifiNames:[], rfModule:0,
      rfFreq:433.92, rfFxdFreq:true, rotation:1, hasLed:false, led:null,
      bleApi:false, sleeping:false,
      pins:{ cc1101:{sck:-1,miso:-1,mosi:-1,cs:-1,io0:-1,io2:-1},
        nrf24:{sck:-1,miso:-1,mosi:-1,cs:-1,io0:-1,io2:-1},
        pn532:{sck:-1,miso:-1,mosi:-1,cs:-1,io0:-1,io2:-1},
        sdcard:{sck:-1,miso:-1,mosi:-1,cs:-1,io0:-1,io2:-1},
        spi:{sck:-1,miso:-1,mosi:-1,cs:-1,io0:-1,io2:-1},
        i2c:{sda:8,scl:9}, uart:{rx:-1,tx:-1}, gps:{rx:-1,tx:-1},
        badusb:{rx:-1,tx:-1}, irTx:-1, irRx:-1, rfTx:8, rfRx:9,
        buzzer:-1, iButton:0 } },
    script:DEMO_SCENARIO.map((s, i) => ({ ...s, phase:i * 1.7, present:false, nextAt:s.at, lostAt:0 })) };
  detections.clear(); render();
  $("demobanner").style.display = "block";
  $("demo").textContent = "Exit demo";
  setUi(true);
  log("DEMO MODE: simulated board connected (no hardware)");
  demoTimer = setInterval(() => demoTick(250), 250);
  await send("detector stream on");
  await send("detector status");
  await send("menu stream on");
  await send("menu get");
  await send("sys info");
  await send("detector start");
  await send("detector list");
  updateScreenStream();
  if (CATEGORIES.includes(currentTab) && screenOn) await send("screen get");
}
function stopDemo() {
  if (!demoBoard) return;
  clearInterval(demoTimer); demoTimer = null; demoBoard = null;
  detections.clear(); render();
  $("demobanner").style.display = "none";
  $("demo").textContent = "Demo (simulated board)";
  $("menuState").textContent = "";
  $("huntfill").style.width = "0%"; $("huntval").textContent = "—";
  setUi(false);
  log("demo mode ended");
}

// ---- USB transports: WebUSB (Android) + Web Serial (PC) ----
// Same JSON-lines protocol and parser either way; only the byte pipe
// differs. Auto prefers Web Serial on desktop (OS CDC driver / COM port,
// no fight with Windows for a WebUSB claim) and WebUSB on Android (its
// Web Serial picker only lists Bluetooth devices). If the preferred
// transport is unavailable or fails to open/claim, Auto falls back to
// the other one -- except when the user cancels a picker, which is a
// decision, not a failure. An explicit Transport selection is honored
// as-is with no fallback.
const ESPRESSIF_VID = 0x303A;
function isAndroidPlatform() {
  const ua = navigator.userAgent || "";
  const platform = (navigator.userAgentData && navigator.userAgentData.platform) || "";
  return /Android/i.test(ua) || /Android/i.test(platform);
}
function transportCandidates() {
  const choice = $("transport").value || "auto";
  if (choice === "webusb" || choice === "webserial") return [choice];
  return isAndroidPlatform() ? ["webusb", "webserial"] : ["webserial", "webusb"];
}
const transportLabel = kind => kind === "webserial" ? "Web Serial" : "WebUSB";
function updateTransportHint() {
  const choice = $("transport").value || "auto";
  $("transportHint").textContent =
    choice === "webusb" ? "Transport: WebUSB."
    : choice === "webserial" ? "Transport: Web Serial. On Android the picker only lists Bluetooth."
    : isAndroidPlatform() ? "Auto → WebUSB on Android."
    : "Auto → Web Serial on PC.";
}

// Shared byte->line splitter for both transports (fragmented packets and
// split multi-byte UTF-8 included; firmware lines end CRLF).
let rxBuf = "";
const rxDecoder = new TextDecoder();
function ingestBytes(bytes) {
  rxBuf += rxDecoder.decode(bytes, { stream: true });
  // Screen frames are the biggest lines (binlog b64); keep plenty of
  // headroom so a fragmented frame is never truncated mid-line.
  if (rxBuf.length > 1048576) rxBuf = rxBuf.slice(-65536);
  let idx;
  while ((idx = rxBuf.indexOf("\n")) >= 0) {
    const line = rxBuf.slice(0, idx).trim();
    rxBuf = rxBuf.slice(idx + 1);
    if (line) handleLine(line);
  }
}

async function cleanupConnection(reason) {
  connectionSeq++;
  reading = false;
  const port = serialPort, reader = serialReader, writer = serialWriter;
  device = null; epIn = epOut = null;
  serialPort = null; serialReader = null; serialWriter = null;
  transportKind = null;
  rxBuf = "";
  setUi(false);
  if (reason) log(reason, "err");
  if (reader) {
    try { await reader.cancel(); } catch {}
    try { reader.releaseLock(); } catch {}
  }
  if (writer) { try { writer.releaseLock(); } catch {} }
  if (port) { try { await port.close(); } catch {} }
}

async function webUsbReadLoop(seq) {
  reading = true;
  while (reading && device && seq === connectionSeq) {
    let result;
    try { result = await device.transferIn(epIn, 4096); }
    catch (e) {
      if (seq === connectionSeq) await cleanupConnection("read error: " + e.message);
      return;
    }
    if (!result.data || result.data.byteLength === 0) continue;
    ingestBytes(result.data);
  }
}

async function webSerialReadLoop(seq) {
  reading = true;
  while (reading && serialReader && seq === connectionSeq) {
    let result;
    try { result = await serialReader.read(); }
    catch (e) {
      if (seq === connectionSeq) await cleanupConnection("read error: " + e.message);
      return;
    }
    if (result.done) {
      if (seq === connectionSeq) await cleanupConnection("serial port closed");
      return;
    }
    if (result.value && result.value.byteLength) ingestBytes(result.value);
  }
}

async function postConnect(label) {
  const seq = ++connectionSeq;
  rxBuf = "";
  setUi(true);
  log("connected via " + transportLabel(transportKind) + ": " + label);
  if (transportKind === "webserial") webSerialReadLoop(seq);
  else webUsbReadLoop(seq);
  await send("detector stream on");
  await send("detector status");
  await send("menu stream on");
  await send("menu get");
  await send("sys info");
  updateScreenStream();
  if (CATEGORIES.includes(currentTab) && screenOn) await send("screen get");
}

async function connectWebUsb(useFilter) {
  if (!navigator.usb)
    throw new Error("WebUSB unavailable — need Chrome/Edge over HTTPS.");
  device = await navigator.usb.requestDevice(
    useFilter ? { filters: [{ vendorId: ESPRESSIF_VID }] } : { filters: [] });
  try {
    await device.open();
    if (device.configuration === null) await device.selectConfiguration(1);
    let ctrlIface = null, dataIface = null;
    for (const iface of device.configuration.interfaces) {
      for (const alt of iface.alternates) {
        if (alt.interfaceClass === 0x02) ctrlIface = iface.interfaceNumber;
        if (alt.interfaceClass === 0x0A) {
          dataIface = iface.interfaceNumber;
          for (const ep of alt.endpoints) {
            if (ep.type === "bulk" && ep.direction === "in") epIn = ep.endpointNumber;
            if (ep.type === "bulk" && ep.direction === "out") epOut = ep.endpointNumber;
          }
        }
      }
    }
    if (dataIface === null || epIn === null || epOut === null)
      throw new Error("No CDC-ACM data interface found — is this the native USB port?");
    if (ctrlIface !== null) await device.claimInterface(ctrlIface);
    await device.claimInterface(dataIface);
    if (ctrlIface !== null) {
      const coding = new DataView(new ArrayBuffer(7));
      coding.setUint32(0, 115200, true);
      coding.setUint8(4, 0); coding.setUint8(5, 0); coding.setUint8(6, 8);
      await device.controlTransferOut({
        requestType: "class", recipient: "interface",
        request: 0x20, value: 0, index: ctrlIface }, coding);
      // Assert DTR+RTS once (like a terminal opening the port); no
      // toggling, so no reset pulse on native USB.
      await device.controlTransferOut({
        requestType: "class", recipient: "interface",
        request: 0x22, value: 0x03, index: ctrlIface });
    }
    transportKind = "webusb";
    await postConnect((device.productName || "ESP32-S3") +
      " VID=" + device.vendorId.toString(16) + " PID=" + device.productId.toString(16));
  } catch (e) {
    if (device) { try { await device.close(); } catch {} }
    device = null; epIn = epOut = null; transportKind = null;
    throw e;
  }
}

async function connectWebSerial(useFilter) {
  if (!navigator.serial)
    throw new Error("Web Serial unavailable — need Chrome/Edge on PC over HTTPS " +
      "(Firefox/Safari don't support it; Android Chrome only lists Bluetooth).");
  serialPort = await navigator.serial.requestPort(
    useFilter ? { filters: [{ usbVendorId: ESPRESSIF_VID }] } : {});
  try {
    // 115200 8N1. Deliberately NOT 1200 baud: opening an ESP32-S3 native
    // USB CDC port at 1200 is the "touch" that reboots into the ROM
    // bootloader. DTR/RTS are asserted once after open (terminal-style,
    // matches the WebUSB path) and never toggled, so no reset pulse.
    await serialPort.open({ baudRate: 115200, dataBits: 8, stopBits: 1,
      parity: "none", flowControl: "none" });
    if (serialPort.setSignals) {
      try {
        await serialPort.setSignals({ dataTerminalReady: true, requestToSend: true });
      } catch (e) { log("Web Serial: setSignals failed (" + e.message + "), continuing", "err"); }
    }
    if (!serialPort.readable || !serialPort.writable)
      throw new Error("serial port has no readable/writable stream");
    serialReader = serialPort.readable.getReader();
    serialWriter = serialPort.writable.getWriter();
    transportKind = "webserial";
    const info = serialPort.getInfo ? serialPort.getInfo() : {};
    const label = info.usbVendorId !== undefined
      ? "VID=" + info.usbVendorId.toString(16) +
        (info.usbProductId !== undefined ? " PID=" + info.usbProductId.toString(16) : "")
      : "serial port";
    await postConnect(label);
  } catch (e) {
    const port = serialPort, reader = serialReader, writer = serialWriter;
    serialPort = null; serialReader = null; serialWriter = null; transportKind = null;
    if (reader) { try { reader.releaseLock(); } catch {} }
    if (writer) { try { writer.releaseLock(); } catch {} }
    if (port) { try { await port.close(); } catch {} }
    throw e;
  }
}

const isPickerCancel = e =>
  e && (e.name === "NotFoundError" ||
        /no (device|port) selected|cancel/i.test(e.message || ""));

async function connect(useFilter) {
  if (connectedNow()) return;
  const candidates = transportCandidates();
  for (let i = 0; i < candidates.length; i++) {
    const kind = candidates[i];
    try {
      if (kind === "webserial") await connectWebSerial(useFilter);
      else await connectWebUsb(useFilter);
      return;
    } catch (e) {
      await cleanupConnection();
      if (isPickerCancel(e)) {
        log("connect cancelled (" + transportLabel(kind) + " picker)");
        return;
      }
      log(transportLabel(kind) + " connect failed: " + e.message, "err");
      if (i + 1 < candidates.length) {
        const next = candidates[i + 1];
        log("falling back to " + transportLabel(next) +
          (next === "webserial" && isAndroidPlatform()
            ? " — note: Android's serial picker only lists Bluetooth devices" : "") + "…");
      }
    }
  }
  log("connect failed: no transport worked. Android: Chrome + WebUSB. " +
      "PC: Chrome/Edge + Web Serial. Firefox/Safari are unsupported.", "err");
  setUi(false);
}

$("connect").onclick = () => connect(true);
$("connectAll").onclick = () => connect(false);
$("demo").onclick = () => demoBoard ? stopDemo() : startDemo();
$("scanToggle").onclick = async () => {
  if (scanRunning && connectedNow()) await send("detector stop");
  else {
    detRadio.setError("");
    await send("detector start " + detRadio.view); await send("detector list");
  }
};
// The detection list auto-refreshes: it updates live from the event stream, and a
// light poll reconciles seen-counts / ages / drop-offs while scanning — no manual
// "List" button needed.
setInterval(() => {
  if ((device || serialPort) && currentTab === "Detector" && scanRunning) send("detector list");
}, 5000);
$("clear").onclick = async () => { detections.clear(); render(); await send("detector clear"); };
$("filter").onchange = async e => { updateSelectUi(); await send("detector filter " + e.target.value); await send("detector list"); };
$("hunt").onclick = async () => {
  const mac = $("huntmac").value.trim();
  if (!mac) return;
  // Hunting starts a stopped scan: make sure it is on the open tab's radio.
  if (!scanRunning) await send("detector start " + detRadio.view);
  await send("detector hunt " + mac);
};
$("huntoff").onclick = () => {
  huntMacActive = null; updateScanUi(); render();
  $("huntfill").style.width = "0%"; $("huntval").textContent = "—";
  if ($("huntSummary")) $("huntSummary").textContent = "";
  send("detector hunt off");
};
navigator.usb && navigator.usb.addEventListener("disconnect", e => {
  if (e.device === device) cleanupConnection("device disconnected");
});
navigator.serial && navigator.serial.addEventListener("disconnect", e => {
  if (e.target === serialPort) cleanupConnection("serial port disconnected");
});
$("transport").onchange = () => { updateTransportHint(); updateSelectUi(); };
updateTransportHint();
showTab("Detector");
updateScanUi(); updateSelectUi(); updateToggleUi();
if ("serviceWorker" in navigator) {
  const hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (!hadController) return; // first install: no reload needed
    try {
      if (sessionStorage.getItem("sb-sw-reloaded")) return;
      sessionStorage.setItem("sb-sw-reloaded", "1");
    } catch (e) {}
    location.reload();
  });
  // Defer registration until the page is interactive so it adds nothing to initial
  // main-thread work (lower TBT); it only enables offline/caching, not first paint.
  const registerSW = () => navigator.serviceWorker.register("sw.js").then(reg => {
    reg.update().catch(() => {});
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) reg.update().catch(() => {});
    });
  }).catch(() => {});
  if (document.readyState === "complete") registerSW();
  else addEventListener("load", registerSW, { once: true });
}
if (new URLSearchParams(location.search).get("demo") === "1") startDemo();