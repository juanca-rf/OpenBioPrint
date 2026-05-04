/**
 * Parses G-code text and returns an array of layer objects.
 *
 * Coordinate mapping (printer → Three.js):
 *   gcode X → Three.js X  (right)
 *   gcode Y → Three.js Z  (depth / forward)
 *   gcode Z → Three.js Y  (up)
 *
 * State machine handles:
 *   - G90/G91 absolute/relative mode
 *   - G92 set position (E reset most common)
 *   - G28 homing: invalidates known position
 *   - G0/G1 moves — only emits a segment once printer position is known
 *   - Skips moves before the first Z >= 0 extrusion
 */
export function parseGcode(text) {
  const lines  = text.split('\n');
  const layers = [];

  let gx = null, gy = null, gz = null;
  let relativeMode = false;
  let moveType = 'infill';
  let currentLayer = null;
  let firstExtrusionSeen = false;
  let lineIdx = 0;
  let currentTool = 0;
  let currentF = null;
  let currentE = null;
  let inPoreInjection = false;
  let poreBaseLayer = null;

  function getOrCreateLayer(height) {
    if (!currentLayer || Math.abs(currentLayer.z - height) > 1e-4) {
      currentLayer = {
        z: height,
        segs: { perimeter: [], infill: [], pore_fill: [], pore_injection: [], support: [], travel: [], skirt: [], photocuring: [] },
        segMeta: { perimeter: [], infill: [], pore_fill: [], pore_injection: [], support: [], travel: [], skirt: [], photocuring: [] },
      };
      layers.push(currentLayer);
    }
    return currentLayer;
  }

  for (const raw of lines) {
    lineIdx++;
    const line = raw.trim();
    if (!line) continue;

    if (line.startsWith(';')) {
      if (line.startsWith(';TYPE:')) {
        const t = line.slice(6).toLowerCase().trim();
        if      (t === 'skirt/brim' || t === 'skirt' || t === 'brim') moveType = 'skirt';
        else if (t.includes('perimeter') || t.includes('wall'))       moveType = 'perimeter';
        else if (t.includes('infill') || t.includes('fill'))          moveType = 'infill';
        else if (t.includes('support'))                               moveType = 'support';
        else                                                          moveType = 'infill';
      }
      if (line.includes('PHOTOCURING_END'))                                         { moveType = 'infill'; }
      else if (line.includes('PHOTOCURING') || line.includes('photocuring'))        { moveType = 'photocuring'; }
      else if (line.includes('PORE_INJECTION_END')) { inPoreInjection = false; poreBaseLayer = null; }
      else if (line.includes('PORE_INJECTION') || line.includes('pore_injection')) {
        moveType = 'pore_injection';
        if (!inPoreInjection) { inPoreInjection = true; poreBaseLayer = currentLayer; }
      }
      else if (line.includes('PORE_FILL') || line.includes('pore_fill'))            moveType = 'pore_fill';
      continue;
    }

    const cmd = line.split(';')[0].trim().toUpperCase();
    if (!cmd) continue;

    if (/^T\d+/.test(cmd)) { currentTool = getParam(cmd, 'T', currentTool); continue; }
    if (cmd.startsWith('G90')) { relativeMode = false; continue; }
    if (cmd.startsWith('G91')) { relativeMode = true;  continue; }

    if (cmd.startsWith('G92')) {
      const nx = getParam(cmd, 'X', null);
      const ny = getParam(cmd, 'Y', null);
      const nz = getParam(cmd, 'Z', null);
      if (nx !== null) gx = nx;
      if (ny !== null) gy = ny;
      if (nz !== null) gz = nz;
      continue;
    }

    if (cmd.startsWith('G28')) { gx = null; gy = null; gz = null; continue; }
    if (!/^G[01]\b/.test(cmd)) continue;

    const nx = getParam(cmd, 'X', null);
    const ny = getParam(cmd, 'Y', null);
    const nz = getParam(cmd, 'Z', null);
    const hasE = /\bE-?[\d.]+/.test(cmd);
    const newF = getParam(cmd, 'F', currentF);
    const newE = getParam(cmd, 'E', null);
    if (newF !== null) currentF = newF;
    if (newE !== null) currentE = newE;

    let newX = gx, newY = gy, newZ = gz;
    if (relativeMode) {
      if (nx !== null) newX = (gx ?? 0) + nx;
      if (ny !== null) newY = (gy ?? 0) + ny;
      if (nz !== null) newZ = (gz ?? 0) + nz;
    } else {
      if (nx !== null) newX = nx;
      if (ny !== null) newY = ny;
      if (nz !== null) newZ = nz;
    }

    if (newX === null || newY === null || newZ === null) {
      gx = newX; gy = newY; gz = newZ;
      continue;
    }

    if (hasE && newZ >= 0) firstExtrusionSeen = true;

    if (gx !== null && gy !== null && gz !== null && firstExtrusionSeen) {
      const tx1 = gx,   ty1 = gz,   tz1 = -gy;
      const tx2 = newX, ty2 = newZ, tz2 = -newY;

      const layer = (inPoreInjection && poreBaseLayer) ? poreBaseLayer : getOrCreateLayer(newZ);
      const type = (moveType === 'photocuring' && !cmd.startsWith('G0')) ? 'photocuring' : (hasE ? moveType : 'travel');

      layer.segs[type].push(tx1, ty1, tz1, tx2, ty2, tz2);
      layer.segMeta[type].push({
        lineNumber: lineIdx - 1,
        rawLine: raw,
        speed: currentF,
        extrusion: newE,
        toolIndex: currentTool,
        layerIndex: layers.length - 1,
        role: type,
        x: newX,
        y: newY,
        z: newZ,
        poreInjection: inPoreInjection,
      });
    }

    gx = newX; gy = newY; gz = newZ;
  }

  return layers;
}

export function getParam(line, p, fallback) {
  const m = line.match(new RegExp('\\b' + p + '(-?[\\d.]+)', 'i'));
  return m ? parseFloat(m[1]) : fallback;
}
