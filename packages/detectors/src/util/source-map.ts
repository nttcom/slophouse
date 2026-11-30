import type { SourceLocation } from '@slophouse/core';
import type { DetectorHit } from '../types';

const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Best-effort mapping from a detected element back to a line/column in the
 * original HTML source. Prefers a matching id, then a distinctive class, then
 * the first opening tag of the same name. Good enough for a clickable pointer;
 * a parse5 location-aware mapper can replace this later without touching callers.
 */
export function mapSource(html: string, hit: DetectorHit): SourceLocation | undefined {
  const lines = html.split(/\r?\n/);
  const tagOpen = new RegExp(`<${escapeRegExp(hit.tag)}[\\s>]`, 'i');
  const idRe = hit.id ? new RegExp(`id=["']?${escapeRegExp(hit.id)}["'\\s>]`, 'i') : undefined;
  const classSig = hit.classes && hit.classes.length ? hit.classes[0] : undefined;

  let fallback: { line: number; col: number } | undefined;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? '';
    const col = line.search(tagOpen);
    if (col < 0) continue;
    if (idRe && idRe.test(line)) return loc(lines, i, col);
    if (!fallback && classSig && line.includes(classSig)) fallback = { line: i, col };
    if (!fallback) fallback = { line: i, col };
  }
  if (!fallback) return undefined;
  return loc(lines, fallback.line, fallback.col);
}

function loc(lines: string[], lineIdx: number, col: number): SourceLocation {
  return {
    line: lineIdx + 1,
    column: col + 1,
    snippet: (lines[lineIdx] ?? '').trim().slice(0, 160),
  };
}
