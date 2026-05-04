/* BioPrintOS — PrusaSlicer parameter catalog for Expert Custom Overrides */

export const OVERRIDE_PARAMS = [
  // PERIMETERS
  {
    category: 'Perimeters',
    icon: 'square',
    params: [
      { key: 'perimeters', label: 'Perimeters', default: '3', unit: '', type: 'number', description: 'Number of perimeter (shell) loops. For scaffolds with no shell, set to 0 and rely on infill alone. Higher values improve wall strength and surface quality.' },
      { key: 'perimeter_speed', label: 'Perimeter Speed', default: '45', unit: 'mm/s', type: 'number', description: 'Speed for printing perimeter outlines. Lower values improve surface quality and adhesion. For bioinks with high viscosity, reduce significantly (5–15 mm/s).' },
      { key: 'external_perimeter_speed', label: 'External Perimeter Speed', default: '25', unit: 'mm/s', type: 'number', description: 'Speed for the outermost perimeter loop. Slower than inner perimeters for better surface finish. Accepts a percentage of perimeter_speed (e.g. "70%").' },
      { key: 'perimeter_extrusion_width', label: 'Perimeter Extrusion Width', default: '0', unit: 'mm', type: 'number', description: 'Extrusion width for perimeters. Set to 0 to use the global extrusion_width. Increasing this slightly (e.g. 0.5 mm) produces stronger, more robust walls.' },
      { key: 'external_perimeters_first', label: 'External Perimeters First', default: '0', unit: '', type: 'bool', description: 'Print the outermost perimeter loop before inner loops. Useful for improving outer surface quality. 1 = enabled, 0 = disabled.' },
      { key: 'seam_position', label: 'Seam Position', default: 'aligned', unit: '', type: 'select', options: ['random', 'nearest', 'aligned', 'rear'], description: 'Controls where the seam (start/end point of each perimeter loop) is placed. "aligned" stacks seams in one line (less visible). "random" distributes them for more uniform appearance.' },
      { key: 'thin_walls', label: 'Thin Walls Detection', default: '1', unit: '', type: 'bool', description: 'Detects and prints walls thinner than 2× extrusion width. Essential for fine scaffold struts. 1 = enabled (recommended), 0 = disabled.' },
      { key: 'perimeter_acceleration', label: 'Perimeter Acceleration', default: '0', unit: 'mm/s²', type: 'number', description: 'Acceleration for perimeter moves. 0 uses the printer firmware default. Reducing acceleration (e.g. 500 mm/s²) prevents ringing artifacts near corners.' },
      { key: 'only_one_perimeter_top', label: 'One Perimeter on Top Surfaces', default: '0', unit: '', type: 'bool', description: 'Use only a single perimeter loop for top solid surfaces. Reduces print time and avoids over-extrusion on flat tops. 1 = enabled, 0 = disabled.' },
    ],
  },

  // INFILL
  {
    category: 'Infill',
    icon: 'grid',
    params: [
      { key: 'fill_density', label: 'Fill Density', default: '15%', unit: '%', type: 'text', description: 'Percentage of the cross-section area filled with infill. For scaffolds, 10–40% is typical. Use 0% for fully open structures, 100% for solid parts.' },
      { key: 'fill_pattern', label: 'Fill Pattern', default: 'rectilinear', unit: '', type: 'select', options: ['rectilinear', 'grid', 'triangles', 'stars', 'cubic', 'gyroid', 'honeycomb', '3dhoneycomb', 'hilbertcurve', 'archimedean_chords', 'concentric', 'line'], description: 'Infill pattern geometry. "grid" and "rectilinear" are standard for scaffolds. "gyroid" maximizes surface area and nutrient diffusion — ideal for tissue engineering scaffolds.' },
      { key: 'fill_angle', label: 'Fill Angle', default: '45', unit: '°', type: 'number', description: 'Rotation angle of the infill pattern. 45° is default to avoid alignment with perimeters. Changing this per layer can create anisotropic structures.' },
      { key: 'infill_speed', label: 'Infill Speed', default: '80', unit: 'mm/s', type: 'number', description: 'Speed for infill paths. Can be higher than perimeter speed as surface quality is less critical. For viscous bioinks, keep below 20 mm/s.' },
      { key: 'infill_overlap', label: 'Infill Overlap', default: '25%', unit: '%', type: 'text', description: 'Percentage of the extrusion width by which infill overlaps with perimeters. Increasing this (e.g. 30%) improves bonding between infill and walls. Accepts mm or %.' },
      { key: 'infill_anchor', label: 'Infill Anchor Length', default: '2.5', unit: 'mm', type: 'text', description: 'Length of infill lines that are anchored to the perimeter. Set to "0" to disable anchors (recommended for scaffolds without perimeters to prevent irregular starts). Accepts mm, % or "0".' },
      { key: 'infill_anchor_max', label: 'Infill Anchor Max Length', default: '12', unit: 'mm', type: 'text', description: 'Maximum length for infill anchors. Set to "0" to remove the upper limit. Works together with infill_anchor. Use "0" for open scaffolds without perimeters.' },
      { key: 'solid_infill_below_area', label: 'Solid Infill Below Area', default: '70', unit: 'mm²', type: 'number', description: 'Regions smaller than this area (in mm²) will be filled with solid infill regardless of the fill_density setting. Set to 0 to always use the defined fill pattern.' },
      { key: 'infill_extrusion_width', label: 'Infill Extrusion Width', default: '0', unit: 'mm', type: 'number', description: 'Extrusion width for infill paths. 0 uses the global extrusion_width. Widening infill (e.g. 0.6 mm) can improve structural integrity with fewer passes.' },
      { key: 'infill_every_layers', label: 'Infill Every N Layers', default: '1', unit: 'layers', type: 'number', description: 'Print infill every N layers, combining infill from multiple layers into one thick pass. Values > 1 speed up printing but may weaken the part.' },
    ],
  },

  // SPEEDS
  {
    category: 'Speeds',
    icon: 'zap',
    params: [
      { key: 'travel_speed', label: 'Travel Speed', default: '130', unit: 'mm/s', type: 'number', description: 'Speed for non-extrusion travel moves. Higher values reduce print time but may cause vibrations. For delicate scaffolds, keep at 80–100 mm/s.' },
      { key: 'first_layer_speed', label: 'First Layer Speed', default: '30', unit: 'mm/s', type: 'number', description: 'Speed for all moves on the first layer. Slower speed improves adhesion to the print bed. Accepts a percentage of the normal speed (e.g. "50%") or an absolute value.' },
      { key: 'bridge_speed', label: 'Bridge Speed', default: '60', unit: 'mm/s', type: 'number', description: 'Speed for bridging unsupported areas. Faster bridging reduces sagging. For thin hydrogels, keep low (10–20 mm/s) to maintain filament integrity.' },
      { key: 'gap_fill_speed', label: 'Gap Fill Speed', default: '20', unit: 'mm/s', type: 'number', description: 'Speed for filling narrow gaps between perimeters. Lower values improve quality in thin regions. Set to 0 to use the solid infill speed.' },
      { key: 'max_print_speed', label: 'Max Print Speed', default: '200', unit: 'mm/s', type: 'number', description: 'Global maximum speed cap for all extruding moves. Any speed setting above this value will be clamped. Useful as a safety override.' },
      { key: 'speed_reduction_layers', label: 'Slow Down for N First Layers', default: '1', unit: 'layers', type: 'number', description: 'Apply the first_layer_speed to this many initial layers, not just the first. Setting this to 3–5 improves adhesion for tall scaffolds.' },
    ],
  },

  // QUALITY
  {
    category: 'Quality',
    icon: 'sparkles',
    params: [
      { key: 'resolution', label: 'Resolution', default: '0', unit: 'mm', type: 'number', description: 'Minimum detail resolution. Segments shorter than this value are merged. 0 = disabled (full resolution). For smooth curves on scaffolds, try 0.01–0.05 mm.' },
      { key: 'arc_fitting', label: 'Arc Fitting (G2/G3)', default: '0', unit: '', type: 'bool', description: 'Convert line segments to G2/G3 arc commands where possible. Reduces file size and can improve surface smoothness. Requires firmware support. 1 = enabled, 0 = disabled.' },
      { key: 'avoid_crossing_perimeters', label: 'Avoid Crossing Perimeters', default: '0', unit: '', type: 'bool', description: 'Routes travel moves to avoid crossing perimeter walls, reducing stringing artifacts. Increases travel distances. 1 = enabled, 0 = disabled.' },
      { key: 'gap_fill', label: 'Gap Fill', default: '1', unit: '', type: 'bool', description: 'Fills small gaps between perimeter walls with short extrusion segments. 1 = enabled (improves quality), 0 = disabled (faster slicing).' },
      { key: 'top_solid_layers', label: 'Top Solid Layers', default: '3', unit: 'layers', type: 'number', description: 'Number of solid layers on the top surface of the print. Set to 0 for scaffolds that should remain open and porous throughout.' },
      { key: 'bottom_solid_layers', label: 'Bottom Solid Layers', default: '3', unit: 'layers', type: 'number', description: 'Number of solid layers on the bottom. Set to 0 for fully porous scaffolds. More layers improve bed adhesion and part strength.' },
      { key: 'top_solid_min_thickness', label: 'Top Solid Min Thickness', default: '0', unit: 'mm', type: 'number', description: 'Minimum total thickness of top solid layers in mm. Overrides top_solid_layers count if the required thickness exceeds the count. Use 0 to disable.' },
      { key: 'wipe', label: 'Wipe Before Retract', default: '0', unit: '', type: 'bool', description: 'Moves the nozzle along the last extrusion path before retracting to reduce oozing at the seam. 1 = enabled, 0 = disabled.' },
    ],
  },

  // RETRACTION
  {
    category: 'Retraction',
    icon: 'corner-up-left',
    params: [
      { key: 'retract_length', label: 'Retraction Length', default: '2', unit: 'mm', type: 'number', description: 'Length of filament retracted before a travel move to prevent stringing. For bioinks/dispensers with syringe-based extrusion, this value may need to be 0 or negative (pressure relief).' },
      { key: 'retract_speed', label: 'Retraction Speed', default: '40', unit: 'mm/s', type: 'number', description: 'Speed at which the filament is retracted. High speeds help prevent oozing. For viscous bioinks, slower speeds (5–15 mm/s) prevent air ingestion.' },
      { key: 'retract_before_travel', label: 'Retract Before Travel', default: '2', unit: 'mm', type: 'number', description: 'Minimum travel distance (mm) that triggers a retraction. Short travels do not retract. Set to 0 to retract for all travel moves.' },
      { key: 'retract_lift', label: 'Z-Lift on Retract', default: '0', unit: 'mm', type: 'number', description: 'Amount the Z axis lifts during travel moves. Helps avoid nozzle dragging across the part. For scaffolds with thin struts, set to 0.1–0.3 mm.' },
      { key: 'use_firmware_retraction', label: 'Use Firmware Retraction', default: '0', unit: '', type: 'bool', description: 'Use G10/G11 firmware retraction commands instead of embedding retraction in G-code. Requires firmware support (Marlin, Klipper). 1 = enabled, 0 = disabled.' },
    ],
  },

  // SKIRT & BRIM
  {
    category: 'Skirt & Brim',
    icon: 'circle',
    params: [
      { key: 'skirts', label: 'Skirt Loops', default: '1', unit: '', type: 'number', description: 'Number of skirt loops printed around the part before printing starts. Used to prime the nozzle. Set to 0 to disable skirt.' },
      { key: 'skirt_distance', label: 'Skirt Distance', default: '6', unit: 'mm', type: 'number', description: 'Distance between the skirt and the first perimeter of the object. Larger values allow more room but waste more material.' },
      { key: 'skirt_height', label: 'Skirt Height', default: '1', unit: 'layers', type: 'number', description: 'Number of layers for the skirt. A taller skirt acts as a draft shield to prevent warping from air currents. Use 5–10 for enclosed chambers.' },
      { key: 'brim_width', label: 'Brim Width', default: '0', unit: 'mm', type: 'number', description: 'Width of the brim attached to the first layer of the object. Improves bed adhesion for parts with small contact area. Set to 0 to disable brim.' },
      { key: 'brim_separation', label: 'Brim Separation', default: '0', unit: 'mm', type: 'number', description: "Gap between the brim and the object's first layer. A small gap (0.1 mm) makes the brim easier to remove without damaging delicate scaffold edges." },
    ],
  },

  // SUPPORT
  {
    category: 'Support',
    icon: 'columns',
    params: [
      { key: 'support_material', label: 'Generate Support', default: '0', unit: '', type: 'bool', description: 'Generate support structures for overhanging geometry. Usually disabled for scaffolds as the porous structure is self-supporting. 1 = enabled, 0 = disabled.' },
      { key: 'support_material_threshold', label: 'Support Overhang Threshold', default: '55', unit: '°', type: 'number', description: 'Overhang angle (from horizontal) above which supports are generated. 0 = auto-detect. Increase to 60–70° to reduce unnecessary supports on shallow overhangs.' },
      { key: 'support_material_spacing', label: 'Support Spacing', default: '2.5', unit: 'mm', type: 'number', description: 'Spacing between support lines or pillars. Larger spacing is easier to remove but provides less support. For biodegradable scaffolds, use 2–3 mm.' },
      { key: 'support_material_contact_distance', label: 'Support Z-Contact Distance', default: '0.2', unit: 'mm', type: 'number', description: 'Vertical gap between the support and the object surface. Larger values make removal easier but reduce surface quality of supported areas.' },
      { key: 'support_material_speed', label: 'Support Speed', default: '60', unit: 'mm/s', type: 'number', description: 'Printing speed for support structures. Can be higher than perimeter speed as supports are removed after printing.' },
    ],
  },

  // OUTPUT / G-CODE
  {
    category: 'Output',
    icon: 'code',
    params: [
      { key: 'gcode_flavor', label: 'G-code Flavor', default: 'marlin', unit: '', type: 'select', options: ['reprap', 'repetier', 'teacup', 'makerware', 'marlin', 'marlin2', 'klipper', 'sailfish', 'mach3', 'machinekit', 'smoothie', 'no-extrusion'], description: 'G-code dialect to use. "marlin" and "marlin2" are most common. "klipper" for Klipper firmware. "reprap" for RepRapFirmware (Duet boards).' },
      { key: 'use_relative_e_distances', label: 'Relative E Distances', default: '0', unit: '', type: 'bool', description: 'Use relative extrusion (E values reset each move) instead of absolute. Some firmware configurations require this. 1 = relative (G91 mode), 0 = absolute (G90 mode).' },
      { key: 'extrusion_multiplier', label: 'Extrusion Multiplier', default: '1', unit: '', type: 'number', description: 'Global flow rate multiplier. 1.0 = nominal. Increase (e.g. 1.05) if under-extruding, decrease if over-extruding. Fine-tune after calibrating e-steps.' },
      { key: 'output_filename_format', label: 'Output Filename Format', default: '[input_filename_base].gcode', unit: '', type: 'text', description: 'Template for the generated G-code filename. Supports placeholders: [input_filename], [layer_height], [fill_density], [fill_pattern], [printer_preset], etc.' },
      { key: 'notes', label: 'G-code Header Note', default: '', unit: '', type: 'text', description: 'Text added as a comment in the G-code header. Useful for embedding experiment metadata (sample ID, bioink batch, operator) into the print file.' },
    ],
  },
];

export const PARAMS_BY_KEY = Object.fromEntries(
  OVERRIDE_PARAMS.flatMap(cat => cat.params.map(p => [p.key, { ...p, category: cat.category }]))
);

export const GROUP_COLORS = ['#D6006A', '#0088CC', '#00AA55', '#FF7B00', '#7733CC', '#AA2200', '#008899', '#886600'];

export const SCAFFOLD_DEFAULTS = {
  layer_height: 0.20,
  perimeters: 1,
  infill_percentage: 30,
  fill_pattern: 'grid',
  infill_angle: 0,
  extrusion_width: 0.45,
  first_layer_height: 0.20,
  infill_overlap: 15,
  external_perimeters_first: false,
  thin_walls: true,
  solid_fill_pattern: 'rectilinear',
  top_solid_layers: 0,
  bottom_solid_layers: 0,
  flow_rate_multiplier: 100,
  temperature: 0,
  // Tool assignments: FDM (T1) for everything except pore_fill (T0) and photocuring (T2)
  tool_index: 1, // Default tool is FDM
  tool_assignments: {
    perimeter: 1,      // FDM
    infill: 1,         // FDM
    top_bottom: 1,     // FDM
    support: 1,        // FDM
    skirt: 1,          // FDM
    pore_fill: 0,      // Syringe pump
    photocuring: 2,    // UV lamp
  },
  // Pore injection and photocuring: always enabled
  pore_injection: {
    enabled: true,
    pore_size: 100,
    spacing: 2.0,
    tool_index: 0,
  },
  photocuring: {
    enabled: true,
    mode: 'sweep', // Default mode: sweep
    power: 100,
    speed: 50,
    tool_index: 2,
  },
};

export const PORE_COMPATIBLE = new Set(['grid', 'rectilinear', 'honeycomb']);

export const GCODE_COLORS = {
  perimeter      : 0xD6006A,
  infill         : 0x0070F3,
  pore_fill      : 0x00A86B,
  pore_injection : 0x00E5FF,
  support        : 0xF59E0B,
  travel         : 0xCBD5E1,
  skirt          : 0xA855F7,
  photocuring    : 0xC8EDFF,
};

export const TOOL_COLORS = [
  0xFF6B6B, // Rojo
  0x4ECDC4, // Turquesa
  0x45B7D1, // Azul
  0xFFA07A, // Salmón
  0x98D8C8, // Mint
  0xF7DC6F, // Dorado
  0xBB8FCE, // Púrpura
  0x85C1E2, // Azul claro
];
