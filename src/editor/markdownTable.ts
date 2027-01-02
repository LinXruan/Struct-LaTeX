import { EditorState, Text } from "@codemirror/state";
import { getLineBlockquoteInfo } from "./blockquoteContext";
import { isTableCellEditorState } from "./editorHostContext";

const GFM_TABLE_SEP_RE = /^\|?(?:\s*:?-{3,}:?\s*\|)+\s*(?::?-{3,}:?\s*\|?)?$/;
const MAX_TABLE_SCAN_LINES = 10_000;

const markdownTableLineCache = new WeakMap<Text, Map<number, boolean>>();

function parseTablePipeLine(lineText: string): { depth: number; content: string } | null {
  if (!lineText.includes("|")) return null;
  const info = getLineBlockquoteInfo(lineText);
  const content = lineText.slice(info.prefixLen).trim();
  if (content.length === 0 || !content.includes("|")) return null;
  return { depth: info.depth, content };
}

function getDocTableCache(doc: Text): Map<number, boolean> {
  let cache = markdownTableLineCache.get(doc);
  if (!cache) {
    cache = new Map();
    markdownTableLineCache.set(doc, cache);
  }
  return cache;
}

/**
 * Returns true when `pos` lies inside a Markdown table: either an Obsidian Live Preview
 * nested table cell editor (`isTableCellEditorState`), or a GFM Markdown table row (a line
 * containing `|` whose contiguous blockquote-depth-consistent block has a valid `| --- |`
 * delimiter row at row 2 or above). Cached per immutable CM6 `Text` document for O(1) lookups.
 */
export function isPosInMarkdownTable(state: EditorState, pos: number): boolean {
  if (isTableCellEditorState(state)) return true;
  const doc = state.doc;
  const clamped = Math.max(0, Math.min(pos, doc.length));
  const lineNum = doc.lineAt(clamped).number;

  const existing = markdownTableLineCache.get(doc)?.get(lineNum);
  if (existing !== undefined) return existing;

  const cur = parseTablePipeLine(doc.line(lineNum).text);
  if (!cur) return false;

  const cache = getDocTableCache(doc);
  if (GFM_TABLE_SEP_RE.test(cur.content)) {
    cache.set(lineNum, true);
    return true;
  }

  if (lineNum < doc.lines) {
    const next = parseTablePipeLine(doc.line(lineNum + 1).text);
    if (next && next.depth === cur.depth && GFM_TABLE_SEP_RE.test(next.content)) {
      cache.set(lineNum, true);
      cache.set(lineNum + 1, true);
      return true;
    }
  }

  const minLine = Math.max(1, lineNum - MAX_TABLE_SCAN_LINES);
  let result = false;
  let lowestChecked = lineNum;
  let hitFuse = false;

  for (let i = lineNum - 1; i >= minLine; i--) {
    const prev = parseTablePipeLine(doc.line(i).text);
    if (!prev || prev.depth !== cur.depth) break;

    if (GFM_TABLE_SEP_RE.test(prev.content)) {
      cache.set(i, true);
      result = true;
      break;
    }

    const cachedPrev = cache.get(i);
    if (cachedPrev !== undefined) {
      result = cachedPrev;
      break;
    }

    lowestChecked = i;
    if (i === minLine && minLine > 1) {
      hitFuse = true;
    }
  }

  if (hitFuse && !result) {
    cache.set(lineNum, false);
  } else {
    for (let i = lowestChecked; i <= lineNum; i++) {
      cache.set(i, result);
    }
  }
  return result;
}
