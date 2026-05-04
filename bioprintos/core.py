from __future__ import annotations
import math
import struct
import re
from pathlib import Path

# ── General Configuration ───────────────────────────────────────────────────
PROJECTS_DIR = Path("projects")
PROJECTS_DIR.mkdir(exist_ok=True)
SCAFFOLDS_DIR = PROJECTS_DIR / ".scaffolds"
GROUPS_STATE_FILE    = PROJECTS_DIR / ".state" / "groups.json"
TOOLS_STATE_FILE     = PROJECTS_DIR / ".state" / "tools.json"
PRINTERS_STATE_FILE  = PROJECTS_DIR / ".state" / "printers.json"

SYSTEM_PRUSA_SLICER = Path(r"C:\Program Files\Prusa3D\PrusaSlicer\prusa-slicer-console.exe")
PROFILES_DIR = Path(__file__).resolve().parent / "profiles"
PROFILES_TMP_DIR = PROFILES_DIR / "tmp"
FRONTEND_DIR = Path(__file__).resolve().parent / "frontend"

# =============================================================================
# EXCEPTIONS
# =============================================================================

class BioprintOSError(Exception):
    """Base of all project exceptions."""

class ScaffoldError(BioprintOSError): ...
class SlicerError(BioprintOSError): ...
class GcodeError(BioprintOSError): ...
class LayerGroupError(BioprintOSError): ...
class ToolError(BioprintOSError): ...
class PrinterError(BioprintOSError): ...
class PoreFillError(BioprintOSError): ...
class BioinkError(BioprintOSError): ...
class ProjectError(BioprintOSError): ...

# =============================================================================
# VALIDATION & HELPERS
# =============================================================================

def validate_model_transform(scale: float = 1.0, scale_x: float | None = None,
                            scale_y: float | None = None, scale_z: float | None = None,
                            rot_x: float = 0.0, rot_y: float = 0.0,
                            rot_z: float = 0.0, pos_x: float = 0.0, pos_y: float = 0.0,
                            pos_z: float = 0.0) -> dict:
    """Validate and normalize STL model transformation values."""
    s = max(0.1, min(10.0, scale or 1.0))
    return {
        'model_scale': s,
        'model_scale_x': max(0.01, min(10.0, scale_x)) if scale_x is not None else None,
        'model_scale_y': max(0.01, min(10.0, scale_y)) if scale_y is not None else None,
        'model_scale_z': max(0.01, min(10.0, scale_z)) if scale_z is not None else None,
        'model_rot_x': ((rot_x or 0) % 360 + 360) % 360,
        'model_rot_y': ((rot_y or 0) % 360 + 360) % 360,
        'model_rot_z': ((rot_z or 0) % 360 + 360) % 360,
        'model_pos_x': pos_x or 0.0,
        'model_pos_y': pos_y or 0.0,
        'model_pos_z': pos_z or 0.0,
    }

def _scale_stl_binary(src: Path, dest: Path, sx: float, sy: float, sz: float) -> None:
    """Apply per-axis scale to a binary STL, recomputing face normals."""
    raw = src.read_bytes()
    tri_count = struct.unpack_from('<I', raw, 80)[0]
    if len(raw) != 84 + tri_count * 50:
        raise ValueError("STL is not binary or is corrupt; cannot apply per-axis scaling")
    buf = bytearray(raw[:84])
    for i in range(tri_count):
        base = 84 + i * 50
        verts = []
        for j in range(3):
            x, y, z = struct.unpack_from('<3f', raw, base + 12 + j * 12)
            verts.append((x * sx, y * sy, z * sz))
        e1 = (verts[1][0]-verts[0][0], verts[1][1]-verts[0][1], verts[1][2]-verts[0][2])
        e2 = (verts[2][0]-verts[0][0], verts[2][1]-verts[0][1], verts[2][2]-verts[0][2])
        nx = e1[1]*e2[2] - e1[2]*e2[1]
        ny = e1[2]*e2[0] - e1[0]*e2[2]
        nz = e1[0]*e2[1] - e1[1]*e2[0]
        mag = (nx*nx + ny*ny + nz*nz) ** 0.5
        if mag > 0:
            nx, ny, nz = nx/mag, ny/mag, nz/mag
        attr = struct.unpack_from('<H', raw, base + 48)[0]
        buf += struct.pack('<12f', nx, ny, nz, *verts[0], *verts[1], *verts[2])
        buf += struct.pack('<H', attr)
    dest.write_bytes(bytes(buf))
