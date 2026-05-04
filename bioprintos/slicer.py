from __future__ import annotations
import subprocess
import threading
from pathlib import Path
from uuid import uuid4
from typing import Callable
import math
from bioprintos.core import SYSTEM_PRUSA_SLICER, PROFILES_DIR, PROFILES_TMP_DIR, SlicerError, validate_model_transform, _scale_stl_binary
from bioprintos.models import ScaffoldConfig, SlicerProfile, SliceJob, SliceJobStatus, LayerGroup, GcodeFile, GcodeLayer, Printer, BedShape
from bioprintos.gcode import GcodeParser

PROGRESS_STEPS = ["Processing triangulated mesh", "Generating perimeters", "Preparing infill", "Generating infill", "Generating support material", "Exporting G-code", "Done"]
CLI_SAFE_KEYS = frozenset({"layer_height", "perimeters", "top_solid_layers", "bottom_solid_layers", "fill_pattern", "fill_density", "fill_angle", "extrusion_width", "first_layer_height", "bottom_solid_min_thickness", "top_solid_min_thickness", "rotate_x", "rotate_y", "rotate", "scale"})

def _printer_bed_shape(printer: Printer) -> str:
    """Build a PrusaSlicer bed_shape string from the printer config (corner at 0,0)."""
    if printer.bed_shape == BedShape.CIRCULAR:
        d = max(1.0, printer.bed_diameter)
        r, cx, cy = d / 2, d / 2, d / 2
        pts = []
        for i in range(72):
            a = 2 * math.pi * i / 72
            pts.append(f"{cx + r*math.cos(a):.3f}x{cy + r*math.sin(a):.3f}")
        return ",".join(pts)
    bx = max(1.0, printer.bed_x)
    by = max(1.0, printer.bed_y)
    return f"0x0,{bx}x0,{bx}x{by},0x{by}"

class ProfileBuilder:
    def __init__(self, profiles_dir=None, printer: Printer | None = None):
        self._profiles_dir = Path(profiles_dir) if profiles_dir else PROFILES_DIR
        self._printer = printer

    def build(self, config: ScaffoldConfig) -> SlicerProfile:
        p = SlicerProfile.load(self._profiles_dir / f"{config.base_profile}.ini")
        overrides = config.to_ini_overrides()
        if self._printer:
            overrides["bed_shape"] = _printer_bed_shape(self._printer)
            overrides["max_print_height"] = str(self._printer.bed_z)
        for k, v in overrides.items(): p.set(k, v)
        p.cli_overrides = {k: v for k, v in overrides.items() if k in CLI_SAFE_KEYS}
        p.original_config = config
        return p

class SlicerEngine:
    def __init__(self, binary_path=None): self._binary = Path(binary_path).resolve() if binary_path else SYSTEM_PRUSA_SLICER

    def slice(self, stl_p: Path, profile: str|Path|SlicerProfile, out_p: Path) -> Path:
        stl_p, out_p = Path(stl_p).resolve(), Path(out_p).resolve()
        cli_ovr = profile.cli_overrides.copy() if isinstance(profile, SlicerProfile) else {}
        prof_p = self._resolve_profile(profile)
        self._validate(stl_p, prof_p)
        out_p.parent.mkdir(parents=True, exist_ok=True)
        cmd = self._build_cmd(stl_p, prof_p, out_p, cli_ovr, profile.original_config if isinstance(profile, SlicerProfile) else None)
        ret, out, err = self._run(cmd)
        if ret != 0: raise SlicerError(f"Exit {ret}. err: {err}")
        if not out_p.exists(): raise SlicerError("No output created.")
        return out_p

    def slice_async(self, stl_p, profile, out_p, on_prog=None) -> SliceJob:
        stl_p, out_p = Path(stl_p).resolve(), Path(out_p).resolve()
        cli_ovr = profile.cli_overrides.copy() if isinstance(profile, SlicerProfile) else {}
        prof_p = self._resolve_profile(profile)
        job = SliceJob(stl_path=stl_p, profile_path=prof_p, output_path=out_p)
        def _worker():
            job.status = SliceJobStatus.RUNNING
            try:
                self._validate(stl_p, prof_p)
                out_p.parent.mkdir(parents=True, exist_ok=True)
                cmd = self._build_cmd(stl_p, prof_p, out_p, cli_ovr, profile if isinstance(profile, ScaffoldConfig) else None)
                self._run_prog(cmd, job, on_prog)
                if job.status != SliceJobStatus.FAILED:
                    if out_p.exists(): job.gcode_path, job.progress, job.status = out_p, 1.0, SliceJobStatus.DONE
                    else: job.status, job.error_message = SliceJobStatus.FAILED, "No output."
            except Exception as e: job.status, job.error_message = SliceJobStatus.FAILED, str(e)
        threading.Thread(target=_worker, daemon=True).start()
        return job

    def _resolve_profile(self, p):
        if isinstance(p, SlicerProfile):
            PROFILES_TMP_DIR.mkdir(parents=True, exist_ok=True)
            tmp = PROFILES_TMP_DIR / f"{p.name}_{uuid4().hex[:8]}.ini"
            p.save(tmp)
            return tmp
        return Path(PROFILES_DIR / f"{p}.ini" if isinstance(p, str) else p).resolve()

    def _validate(self, s, p):
        if not self._binary.exists(): raise SlicerError(f"Binary not found: {self._binary}")
        if not s.exists(): raise SlicerError(f"STL not found: {s}")
        if not p.exists(): raise SlicerError(f"Profile not found: {p}")

    def _build_cmd(self, stl_p, prof_p, out_p, cli_ovr, cfg):
        cmd = [str(self._binary), "--export-gcode", "--load", str(prof_p)]
        if cfg:
            vt = validate_model_transform(scale=cfg.model_scale, scale_x=cfg.model_scale_x, scale_y=cfg.model_scale_y, scale_z=cfg.model_scale_z, rot_x=cfg.model_rot_x, rot_y=cfg.model_rot_y, rot_z=cfg.model_rot_z, pos_x=cfg.model_pos_x, pos_y=cfg.model_pos_y, pos_z=cfg.model_pos_z)
            s, sx, sy, sz = vt['model_scale'], vt['model_scale_x'], vt['model_scale_y'], vt['model_scale_z']
            sx, sy, sz = sx or s, sy or s, sz or s
            if sx == sy == sz: (sx != 1.0) and cmd.extend(["--scale", str(sx)])
            else:
                scaled = out_p.parent / f"_prescaled_{stl_p.stem}.stl"
                _scale_stl_binary(stl_p, scaled, sx, sz, sy); stl_p = scaled
            vt['model_rot_x'] and cmd.extend(["--rotate-x", str(vt['model_rot_x'])])
            vt['model_rot_y'] and cmd.extend(["--rotate-y", str(vt['model_rot_y'])])
            vt['model_rot_z'] and cmd.extend(["--rotate", str(vt['model_rot_z'])])
            cmd.extend(["--center", f"{vt['model_pos_x']},{vt['model_pos_y']}"])
        for k, v in (cli_ovr or {}).items(): cmd.extend([f"--{k.replace('_','-')}", str(v)])
        cmd.extend(["--output", str(out_p), str(stl_p)])
        return cmd

    def slice_with_prog(self, stl_p: Path, profile, out_p: Path, on_prog=None) -> Path:
        stl_p, out_p = Path(stl_p).resolve(), Path(out_p).resolve()
        cli_ovr = profile.cli_overrides.copy() if isinstance(profile, SlicerProfile) else {}
        prof_p = self._resolve_profile(profile)
        self._validate(stl_p, prof_p)
        out_p.parent.mkdir(parents=True, exist_ok=True)
        cmd = self._build_cmd(stl_p, prof_p, out_p, cli_ovr, profile.original_config if isinstance(profile, SlicerProfile) else None)
        job = SliceJob(stl_path=stl_p, profile_path=prof_p, output_path=out_p)
        self._run_prog(cmd, job, on_prog)
        if job.status == SliceJobStatus.FAILED: raise SlicerError(job.error_message or "Slice failed")
        if not out_p.exists(): raise SlicerError("No output created.")
        return out_p

    def _run(self, cmd):
        r = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace")
        return r.returncode, r.stdout, r.stderr

    def _run_prog(self, cmd, job, on_p):
        proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, encoding="utf-8", errors="replace")
        n, seen, lines = len(PROGRESS_STEPS), 0, []
        for l in proc.stdout or []:
            l = l.strip(); lines.append(l)
            for s in PROGRESS_STEPS:
                if s.lower() in l.lower():
                    seen += 1; pr = min(seen/n, 0.99); job.progress = pr
                    if on_p: on_p(pr, s)
                    break
        proc.wait()
        if proc.returncode != 0: job.status, job.error_message = SliceJobStatus.FAILED, f"Code {proc.returncode}. " + "\n".join(lines[-10:])

class MultiSlicer:
    def __init__(self, engine=None, builder=None, printer: Printer | None = None):
        self.engine = engine or SlicerEngine()
        self.builder = builder or ProfileBuilder(printer=printer)
        self.parser = GcodeParser()

    def needs_multi_slice(self, groups: list[LayerGroup]) -> bool:
        bg = self._find_base(groups)
        bid = bg.id if bg else None
        return any(g.id != bid and self._has_params(g) for g in groups)

    def slice_and_stitch(self, stl_p, groups, base_cfg, g_dir, on_prog=None) -> GcodeFile:
        eff = self.build_eff(base_cfg, groups)
        bp = g_dir / "slice_base.gcode"
        bg = self._find_base(groups)
        bid = bg.id if bg else None
        gtp = sorted([g for g in groups if g.id != bid and self._has_params(g)], key=lambda g: g.layer_range[0])
        total_passes = 1 + len(gtp)
        def _phase_prog(phase_idx):
            def _cb(val, step=None):
                if on_prog: on_prog(min((phase_idx + val) / total_passes, 0.99), step)
            return _cb
        self.engine.slice_with_prog(stl_p, self.builder.build(eff), bp, on_prog=_phase_prog(0))
        bgcode = self.parser.parse(bp)
        def pick(src, az, si, mc=None):
            m = sorted([l for l in src if l.z > az + 1e-6], key=lambda l: l.z)
            if mc: m = m[:mc]
            return [GcodeLayer(index=si+i, z=l.z, segments=l.segments) for i, l in enumerate(m)]
        out, cz, ci = [], 0.0, 0
        for idx, g in enumerate(gtp):
            s, e = g.layer_range
            ng = s - 1 - ci
            if ng > 0:
                gap = pick(bgcode.layers, cz, ci+1, ng); out.extend(gap)
                if gap: cz, ci = gap[-1].z, gap[-1].index
            gc = self._build_cfg(eff, g)
            gp = g_dir / f"slice_group_{g.id[:8]}.gcode"
            self.engine.slice_with_prog(stl_p, self.builder.build(gc), gp, on_prog=_phase_prog(idx + 1))
            gg = self.parser.parse(gp)
            gl = pick(gg.layers, cz, ci+1, e-s+1); out.extend(gl)
            if gl: cz, ci = gl[-1].z, gl[-1].index
        out.extend(pick(bgcode.layers, cz, ci+1))
        return GcodeFile(source_path=bp, layers=out, header_lines=bgcode.header_lines, footer_lines=bgcode.footer_lines)

    def build_eff(self, cfg, groups) -> ScaffoldConfig:
        bg = self._find_base(groups)
        return self._build_cfg(cfg, bg) if bg and self._has_params(bg) else cfg

    def _has_params(self, g):
        c = g.config
        return any([c.layer_height, c.perimeters is not None, c.infill_percentage is not None, c.fill_pattern, c.infill_angle is not None, c.extrusion_width, c.first_layer_height, c.top_solid_layers is not None, c.bottom_solid_layers is not None, c.infill_overlap is not None, c.external_perimeters_first is not None, c.thin_walls is not None, c.solid_fill_pattern, bool(c.extra_overrides)])

    def _find_base(self, gs):
        c = sorted((g for g in gs if g.layer_range[0] == 1), key=lambda g: g.layer_range[1], reverse=True)
        return c[0] if c else None

    def _build_cfg(self, b, g):
        gc, o = g.config, {}
        if gc.layer_height: o["layer_height"] = gc.layer_height
        if gc.perimeters is not None: o["perimeters"] = gc.perimeters
        if gc.infill_percentage is not None: o["fill_density"] = gc.infill_percentage
        if gc.fill_pattern: o["fill_pattern"] = gc.fill_pattern
        if gc.infill_angle is not None: o["infill_angle"] = gc.infill_angle
        if gc.extrusion_width: o["extrusion_width"] = gc.extrusion_width
        if gc.first_layer_height: o["first_layer_height"] = gc.first_layer_height
        if gc.top_solid_layers is not None: o["top_solid_layers"] = gc.top_solid_layers
        if gc.bottom_solid_layers is not None: o["bottom_solid_layers"] = gc.bottom_solid_layers
        if gc.infill_overlap is not None: o["infill_overlap"] = gc.infill_overlap
        if gc.external_perimeters_first is not None: o["external_perimeters_first"] = gc.external_perimeters_first
        if gc.thin_walls is not None: o["thin_walls"] = gc.thin_walls
        if gc.solid_fill_pattern: o["solid_fill_pattern"] = gc.solid_fill_pattern
        if gc.extra_overrides: o["extra_overrides"] = {**b.extra_overrides, **gc.extra_overrides}
        c = b.model_copy(update=o) if o else b
        if c.first_layer_height > c.layer_height: c = c.model_copy(update={"first_layer_height": c.layer_height})
        return c
