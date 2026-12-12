// ISO 8601 durations (WF-3): PnYnMnWnDTnHnMnS, with fractional seconds.

const RE = /^P(?:(\d+)Y)?(?:(\d+)M)?(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?)?$/;

export function parseDuration(s: string): number {
  const m = RE.exec(s);
  if (!m || s === 'P' || s.endsWith('T')) throw new Error(`'${s}' is not an ISO 8601 duration like PT30M or P2D`);
  const [, y, mo, w, d, h, mi, se] = m.map((x) => (x ? Number(x) : 0));
  return ((((y * 365 + mo * 30 + w * 7 + d) * 24 + h) * 60 + mi) * 60 + se) * 1000;
}

export function isDuration(s: unknown): boolean {
  if (typeof s !== 'string') return false;
  try {
    parseDuration(s);
    return true;
  } catch {
    return false;
  }
}
