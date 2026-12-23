"""Reusable serial primitives for board tests (import from e2e_menu.py).

Extracted from the HW probes (probe_legs.py / wifite_boundary2.py). Handles
the protocol quirks once: pyserial from the PlatformIO penv, DTR asserted and
RTS off (TinyUSB gates output on DTR; RTS must stay idle so the devkit reset
circuit is untouched), line-buffered JSON, menu snapshots with retries, and a
`sys reboot` + reconnect cycle.

Usage:
    from serial_io import Board
    b = Board("COM8")
    b.send("menu home")
    snap = b.menu_get()
    b.reboot()
    b.close()

Requires pyserial (PlatformIO penv python).
"""
import json
import time


class Board:
    def __init__(self, port="COM8", baud=115200, timeout=0.2):
        self.port_name = port
        self.baud = baud
        self.timeout = timeout
        self.s = None
        self.open()

    # -- connection ---------------------------------------------------------
    def open(self):
        # Imported here so host-only users (CI, replay, unit tests) don't need
        # pyserial; only live board runs do.
        import serial

        s = serial.Serial(self.port_name, self.baud, timeout=self.timeout)
        s.dtr = True
        s.rts = False
        time.sleep(0.2)
        s.reset_input_buffer()
        self.s = s
        return s

    def close(self):
        if self.s:
            try:
                self.s.close()
            except Exception:
                pass
            self.s = None

    # -- raw io -------------------------------------------------------------
    def drain(self, secs):
        """Collect lines for secs. Returns them; a dead port is reported as a
        final 'SERIAL-DIED: ...' line instead of raising."""
        out = []
        t0 = time.time()
        while time.time() - t0 < secs:
            try:
                ln = self.s.readline()
            except Exception as e:
                out.append("SERIAL-DIED: %s" % e)
                return out
            if ln:
                x = ln.decode("utf-8", "replace").rstrip()
                if x.strip():
                    out.append(x)
        return out

    def read_until(self, pred, timeout):
        """Collect lines until pred(line) or timeout; returns the lines."""
        out = []
        t0 = time.time()
        while time.time() - t0 < timeout:
            try:
                ln = self.s.readline()
            except Exception as e:
                out.append("SERIAL-DIED: %s" % e)
                return out
            if not ln:
                continue
            x = ln.decode("utf-8", "replace").rstrip()
            if not x.strip():
                continue
            out.append(x)
            if pred(x):
                return out
        return out

    def send(self, cmd, wait=2.0):
        """Write one CLI command and collect output for `wait` seconds."""
        try:
            self.s.write((cmd + "\n").encode())
            self.s.flush()
        except Exception as e:
            return ["SERIAL-DIED: %s" % e]
        return self.drain(wait)

    def send_until(self, cmd, pred, timeout=10):
        """Write a command and read until pred(line) (e.g. its JSON reply)."""
        try:
            self.s.write((cmd + "\n").encode())
            self.s.flush()
        except Exception as e:
            return ["SERIAL-DIED: %s" % e]
        return self.read_until(pred, timeout)

    # -- structured helpers -------------------------------------------------
    @staticmethod
    def json_of(lines, key):
        """First JSON object in lines containing key (e.g. '"cmd":"sys.info"')."""
        for x in lines:
            pos = x.find("{")
            if pos < 0 or key not in x:
                continue
            try:
                return json.loads(x[pos:])
            except Exception:
                pass
        return None

    def menu_get(self, retries=8):
        """Current menu snapshot (dict) or None. Retries: the board may be busy
        drawing when the request arrives."""
        for _ in range(retries):
            for x in self.send("menu get", 1.2):
                pos = x.find("{")
                if pos < 0 or '"options"' not in x:
                    continue
                try:
                    j = json.loads(x[pos:])
                except Exception:
                    continue
                if isinstance(j, dict) and "options" in j:
                    return j
            time.sleep(0.3)
        return None

    def sys_info(self):
        return self.json_of(self.send("sys info", 2.5), '"cmd":"sys.info"')

    def mem(self, tag=None):
        """(heapFree, dmaLargest, dmaFree) - optionally printed."""
        d = self.sys_info()
        if not d:
            if tag:
                print("  %-26s NO sys.info" % tag)
            return None
        vals = (d.get("heapFree"), d.get("dmaLargest"), d.get("dmaFree"))
        if tag:
            print("  %-26s heap=%-7s dmaLargest=%-6s dmaFree=%s" % ((tag,) + vals))
        return vals

    def reboot(self, settle=7, timeout=30):
        """`sys reboot` and reconnect. The COM port can re-enumerate, so poll
        until the board answers `menu get`."""
        try:
            self.s.write(b"sys reboot\n")
            self.s.flush()
        except Exception:
            pass
        time.sleep(0.5)
        self.close()
        deadline = time.time() + timeout
        while time.time() < deadline:
            try:
                self.open()
                self.s.write(b"menu get\n")
                self.s.flush()
                time.sleep(1)
                data = self.s.read(4000)
                if b"Main Menu" in data:
                    time.sleep(max(0, settle - 1))
                    return True
                self.close()
            except Exception:
                time.sleep(0.5)
        raise RuntimeError("board did not reconnect after reboot")

    def select_label(self, snapshot, label, wait=2.0):
        """Select an option by label from a snapshot; False if absent."""
        o = next((o for o in snapshot.get("options", []) if o["label"] == label), None)
        if not o:
            return False
        self.send("menu select %d %d" % (o["n"], snapshot["seq"]), wait)
        return True

    def enter_category(self, cat, wait=1.8):
        """Home, then open a top-level category. Returns its snapshot."""
        self.send("menu home", 1.5)
        m = self.menu_get()
        if not m:
            return None
        self.select_label(m, cat, wait)
        return self.menu_get()
