export const VERSION = '0.2.0';

export { readDrawing, serializeReading, renderReadingImage } from './reading/index.js';
export { buildFromSpec } from './build.js';
export { loadSheet } from './io/loader.js';
export { normalizeSpec, FEATURE_TYPES } from './model/spec.js';
export { planFromSpec, specFeatureToIR } from './model/planner.js';
export { voxelize, voxelizeIR, voxelCapabilities } from './model/voxel.js';
export { preflightIR, validateIR, featureSummary, shapeSummary, IR_VERSION } from './model/ir.js';
export { outlineFromMask, rectLoop } from './model/outline.js';
export { SCHEMA_VERSION } from './schema.js';
export { voxelToMesh, meshToOBJ } from './model/mesh.js';
export { exportStepFromIR, buildSolidFromIR, measureStepFile, occtCapabilities } from './backends/occt.js';
export { renderIso } from './render/iso.js';
export { writeReading } from './output/index.js';
