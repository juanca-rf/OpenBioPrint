from __future__ import annotations
import json
from pathlib import Path
from fastapi import HTTPException
from bioprintos.core import SCAFFOLDS_DIR, LayerGroupError, ToolError, PrinterError
from bioprintos.models import ScaffoldConfig, LayerGroup, Tool, LayerGroupConfig, Printer

class LayerGroupManager:
    def __init__(self) -> None:
        self._groups: dict[str, LayerGroup] = {}

    @property
    def groups(self) -> list[LayerGroup]:
        return sorted(self._groups.values(), key=lambda g: g.layer_range[0])

    def add(self, group: LayerGroup) -> LayerGroup:
        for existing in self._groups.values():
            if self._overlaps(group.layer_range, existing.layer_range):
                raise LayerGroupError(f"Layer range {group.layer_range} overlaps with '{existing.name}'")
        self._groups[group.id] = group
        return group

    def remove(self, group_id: str) -> None:
        if group_id not in self._groups: raise LayerGroupError(f"Group '{group_id}' not found")
        del self._groups[group_id]

    def get(self, group_id: str) -> LayerGroup:
        if group_id not in self._groups: raise LayerGroupError(f"Group '{group_id}' not found")
        return self._groups[group_id]

    def update(self, group_id: str, **kwargs) -> LayerGroup:
        existing = self.get(group_id)
        if "config" in kwargs and isinstance(kwargs["config"], dict):
            kwargs["config"] = LayerGroupConfig(**kwargs["config"])
        updated = existing.model_copy(update=kwargs)
        for other in self._groups.values():
            if other.id == group_id: continue
            if self._overlaps(updated.layer_range, other.layer_range):
                raise LayerGroupError(f"Overlap with '{other.name}'")
        self._groups[group_id] = updated
        return updated

    def clear(self) -> None: self._groups.clear()
    def group_for_layer(self, idx: int) -> LayerGroup | None:
        return next((g for g in self._groups.values() if g.contains_layer(idx)), None)

    def save(self, path: str | Path) -> Path:
        path = Path(path).resolve()
        path.parent.mkdir(parents=True, exist_ok=True)
        data = [g.model_dump(mode="json") for g in self.groups]
        path.write_text(json.dumps(data, indent=2), encoding="utf-8")
        return path

    def load(self, path: str | Path) -> None:
        path = Path(path).resolve()
        if not path.exists(): return
        try:
            raw = json.loads(path.read_text(encoding="utf-8"))
            self._groups = {g.id: g for g in [LayerGroup.model_validate(item) for item in raw]}
        except Exception as exc: raise LayerGroupError(f"Load failed: {exc}")

    @staticmethod
    def _overlaps(a, b) -> bool: return a[0] <= b[1] and b[0] <= a[1]

class ToolManager:
    def __init__(self) -> None:
        self._tools: dict[str, Tool] = {}

    def all(self) -> list[Tool]:
        return sorted(self._tools.values(), key=lambda t: t.firmware_index)

    def add(self, tool: Tool) -> Tool:
        for existing in self._tools.values():
            if existing.firmware_index == tool.firmware_index:
                raise ToolError(f"Index {tool.firmware_index} in use by '{existing.name}'")
        self._tools[tool.id] = tool
        return tool

    def remove(self, tool_id: str) -> None:
        if tool_id not in self._tools: raise ToolError(f"Tool '{tool_id}' not found")
        del self._tools[tool_id]

    def get(self, tool_id: str) -> Tool:
        if tool_id not in self._tools: raise ToolError(f"Tool '{tool_id}' not found")
        return self._tools[tool_id]

    def get_by_firmware_index(self, idx: int) -> Tool:
        for t in self._tools.values():
            if t.firmware_index == idx: return t
        raise ToolError(f"No tool with index {idx}")

    def update(self, tool_id: str, **kwargs) -> Tool:
        existing = self.get(tool_id)
        updated = existing.model_copy(update=kwargs)
        if updated.firmware_index != existing.firmware_index:
            for other in self._tools.values():
                if other.id != tool_id and other.firmware_index == updated.firmware_index:
                    raise ToolError(f"Index {updated.firmware_index} in use")
        self._tools[tool_id] = updated
        return updated

    def clear(self) -> None: self._tools.clear()
    def save(self, path: str | Path) -> Path:
        path = Path(path).resolve()
        path.parent.mkdir(parents=True, exist_ok=True)
        data = {"version": "0.1", "tools": [t.model_dump(mode="json") for t in self.all()]}
        path.write_text(json.dumps(data, indent=2), encoding="utf-8")
        return path

    def load(self, path: str | Path) -> None:
        path = Path(path).resolve()
        if not path.exists(): return
        try:
            raw = json.loads(path.read_text(encoding="utf-8"))
            items = raw.get("tools", raw) if isinstance(raw, dict) else raw
            self._tools = {t.id: t for t in [Tool.model_validate(item) for item in items]}
        except Exception as exc: raise ToolError(f"Load failed: {exc}")

class PrinterManager:
    def __init__(self) -> None:
        self._printers: dict[str, Printer] = {}
        self._active_id: str | None = None

    def all(self) -> list[Printer]:
        return list(self._printers.values())

    @property
    def active_id(self) -> str | None:
        return self._active_id

    def get_active(self) -> Printer | None:
        if self._active_id and self._active_id in self._printers:
            return self._printers[self._active_id]
        first = next(iter(self._printers.values()), None)
        if first:
            self._active_id = first.id
        return first

    def set_active(self, printer_id: str) -> Printer:
        if printer_id not in self._printers:
            raise PrinterError(f"Printer '{printer_id}' not found")
        self._active_id = printer_id
        return self._printers[printer_id]

    def add(self, printer: Printer) -> Printer:
        self._printers[printer.id] = printer
        if self._active_id is None:
            self._active_id = printer.id
        return printer

    def get(self, printer_id: str) -> Printer:
        if printer_id not in self._printers:
            raise PrinterError(f"Printer '{printer_id}' not found")
        return self._printers[printer_id]

    def update(self, printer_id: str, **kwargs) -> Printer:
        existing = self.get(printer_id)
        if "connection" in kwargs and isinstance(kwargs["connection"], dict):
            from bioprintos.models import PrinterConnectionConfig
            kwargs["connection"] = PrinterConnectionConfig(**kwargs["connection"])
        updated = existing.model_copy(update=kwargs)
        self._printers[printer_id] = updated
        return updated

    def remove(self, printer_id: str) -> None:
        if printer_id not in self._printers:
            raise PrinterError(f"Printer '{printer_id}' not found")
        del self._printers[printer_id]
        if self._active_id == printer_id:
            self._active_id = next(iter(self._printers), None)

    def save(self, path: str | Path) -> Path:
        path = Path(path).resolve()
        path.parent.mkdir(parents=True, exist_ok=True)
        data = {
            "version": "0.1",
            "active_id": self._active_id,
            "printers": [p.model_dump(mode="json") for p in self.all()],
        }
        path.write_text(json.dumps(data, indent=2), encoding="utf-8")
        return path

    def load(self, path: str | Path) -> None:
        path = Path(path).resolve()
        if not path.exists(): return
        try:
            raw = json.loads(path.read_text(encoding="utf-8"))
            items = raw.get("printers", raw) if isinstance(raw, dict) else raw
            self._printers = {p.id: p for p in [Printer.model_validate(item) for item in items]}
            self._active_id = raw.get("active_id") if isinstance(raw, dict) else None
            if self._active_id not in self._printers:
                self._active_id = next(iter(self._printers), None)
        except Exception as exc:
            raise PrinterError(f"Load failed: {exc}")

class ScaffoldManager:
    def __init__(self, storage_dir: str | Path) -> None:
        self.storage_dir = Path(storage_dir)
        self._scaffolds: dict[str, dict] = {}

    def add(self, sc_id: str, meta: dict) -> None:
        self._scaffolds[sc_id] = meta
        self._persist(meta)

    def get(self, sc_id: str) -> dict:
        if sc_id not in self._scaffolds:
            if not self._load_one(sc_id): raise HTTPException(status_code=404, detail=f"Scaffold '{sc_id}' not found")
        return self._scaffolds[sc_id]

    def list(self) -> list[dict]:
        self.load_all()
        return [{"scaffold_id": m["id"], "name": m["config"].name, "stl_path": m["stl_path"], "project_dir": m["project_dir"], "base_profile": m["config"].base_profile} for m in self._scaffolds.values()]

    def update(self, sc_id: str, config_update: dict) -> ScaffoldConfig:
        meta = self.get(sc_id)
        updated = meta["config"].model_copy(update=config_update)
        meta["config"] = updated
        self._persist(meta)
        return updated

    def _persist(self, meta: dict) -> None:
        self.storage_dir.mkdir(parents=True, exist_ok=True)
        path = self.storage_dir / f"{meta['id']}.json"
        payload = {"id": meta["id"], "project_dir": meta["project_dir"], "stl_path": meta["stl_path"], "config": meta["config"].model_dump(mode="json")}
        path.write_text(json.dumps(payload, indent=2), encoding="utf-8")

    def _load_one(self, sc_id: str) -> bool:
        path = self.storage_dir / f"{sc_id}.json"
        if not path.exists(): return False
        try:
            d = json.loads(path.read_text(encoding="utf-8"))
            self._scaffolds[d["id"]] = {"id": d["id"], "project_dir": d["project_dir"], "stl_path": d["stl_path"], "config": ScaffoldConfig(**d["config"])}
            return True
        except: return False

    def load_all(self) -> int:
        if not self.storage_dir.exists(): return 0
        loaded = 0
        for p in self.storage_dir.glob("*.json"):
            if self._load_one(p.stem): loaded += 1
        return loaded
