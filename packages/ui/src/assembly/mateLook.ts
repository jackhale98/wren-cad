import type { MateType } from '@wren-cad/contracts';
import { mateTools } from '../components/tools';

/** The name and icon of a type of mate: those of its tool. */
export const mateLook = (type: MateType) =>
  mateTools.find((t) => t.id === type) ?? (mateTools[0] as (typeof mateTools)[number]);
