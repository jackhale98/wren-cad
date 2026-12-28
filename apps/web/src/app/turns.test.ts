import { describe, expect, it } from 'vitest';
import { Turns } from './turns';

describe('turns', () => {
  it('runs one job at a time, in order, also after one that failed', async () => {
    const turns = new Turns();
    const log: string[] = [];
    const job = (name: string, fails = false) =>
      turns.run(async () => {
        log.push(`${name} in`);
        await new Promise((r) => setTimeout(r, name === 'a' ? 5 : 0));
        log.push(`${name} out`);
        if (fails) throw new Error(name);
        return name;
      });
    const all = await Promise.allSettled([job('a', true), job('b'), job('c')]);
    expect(log).toEqual(['a in', 'a out', 'b in', 'b out', 'c in', 'c out']);
    expect(all.map((r) => r.status)).toEqual(['rejected', 'fulfilled', 'fulfilled']);
  });
});
