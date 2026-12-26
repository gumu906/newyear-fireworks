export interface LrcLine {
  /** Seconds from the start of the song. */
  time: number;
  text: string;
  translation?: string;
}

export interface ParsedLrc {
  lines: LrcLine[];
  meta: Record<string, string>;
  offsetMs: number;
}

const TIME_TAG = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;
const META_TAG = /^\[([a-zA-Z#]+)\s*:\s*(.*?)\]\s*$/;
const WORD_TAG = /<\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?>/g;

function fractionToSeconds(frac: string | undefined): number {
  if (!frac) return 0;
  if (frac.length === 1) return parseInt(frac, 10) / 10;
  if (frac.length === 2) return parseInt(frac, 10) / 100;
  return parseInt(frac, 10) / 1000;
}

/**
 * Parse LRC text. Supports multiple timestamps per line, [mm:ss.xx] and
 * [mm:ss.xxx], [offset:ms], enhanced word tags (stripped), and bilingual files
 * where two consecutive lines share the same timestamp.
 */
export function parseLrc(input: string): ParsedLrc {
  const meta: Record<string, string> = {};
  let offsetMs = 0;
  const raw: Array<{ time: number; text: string; order: number }> = [];
  const lines = input.replace(/^\uFEFF/, '').split(/\r?\n/);
  let order = 0;

  for (const sourceLine of lines) {
    const trimmed = sourceLine.trim();
    if (!trimmed) continue;
    const metaMatch = META_TAG.exec(trimmed);
    if (metaMatch && !/^\d/.test(metaMatch[1])) {
      const key = metaMatch[1].toLowerCase();
      meta[key] = metaMatch[2].trim();
      if (key === 'offset') {
        const parsed = Number.parseFloat(metaMatch[2]);
        if (Number.isFinite(parsed)) offsetMs = parsed;
      }
      continue;
    }
    TIME_TAG.lastIndex = 0;
    const times: number[] = [];
    let match: RegExpExecArray | null;
    let lastEnd = 0;
    while ((match = TIME_TAG.exec(trimmed)) !== null) {
      // Only leading timestamps belong to the line; timestamp-like text after
      // the lyric begins is treated as content.
      if (match.index > lastEnd && trimmed.slice(lastEnd, match.index).trim() !== '') break;
      const minutes = parseInt(match[1], 10);
      const seconds = parseInt(match[2], 10);
      times.push(minutes * 60 + seconds + fractionToSeconds(match[3]));
      lastEnd = match.index + match[0].length;
    }
    if (!times.length) continue;
    const text = trimmed.slice(lastEnd).replace(WORD_TAG, '').trim();
    if (!text) continue;
    for (const t of times) raw.push({ time: Math.max(0, t - offsetMs / 1000), text, order: order++ });
  }

  raw.sort((a, b) => a.time - b.time || a.order - b.order);
  const grouped: LrcLine[] = [];
  let i = 0;
  while (i < raw.length) {
    let j = i + 1;
    while (j < raw.length && Math.abs(raw[j].time - raw[i].time) < 0.035) j++;
    const group = raw.slice(i, j);
    if (group.length >= 2 && group[0].text !== group[1].text) {
      grouped.push({ time: raw[i].time, text: group[0].text, translation: group[1].text });
    } else {
      grouped.push({ time: raw[i].time, text: group[0].text });
      for (let k = 1; k < group.length; k++) {
        if (group[k].text !== group[0].text) grouped.push({ time: group[k].time, text: group[k].text });
      }
    }
    i = j;
  }
  grouped.sort((a, b) => a.time - b.time);
  return { lines: grouped, meta, offsetMs };
}

/** Align translated LRC lines to primary lines by nearest timestamp. */
export function mergeBilingual(primary: LrcLine[], translation: LrcLine[], tolerance = 0.14): LrcLine[] {
  return primary.map((line) => {
    if (line.translation) return { ...line };
    let best: LrcLine | null = null;
    let bestDiff = tolerance;
    for (const tr of translation) {
      const d = Math.abs(tr.time - line.time);
      if (d <= bestDiff) {
        bestDiff = d;
        best = tr;
      }
    }
    return best ? { ...line, translation: best.text } : { ...line };
  });
}

/**
 * Index of the latest line whose timestamp is <= time (+ lead). Returns -1
 * before the first lyric.
 */
export function findActiveLineIndex(lines: LrcLine[], timeSec: number, lead = 0.12): number {
  let lo = 0;
  let hi = lines.length - 1;
  let ans = -1;
  const t = timeSec + lead;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid].time <= t) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ans;
}

/** Parse one or two LRC files: a single bilingual file, or primary + translation. */
export function parseLrcFiles(contents: string[]): { lines: LrcLine[]; meta: Record<string, string> } {
  if (!contents.length) return { lines: [], meta: {} };
  const first = parseLrc(contents[0]);
  if (contents.length === 1) return { lines: first.lines, meta: first.meta };
  const second = parseLrc(contents[1]);
  const translatedAlready = first.lines.some((l) => l.translation) || first.lines.length < second.lines.length;
  const lines = translatedAlready ? mergeBilingual(second.lines, first.lines) : mergeBilingual(first.lines, second.lines);
  return { lines, meta: { ...second.meta, ...first.meta } };
}
