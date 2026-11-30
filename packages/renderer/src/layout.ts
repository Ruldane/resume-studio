import type { Flow } from './geometry';

export interface MeasuredBlock {
  id: string;
  flow: Flow;
  /** Border-box height in CSS px, including top padding. */
  height: number;
  /** Top padding in CSS px; dropped when the block starts a page. */
  padTop: number;
  keepWithNext: boolean;
}

export interface OverflowEntry {
  blockId: string;
  reason: string;
}

export interface Distribution {
  pages: number;
  assignments: Record<Flow, string[][]>;
  atTop: Set<string>;
  overflow: OverflowEntry[];
}

/**
 * Deterministic page distribution. Pure function of measured heights and capacity.
 * - Atomic blocks are never split.
 * - A block with keepWithNext is placed on the same page as the following block (section heading + entry head +
 *   first bullet stay together). If such a chain cannot fit even on an empty page it falls back to single blocks.
 * - A single block taller than a page is placed alone on a page and reported as overflow (it would be clipped).
 */
export function distributeBlocks(blocks: MeasuredBlock[], capacityPx: number): Distribution {
  const assignments: Record<Flow, string[][]> = { main: [], side: [] };
  const atTop = new Set<string>();
  const overflow: OverflowEntry[] = [];
  const EPS = 0.01;

  for (const flow of ['main', 'side'] as const) {
    const list = blocks.filter((b) => b.flow === flow);
    if (!list.length) continue;
    const pages: string[][] = [[]];
    let used = 0;
    const current = () => pages[pages.length - 1]!;
    const effective = (b: MeasuredBlock, top: boolean) => Math.max(0, b.height - (top ? b.padTop : 0));
    const chainHeight = (chain: MeasuredBlock[], top: boolean) =>
      chain.reduce((sum, b, i) => sum + effective(b, top && i === 0), 0);
    const newPage = () => {
      pages.push([]);
      used = 0;
    };
    const put = (b: MeasuredBlock) => {
      const top = current().length === 0;
      if (top) atTop.add(b.id);
      current().push(b.id);
      used += effective(b, top);
    };
    const placeSingle = (b: MeasuredBlock) => {
      const top = current().length === 0;
      if (used + effective(b, top) <= capacityPx + EPS) return put(b);
      if (!top) newPage();
      if (effective(b, true) > capacityPx + EPS) {
        overflow.push({
          blockId: b.id,
          reason: 'Block is taller than the page content area and would be clipped.',
        });
      }
      put(b);
    };

    let i = 0;
    while (i < list.length) {
      let j = i;
      while (j < list.length - 1 && list[j]!.keepWithNext) j++;
      const chain = list.slice(i, j + 1);
      const top = current().length === 0;
      if (used + chainHeight(chain, top) <= capacityPx + EPS) {
        for (const b of chain) put(b);
      } else if (!top && chainHeight(chain, true) <= capacityPx + EPS) {
        newPage();
        for (const b of chain) put(b);
      } else {
        for (const b of chain) placeSingle(b);
      }
      i = j + 1;
    }
    assignments[flow] = pages;
  }
  const pages = Math.max(1, assignments.main.length, assignments.side.length);
  return { pages, assignments, atTop, overflow };
}
