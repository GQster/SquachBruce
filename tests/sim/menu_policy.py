"""Allowlist policy for the e2e menu walker (e2e_menu.py).

Default-deny: a label is only selected if it appears here. Two allowed kinds:
  ENTER  - a menu/submenu (safe to open, walker records the options)
  ASSERT - a passive/read-only tool we launch, capture, assert, then unwind

Everything else is recorded as SKIP with a reason. Attack, deauth, spam,
portal, AP/service, keyboard/HID and prompt tools are never selected.

The WiFi/BLE menus reshape with connection state, so the policy is by label,
not index.
"""

# Menus: safe to enter (they only draw a menu).
ENTER = {
    # Main
    "WiFi", "BLE", "Bluetooth", "RF",
    # WiFi submenus (loopOptions menus only - checked on HW)
    "Wifi Atks", "NetCut", "WiFite", "WiFi Pass Recovery", "Config", "SDR",
}

# Passive tools: launch, capture the screen, assert the expected title text,
# then unwind with menu home. Nothing here transmits an attack.
ASSERT = {
    # BLE
    "BLE Scan": ["Bluetooth"],          # scan -> results menu
    "iBeacon": ["Beacon", "iBeacon"],
    "Ninebot": ["Ninebot"],
    # WiFi (passive RX / info only)
    "Detector": ["DETECTOR"],
    "Sniffer": ["SNIFFER", "Sniff"],

    # Jam Detect is graphics-heavy: its text is drawn only on change and was
    # missing in one HW capture (1,560 draw ops, no text). Accept non-blank.
    "Jam Detect": [],
    "Brucegotchi": ["FRND", "CH "],
    "AP info": ["AP", "Info"],
}

# SCANNED/DYNAMIC CONTENT - NOT A MENU TREE. These entries open a list of
# scanned APs or filesystem entries: select the entry and record the snapshot,
# but NEVER descend into the children. Otherwise every network name becomes a
# fake menu path component (observed: WiFi/NetCut/Config/#ORBI16...) and the
# policy report fills with noise. Deliberately a static table, not a heuristic:
# the decision must be deterministic and reviewable.
DYNAMIC_CHILDREN = {
    "NetCut": "scanned AP list",
    "WiFi Pass Recovery": "file browser",
}


def recurse(label):
    """Whether the walker should descend into a menu's children."""
    return label not in DYNAMIC_CHILDREN

# Explicit denials (documented reason). Anything not in ENTER/ASSERT is denied
# by default too; this table only makes the intent readable in the report.
DENY = {
    "Connect to Wifi": "prompt/keyboard - can wedge headless",
    "Start WiFi AP": "starts an AP + prompt",
    "Turn Off WiFi": "changes radio state for the following walk",
    "Evil Portal": "starts an AP/captive portal",
    "Listen TCP": "JAM: blocking num_keyboard + accept loop",
    "Client TCP": "JAM: host/port prompt",
    "SOCKS4 Proxy": "JAM: starts a proxy service",
    "TelNET": "JAM: host prompt",
    "SSH": "JAM: host prompt",
    "Scan Hosts": "JAM: prompts to connect WiFi",
    "Responder": "active network attack",
    "Bad BLE": "JAM: file picker + HID",
    "Media Cmds": "KNOWN CRASH [HW]: HID pairing with no host reset the board",
    "BLE Keyboard": "HID pairing prompt",
    "Presenter mode": "HID; last HW run rebooted the USB link",
    "Wireguard": "JAM: config keyboard",
    "BLE Spam": "native TFT loop that transmits spam",
    "BLE Suite": "native TFT loop",
    # Graphics-only and it never emits an entry fillScreen keyframe (1,235 draw
    # ops captured, no keyframe) - the current harness model cannot confirm
    # entry for it, so it is not walkable until the harness supports keyframe-
    # less graphics tools.
    "Channel Analyzer": "no entry keyframe (graphics-only)",
    "Wifite": "native TFT app; use the WiFite panel instead",
    "Scan networks": "native WiFite scan table",
    "Router table": "native WiFite table",
    "Last terminal log": "viewer with Sel-only exit",
}


def decide(label):
    """'enter' | 'assert' | 'deny' (+ reason) for one menu label."""
    if label in ASSERT:
        return ("assert", ASSERT[label])
    if label in ENTER:
        return ("enter", None)
    if label in DENY:
        return ("deny", DENY[label])
    # Default-deny for unknown leaves; navigation entries are filtered by the
    # walker itself (Main Menu / Back).
    return ("deny", "not allowlisted")


def is_navigation(label):
    return label.strip().lower() in ("main menu", "back")
