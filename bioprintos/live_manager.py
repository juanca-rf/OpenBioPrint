"""
GCode Sender Module

Three connection types:
- SERIAL: line-by-line via pyserial.
- NETWORK (Klipper/Moonraker), two modes:
    - "upload": upload the whole .gcode and trigger /printer/print/start.
      Klipper imprime con su propio look-ahead/buffer; el manager solo
      hace polling 1 Hz para reportar estado.
    - "stream": un POST por línea a /printer/gcode/script (debug, conserva
      step_line / step_motion / inyección dinámica).
- MOCK: stub para testing.
"""
import asyncio
import os
import tempfile
import time
import serial
import httpx
from enum import Enum
from typing import Optional, Callable, Literal
from pydantic import BaseModel, Field

class ConnectionStatus(Enum):
    DISCONNECTED = "disconnected"
    CONNECTING = "connecting"
    CONNECTED = "connected"
    ERROR = "error"

class ConnectionType(str, Enum):
    SERIAL  = "serial"
    NETWORK = "network"
    MOCK    = "mock"

class PrinterConnectionConfig(BaseModel):
    type: ConnectionType = ConnectionType.MOCK
    port: str = ""           # SERIAL (e.g., COM3)
    baudrate: int = 115200   # SERIAL
    host: str = ""           # NETWORK (e.g., 192.168.1.50 or moonraker.local)
    api_key: str = ""        # NETWORK (Moonraker)
    mode: Literal["upload", "stream"] = "upload"  # NETWORK only

class LiveStatus(BaseModel):
    status: ConnectionStatus
    current_line: int = 0
    total_lines: int = 0
    is_paused: bool = False
    last_response: str = ""
    last_command: str = ""
    port: str = ""
    printer_name: str = ""
    mode: str = ""
    klipper_state: str = ""
    klipper_progress: float = 0.0
    temps: dict = Field(default_factory=dict)


# ---- Stream interface ----
class PrinterConnection:
    async def connect(self, config: PrinterConnectionConfig) -> tuple[bool, str]:
        return False, "not implemented"
    async def disconnect(self): pass
    async def send_command(self, command: str) -> str: return "ok"

class MockConnection(PrinterConnection):
    async def connect(self, config: PrinterConnectionConfig) -> tuple[bool, str]:
        return True, "mock connected"
    async def send_command(self, command: str) -> str:
        await asyncio.sleep(0.01)
        return "ok"

class SerialConnection(PrinterConnection):
    def __init__(self):
        self.ser: Optional[serial.Serial] = None

    async def connect(self, config: PrinterConnectionConfig) -> tuple[bool, str]:
        try:
            self.ser = serial.Serial(config.port, config.baudrate, timeout=1)
            return self.ser.is_open, f"opened {config.port}@{config.baudrate}"
        except Exception as e:
            return False, f"serial error: {e}"

    async def disconnect(self):
        if self.ser:
            try: self.ser.close()
            except Exception: pass
            self.ser = None

    async def send_command(self, command: str) -> str:
        if not self.ser or not self.ser.is_open:
            return "error: not connected"
        try:
            while True:
                self.ser.write((command + "\n").encode())
                while True:
                    line = self.ser.readline().decode(errors="ignore").strip()
                    if line:
                        if "ok" in line.lower(): return "ok"
                        if "error" in line.lower(): return line
                        continue
                    else:
                        break  # 1s sin respuesta → reenvío
        except Exception as e:
            return f"error: {e}"


def _klipper_base_url(host: str) -> str:
    h = host.strip()
    if not h.startswith("http"):
        h = f"http://{h}"
    return h.rstrip("/")

def _klipper_headers(api_key: str) -> dict:
    return {"X-Api-Key": api_key} if api_key else {}


class KlipperStreamConnection(PrinterConnection):
    """Modo debug: cada línea via /printer/gcode/script."""
    def __init__(self):
        self.client: Optional[httpx.AsyncClient] = None
        self.base = ""

    async def connect(self, config: PrinterConnectionConfig) -> tuple[bool, str]:
        self.base = _klipper_base_url(config.host)
        self.client = httpx.AsyncClient(timeout=10.0, headers=_klipper_headers(config.api_key))
        try:
            resp = await self.client.get(f"{self.base}/printer/info")
            if resp.status_code != 200:
                return False, f"HTTP {resp.status_code}: {resp.text[:120]}"
            data = resp.json().get("result", {})
            state = data.get("state", "unknown")
            return True, f"klipper {state}"
        except Exception as e:
            return False, f"klipper error: {e}"

    async def disconnect(self):
        if self.client:
            try: await self.client.aclose()
            except Exception: pass
            self.client = None

    async def send_command(self, command: str) -> str:
        if not self.client: return "error: not connected"
        for attempt in range(3):
            try:
                resp = await self.client.post(
                    f"{self.base}/printer/gcode/script",
                    json={"script": command},
                    timeout=5.0,
                )
                if resp.status_code == 200:
                    return "ok"
                if resp.status_code in (502, 503, 429) and attempt < 2:
                    await asyncio.sleep(0.2 * (2 ** attempt))
                    continue
                return f"error {resp.status_code}: {resp.text[:120]}"
            except Exception as e:
                if attempt < 2:
                    await asyncio.sleep(0.2 * (2 ** attempt))
                    continue
                return f"error: {e}"
        return "error: max retries exceeded"


# ---- File interface (upload + start) ----
class KlipperFileConnection:
    """Modo upload: sube el archivo a Moonraker y arranca print."""
    def __init__(self):
        self.client: Optional[httpx.AsyncClient] = None
        self.base = ""
        self.api_key = ""

    async def connect(self, config: PrinterConnectionConfig) -> tuple[bool, str]:
        self.base = _klipper_base_url(config.host)
        self.api_key = config.api_key
        self.client = httpx.AsyncClient(timeout=10.0, headers=_klipper_headers(config.api_key))
        try:
            resp = await self.client.get(f"{self.base}/printer/info")
            if resp.status_code != 200:
                return False, f"HTTP {resp.status_code}: {resp.text[:120]}"
            data = resp.json().get("result", {})
            state = data.get("state", "unknown")
            return True, f"klipper {state}"
        except Exception as e:
            return False, f"klipper error: {e}"

    async def disconnect(self):
        if self.client:
            try: await self.client.aclose()
            except Exception: pass
            self.client = None

    async def upload_and_start(self, gcode_text: str, filename: str) -> tuple[bool, str]:
        """Sube gcode_text como `filename` y arranca print. Devuelve (ok, msg)."""
        if not self.client: return False, "not connected"
        try:
            files = {"file": (filename, gcode_text.encode("utf-8"), "application/octet-stream")}
            data = {"root": "gcodes"}
            resp = await self.client.post(
                f"{self.base}/server/files/upload",
                files=files, data=data, timeout=60.0,
            )
            if resp.status_code not in (200, 201):
                return False, f"upload HTTP {resp.status_code}: {resp.text[:200]}"
            # Start print
            resp2 = await self.client.post(
                f"{self.base}/printer/print/start",
                params={"filename": filename},
                timeout=10.0,
            )
            if resp2.status_code != 200:
                return False, f"start HTTP {resp2.status_code}: {resp2.text[:200]}"
            return True, "uploaded and started"
        except Exception as e:
            return False, f"upload/start error: {e}"

    async def pause(self) -> str:
        return await self._post("/printer/print/pause")

    async def resume(self) -> str:
        return await self._post("/printer/print/resume")

    async def cancel(self) -> str:
        return await self._post("/printer/print/cancel")

    async def firmware_restart(self) -> str:
        return await self._post("/printer/firmware_restart")

    async def _post(self, path: str) -> str:
        if not self.client: return "error: not connected"
        try:
            resp = await self.client.post(f"{self.base}{path}", timeout=10.0)
            if resp.status_code == 200: return "ok"
            return f"error {resp.status_code}: {resp.text[:120]}"
        except Exception as e:
            return f"error: {e}"

    async def poll_status(self) -> Optional[dict]:
        """Devuelve dict con state/progress/temps o None si falla."""
        if not self.client: return None
        try:
            resp = await self.client.get(
                f"{self.base}/printer/objects/query",
                params={
                    "print_stats": "",
                    "virtual_sdcard": "",
                    "extruder": "",
                    "heater_bed": "",
                },
                timeout=5.0,
            )
            if resp.status_code != 200: return None
            data = resp.json().get("result", {}).get("status", {})
            print_stats = data.get("print_stats", {}) or {}
            vsd = data.get("virtual_sdcard", {}) or {}
            extruder = data.get("extruder", {}) or {}
            heater_bed = data.get("heater_bed", {}) or {}
            temps = {}
            if extruder:
                temps["extruder"] = {
                    "actual": float(extruder.get("temperature", 0.0) or 0.0),
                    "target": float(extruder.get("target", 0.0) or 0.0),
                }
            if heater_bed:
                temps["heater_bed"] = {
                    "actual": float(heater_bed.get("temperature", 0.0) or 0.0),
                    "target": float(heater_bed.get("target", 0.0) or 0.0),
                }
            return {
                "state": print_stats.get("state", "unknown"),
                "filename": print_stats.get("filename", ""),
                "progress": float(vsd.get("progress", 0.0) or 0.0),
                "file_position": int(vsd.get("file_position", 0) or 0),
                "temps": temps,
            }
        except Exception:
            return None


# ---- Manager ----
class LiveManager:
    def __init__(self):
        self.status = ConnectionStatus.DISCONNECTED
        self.current_line = 0
        self.gcode_lines: list[str] = []
        self.is_paused = False
        self.port = ""
        self.last_response = ""
        self.last_command = ""
        self.printer_name = ""
        self.mode: str = ""  # "stream" | "upload"
        self.klipper_state = ""
        self.klipper_progress = 0.0
        self.temps: dict = {}
        self._task: Optional[asyncio.Task] = None
        self._on_update: Optional[Callable[[LiveStatus], None]] = None
        self._stream_conn: Optional[PrinterConnection] = None
        self._file_conn: Optional[KlipperFileConnection] = None

    def set_on_update(self, callback: Optional[Callable[[LiveStatus], None]]):
        self._on_update = callback

    def _notify(self):
        if self._on_update:
            try: self._on_update(self.get_status())
            except Exception: pass

    def get_status(self) -> LiveStatus:
        return LiveStatus(
            status=self.status,
            current_line=self.current_line,
            total_lines=len(self.gcode_lines),
            is_paused=self.is_paused,
            last_response=self.last_response,
            last_command=self.last_command,
            port=self.port,
            printer_name=self.printer_name,
            mode=self.mode,
            klipper_state=self.klipper_state,
            klipper_progress=self.klipper_progress,
            temps=self.temps,
        )

    async def connect(self, config: PrinterConnectionConfig, name: str = ""):
        if self.status == ConnectionStatus.CONNECTED:
            await self.disconnect()

        self.status = ConnectionStatus.CONNECTING
        self.port = config.port if config.type == ConnectionType.SERIAL else config.host
        self.printer_name = name
        self.klipper_state = ""
        self.klipper_progress = 0.0
        self.temps = {}
        self._notify()

        # Decidir clase de conexión
        if config.type == ConnectionType.SERIAL:
            self._stream_conn = SerialConnection(); self._file_conn = None
            self.mode = "stream"
        elif config.type == ConnectionType.NETWORK:
            if config.mode == "upload":
                self._file_conn = KlipperFileConnection(); self._stream_conn = None
                self.mode = "upload"
            else:
                self._stream_conn = KlipperStreamConnection(); self._file_conn = None
                self.mode = "stream"
        else:
            self._stream_conn = MockConnection(); self._file_conn = None
            self.mode = "stream"

        conn = self._stream_conn or self._file_conn
        ok, msg = await conn.connect(config)

        if ok:
            self.status = ConnectionStatus.CONNECTED
            self.last_response = msg or "connected"
        else:
            self.status = ConnectionStatus.ERROR
            self.last_response = msg or "connection failed"

        self._notify()

    async def disconnect(self):
        await self.stop_print()
        if self._stream_conn:
            await self._stream_conn.disconnect(); self._stream_conn = None
        if self._file_conn:
            await self._file_conn.disconnect(); self._file_conn = None
        self.status = ConnectionStatus.DISCONNECTED
        self.port = ""
        self.printer_name = ""
        self.mode = ""
        self.klipper_state = ""
        self.klipper_progress = 0.0
        self.temps = {}
        self._notify()

    async def load_gcode(self, lines: list[str]):
        self.gcode_lines = lines
        self.current_line = 0
        self._notify()

    async def start_print(self, scaffold_name: str = "bioprint"):
        if self.status != ConnectionStatus.CONNECTED:
            return
        self.is_paused = False

        if self.mode == "upload" and self._file_conn:
            # Upload + start; luego poll loop
            ts = time.strftime("%Y%m%d_%H%M%S")
            safe_name = "".join(c if c.isalnum() or c in "-_." else "_" for c in scaffold_name)[:60] or "bioprint"
            filename = f"bioprintos_{safe_name}_{ts}.gcode"
            text = "\n".join(self.gcode_lines)
            ok, msg = await self._file_conn.upload_and_start(text, filename)
            self.last_response = msg
            if not ok:
                self.status = ConnectionStatus.ERROR
                self._notify()
                return
            if not self._task or self._task.done():
                self._task = asyncio.create_task(self._poll_loop())
        else:
            if not self._task or self._task.done():
                self._task = asyncio.create_task(self._stream_loop())
        self._notify()

    async def pause_print(self):
        if self.mode == "upload" and self._file_conn:
            self.last_response = await self._file_conn.pause()
        self.is_paused = True
        self._notify()

    async def resume_print(self):
        if self.mode == "upload" and self._file_conn:
            self.last_response = await self._file_conn.resume()
        self.is_paused = False
        self._notify()

    async def stop_print(self):
        if self.mode == "upload" and self._file_conn and self._task and not self._task.done():
            self.last_response = await self._file_conn.cancel()
        if self._task:
            self._task.cancel()
            try: await self._task
            except asyncio.CancelledError: pass
            self._task = None
        self.current_line = 0
        self.is_paused = False
        self._notify()

    async def firmware_restart(self):
        if self._file_conn:
            self.last_response = await self._file_conn.firmware_restart()
        elif isinstance(self._stream_conn, KlipperStreamConnection) and self._stream_conn.client:
            try:
                resp = await self._stream_conn.client.post(f"{self._stream_conn.base}/printer/firmware_restart")
                self.last_response = "ok" if resp.status_code == 200 else f"error {resp.status_code}"
            except Exception as e:
                self.last_response = f"error: {e}"
        self._notify()

    def _step_precheck(self, label: str) -> Optional[str]:
        if self.status != ConnectionStatus.CONNECTED:
            return f"{label}: not connected"
        if self.mode != "stream" or not self._stream_conn:
            return f"{label}: only available in stream mode (current mode: {self.mode or 'none'})"
        if not self.gcode_lines:
            return f"{label}: no G-code loaded"
        if self.current_line >= len(self.gcode_lines):
            return f"{label}: end of G-code reached (line {self.current_line}/{len(self.gcode_lines)})"
        return None

    async def step_line(self):
        err = self._step_precheck("step_line")
        if err:
            self.last_response = err
            self._notify()
            return
        # Pausa implícita: detiene cualquier _stream_loop en curso para evitar race
        self.is_paused = True
        while self.current_line < len(self.gcode_lines):
            line = self.gcode_lines[self.current_line]
            clean = line.split(';')[0].strip()
            if not clean:
                self.current_line += 1
                continue
            await self._send_line(line)
            self.current_line += 1
            break
        self._notify()

    async def step_motion(self):
        err = self._step_precheck("step_motion")
        if err:
            self.last_response = err
            self._notify()
            return
        # Pausa implícita: detiene cualquier _stream_loop en curso para evitar race
        self.is_paused = True
        while self.current_line < len(self.gcode_lines):
            line = self.gcode_lines[self.current_line]
            clean = line.split(';')[0].strip()
            if not clean:
                self.current_line += 1
                continue
            await self._send_line(line)
            self.current_line += 1
            if clean.startswith(("G0", "G1", "G2", "G3")):
                break
        self._notify()

    async def _stream_loop(self):
        try:
            while self.current_line < len(self.gcode_lines):
                if self.is_paused:
                    await asyncio.sleep(0.1); continue
                line = self.gcode_lines[self.current_line]
                clean = line.split(';')[0].strip()
                if not clean:
                    self.current_line += 1; continue
                await self._send_line(line)
                self.current_line += 1
                self._notify()
        except asyncio.CancelledError:
            pass

    async def _poll_loop(self):
        """Polling 1 Hz a Moonraker durante print en modo upload."""
        consecutive_failures = 0
        try:
            while True:
                await asyncio.sleep(1.0)
                if not self._file_conn: break
                snap = await self._file_conn.poll_status()
                if snap is None:
                    consecutive_failures += 1
                    if consecutive_failures >= 3:
                        self.status = ConnectionStatus.ERROR
                        self.last_response = "polling failed (3x)"
                        self._notify()
                        return
                    continue
                consecutive_failures = 0
                self.klipper_state = snap["state"]
                self.klipper_progress = snap["progress"]
                self.temps = snap["temps"]
                # Mapear progreso → líneas (aproximado, para sync con viewer 3D)
                if self.gcode_lines:
                    self.current_line = int(snap["progress"] * len(self.gcode_lines))
                self.is_paused = (snap["state"] == "paused")
                self._notify()
                # Si Klipper terminó o falló, salimos del loop
                if snap["state"] in ("complete", "cancelled", "standby", "error"):
                    return
        except asyncio.CancelledError:
            pass

    async def _send_line(self, line: str):
        clean_line = line.split(';')[0].strip()
        if not clean_line: return
        self.last_command = clean_line
        if self._stream_conn:
            self.last_response = await self._stream_conn.send_command(clean_line)
        else:
            self.last_response = "ok"
            await asyncio.sleep(0.01)


# ---- Test connection helper (used by /api/printers/test) ----
async def test_connection(config: PrinterConnectionConfig) -> dict:
    """Intenta conectar con la config dada y devuelve {ok, message, klipper_state?}."""
    if config.type == ConnectionType.SERIAL:
        conn: PrinterConnection = SerialConnection()
        ok, msg = await conn.connect(config)
        await conn.disconnect()
        return {"ok": ok, "message": msg}

    if config.type == ConnectionType.NETWORK:
        # Para test usamos siempre File (la conexión es la misma; difiere solo en uso).
        fc = KlipperFileConnection()
        ok, msg = await fc.connect(config)
        klipper_state = ""
        if ok and fc.client:
            try:
                resp = await fc.client.get(f"{fc.base}/printer/info")
                if resp.status_code == 200:
                    klipper_state = resp.json().get("result", {}).get("state", "")
            except Exception:
                pass
        await fc.disconnect()
        return {"ok": ok, "message": msg, "klipper_state": klipper_state}

    # MOCK
    return {"ok": True, "message": "mock"}
