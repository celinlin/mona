import "server-only";
import { buildRecords, type ScreenerDataset } from "./compute";
import { buildFrameSpec, fetchFrames, type FrameFetcher, type FramesResult } from "./frames";

export * from "./frames";
export * from "./compute";
export * from "./filters";
export * from "./nl";
export * from "./score";

/** Full refresh: fetch every frame of the spec (30 SEC calls by default) and build records. */
export async function refreshScreenerDataset(
  opts: { now?: Date; lastYear?: number; fetcher?: FrameFetcher; onProgress?: (done: number, total: number) => void } = {},
): Promise<{ dataset: ScreenerDataset; frames: FramesResult["summary"] }> {
  const spec = buildFrameSpec({ now: opts.now, lastYear: opts.lastYear });
  const res = await fetchFrames(spec, { fetcher: opts.fetcher, onProgress: opts.onProgress && ((d, t) => opts.onProgress!(d, t)) });
  return { dataset: buildRecords(res, { now: opts.now }), frames: res.summary };
}
