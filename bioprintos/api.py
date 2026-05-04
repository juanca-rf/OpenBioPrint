from __future__ import annotations
import re
import os
import json
import asyncio
import threading
from pathlib import Path
from uuid import uuid4
from contextlib import asynccontextmanager

from fastapi import FastAPI, HTTPException, UploadFile, File, Request
from fastapi.responses import JSONResponse, FileResponse, HTMLResponse, StreamingResponse
from pydantic import BaseModel, Field

from bioprintos.core import (
    PROJECTS_DIR, SCAFFOLDS_DIR, GROUPS_STATE_FILE, TOOLS_STATE_FILE,
    PRINTERS_STATE_FILE, FRONTEND_DIR,
    BioprintOSError, PrinterError, ToolError, validate_model_transform
)
from bioprintos.models import (
    ScaffoldConfig, LayerGroup, Tool, LayerGroupConfig, PoreInjectionConfig,
    ToolType, ToolRole, ParseMode, SliceJob, SliceJobStatus,
    Printer, GcodeFlavorEnum, BedShape, PrinterConnectionConfig
)
from bioprintos.gcode import GcodeParser, GcodeWriter, GcodePostProcessor
from bioprintos.managers import ScaffoldManager, LayerGroupManager, ToolManager, PrinterManager
from bioprintos.slicer import ProfileBuilder, SlicerEngine, MultiSlicer
from bioprintos.live_manager import LiveManager, ConnectionStatus, LiveStatus, test_connection

scaffold_manager = ScaffoldManager(SCAFFOLDS_DIR)
groups_manager   = LayerGroupManager()
tools_manager    = ToolManager()
printer_manager  = PrinterManager()
live_manager     = LiveManager()

@asynccontextmanager
async def lifespan(app: FastAPI):
    n = scaffold_manager.load_all()
    groups_manager.load(GROUPS_STATE_FILE)
    tools_manager.load(TOOLS_STATE_FILE)
    printer_manager.load(PRINTERS_STATE_FILE)
    if n: print(f"[BioPrintOS] {n} scaffold(s) loaded from disk.")
    yield

app = FastAPI(title="BioPrintOS", version="0.6.0", lifespan=lifespan)

# Schemas
class ScaffoldConfigureRequest(BaseModel):
    name: str = "scaffold"
    stl_path: str
    base_profile: str = "bioprint_default"
    layer_height: float = 0.2
    perimeters: int = Field(default=1, ge=0)
    fill_density: float = 30.0
    fill_pattern: str = "grid"
    infill_angle: float = 0.0
    extrusion_width: float = 0.45
    top_solid_layers: int = 0
    bottom_solid_layers: int = 0
    first_layer_height: float = 0.2
    infill_overlap: float = 15.0
    external_perimeters_first: bool = False
    thin_walls: bool = True
    solid_fill_pattern: str = "rectilinear"
    model_pos_x: float = 0.0
    model_pos_y: float = 0.0
    model_pos_z: float = 0.0
    model_rot_x: float = 0.0
    model_rot_y: float = 0.0
    model_rot_z: float = 0.0
    model_scale: float = 1.0
    extra_overrides: dict[str, str] = Field(default_factory=dict)

class ScaffoldUpdateRequest(BaseModel):
    layer_height: float | None = None
    perimeters: int | None = None
    fill_density: float | None = None
    fill_pattern: str | None = None
    infill_angle: float | None = None
    extrusion_width: float | None = None
    top_solid_layers: int | None = None
    bottom_solid_layers: int | None = None
    first_layer_height: float | None = None
    infill_overlap: float | None = None
    external_perimeters_first: bool | None = None
    thin_walls: bool | None = None
    solid_fill_pattern: str | None = None
    extra_overrides: dict[str, str] | None = None
    closure_layers_bottom: int | None = None
    closure_layers_top: int | None = None
    model_pos_x: float | None = None
    model_pos_y: float | None = None
    model_pos_z: float | None = None
    model_rot_x: float | None = None
    model_rot_y: float | None = None
    model_rot_z: float | None = None
    model_scale: float | None = None
    model_scale_x: float | None = None
    model_scale_y: float | None = None
    model_scale_z: float | None = None

class GroupCreateRequest(BaseModel):
    name: str
    layer_range: tuple[int, int]
    config: LayerGroupConfig = Field(default_factory=LayerGroupConfig)

class ToolCreateRequest(BaseModel):
    name: str
    firmware_index: int
    type: ToolType
    nozzle_diameter: float
    offset_x: float = 0.0
    offset_y: float = 0.0
    offset_z: float = 0.0
    temperature: float = 0.0
    roles:              list[ToolRole] = Field(default_factory=list)
    toolchange_macro:   str = ""
    deactivation_gcode: str = ""

class ToolUpdateRequest(BaseModel):
    name:               str | None = None
    firmware_index:     int | None = None
    type:               ToolType | None = None
    nozzle_diameter:    float | None = None
    offset_x:           float | None = None
    offset_y:           float | None = None
    offset_z:           float | None = None
    temperature:        float | None = None
    roles:              list[ToolRole] | None = None
    toolchange_macro:   str | None = None
    deactivation_gcode: str | None = None

class PrinterCreateRequest(BaseModel):
    name:             str
    manufacturer:     str = ""
    gcode_flavor:     GcodeFlavorEnum = GcodeFlavorEnum.KLIPPER
    bed_shape:        BedShape = BedShape.RECTANGULAR
    bed_x:            float = 200.0
    bed_y:            float = 200.0
    bed_diameter:     float = 200.0
    bed_z:            float = 200.0
    extruder_count:   int = Field(default=3, ge=1)
    max_print_speed:  float = Field(default=200.0, gt=0)
    max_travel_speed: float = Field(default=250.0, gt=0)
    max_bed_temp:     float = Field(default=110.0, ge=0)
    start_gcode:      str = ""
    end_gcode:        str = ""
    connection:       PrinterConnectionConfig | None = None

class PrinterUpdateRequest(BaseModel):
    name:             str | None = None
    manufacturer:     str | None = None
    gcode_flavor:     GcodeFlavorEnum | None = None
    bed_shape:        BedShape | None = None
    bed_x:            float | None = None
    bed_y:            float | None = None
    bed_diameter:     float | None = None
    bed_z:            float | None = None
    extruder_count:   int | None = None
    max_print_speed:  float | None = None
    max_travel_speed: float | None = None
    max_bed_temp:     float | None = None
    start_gcode:      str | None = None
    end_gcode:        str | None = None
    connection:       PrinterConnectionConfig | None = None

class PipelineRequest(BaseModel):
    scaffold_id: str
    layer_height: float | None = None
    pore_injection: PoreInjectionConfig | None = None

class LiveConnectRequest(BaseModel):
    printer_id: str | None = None

class LiveControlRequest(BaseModel):
    command: str  # start, pause, resume, stop, step_line, step_motion
    scaffold_id: str | None = None

PrinterCreateRequest.model_rebuild()
PrinterUpdateRequest.model_rebuild()
LiveConnectRequest.model_rebuild()

# ENDPOINTS
@app.get("/api/health")
async def health(): return {"status": "ok"}

@app.post("/api/scaffold/upload")
async def upload_stl(file: UploadFile = File(...)):
    if not file.filename.lower().endswith(".stl"): raise HTTPException(status_code=422, detail=".stl only")
    upload_dir = PROJECTS_DIR / "uploads"
    upload_dir.mkdir(parents=True, exist_ok=True)
    dest = upload_dir / file.filename
    dest.write_bytes(await file.read())
    return {"stl_path": str(dest.resolve()), "filename": file.filename}

@app.get("/api/scaffold")
async def list_scaffolds(): return scaffold_manager.list()

@app.post("/api/scaffold/create", status_code=201)
async def configure_scaffold(req: ScaffoldConfigureRequest):
    sc_id, stl_p = str(uuid4()), Path(req.stl_path)
    if not stl_p.exists(): raise HTTPException(status_code=422, detail="STL missing")
    config = ScaffoldConfig(id=sc_id, name=req.name, stl_path=str(stl_p), **req.model_dump(exclude={"name", "stl_path"}))
    p_dir = stl_p.parent.parent if stl_p.parent.name == "models" else stl_p.parent
    scaffold_manager.add(sc_id, {"id": sc_id, "config": config, "project_dir": str(p_dir), "stl_path": str(stl_p)})
    return {"scaffold_id": sc_id, "stl_path": str(stl_p), "profile_overrides": config.to_ini_overrides()}

@app.get("/api/scaffold/{scaffold_id}/stl")
async def get_stl_file(scaffold_id: str):
    m = scaffold_manager.get(scaffold_id)
    return FileResponse(m["stl_path"], media_type="model/stl", filename=Path(m["stl_path"]).name)

@app.patch("/api/scaffold/{scaffold_id}/config")
async def update_scaffold(scaffold_id: str, req: ScaffoldUpdateRequest):
    tf = [req.model_scale, req.model_scale_x, req.model_scale_y, req.model_scale_z, req.model_rot_x, req.model_rot_y, req.model_rot_z, req.model_pos_x, req.model_pos_y, req.model_pos_z]
    if any(f is not None for f in tf):
        m = scaffold_manager.get(scaffold_id)
        cur = m["config"]
        val = validate_model_transform(scale=req.model_scale if req.model_scale is not None else cur.model_scale, scale_x=req.model_scale_x if req.model_scale_x is not None else cur.model_scale_x, scale_y=req.model_scale_y if req.model_scale_y is not None else cur.model_scale_y, scale_z=req.model_scale_z if req.model_scale_z is not None else cur.model_scale_z, rot_x=req.model_rot_x if req.model_rot_x is not None else cur.model_rot_x, rot_y=req.model_rot_y if req.model_rot_y is not None else cur.model_rot_y, rot_z=req.model_rot_z if req.model_rot_z is not None else cur.model_rot_z, pos_x=req.model_pos_x if req.model_pos_x is not None else cur.model_pos_x, pos_y=req.model_pos_y if req.model_pos_y is not None else cur.model_pos_y, pos_z=req.model_pos_z if req.model_pos_z is not None else cur.model_pos_z)
        upd = {**req.model_dump(exclude_none=True), **{k:v for k,v in val.items() if v is not None}}
    else: upd = req.model_dump(exclude_none=True)
    updated = scaffold_manager.update(scaffold_id, upd)
    m = scaffold_manager.get(scaffold_id)
    return {"scaffold_id": scaffold_id, "stl_path": m["stl_path"], "profile_overrides": updated.to_ini_overrides()}

@app.get("/api/scaffold/{scaffold_id}")
async def get_scaffold(scaffold_id: str):
    m = scaffold_manager.get(scaffold_id)
    return {"scaffold_id": m["id"], "config": m["config"].model_dump(mode="json"), "profile_overrides": m["config"].to_ini_overrides()}

@app.get("/api/groups")
async def list_groups(): return [g.model_dump(mode="json") for g in groups_manager.groups]

@app.post("/api/groups", status_code=201)
async def create_group(req: GroupCreateRequest):
    g = groups_manager.add(LayerGroup(name=req.name, layer_range=req.layer_range, config=req.config))
    groups_manager.save(GROUPS_STATE_FILE)
    return g.model_dump(mode="json")

@app.put("/api/groups/{group_id}")
async def update_group(group_id: str, req: GroupCreateRequest):
    g = groups_manager.update(group_id, **req.model_dump(exclude_none=True))
    groups_manager.save(GROUPS_STATE_FILE)
    return g.model_dump(mode="json")

@app.delete("/api/groups/{group_id}", status_code=204)
async def delete_group(group_id: str):
    groups_manager.remove(group_id); groups_manager.save(GROUPS_STATE_FILE)

@app.delete("/api/groups", status_code=204)
async def clear_groups():
    groups_manager.clear(); groups_manager.save(GROUPS_STATE_FILE)

@app.get("/api/tools")
async def list_tools(): return [t.model_dump(mode="json") for t in tools_manager.all()]

@app.post("/api/tools", status_code=201)
async def create_tool(req: ToolCreateRequest):
    t = tools_manager.add(Tool(**req.model_dump()))
    tools_manager.save(TOOLS_STATE_FILE)
    return t.model_dump(mode="json")

@app.get("/api/tools/{tool_id}")
async def get_tool(tool_id: str): return tools_manager.get(tool_id).model_dump(mode="json")

@app.delete("/api/tools/{tool_id}", status_code=204)
async def delete_tool(tool_id: str):
    tools_manager.remove(tool_id); tools_manager.save(TOOLS_STATE_FILE)

@app.patch("/api/tools/{tool_id}")
async def update_tool(tool_id: str, req: ToolUpdateRequest):
    try:
        t = tools_manager.update(tool_id, **req.model_dump(exclude_none=True))
        tools_manager.save(TOOLS_STATE_FILE)
        return t.model_dump(mode="json")
    except ToolError as e:
        raise HTTPException(status_code=404, detail=str(e))

@app.get("/api/printers")
async def list_printers():
    return [p.model_dump(mode="json") for p in printer_manager.all()]

@app.post("/api/printers", status_code=201)
async def create_printer(req: PrinterCreateRequest):
    p = printer_manager.add(Printer(**req.model_dump()))
    printer_manager.save(PRINTERS_STATE_FILE)
    return p.model_dump(mode="json")

@app.get("/api/printers/active")
async def get_active_printer():
    p = printer_manager.get_active()
    if not p: raise HTTPException(status_code=404, detail="No printers configured")
    return {"active_id": printer_manager.active_id, "printer": p.model_dump(mode="json")}

@app.put("/api/printers/active")
async def set_active_printer(body: dict):
    printer_id = body.get("printer_id")
    if not printer_id: raise HTTPException(status_code=422, detail="printer_id required")
    try:
        p = printer_manager.set_active(printer_id)
        printer_manager.save(PRINTERS_STATE_FILE)
        return {"active_id": printer_id, "printer": p.model_dump(mode="json")}
    except PrinterError as e:
        raise HTTPException(status_code=404, detail=str(e))

@app.get("/api/printers/scan")
async def scan_printers():
    """Detecta puertos COM (pyserial) y hosts Moonraker (mDNS)."""
    serial_ports = []
    try:
        from serial.tools import list_ports
        for p in list_ports.comports():
            serial_ports.append({"port": p.device, "description": (p.description or "").strip()})
    except Exception:
        pass

    klipper_hosts = []
    try:
        from zeroconf import Zeroconf, ServiceBrowser
        import socket as _sk
        zc = Zeroconf()
        seen: dict[str, dict] = {}

        class _Listener:
            def add_service(self, zc, type_, name):
                try:
                    info = zc.get_service_info(type_, name, timeout=1500)
                    if not info: return
                    host = ""
                    if info.parsed_addresses():
                        host = info.parsed_addresses()[0]
                    elif info.server:
                        host = info.server.rstrip(".")
                    if not host: return
                    label = name.split(".")[0] or host
                    seen[host] = {"host": host, "name": label}
                except Exception:
                    pass
            def update_service(self, *a, **kw): pass
            def remove_service(self, *a, **kw): pass

        listener = _Listener()
        # Moonraker se anuncia como _moonraker._tcp; intentamos también _http como fallback informativo.
        ServiceBrowser(zc, "_moonraker._tcp.local.", listener)
        await asyncio.sleep(2.0)
        zc.close()
        klipper_hosts = list(seen.values())
    except Exception:
        klipper_hosts = []

    return {"serial_ports": serial_ports, "klipper_hosts": klipper_hosts}

@app.post("/api/printers/test")
async def test_printer_connection(config: PrinterConnectionConfig):
    """Prueba una config de conexión sin persistir nada."""
    try:
        return await test_connection(config)
    except Exception as e:
        return {"ok": False, "message": f"unexpected: {e}"}

@app.get("/api/printers/{printer_id}")
async def get_printer(printer_id: str):
    try: return printer_manager.get(printer_id).model_dump(mode="json")
    except PrinterError as e: raise HTTPException(status_code=404, detail=str(e))

@app.patch("/api/printers/{printer_id}")
async def update_printer(printer_id: str, req: PrinterUpdateRequest):
    try:
        p = printer_manager.update(printer_id, **req.model_dump(exclude_none=True))
        printer_manager.save(PRINTERS_STATE_FILE)
        return p.model_dump(mode="json")
    except PrinterError as e:
        raise HTTPException(status_code=404, detail=str(e))

@app.delete("/api/printers/{printer_id}", status_code=204)
async def delete_printer(printer_id: str):
    try:
        printer_manager.remove(printer_id)
        printer_manager.save(PRINTERS_STATE_FILE)
    except PrinterError as e:
        raise HTTPException(status_code=404, detail=str(e))

@app.post("/api/pipeline/slice")
async def run_pipeline(req: PipelineRequest):
    m = scaffold_manager.get(req.scaffold_id)
    p_dir, stl_p, cfg = Path(m["project_dir"]), Path(m["stl_path"]), m["config"]
    groups = list(groups_manager.groups)
    base_cfg = cfg
    if groups and (cfg.closure_layers_bottom > 0 or cfg.closure_layers_top > 0):
        sg = sorted(groups, key=lambda g: g.layer_range[0])
        if cfg.closure_layers_bottom > 0:
            fg = sg[0]; sg[0] = fg.model_copy(update={"config": fg.config.model_copy(update={"bottom_solid_layers": cfg.closure_layers_bottom})})
        if cfg.closure_layers_top > 0:
            lg = sg[-1]; sg[-1] = lg.model_copy(update={"config": lg.config.model_copy(update={"top_solid_layers": cfg.closure_layers_top})})
        groups = sg
    elif not groups:
        upd = {}
        if cfg.closure_layers_bottom > 0: upd["bottom_solid_layers"] = cfg.closure_layers_bottom
        if cfg.closure_layers_top > 0:    upd["top_solid_layers"]    = cfg.closure_layers_top
        if upd: base_cfg = cfg.model_copy(update=upd)
    g_dir = p_dir / "gcode"; g_dir.mkdir(parents=True, exist_ok=True)
    base_g_p = g_dir / "scaffold_base.gcode"
    active_printer = printer_manager.get_active()
    ms = MultiSlicer(printer=active_printer)
    if ms.needs_multi_slice(groups):
        gcode_file = ms.slice_and_stitch(stl_p, groups, base_cfg, g_dir)
        GcodeWriter().write(gcode_file, base_g_p)
        eff_cfg = ms.build_eff(base_cfg, groups)
    else:
        eff_cfg = ms.build_eff(base_cfg, groups)
        profile = ProfileBuilder(printer=active_printer).build(eff_cfg)
        SlicerEngine().slice(stl_p, profile, base_g_p)
        gcode_file = GcodeParser().parse(base_g_p)
    res = GcodePostProcessor().process(gcode_file, groups, tools_manager.all(), req.layer_height or m["config"].layer_height, pore_injection_config=req.pore_injection or cfg.pore_injection, fill_pattern=eff_cfg.fill_pattern)
    final_p = g_dir / "final.gcode"
    GcodeWriter().write(res, final_p)
    pore_sites = sum(1 for layer in res.layers for seg in layer.segments if seg.role == "pore_injection")
    return {"status": "done", "final_gcode_path": str(final_p), "total_layers": len(res.layers), "pore_injection_sites": pore_sites}

@app.post("/api/pipeline/slice/stream")
async def run_pipeline_stream(req: PipelineRequest):
    m = scaffold_manager.get(req.scaffold_id)
    p_dir, stl_p, cfg = Path(m["project_dir"]), Path(m["stl_path"]), m["config"]
    groups = list(groups_manager.groups)
    base_cfg = cfg
    if groups and (cfg.closure_layers_bottom > 0 or cfg.closure_layers_top > 0):
        sg = sorted(groups, key=lambda g: g.layer_range[0])
        if cfg.closure_layers_bottom > 0:
            fg = sg[0]; sg[0] = fg.model_copy(update={"config": fg.config.model_copy(update={"bottom_solid_layers": cfg.closure_layers_bottom})})
        if cfg.closure_layers_top > 0:
            lg = sg[-1]; sg[-1] = lg.model_copy(update={"config": lg.config.model_copy(update={"top_solid_layers": cfg.closure_layers_top})})
        groups = sg
    elif not groups:
        upd = {}
        if cfg.closure_layers_bottom > 0: upd["bottom_solid_layers"] = cfg.closure_layers_bottom
        if cfg.closure_layers_top > 0:    upd["top_solid_layers"]    = cfg.closure_layers_top
        if upd: base_cfg = cfg.model_copy(update=upd)
    g_dir = p_dir / "gcode"; g_dir.mkdir(parents=True, exist_ok=True)
    base_g_p = g_dir / "scaffold_base.gcode"
    all_tools = tools_manager.all()
    multi_slice = MultiSlicer().needs_multi_slice(groups)

    loop = asyncio.get_running_loop()
    queue: asyncio.Queue = asyncio.Queue()

    def on_prog(value, step=None):
        loop.call_soon_threadsafe(queue.put_nowait, {"type": "progress", "value": round(value, 3), "step": step or ""})

    active_printer = printer_manager.get_active()

    def do_slice():
        try:
            ms = MultiSlicer(printer=active_printer)
            if multi_slice:
                gcode_file = ms.slice_and_stitch(stl_p, groups, base_cfg, g_dir, on_prog=on_prog)
                GcodeWriter().write(gcode_file, base_g_p)
                eff_cfg = ms.build_eff(base_cfg, groups)
            else:
                eff_cfg = ms.build_eff(base_cfg, groups)
                profile = ProfileBuilder(printer=active_printer).build(eff_cfg)
                SlicerEngine().slice_with_prog(stl_p, profile, base_g_p, on_prog=on_prog)
                gcode_file = GcodeParser().parse(base_g_p)
            on_prog(0.99, "Post-processing G-code")
            res = GcodePostProcessor().process(gcode_file, groups, all_tools, req.layer_height or cfg.layer_height, pore_injection_config=req.pore_injection or cfg.pore_injection, fill_pattern=eff_cfg.fill_pattern)
            final_p = g_dir / "final.gcode"
            GcodeWriter().write(res, final_p)
            pore_sites = sum(1 for layer in res.layers for seg in layer.segments if seg.role == "pore_injection")
            loop.call_soon_threadsafe(queue.put_nowait, {
                "type": "done", "status": "done", "final_gcode_path": str(final_p),
                "total_layers": len(res.layers), "pore_injection_sites": pore_sites,
                "layer_groups_applied": len(groups), "tools_applied": len(all_tools),
                "multi_slice": multi_slice,
            })
        except Exception as e:
            loop.call_soon_threadsafe(queue.put_nowait, {"type": "error", "message": str(e)})

    threading.Thread(target=do_slice, daemon=True).start()

    async def event_gen():
        while True:
            event = await queue.get()
            yield f"data: {json.dumps(event)}\n\n"
            if event["type"] in ("done", "error"):
                break

    return StreamingResponse(
        event_gen(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )

@app.get("/api/pipeline/download/{scaffold_id}")
async def download_gcode(scaffold_id: str):
    m = scaffold_manager.get(scaffold_id)
    fp = Path(m["project_dir"]) / "gcode" / "final.gcode"
    if not fp.exists(): raise HTTPException(status_code=404, detail="Not sliced")
    return FileResponse(str(fp), filename="final.gcode")

@app.get("/api/pipeline/segments/{scaffold_id}")
async def get_gcode_segments(scaffold_id: str):
    m = scaffold_manager.get(scaffold_id)
    fp = Path(m["project_dir"]) / "gcode" / "final.gcode"
    if not fp.exists(): raise HTTPException(status_code=404, detail="Not sliced")
    gcode = GcodeParser().parse(fp)
    res, ln = [], 0
    for li, layer in enumerate(gcode.layers):
        for si, s in enumerate(layer.segments):
            if s.x is not None or s.y is not None:
                res.append({"layer_index": li, "segment_index": si, "role": s.role.value, "tool_index": s.tool_index, "x": s.x, "y": s.y, "z": s.z, "speed": s.speed, "extrusion": s.extrusion, "raw_line": s.raw_line.strip(), "line_number": ln})
            ln += 1
    return {"segments": res}

@app.patch("/api/pipeline/segments/{scaffold_id}")
async def patch_gcode_segments(scaffold_id: str, request: Request):
    m = scaffold_manager.get(scaffold_id)
    fp = Path(m["project_dir"]) / "gcode" / "final.gcode"
    if not fp.exists(): raise HTTPException(status_code=404, detail="Not found")
    req_data = await request.json()
    edits = req_data.get("edits", [])
    if not edits: return {"status": "ok", "edited": 0}
    ebl, tp = {e["line_number"]: e for e in edits}, fp.with_suffix(".tmp")
    try:
        with fp.open("r", encoding="utf-8") as fin, tp.open("w", encoding="utf-8", newline="") as fout:
            for ln, original in enumerate(fin):
                if ln in ebl:
                    edit = ebl[ln]
                    if edit.get("raw_line"): fout.write(edit["raw_line"] + "\n"); continue
                    cp = original.split(";")[0].strip()
                    comment = " ;" + original.split(";", 1)[1].rstrip() if ";" in original else ""
                    np = [cp.split()[0] if cp else "G1"]
                    for param, val in [("X", edit.get("x")), ("Y", edit.get("y")), ("Z", edit.get("z"))]:
                        if val is not None: np.append(f"{param}{val:.4f}")
                        else:
                            m = re.search(rf'{param}(-?[\d.]+)', cp, re.I)
                            if m: np.append(f"{param}{m.group(1)}")
                    s = edit.get("speed")
                    if s is not None: np.append(f"F{s:.0f}")
                    else:
                        m = re.search(r'F(-?[\d.]+)', cp, re.I)
                        if m: np.append(f"F{m.group(1)}")
                    e = edit.get("extrusion")
                    if e is not None: np.append(f"E{e:.5f}")
                    else:
                        m = re.search(r'E(-?[\d.]+)', cp, re.I)
                        if m: np.append(f"E{m.group(1)}")
                    fout.write(" ".join(np) + comment + "\n")
                else: fout.write(original)
        os.replace(tp, fp)
    except Exception as e:
        if tp.exists(): tp.unlink()
        raise HTTPException(status_code=500, detail=str(e))
    return {"status": "ok", "edited": len(ebl)}

# LIVE PRINT ENDPOINTS
@app.post("/api/live/connect")
async def live_connect(req: LiveConnectRequest):
    if req.printer_id:
        printer = printer_manager.get(req.printer_id)
    else:
        printer = printer_manager.get_active()
    
    if not printer:
        raise HTTPException(status_code=400, detail="No active printer configured")
    
    await live_manager.connect(printer.connection, printer.name)
    return live_manager.get_status()

@app.post("/api/live/disconnect")
async def live_disconnect():
    await live_manager.disconnect()
    return {"status": "disconnected"}

@app.post("/api/live/control")
async def live_control(req: LiveControlRequest):
    if req.command == "start":
        if not req.scaffold_id: raise HTTPException(status_code=422, detail="scaffold_id required for start")
        m = scaffold_manager.get(req.scaffold_id)
        fp = Path(m["project_dir"]) / "gcode" / "final.gcode"
        if not fp.exists(): raise HTTPException(status_code=404, detail="G-code not found. Slice first.")
        lines = fp.read_text(encoding="utf-8").splitlines()
        await live_manager.load_gcode(lines)
        scaffold_name = m["config"].name if hasattr(m["config"], "name") else "bioprint"
        await live_manager.start_print(scaffold_name=scaffold_name)
    elif req.command == "pause":            await live_manager.pause_print()
    elif req.command == "resume":           await live_manager.resume_print()
    elif req.command == "stop":             await live_manager.stop_print()
    elif req.command in ("step_line", "step_motion"):
        # Lazy-load: permite steppear sin haber clicado Start primero.
        # Si el frontend no manda scaffold_id (cache viejo), busca cualquier
        # scaffold con final.gcode disponible como fallback.
        if not live_manager.gcode_lines:
            fp = None
            if req.scaffold_id:
                try:
                    m = scaffold_manager.get(req.scaffold_id)
                    fp = Path(m["project_dir"]) / "gcode" / "final.gcode"
                except Exception:
                    fp = None
            if (not fp or not fp.exists()):
                for meta in scaffold_manager.list():
                    candidate = Path(meta["project_dir"]) / "gcode" / "final.gcode"
                    if candidate.exists():
                        fp = candidate
                        break
            if fp and fp.exists():
                await live_manager.load_gcode(fp.read_text(encoding="utf-8").splitlines())
        if req.command == "step_line":
            await live_manager.step_line()
        else:
            await live_manager.step_motion()
    elif req.command == "firmware_restart": await live_manager.firmware_restart()
    else: raise HTTPException(status_code=400, detail=f"Unknown command: {req.command}")
    return live_manager.get_status()

@app.get("/api/live/status")
async def live_status_stream():
    async def event_generator():
        queue = asyncio.Queue()
        live_manager.set_on_update(lambda s: queue.put_nowait(s))
        
        # Send initial status
        yield f"data: {live_manager.get_status().model_dump_json()}\n\n"
        
        try:
            while True:
                status = await queue.get()
                yield f"data: {status.model_dump_json()}\n\n"
        except asyncio.CancelledError:
            live_manager.set_on_update(None)

    return StreamingResponse(event_generator(), media_type="text/event-stream")

@app.exception_handler(BioprintOSError)
async def bioprintos_error_handler(request, exc: BioprintOSError):
    return JSONResponse(status_code=400, content={"error": type(exc).__name__, "message": str(exc)})

@app.get("/")
async def serve_index():
    idx = FRONTEND_DIR / "index.html"
    return HTMLResponse(content=idx.read_text(encoding="utf-8") if idx.exists() else "<h1>BioPrintOS API</h1>")

@app.get("/static/{file_path:path}")
async def serve_static(file_path: str):
    fpo = FRONTEND_DIR / file_path
    if not fpo.is_file(): return JSONResponse({"error": "Not found"}, status_code=404)
    mt = {".js": "application/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".html": "text/html; charset=utf-8"}.get(fpo.suffix.lower(), "application/octet-stream")
    return FileResponse(str(fpo), media_type=mt)
