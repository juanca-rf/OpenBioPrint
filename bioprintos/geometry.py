from __future__ import annotations
import math
from abc import ABC, abstractmethod
from bioprintos.core import ScaffoldError, PoreFillError
from bioprintos.models import InfillConfig, PoreInjectionConfig, SegmentRole, GcodeLayer, GcodeSegment

try:
    from shapely.geometry import Polygon as _ShapelyPolygon, LineString as _ShapelyLineString
    from shapely.ops import unary_union as _shapely_unary_union
    _SHAPELY_AVAILABLE = True
except ImportError:
    _ShapelyPolygon = None          # type: ignore
    _ShapelyLineString = None       # type: ignore
    _shapely_unary_union = None     # type: ignore
    _SHAPELY_AVAILABLE = False

# =============================================================================
# INFILL
# =============================================================================

_REGISTRY: dict[str, type[InfillPattern]] = {}

class InfillRegistry:
    @staticmethod
    def register(name: str):
        def decorator(cls: type[InfillPattern]) -> type[InfillPattern]:
            if name in _REGISTRY: raise ScaffoldError(f"Infill pattern '{name}' already registered.")
            _REGISTRY[name] = cls
            return cls
        return decorator

    @staticmethod
    def get(name: str) -> InfillPattern:
        if name not in _REGISTRY:
            available = list(_REGISTRY.keys())
            raise ScaffoldError(f"Infill pattern '{name}' not registered. Available: {available}")
        return _REGISTRY[name]()

    @staticmethod
    def available() -> list[str]: return list(_REGISTRY.keys())

register_infill = InfillRegistry.register

class InfillPattern(ABC):
    @abstractmethod
    def generate(self, config: InfillConfig, layer_index: int) -> list[tuple[float, float]]: pass

def clip_line_to_box(px, py, dx, dy, x0, x1, y0, y1):
    t_min, t_max = -1e18, 1e18
    if abs(dx) > 1e-10:
        t1, t2 = (x0 - px) / dx, (x1 - px) / dx
        t_min, t_max = max(t_min, min(t1, t2)), min(t_max, max(t1, t2))
    elif px < x0 or px > x1: return None
    if abs(dy) > 1e-10:
        t1, t2 = (y0 - py) / dy, (y1 - py) / dy
        t_min, t_max = max(t_min, min(t1, t2)), min(t_max, max(t1, t2))
    elif py < y0 or py > y1: return None
    if t_min >= t_max - 1e-10: return None
    return ((px + t_min * dx, py + t_min * dy), (px + t_max * dx, py + t_max * dy))

def lines_at_angle(x0, x1, y0, y1, angle_rad, spacing, phase=0.0):
    cx, cy = (x0 + x1) / 2.0, (y0 + y1) / 2.0
    dx, dy = math.cos(angle_rad), math.sin(angle_rad)
    px, py = -math.sin(angle_rad), math.cos(angle_rad)
    half_diag = math.sqrt((x1 - x0) ** 2 + (y1 - y0) ** 2) / 2.0
    points = []
    if spacing <= 0: return points
    t = -half_diag + (phase % spacing)
    while t <= half_diag + spacing:
        seg = clip_line_to_box(cx + t * px, cy + t * py, dx, dy, x0, x1, y0, y1)
        if seg: points.extend(seg)
        t += spacing
    return points

@register_infill("grid")
class GridPattern(InfillPattern):
    def generate(self, config, layer_index: int) -> list[tuple[float, float]]:
        if config.percentage <= 0: return []
        angle_rad = math.radians(config.angle + layer_index * config.angle_increment)
        spacing = config.line_width / (config.percentage / 100.0)
        m = config.infill_margin
        x, y = (config.bbox_x[0] + m, config.bbox_x[1] - m), (config.bbox_y[0] + m, config.bbox_y[1] - m)
        return lines_at_angle(x[0], x[1], y[0], y[1], angle_rad, spacing) + \
               lines_at_angle(x[0], x[1], y[0], y[1], angle_rad + math.pi / 2, spacing)

@register_infill("lines")
class LinesPattern(InfillPattern):
    def generate(self, config, layer_index: int) -> list[tuple[float, float]]:
        if config.percentage <= 0: return []
        angle_rad = math.radians(config.angle + layer_index * config.angle_increment)
        spacing = config.line_width / (config.percentage / 100.0)
        m = config.infill_margin
        return lines_at_angle(config.bbox_x[0] + m, config.bbox_x[1] - m, config.bbox_y[0] + m, config.bbox_y[1] - m, angle_rad, spacing)

@register_infill("rectilinear")
class RectilinearPattern(LinesPattern): pass

@register_infill("gyroid")
class GyroidPattern(InfillPattern):
    def generate(self, config, layer_index: int) -> list[tuple[float, float]]:
        if config.percentage <= 0: return []
        m = config.infill_margin
        x0, x1 = config.bbox_x[0] + m, config.bbox_x[1] - m
        y0, y1 = config.bbox_y[0] + m, config.bbox_y[1] - m
        wavelength = max(config.line_width / (config.percentage / 100.0) * 1.2, config.line_width * 2.0)
        phase = (layer_index % 2) * math.pi / 2.0 + math.radians(config.angle + layer_index * config.angle_increment)
        points, n_lines = [], 60
        step_x = (x1 - x0) / n_lines
        for i in range(n_lines):
            x, x_next, k = x0 + i * step_x, x0 + (i + 1) * step_x, 2 * math.pi / wavelength
            try:
                y = (1.0 / k) * math.asin(max(-1.0, min(1.0, math.cos(k * x + phase)))) + (y0 + y1) / 2.0
                y_next = (1.0 / k) * math.asin(max(-1.0, min(1.0, math.cos(k * x_next + phase)))) + (y0 + y1) / 2.0
                if y0 <= y <= y1 and y0 <= y_next <= y1: points.extend([(x, y), (x_next, y_next)])
            except (ValueError, ZeroDivisionError): continue
        return points

@register_infill("honeycomb")
class HoneycombPattern(InfillPattern):
    def generate(self, config, layer_index: int) -> list[tuple[float, float]]:
        if config.percentage <= 0: return []
        m = config.infill_margin
        x0, x1 = config.bbox_x[0] + m, config.bbox_x[1] - m
        y0, y1 = config.bbox_y[0] + m, config.bbox_y[1] - m
        spacing = config.line_width / (config.percentage / 100.0) * 1.5
        side = spacing / math.sqrt(3)
        points = []
        for iy in range(int((y1 - y0) / (1.5 * side)) + 2):
            for ix in range(int((x1 - x0) / (spacing)) + 2):
                cx, cy = x0 + ix * spacing + (spacing / 2 if iy % 2 else 0), y0 + iy * 1.5 * side
                for a in range(6):
                    p1 = (cx + side * math.cos(a * math.pi / 3), cy + side * math.sin(a * math.pi / 3))
                    p2 = (cx + side * math.cos((a + 1) * math.pi / 3), cy + side * math.sin((a + 1) * math.pi / 3))
                    if x0 <= p1[0] <= x1 and y0 <= p1[1] <= y1 and x0 <= p2[0] <= x1 and y0 <= p2[1] <= y1:
                        points.extend([p1, p2])
        return points

# =============================================================================
# PORE DETECTION
# =============================================================================

class PoreDetector:
    RECTILINEAR_PATTERNS = frozenset({"rectilinear", "grid", "line", "lines"})
    _CLUSTER_TOL = 0.15

    def detect(self, layer: GcodeLayer, adj_layer: GcodeLayer | None, config: PoreInjectionConfig, fill_pattern: str) -> list[tuple[float, float]]:
        infill = [s for s in layer.segments if s.role == SegmentRole.INFILL and s.x is not None and s.y is not None]
        if not infill: return []
        perimeter = [s for s in layer.segments if s.role == SegmentRole.PERIMETER and s.x is not None and s.y is not None]
        adj_all = adj_layer.segments if adj_layer else []
        if fill_pattern in self.RECTILINEAR_PATTERNS:
            candidates = self._analytical_detect(layer.segments, adj_all)
            pore_size  = config.pore_size_override or self._estimate_pore_size(layer.segments, adj_all)
        else:
            candidates = self._shapely_detect(infill, perimeter)
            pore_size  = config.pore_size_override or self._estimate_pore_size(layer.segments, [])
        if not candidates or not perimeter: return candidates
        return self._filter_by_completeness(candidates, perimeter, pore_size, config.area_threshold)

    def _build_line_segs(self, all_segs: list[GcodeSegment]) -> list[tuple[float, float, float, float]]:
        lines: list[tuple[float, float, float, float]] = []
        last_x, last_y, chain = None, None, []
        def _flush_chain():
            for i in range(len(chain) - 1): lines.append((chain[i][0], chain[i][1], chain[i+1][0], chain[i+1][1]))
            chain.clear()
        for seg in all_segs:
            if seg.role == SegmentRole.INFILL and seg.extrusion is not None and seg.x is not None and seg.y is not None:
                if not chain and last_x is not None: chain.append((last_x, last_y))
                chain.append((seg.x, seg.y))
            else: _flush_chain()
            if seg.x is not None: last_x, last_y = seg.x, seg.y
        _flush_chain()
        return lines

    def _cluster(self, values: list[float]) -> list[float]:
        if not values: return []
        sorted_v = sorted(set(round(v, 4) for v in values))
        clusters = [[sorted_v[0]]]
        for v in sorted_v[1:]:
            if v - clusters[-1][-1] <= self._CLUSTER_TOL: clusters[-1].append(v)
            else: clusters.append([v])
        return [sum(c) / len(c) for c in clusters]

    def _midpoints(self, pos: list[float]) -> list[float]: return [(pos[i] + pos[i+1]) / 2.0 for i in range(len(pos) - 1)]

    def _analytical_detect(self, all_segs: list[GcodeSegment], adj_all: list[GcodeSegment]) -> list[tuple[float, float]]:
        lines, adj_lines = self._build_line_segs(all_segs), self._build_line_segs(adj_all)
        h_ys = [(y1+y2)/2 for x1,y1,x2,y2 in lines if abs(x2-x1)>abs(y2-y1)] or [(y1+y2)/2 for x1,y1,x2,y2 in adj_lines if abs(x2-x1)>abs(y2-y1)]
        v_xs = [(x1+x2)/2 for x1,y1,x2,y2 in lines if abs(y2-y1)>=abs(x2-x1) and abs(y2-y1)>0.1] or [(x1+x2)/2 for x1,y1,x2,y2 in adj_lines if abs(y2-y1)>=abs(x2-x1) and abs(y2-y1)>0.1]
        y_centers, x_centers = self._midpoints(self._cluster(h_ys)), self._midpoints(self._cluster(v_xs))
        if not x_centers and not y_centers: return []
        if not x_centers:
            xs = [s.x for s in all_segs if s.role == SegmentRole.INFILL and s.x is not None]
            if not xs: return []
            xc = (min(xs)+max(xs))/2
            return [(xc, yc) for yc in y_centers]
        if not y_centers:
            ys = [s.y for s in all_segs if s.role == SegmentRole.INFILL and s.y is not None]
            if not ys: return []
            yc = (min(ys)+max(ys))/2
            return [(xc, yc) for xc in x_centers]
        return [(xc, yc) for yc in y_centers for xc in x_centers]

    def _estimate_pore_size(self, all_segs: list[GcodeSegment], adj_all: list[GcodeSegment]) -> float:
        l = self._build_line_segs(all_segs) + self._build_line_segs(adj_all)
        if not l: return 1.0
        h = sorted({round((y1+y2)/2, 3) for x1,y1,x2,y2 in l if abs(x2-x1)>abs(y2-y1)})
        v = sorted({round((x1+x2)/2, 3) for x1,y1,x2,y2 in l if abs(y2-y1)>=abs(x2-x1) and abs(y2-y1)>0.1})
        gaps = []
        for pos in (h, v):
            cl = self._cluster(pos)
            for i in range(len(cl)-1):
                gap = cl[i+1]-cl[i]
                if gap > 0.05: gaps.append(gap)
        if not gaps: return 1.0
        gaps.sort()
        return gaps[len(gaps)//2]

    def _shapely_detect(self, infill: list[GcodeSegment], perimeter: list[GcodeSegment]) -> list[tuple[float, float]]:
        if not _SHAPELY_AVAILABLE: raise PoreFillError("Shapely required.")
        pts = [(s.x, s.y) for s in perimeter if s.x is not None]
        if len(pts) < 3: return []
        try: perim_poly = _ShapelyPolygon(pts).buffer(0)
        except Exception: return []
        if perim_poly.is_empty or not perim_poly.is_valid: return []
        lines_geom, prev = [], None
        for seg in infill:
            if prev and seg.extrusion and seg.x is not None:
                try:
                    ls = _ShapelyLineString([(prev.x, prev.y), (seg.x, seg.y)])
                    if ls.length > 0.01: lines_geom.append(ls)
                except Exception: pass
            if seg.x is not None: prev = seg
        if not lines_geom: return []
        try:
            infill_union = _shapely_unary_union(lines_geom).buffer(0.225)
            voids = perim_poly.difference(infill_union)
        except Exception: return []
        if voids.is_empty: return []
        centers = []
        geoms = list(voids.geoms) if hasattr(voids, "geoms") else [voids]
        for g in geoms:
            if g.area > 0.01: centers.append((g.centroid.x, g.centroid.y))
        return centers

    def _filter_by_completeness(self, cand: list[tuple[float,float]], perim: list[GcodeSegment], pore_size: float, threshold: float) -> list[tuple[float,float]]:
        if not _SHAPELY_AVAILABLE: return cand
        pts = [(s.x, s.y) for s in perim if s.x is not None]
        if len(pts) < 3: return cand
        try: perim_poly = _ShapelyPolygon(pts).buffer(0)
        except Exception: return cand
        if perim_poly.is_empty: return cand
        half, kept = pore_size/2.0, []
        for cx, cy in cand:
            sq = _ShapelyPolygon([(cx-half, cy-half), (cx+half, cy-half), (cx+half, cy+half), (cx-half, cy+half)])
            try: cov = perim_poly.intersection(sq).area / sq.area if sq.area > 0 else 0.0
            except Exception: cov = 1.0
            if cov >= threshold: kept.append((cx, cy))
        return kept


# =============================================================================
# GYROID PORE TRAJECTORY
# =============================================================================

class GyroidPoreTrajectory:
    """Generates a continuous complementary-gyroid trajectory for pore injection.

    Instead of injecting at discrete detected pore centers (which don't map well
    to the sinusoidal channels of a gyroid infill), this traces a single continuous
    sinusoidal path phase-shifted by π relative to the existing gyroid lines.

    Mathematical basis: the gyroid infill approximation uses
        y = (1/k) * arcsin(cos(k*x + φ))
    The complementary curve at phase φ+π satisfies
        arcsin(cos(k*x + φ + π)) = −arcsin(cos(k*x + φ))
    which places it exactly at the midpoints between adjacent gyroid lines.

    k is recovered from the measured Y-span of the infill segments:
        amplitude of arcsin(cos(·)) = π/(2k)  →  y_span = π/k  →  k = π/y_span
    """

    _MIN_SPAN   = 0.5   # mm — minimum bbox side to attempt trajectory
    _RESOLUTION = 0.3   # mm — x-step between waypoints

    def generate(self, layer: GcodeLayer, layer_index: int = 0) -> list[tuple[float, float]]:
        infill = [s for s in layer.segments
                  if s.role == SegmentRole.INFILL and s.x is not None and s.y is not None]
        if len(infill) < 4:
            return []

        xs = [s.x for s in infill]
        ys = [s.y for s in infill]
        x0, x1 = min(xs), max(xs)
        y0, y1 = min(ys), max(ys)
        y_span  = y1 - y0

        if (x1 - x0) < self._MIN_SPAN or y_span < self._MIN_SPAN:
            return []

        # Recover spatial frequency from the measured infill amplitude
        k = math.pi / y_span
        cy = (y0 + y1) / 2.0

        # Match the layer-alternating phase used by GyroidPattern, then shift by π
        base_phase = (layer_index % 2) * math.pi / 2.0
        comp_phase = base_phase + math.pi

        n_pts = max(30, int((x1 - x0) / self._RESOLUTION))
        waypoints: list[tuple[float, float]] = []
        for i in range(n_pts + 1):
            x = x0 + (x1 - x0) * i / n_pts
            try:
                y = (1.0 / k) * math.asin(max(-1.0, min(1.0, math.cos(k * x + comp_phase)))) + cy
                if y0 <= y <= y1:
                    waypoints.append((x, y))
            except (ValueError, ZeroDivisionError):
                continue

        return waypoints
