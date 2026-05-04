from __future__ import annotations
import re
from abc import ABC, abstractmethod
from dataclasses import dataclass
from pathlib import Path
from bioprintos.core import GcodeError
from bioprintos.models import GcodeFile, GcodeLayer, GcodeSegment, SegmentRole, ParseMode, Tool, LayerGroup, PoreInjectionConfig, PhotocuringConfig, PhotocuringPattern
from bioprintos.geometry import PoreDetector, GyroidPoreTrajectory

class FirmwareDialect(ABC):
    name: str
    @property
    @abstractmethod
    def move_commands(self) -> set[str]: ...
    @property
    @abstractmethod
    def tool_change_pattern(self) -> re.Pattern: ...
    @property
    @abstractmethod
    def extruder_absolute(self) -> str: ...
    @property
    @abstractmethod
    def extruder_relative(self) -> str: ...
    @abstractmethod
    def render_move(self, x: float | None, y: float | None, z: float | None, e: float | None, f: float | None, is_travel: bool) -> str: ...
    @abstractmethod
    def render_tool_change(self, firmware_index: int) -> str: ...
    @abstractmethod
    def render_set_e(self, value: float) -> str: ...

class KlipperDialect(FirmwareDialect):
    name = "klipper"
    @property
    def move_commands(self) -> set[str]: return {"G0", "G1"}
    @property
    def tool_change_pattern(self) -> re.Pattern: return re.compile(r"^T(\d+)(?:\s|;|$)")
    @property
    def extruder_absolute(self) -> str: return "M82"
    @property
    def extruder_relative(self) -> str: return "M83"

    def render_move(self, x, y, z, e, f, is_travel):
        cmd = "G0" if is_travel and e is None else "G1"
        parts = [cmd]
        if x is not None: parts.append(f"X{x:.4f}")
        if y is not None: parts.append(f"Y{y:.4f}")
        if z is not None: parts.append(f"Z{z:.4f}")
        if e is not None: parts.append(f"E{e:.5f}")
        if f is not None: parts.append(f"F{f:.0f}")
        return " ".join(parts)

    def render_tool_change(self, firmware_index): return f"T{firmware_index}"
    def render_set_e(self, value): return f"G92 E{value:.5f}"

_TYPE_MAP = {
    "external perimeter": SegmentRole.PERIMETER, "perimeter": SegmentRole.PERIMETER, "overhang perimeter": SegmentRole.PERIMETER,
    "thin wall": SegmentRole.PERIMETER, "infill": SegmentRole.INFILL, "internal infill": SegmentRole.INFILL,
    "bridge infill": SegmentRole.INFILL, "internal bridge infill": SegmentRole.INFILL, "internal bridge": SegmentRole.INFILL,
    "gap fill": SegmentRole.INFILL, "solid infill": SegmentRole.TOP_BOTTOM, "top solid infill": SegmentRole.TOP_BOTTOM,
    "top infill": SegmentRole.TOP_BOTTOM, "support material": SegmentRole.SUPPORT, "support material interface": SegmentRole.SUPPORT,
    "wipe": SegmentRole.TRAVEL, "custom": SegmentRole.RAW,
    "skirt/brim": SegmentRole.SKIRT, "skirt": SegmentRole.SKIRT, "brim": SegmentRole.SKIRT,
}

_PARAM_RE = re.compile(r"([XYZEFxyzef])([-+]?(?:\d+\.?\d*|\.\d+)(?:[Ee][-+]?\d+)?)")

@dataclass
class _ParserState:
    tool: int = 0
    x: float | None = None
    y: float | None = None
    z: float | None = None
    f: float | None = None
    role: SegmentRole = SegmentRole.RAW
    in_layer: bool = False

class GcodeParser:
    def __init__(self, mode=ParseMode.TOLERANT, dialect=None):
        self._mode = mode
        self._dialect = dialect or KlipperDialect()

    def parse(self, path: str | Path) -> GcodeFile:
        path = Path(path).resolve()
        if not path.exists(): raise GcodeError(f"G-code file not found: {path}")
        gcode = self._parse_file(path)
        gcode.source_path = path
        return gcode

    def _parse_file(self, path: Path) -> GcodeFile:
        state, header_lines, layers, current_layer = _ParserState(), [], [], None
        tool_re = self._dialect.tool_change_pattern
        move_cmds = {c.upper() for c in self._dialect.move_commands}
        try:
            with path.open("r", encoding="utf-8", errors="replace") as f:
                for raw_line in f:
                    stripped = raw_line.strip()
                    cmd_part = stripped.split(";")[0].strip()
                    cmd_upper = cmd_part.split()[0].upper() if cmd_part.split() else ""
                    if stripped == ";LAYER_CHANGE":
                        if current_layer: layers.append(current_layer)
                        current_layer = GcodeLayer(index=len(layers) + 1, z=state.z or 0.0)
                        state.in_layer = True
                        continue
                    if not state.in_layer:
                        header_lines.append(raw_line)
                        m = tool_re.match(stripped)
                        if m: state.tool = int(m.group(1))
                        continue
                    if stripped.startswith(";Z:"):
                        try:
                            z = float(stripped[3:])
                            current_layer.z = z
                            state.z = z
                        except: pass
                        current_layer.segments.append(GcodeSegment(role=SegmentRole.RAW, tool_index=state.tool, raw_line=raw_line))
                        continue
                    if stripped.startswith(";TYPE:"):
                        state.role = _TYPE_MAP.get(stripped[6:].lower(), SegmentRole.RAW)
                        current_layer.segments.append(GcodeSegment(role=SegmentRole.RAW, tool_index=state.tool, raw_line=raw_line))
                        continue
                    m = tool_re.match(cmd_upper)
                    if m:
                        state.tool = int(m.group(1))
                        current_layer.segments.append(GcodeSegment(role=SegmentRole.RAW, tool_index=state.tool, raw_line=raw_line))
                        continue
                    if cmd_upper in move_cmds:
                        current_layer.segments.append(self._parse_move(cmd_upper, cmd_part, raw_line, state))
                        continue
                    current_layer.segments.append(GcodeSegment(role=SegmentRole.RAW, tool_index=state.tool, raw_line=raw_line))
        except OSError as exc: raise GcodeError(f"Read error: {exc}")
        if current_layer: layers.append(current_layer)
        return GcodeFile(layers=layers, header_lines=header_lines, footer_lines=self._extract_footer(layers))

    def _parse_move(self, cmd, cmd_part, raw_line, state):
        p = {m.group(1).upper(): float(m.group(2)) for m in _PARAM_RE.finditer(cmd_part)}
        x, y, z, f, e = p.get("X"), p.get("Y"), p.get("Z"), p.get("F"), p.get("E")
        if x is not None: state.x = x
        if y is not None: state.y = y
        if z is not None: state.z = z
        if f is not None: state.f = f
        role = SegmentRole.TRAVEL if cmd=="G0" or (cmd=="G1" and e is None) else state.role
        return GcodeSegment(role=role, tool_index=state.tool, x=x, y=y, z=z, speed=f, extrusion=e, raw_line=raw_line)

    def _extract_footer(self, layers):
        if not layers: return []
        last, last_move = layers[-1], -1
        for i, s in enumerate(last.segments):
            if s.x is not None or s.y is not None: last_move = i
        if last_move == -1 or last_move >= len(last.segments)-1: return []
        footer = [s.raw_line for s in last.segments[last_move+1:]]
        last.segments = last.segments[:last_move+1]
        return footer

_F_RE = re.compile(r"\bF([0-9]*\.?[0-9]+)")
def _replace_f(raw_line, new_f):
    f_str = f"F{new_f:.0f}"
    if _F_RE.search(raw_line): return _F_RE.sub(f_str, raw_line)
    cp = raw_line.find(";")
    return (raw_line[:cp].rstrip() + " " + f_str + " " + raw_line[cp:]) if cp >= 0 else (raw_line.rstrip() + " " + f_str)

class PhotocuringProcessor:
    def apply_to_group(self, gcode, group):
        cfg = group.config.photocuring
        if not cfg or not cfg.enabled: return gcode
        ta = group.config.tool_assignments or {}
        default = group.config.tool_index if group.config.tool_index is not None else 0
        uv_tool      = cfg.tool_index if cfg.tool_index is not None else ta.get('photocuring')
        restore_tool = ta.get('infill', ta.get('perimeter', default))
        new_layers = []
        for layer in gcode.layers:
            if not group.contains_layer(layer.index):
                new_layers.append(layer)
                continue
            rel = layer.index - group.layer_range[0]
            if rel < (cfg.first_layer - 1):
                new_layers.append(layer)
                continue
            if cfg.last_layer is not None and rel >= cfg.last_layer:
                new_layers.append(layer)
                continue
            if rel % cfg.every_n_layers != 0:
                new_layers.append(layer)
                continue
            uv_segs = self._build_uv_block(layer, cfg, uv_tool, restore_tool)
            new_layers.append(GcodeLayer(index=layer.index, z=layer.z, segments=layer.segments + uv_segs))
        return GcodeFile(source_path=gcode.source_path, layers=new_layers, header_lines=gcode.header_lines, footer_lines=gcode.footer_lines)

    def _build_uv_block(self, layer, cfg, uv_tool=None, restore_tool=None):
        if cfg.custom_gcode_block.strip():
            segs = [GcodeSegment(role=SegmentRole.RAW, raw_line=";PHOTOCURING\n")]
            segs += [GcodeSegment(role=SegmentRole.PHOTOCURING, raw_line=l + "\n") for l in cfg.custom_gcode_block.splitlines() if l.strip()]
            segs.append(GcodeSegment(role=SegmentRole.RAW, raw_line=";PHOTOCURING_END\n"))
            return segs
        segs = [GcodeSegment(role=SegmentRole.RAW, raw_line=";PHOTOCURING\n")]
        if uv_tool is not None:
            segs.append(GcodeSegment(role=SegmentRole.RAW, raw_line=f"T{uv_tool}\n"))
        f_val = int(cfg.sweep_speed * 60)
        if cfg.pattern == PhotocuringPattern.CENTER_POINT:
            cx, cy = self._bbox_center(layer)
            segs.append(GcodeSegment(role=SegmentRole.TRAVEL, raw_line=f"G0 X{cx:.3f} Y{cy:.3f} F{f_val}\n"))
            segs.append(GcodeSegment(role=SegmentRole.PHOTOCURING, raw_line=f"G4 S{cfg.exposure_time:.1f} ; UV dwell\n"))
        elif cfg.pattern == PhotocuringPattern.FOLLOW_PATH:
            extruding = {SegmentRole.PERIMETER, SegmentRole.INFILL, SegmentRole.TOP_BOTTOM, SegmentRole.SKIRT}
            for s in layer.segments:
                if s.x is not None and s.y is not None:
                    if s.role in extruding:
                        segs.append(GcodeSegment(role=SegmentRole.PHOTOCURING, raw_line=f"G1 X{s.x:.3f} Y{s.y:.3f} F{f_val}\n"))
                    else:
                        segs.append(GcodeSegment(role=SegmentRole.TRAVEL, raw_line=f"G0 X{s.x:.3f} Y{s.y:.3f} F{f_val}\n"))
        elif cfg.pattern == PhotocuringPattern.LINEAR_SWEEP:
            segs.extend(self._linear_sweep(layer, cfg))
        if restore_tool is not None and uv_tool is not None and restore_tool != uv_tool:
            segs.append(GcodeSegment(role=SegmentRole.RAW, raw_line=f"T{restore_tool}\n"))
        segs.append(GcodeSegment(role=SegmentRole.RAW, raw_line=";PHOTOCURING_END\n"))
        return segs

    def _bbox_center(self, layer):
        xs = [s.x for s in layer.segments if s.x is not None]
        ys = [s.y for s in layer.segments if s.y is not None]
        if not xs or not ys: return 0.0, 0.0
        return (min(xs) + max(xs)) / 2, (min(ys) + max(ys)) / 2

    def _linear_sweep(self, layer, cfg):
        xs = [s.x for s in layer.segments if s.x is not None]
        ys = [s.y for s in layer.segments if s.y is not None]
        if not xs or not ys: return []
        x_min, x_max = min(xs), max(xs)
        y_min, y_max = min(ys), max(ys)
        f_val = int(cfg.sweep_speed * 60)
        spacing = cfg.sweep_line_spacing
        segs, y = [], y_min
        left_to_right = True
        while y <= y_max + 1e-6:
            x_start, x_end = (x_min, x_max) if left_to_right else (x_max, x_min)
            # Move to the start of the sweep line (travel)
            segs.append(GcodeSegment(role=SegmentRole.TRAVEL, raw_line=f"G0 X{x_start:.3f} Y{y:.3f} F{f_val}\n"))
            # Execute the sweep line (curing)
            segs.append(GcodeSegment(role=SegmentRole.PHOTOCURING, raw_line=f"G1 X{x_end:.3f} Y{y:.3f} F{f_val}\n"))
            y += spacing
            left_to_right = not left_to_right
        return segs

class GcodePostProcessor:
    def process(self, gcode, groups, tools, layer_height, pore_injection_config=None, fill_pattern="grid"):
        res = self.apply_layer_groups(gcode, groups)
        res = self.apply_role_tool_changes(res, groups, tools)
        for group in groups:
            if group.config.pore_injection and group.config.pore_injection.enabled:
                res = PoreInjectionProcessor().apply_to_group(res, group, fill_pattern)
            if group.config.photocuring and group.config.photocuring.enabled:
                res = PhotocuringProcessor().apply_to_group(res, group)
        if not groups and pore_injection_config and pore_injection_config.enabled:
            res = PoreInjectionProcessor().apply(res, pore_injection_config, fill_pattern)
        res = self._deduplicate_tool_changes(res)
        res = self.apply_tool_changes(res, tools)
        return res

    def _deduplicate_tool_changes(self, gcode):
        """Remove T{a} commands that are immediately superseded by another T{b} with no movement between them."""
        tr = re.compile(r"^T(\d+)(?:\s|;|$)")
        move_re = re.compile(r"^G[01]\b", re.IGNORECASE)
        new_layers = []
        for layer in gcode.layers:
            segs, ns = layer.segments, []
            i = 0
            while i < len(segs):
                s = segs[i]
                if tr.match(s.raw_line.strip()):
                    # Look ahead: skip this T if another T appears before the next movement
                    j = i + 1
                    while j < len(segs) and not move_re.match(segs[j].raw_line.strip().split(';')[0].strip()):
                        if tr.match(segs[j].raw_line.strip()):
                            break
                        j += 1
                    if j < len(segs) and tr.match(segs[j].raw_line.strip()):
                        i += 1
                        continue
                ns.append(s)
                i += 1
            new_layers.append(GcodeLayer(index=layer.index, z=layer.z, segments=ns))
        return GcodeFile(source_path=gcode.source_path, layers=new_layers, header_lines=gcode.header_lines, footer_lines=gcode.footer_lines)

    def apply_role_tool_changes(self, gcode, groups, tools):
        """Insert T{n} commands at segment-role boundaries based on each group's tool_assignments."""
        if not groups: return gcode
        sg = sorted(groups, key=lambda g: g.layer_range[0])
        new_layers = []
        current_tool = None  # Track across all layers; None = firmware state unknown at print start
        for layer in gcode.layers:
            group = next((g for g in sg if g.contains_layer(layer.index)), None)
            if not group or group.config.tool_assignments is None:
                new_layers.append(layer)
                continue
            ta = group.config.tool_assignments
            default_tool = group.config.tool_index if group.config.tool_index is not None else 0
            ns = []
            for s in layer.segments:
                if s.role in (SegmentRole.TRAVEL, SegmentRole.RAW):
                    ns.append(s)
                    continue
                target = ta.get(s.role.value, default_tool)
                if target != current_tool:
                    ns.append(GcodeSegment(role=SegmentRole.RAW, raw_line=f"T{target}\n"))
                    current_tool = target
                ns.append(s)
            new_layers.append(GcodeLayer(index=layer.index, z=layer.z, segments=ns))
        return GcodeFile(source_path=gcode.source_path, layers=new_layers, header_lines=gcode.header_lines, footer_lines=gcode.footer_lines)

    def apply_layer_groups(self, gcode, groups):
        if not groups: return gcode
        sg = sorted(groups, key=lambda g: g.layer_range[0])
        new_layers = []
        for layer in gcode.layers:
            group = next((g for g in sg if g.contains_layer(layer.index)), None)
            if not group:
                new_layers.append(layer)
                continue
            cfg, ns = group.config, []
            if layer.index == group.layer_range[0] and cfg.on_enter_gcode.strip():
                ns.extend(self._raw_to_segs(cfg.on_enter_gcode))
            for s in layer.segments: ns.append(self._apply_cfg(s, cfg))
            if layer.index == group.layer_range[1] and cfg.on_exit_gcode.strip():
                ns.extend(self._raw_to_segs(cfg.on_exit_gcode))
            new_layers.append(GcodeLayer(index=layer.index, z=layer.z, segments=ns))
        return GcodeFile(source_path=gcode.source_path, layers=new_layers, header_lines=gcode.header_lines, footer_lines=gcode.footer_lines)

    def apply_tool_changes(self, gcode, tools):
        if not tools: return gcode
        tm = {t.firmware_index: t for t in tools}
        tr = re.compile(r"^T(\d+)(?:\s|;|$)")
        new_layers = []
        prev_tool = None
        for layer in gcode.layers:
            ns = []
            for s in layer.segments:
                m = tr.match(s.raw_line.strip())
                if m and int(m.group(1)) in tm:
                    t = tm[int(m.group(1))]
                    if prev_tool is not None and prev_tool.deactivation_gcode.strip():
                        ns.extend(self._raw_to_segs(prev_tool.deactivation_gcode))
                    ns.append(s)
                    if t.temperature > 0:
                        ns.append(GcodeSegment(role=SegmentRole.RAW, raw_line=f"M109 S{t.temperature:.1f} ; wait for tool temp\n"))
                    if t.toolchange_macro.strip():
                        ns.extend(self._raw_to_segs(t.toolchange_macro))
                    if t.offset_x or t.offset_y or t.offset_z:
                        o = [f"{k}{getattr(t,'offset_'+k.lower()):.3f}" for k in "XYZ" if getattr(t,'offset_'+k.lower())]
                        ns.append(GcodeSegment(role=SegmentRole.RAW, raw_line=f"G92 {' '.join(o)} ; tool offset\n"))
                    prev_tool = t
                else:
                    ns.append(s)
            new_layers.append(GcodeLayer(index=layer.index, z=layer.z, segments=ns))
        return GcodeFile(source_path=gcode.source_path, layers=new_layers, header_lines=gcode.header_lines, footer_lines=gcode.footer_lines)

    def _apply_cfg(self, s, cfg):
        if cfg.print_speed is None and cfg.travel_speed is None: return s
        is_ext = s.role in {SegmentRole.PERIMETER, SegmentRole.INFILL, SegmentRole.TOP_BOTTOM, SegmentRole.SUPPORT} and s.extrusion is not None
        is_trv = s.role == SegmentRole.TRAVEL
        spd = (cfg.print_speed * 60.0) if is_ext and cfg.print_speed else (cfg.travel_speed * 60.0) if is_trv and cfg.travel_speed else None
        return s.model_copy(update={"speed": spd, "raw_line": _replace_f(s.raw_line, spd)}) if spd else s

    def _raw_to_segs(self, text): return [GcodeSegment(role=SegmentRole.RAW, raw_line=l.strip() + "\n") for l in text.splitlines() if l.strip()]

class GcodeWriter:
    def write(self, gcode, output_path):
        out = Path(output_path).resolve()
        out.parent.mkdir(parents=True, exist_ok=True)
        try:
            with out.open("w", encoding="utf-8", newline="") as f:
                for l in gcode.header_lines: f.write(l if l.endswith("\n") else l + "\n")
                for layer in gcode.layers:
                    f.write(";LAYER_CHANGE\n")
                    for s in layer.segments: f.write(s.raw_line if s.raw_line.endswith("\n") else s.raw_line + "\n")
                for l in gcode.footer_lines: f.write(l if l.endswith("\n") else l + "\n")
        except OSError as exc: raise GcodeError(f"Write error: {exc}")
        return out

class PoreInjectionProcessor:
    _GYROID_PATTERNS = frozenset({"gyroid"})

    def apply(self, gcode, config, fill_pattern):
        if not config.enabled: return gcode
        targets     = self._resolve_targets(config, len(gcode.layers))
        return self._apply_to_targets(gcode, config, targets, fill_pattern)

    def apply_to_group(self, gcode: GcodeFile, group: LayerGroup, fill_pattern: str) -> GcodeFile:
        """Apply pore injection only to layers within a specific group's range."""
        if not group.config.pore_injection or not group.config.pore_injection.enabled:
            return gcode
        if fill_pattern == 'gyroid':
            return gcode
        cfg = group.config.pore_injection
        start, end = group.layer_range
        cfg_adjusted = cfg.model_copy()
        if cfg_adjusted.last_layer is None:
            cfg_adjusted.last_layer = end
        else:
            cfg_adjusted.last_layer = min(cfg_adjusted.last_layer, end)
        cfg_adjusted.first_layer = max(cfg_adjusted.first_layer, start)
        targets = self._resolve_targets(cfg_adjusted, len(gcode.layers))
        targets = {t for t in targets if start <= t <= end}
        ta = group.config.tool_assignments or {}
        default = group.config.tool_index if group.config.tool_index is not None else 0
        pore_tool   = ta.get('pore_fill', default)
        restore_tool = ta.get('infill', ta.get('perimeter', default))
        return self._apply_to_targets(gcode, cfg_adjusted, targets, fill_pattern, pore_tool, restore_tool)

    def _apply_to_targets(self, gcode: GcodeFile, config: PoreInjectionConfig,
                          targets: set, fill_pattern: str,
                          pore_tool: int | None = None, restore_tool: int | None = None) -> GcodeFile:
        """Apply pore injection to a specific set of target layers."""
        if not targets:
            return gcode
        use_traj   = fill_pattern in self._GYROID_PATTERNS
        new_layers = []

        for i, layer in enumerate(gcode.layers):
            if layer.index not in targets:
                new_layers.append(layer)
                continue

            if use_traj:
                try:
                    waypoints = GyroidPoreTrajectory().generate(layer, layer.index)
                except Exception:
                    new_layers.append(layer)
                    continue
                if not waypoints:
                    new_layers.append(layer)
                    continue
                extra = self._build_trajectory_segments(waypoints, layer.z, config)
            else:
                try:
                    centers = PoreDetector().detect(layer, gcode.layers[i-1] if i > 0 else None, config, fill_pattern)
                except Exception:
                    new_layers.append(layer)
                    continue
                if not centers:
                    new_layers.append(layer)
                    continue
                extra = self._build_segments(centers, layer.z, config)

            if pore_tool is not None and restore_tool is not None and pore_tool != restore_tool:
                tool_in  = [GcodeSegment(role=SegmentRole.RAW, raw_line=f"T{pore_tool}\n")]
                tool_out = [GcodeSegment(role=SegmentRole.RAW, raw_line=f"T{restore_tool}\n")]
                extra = tool_in + extra + tool_out

            new_layers.append(GcodeLayer(index=layer.index, z=layer.z, segments=layer.segments + extra))

        return GcodeFile(source_path=gcode.source_path, layers=new_layers, header_lines=gcode.header_lines, footer_lines=gcode.footer_lines)

    def _resolve_targets(self, cfg, total):
        last = min(cfg.last_layer, total) if cfg.last_layer else total
        return {i for i in range(cfg.first_layer, last+1) if (i-cfg.first_layer)%cfg.every_n_layers == 0}

    def _build_trajectory_segments(self, waypoints: list, z: float, cfg) -> list:
        """Emit a single continuous G1 path along the gyroid pore channel midlines."""
        if not waypoints:
            return []
        segs: list = []
        tf  = cfg.travel_speed   * 60.0
        inf = cfg.injection_speed * 60.0
        # Distribute extrusion_volume evenly across all moves in the trajectory
        ev_per_move = cfg.extrusion_volume / max(len(waypoints) - 1, 1)

        segs.append(GcodeSegment(role=SegmentRole.RAW, raw_line=";PORE_INJECTION gyroid_trajectory\n"))
        x0, y0 = waypoints[0]
        segs.append(GcodeSegment(
            role=SegmentRole.TRAVEL, x=x0, y=y0, z=z, speed=tf,
            raw_line=f"G0 X{x0:.4f} Y{y0:.4f} F{tf:.0f}\n",
        ))
        for x, y in waypoints[1:]:
            segs.append(GcodeSegment(
                role=SegmentRole.PORE_INJECTION, x=x, y=y, z=z,
                extrusion=ev_per_move, speed=inf,
                raw_line=f"G1 X{x:.4f} Y{y:.4f} E{ev_per_move:.5f} F{inf:.0f}\n",
            ))
        segs.append(GcodeSegment(role=SegmentRole.RAW, raw_line=";PORE_INJECTION_END\n"))
        return segs

    def _build_segments(self, centers, z, cfg):
        segs = []
        tf  = cfg.travel_speed    * 60.0
        inf = cfg.injection_speed * 60.0
        rf  = cfg.retract_speed   * 60.0
        ev  = cfg.extrusion_volume
        z_hop_z  = round(z + cfg.z_hop,  4)
        z_inject = round(z - cfg.z_dive, 4)

        for cx, cy in centers:
            segs.append(GcodeSegment(role=SegmentRole.RAW, raw_line=";PORE_INJECTION\n"))

            if cfg.retract_length > 0:
                segs.append(GcodeSegment(role=SegmentRole.RAW, raw_line=f"G1 E-{cfg.retract_length:.5f} F{rf:.0f}\n"))

            if cfg.z_hop > 0:
                segs.append(GcodeSegment(role=SegmentRole.TRAVEL, z=z_hop_z, speed=tf, raw_line=f"G0 Z{z_hop_z:.4f} F{tf:.0f}\n"))

            segs.append(GcodeSegment(role=SegmentRole.TRAVEL, x=cx, y=cy, z=z_hop_z if cfg.z_hop > 0 else z, speed=tf, raw_line=f"G0 X{cx:.4f} Y{cy:.4f} F{tf:.0f}\n"))

            if cfg.z_hop > 0:
                segs.append(GcodeSegment(role=SegmentRole.TRAVEL, z=z, speed=tf, raw_line=f"G0 Z{z:.4f} F{tf:.0f}\n"))

            if cfg.z_dive > 0:
                segs.append(GcodeSegment(role=SegmentRole.TRAVEL, z=z_inject, speed=tf, raw_line=f"G0 Z{z_inject:.4f} F{tf:.0f}\n"))

            if cfg.retract_length > 0:
                segs.append(GcodeSegment(role=SegmentRole.RAW, raw_line=f"G1 E{cfg.retract_length:.5f} F{rf:.0f}\n"))

            inject_z = z_inject if cfg.z_dive > 0 else z
            if cfg.action == "custom_gcode":
                for l in cfg.custom_gcode_block.splitlines():
                    if l.strip(): segs.append(GcodeSegment(role=SegmentRole.PORE_INJECTION, x=cx, y=cy, z=inject_z, raw_line=l.strip() + "\n"))
            else:
                segs.append(GcodeSegment(role=SegmentRole.PORE_INJECTION, x=cx, y=cy, z=inject_z, extrusion=ev, speed=inf, raw_line=f"G1 E{ev:.5f} F{inf:.0f}\n"))

            if cfg.z_dive > 0:
                segs.append(GcodeSegment(role=SegmentRole.TRAVEL, z=z, speed=tf, raw_line=f"G0 Z{z:.4f} F{tf:.0f}\n"))

        segs.append(GcodeSegment(role=SegmentRole.RAW, raw_line=";PORE_INJECTION_END\n"))
        return segs
