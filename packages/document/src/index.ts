// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * @wren-cad/document — the Wren document model. Worker-safe: no DOM, no Node-only APIs.
 *
 *  - Expressions & units:  `expressionEngine`, `evaluateFeatureValues`, `evaluateParams`, `scopeOf`
 *  - Store:                `createDocumentStore` (undo/redo, coalescing, migrations)
 *  - Files:                `projectCodec`, `canonicalJson`, `packFiles` / `unpackFiles`
 *  - Materials:            `MATERIALS`, `resolveDensity`
 *  - Factories:            `newDoc`, `newPart`, `ulid`
 *  - Configurations (M3.7): `resolveConfiguration`, `CONFIGURABLE_OPTIONS`, `partNumberFor`, `exportFileNames`
 *  - Hole tables (M3):     `ISO_HOLES`, `ANSI_HOLES`, `holeRow`, `resolveHoleSize`
 */

export * from './annotation-fields';
export * from './annotation-kinds';
export * from './archive';
export * from './assemblies';
export * from './assembly-mass';
export * from './assembly-solve';
export * from './codec';
export * from './commands';
export * from './configurations';
export * from './connector-frames';
export * from './cylinder';
export * from './drawing-hooks';
export * from './duplicate-part';
export * from './evaluate';
export { type ExplodeOffsets, explodeOffsets } from './exploded-views';
export * from './expr-sites';
export * from './expressions';
export * from './factory';
export * from './feature-kinds';
export * from './features';
export * from './file-version';
export * from './files';
export * from './folders';
export * from './frames';
export * from './hole-size';
export * from './hole-tables';
export * from './materials';
export { mateLeaves, mateUses } from './mates/joint';
export * from './migrations';
export * from './parser';
export * from './part-inputs';
export * from './parts-list';
export * from './patch';
export * from './store';
export * from './suggest';
export * from './thread-size';
export * from './units';
