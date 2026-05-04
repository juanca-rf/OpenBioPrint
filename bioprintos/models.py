from __future__ import annotations
from enum import Enum
from pathlib import Path
from uuid import uuid4
from pydantic import BaseModel, Field, model_validator
from bioprintos.core import SlicerError

class ParseMode(str, Enum):
    STRICT   = "strict"
    TOLERANT = "tolerant"

class InfillConfig(BaseModel):
    """Infill pattern configuration."""
    pattern: str = "grid"
    percentage: float = 30.0
    angle: float = 0.0
    angle_increment: float = 0.0
    line_width: float = 0.4
    bbox_x: tuple[float, float] = (-5.0, 5.0)
    bbox_y: tuple[float, float] = (-5.0, 5.0)
    infill_margin: float = 0.0

class InjectionAction(str, Enum):
    G1_EXTRUDE   = "g1_extrude"
    CUSTOM_GCODE = "custom_gcode"

class PoreInjectionConfig(BaseModel):
    """Material injection configuration in the scaffold pores."""
    enabled:              bool  = False
    every_n_layers:       int   = Field(default=1,   ge=1)
    first_layer:          int   = Field(default=1,   ge=1)
    last_layer:           int | None = None
    action:               InjectionAction = InjectionAction.G1_EXTRUDE
    extrusion_volume:     float = Field(default=0.5, gt=0)
    injection_speed:      float = Field(default=5.0, gt=0)
    travel_speed:         float = Field(default=100.0, gt=0)
    custom_gcode_block:   str   = ""
    area_threshold:       float = Field(default=0.5, ge=0.0, le=1.0)
    pore_size_override:   float | None = None
    z_hop:                float = Field(default=0.0, ge=0.0)
    z_dive:               float = Field(default=0.0, ge=0.0)
    retract_length:       float = Field(default=0.0, ge=0.0)
    retract_speed:        float = Field(default=25.0, gt=0)

class PhotocuringPattern(str, Enum):
    CENTER_POINT = "center_point"
    FOLLOW_PATH  = "follow_path"
    LINEAR_SWEEP = "linear_sweep"

class PhotocuringConfig(BaseModel):
    enabled:            bool  = False
    every_n_layers:     int   = Field(default=1, ge=1)
    first_layer:        int   = Field(default=1, ge=1)
    last_layer:         int | None = None
    pattern:            PhotocuringPattern = PhotocuringPattern.CENTER_POINT
    exposure_time:      float = Field(default=2.0, gt=0)
    sweep_speed:        float = Field(default=30.0, gt=0)
    sweep_line_spacing: float = Field(default=1.0, gt=0)
    tool_index:         int | None = None
    custom_gcode_block: str = ""

class ScaffoldConfig(BaseModel):
    """Scaffold configuration."""
    id: str = Field(default_factory=lambda: str(uuid4()))
    name: str = "scaffold"
    stl_path: str
    base_profile: str = "bioprint_default"
    layer_height: float = 0.2
    perimeters: int = Field(default=1, ge=0)
    fill_density: float = 30.0
    fill_pattern: str = "grid"
    infill_angle: float = 0.0
    extrusion_width: float = 0.45
    top_solid_layers: int = Field(default=0, ge=0)
    bottom_solid_layers: int = Field(default=0, ge=0)
    first_layer_height: float = 0.2
    infill_overlap: float = 15.0
    infill_anchor: str = "0"
    infill_anchor_max: str = "0"
    external_perimeters_first: bool = False
    thin_walls: bool = True
    solid_fill_pattern: str = "rectilinear"
    closure_layers_bottom: int = 0
    closure_layers_top: int = 0
    pore_injection: PoreInjectionConfig = Field(default_factory=PoreInjectionConfig)
    model_pos_x: float = 0.0
    model_pos_y: float = 0.0
    model_pos_z: float = 0.0
    model_rot_x: float = 0.0
    model_rot_y: float = 0.0
    model_rot_z: float = 0.0
    model_scale: float = 1.0
    model_scale_x: float | None = None
    model_scale_y: float | None = None
    model_scale_z: float | None = None
    extra_overrides: dict[str, str] = Field(default_factory=dict)

    def to_ini_overrides(self) -> dict[str, str]:
        overrides: dict[str, str] = {}
        overrides["layer_height"] = str(self.layer_height)
        overrides["perimeters"] = str(self.perimeters)
        overrides["fill_density"] = f"{self.fill_density}%"
        overrides["fill_pattern"] = self.fill_pattern
        overrides["fill_angle"] = str(int(self.infill_angle))
        overrides["extrusion_width"] = str(self.extrusion_width)
        overrides["top_solid_layers"] = str(self.top_solid_layers)
        overrides["bottom_solid_layers"] = str(self.bottom_solid_layers)
        overrides["first_layer_height"] = str(self.first_layer_height)
        overrides["infill_overlap"] = f"{self.infill_overlap}%"
        overrides["infill_anchor"] = self.infill_anchor
        overrides["infill_anchor_max"] = self.infill_anchor_max
        overrides["external_perimeters_first"] = "1" if self.external_perimeters_first else "0"
        overrides["thin_walls"] = "1" if self.thin_walls else "0"
        overrides["solid_fill_pattern"] = self.solid_fill_pattern
        overrides["bottom_solid_min_thickness"] = "0"
        overrides["top_solid_min_thickness"] = "0"
        overrides["ensure_vertical_shell_thickness"] = "0"
        overrides["solid_infill_below_area"] = "0"
        overrides["solid_infill_every_layers"] = "0"
        overrides.update(self.extra_overrides)
        return overrides

class LayerGroupConfig(BaseModel):
    layer_height: float | None = None
    perimeters: int | None = None
    infill_percentage: float | None = None
    fill_pattern: str | None = None
    infill_angle: float | None = None
    extrusion_width: float | None = None
    first_layer_height: float | None = None
    top_solid_layers: int | None = None
    bottom_solid_layers: int | None = None
    infill_overlap: float | None = None
    external_perimeters_first: bool | None = None
    thin_walls: bool | None = None
    solid_fill_pattern: str | None = None
    extra_overrides: dict[str, str] | None = None
    print_speed: float | None = None
    travel_speed: float | None = None
    tool_index: int | None = None
    tool_assignments: dict[str, int] | None = None
    on_enter_gcode: str = ""
    on_exit_gcode: str = ""
    pore_injection: PoreInjectionConfig | None = None
    photocuring: PhotocuringConfig | None = None

class LayerGroup(BaseModel):
    id: str = Field(default_factory=lambda: str(uuid4()))
    name: str
    layer_range: tuple[int, int]
    config: LayerGroupConfig = Field(default_factory=LayerGroupConfig)
    z_range: tuple[float, float] | None = None

    @model_validator(mode="after")
    def _validate_range(self) -> LayerGroup:
        start, end = self.layer_range
        if start < 1: raise ValueError(f"layer_range start must be ≥ 1, got {start}")
        if end < start: raise ValueError(f"layer_range end ({end}) must be ≥ start ({start})")
        return self

    def compute_z_range(self, layer_height: float) -> tuple[float, float]:
        start, end = self.layer_range
        return (round(start * layer_height, 6), round(end * layer_height, 6))

    def contains_layer(self, layer_index: int) -> bool:
        return self.layer_range[0] <= layer_index <= self.layer_range[1]

class GcodeFlavorEnum(str, Enum):
    KLIPPER      = "klipper"
    MARLIN       = "marlin"
    REPRAP       = "reprap"
    SMOOTHIE     = "smoothie"
    REPETIER     = "repetier"
    MAKERWARE    = "makerware"
    NO_EXTRUSION = "no-extrusion"

class BedShape(str, Enum):
    RECTANGULAR = "rectangular"
    CIRCULAR    = "circular"

# ConnectionType and PrinterConnectionConfig moved to live_manager.py for modularity
from bioprintos.live_manager import ConnectionType, PrinterConnectionConfig

class Printer(BaseModel):
    id:               str = Field(default_factory=lambda: str(uuid4()))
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
    connection:       PrinterConnectionConfig = Field(default_factory=PrinterConnectionConfig)

Printer.model_rebuild()

class ToolType(str, Enum):
    SYRINGE_PUMP  = "syringe_pump"
    PNEUMATIC     = "pneumatic"
    THERMOPLASTIC = "thermoplastic_extruder"
    INKJET        = "inkjet"
    CUSTOM        = "custom"

class ToolRole(str, Enum):
    PERIMETER   = "perimeter"
    INFILL      = "infill"
    PORE_FILL   = "pore_fill"
    SUPPORT     = "support"
    TOP_BOTTOM  = "top_bottom"
    SKIRT       = "skirt"
    PHOTOCURING = "photocuring"

class Tool(BaseModel):
    id:               str = Field(default_factory=lambda: str(uuid4()))
    name:             str
    firmware_index:   int
    type:             ToolType
    nozzle_diameter:  float
    offset_x:         float = 0.0
    offset_y:         float = 0.0
    offset_z:         float = 0.0
    temperature:      float = 0.0
    default_bioink_id: str | None = None
    roles:            list[ToolRole] = Field(default_factory=list)
    toolchange_macro:   str = ""
    deactivation_gcode: str = ""

class SliceJobStatus(str, Enum):
    PENDING = "pending"
    RUNNING = "running"
    DONE = "done"
    FAILED = "failed"

class SliceJob(BaseModel):
    id: str = Field(default_factory=lambda: str(uuid4()))
    stl_path: Path
    profile_path: Path
    output_path: Path
    status: SliceJobStatus = SliceJobStatus.PENDING
    progress: float = 0.0
    error_message: str | None = None
    gcode_path: Path | None = None
    model_config = {"arbitrary_types_allowed": True}

class SlicerProfile(BaseModel):
    path: Path
    name: str
    data: dict[str, str] = Field(default_factory=dict)
    cli_overrides: dict[str, str] = Field(default_factory=dict)
    original_config: ScaffoldConfig | None = None
    model_config = {"arbitrary_types_allowed": True}

    @classmethod
    def load(cls, path: Path) -> SlicerProfile:
        path = Path(path).resolve()
        if not path.exists():
            raise SlicerError(f"Profile file not found: {path}")
        data: dict[str, str] = {}
        try:
            for line in path.read_text(encoding="utf-8").splitlines():
                line = line.strip()
                if not line or line.startswith("#") or line.startswith(";"): continue
                if "=" in line:
                    key, _, value = line.partition("=")
                    data[key.strip()] = value.strip()
        except OSError as exc:
            raise SlicerError(f"Cannot read profile '{path}': {exc}") from exc
        return cls(path=path, name=path.stem, data=data)

    def save(self, path: Path | None = None) -> Path:
        dest = Path(path).resolve() if path else self.path
        dest.parent.mkdir(parents=True, exist_ok=True)
        lines = [f"# BioprintOS profile: {self.name}\n"]
        for key, value in sorted(self.data.items()):
            lines.append(f"{key} = {value}\n")
        try:
            dest.write_text("".join(lines), encoding="utf-8")
        except OSError as exc:
            raise SlicerError(f"Cannot write profile to '{dest}': {exc}") from exc
        return dest

    def set(self, key: str, value: str) -> None: self.data[key] = value
    def get(self, key: str, default: str | None = None) -> str | None: return self.data.get(key, default)

class SegmentRole(str, Enum):
    PERIMETER      = "perimeter"
    INFILL         = "infill"
    SUPPORT        = "support"
    TOP_BOTTOM     = "top_bottom"
    TRAVEL         = "travel"
    RAW            = "raw"
    PORE_INJECTION = "pore_injection"
    SKIRT          = "skirt"
    PHOTOCURING    = "photocuring"

class GcodeSegment(BaseModel):
    role:       SegmentRole
    tool_index: int = 0
    x:          float | None = None
    y:          float | None = None
    z:          float | None = None
    speed:      float | None = None
    extrusion:  float | None = None
    raw_line:   str = ""

class GcodeLayer(BaseModel):
    index:    int
    z:        float
    segments: list[GcodeSegment] = Field(default_factory=list)

class GcodeFile(BaseModel):
    source_path:  Path | None = None
    layers:       list[GcodeLayer] = Field(default_factory=list)
    header_lines: list[str] = Field(default_factory=list)
    footer_lines: list[str] = Field(default_factory=list)
    model_config = {"arbitrary_types_allowed": True}
