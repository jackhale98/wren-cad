/**
 * `@wren-cad/ui/assembly`: an open assembly's panels (M6 6.3). A separate entry, so a project
 * without assemblies never loads them. Presentational, like the rest of the package.
 */

export {
  AssemblyOverview,
  type AssemblyOverviewProps,
  type Axis,
  type FreeValue,
  InstanceInspector,
  type InstanceInspectorProps,
  InstancesInspector,
  MateInspector,
  type MateInspectorProps,
  type MateLink,
} from './AssemblyInspectors';
export {
  AssemblyTree,
  type AssemblyTreeEdit,
  type AssemblyTreeInstance,
  type AssemblyTreeMate,
  type AssemblyTreeProps,
} from './AssemblyTree';
export { type ExplodeDirection, ExplodePanel, type ExplodePanelProps } from './ExplodePanel';
export { InsertPanel, type InsertSource } from './InsertPanel';
export { type PartsListItem, PartsListPanel, type PartsListPanelProps } from './PartsListPanel';
export type { AssemblyMassProps } from './parts';
export { RepeatPanel, type RepeatPanelProps } from './RepeatPanel';
