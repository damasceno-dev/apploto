import { forwardRef, useState, type ReactNode } from 'react';
import {
  AccessibilityInfo,
  StyleSheet,
  Text,
  type NativeSyntheticEvent,
  type TextLayoutEventData,
  type TextProps,
  type TextStyle,
} from 'react-native';
import { useTheme } from '@/theme/provider';
import { textStyle } from '@/theme/style';
import type { SemanticColors, TypographyRole } from '@/theme/theme';

type TextTone = keyof SemanticColors['text'];

/** Characters after which a line may end inside a word (hyphens, dashes, slash). */
const breakAfter = /[-\u2010-\u2014/]/u;
/** Screen margins and insets a text line usually has on each side together (pt). */
const TEXT_MARGINS = 64;
/** About how wide one character is, in em, for the widest letters a word usually has. */
const WORD_CHAR_EM = 0.62;
/**
 * The largest multiplier at which `text`'s longest word fits `width` at `fontSize`: a word wider
 * than its line is split by both platforms. Infinity without a width or a word.
 */
export function longestWordCap(text: string | null, width: number, fontSize: number) {
  if (!text || width <= 0 || fontSize <= 0) return Infinity;
  const longest = Math.max(0, ...text.split(/\s+/).map((word) => [...word].length));
  return longest ? width / (longest * WORD_CHAR_EM * fontSize) : Infinity;
}

/**
 * True when the text was laid out with a word split across two lines: a line that does not end in
 * a space, hyphen, dash or slash followed by one that does not start with a space. This includes
 * punctuation pushed off its word ("confirmado" / ": 1"): iOS and Android both break inside a word,
 * punctuation included, that is wider than the line at large text sizes.
 */
export function splitsWord(lines: readonly { readonly text: string }[]): boolean {
  for (let i = 0; i < lines.length - 1; i++) if (splitAt(lines, i)) return true;
  return false;
}

function splitAt(lines: readonly { readonly text: string }[], i: number) {
  const a = lines[i]?.text;
  const b = lines[i + 1]?.text;
  return !!a && !!b && !/\s/u.test(a.at(-1)!) && !breakAfter.test(a.at(-1)!) && !/\s/u.test(b[0]!);
}

/** Width of `chars` characters of a line, in proportion to the line's reported width. */
function share(line: { readonly text: string; readonly width: number }, chars: number) {
  return line.text.length ? (line.width * chars) / line.text.length : 0;
}

/**
 * From one line report: the multiplier (relative to `current`, the one the report was laid out
 * at) at which every word split across lines fits the widest line the text has, or null when no
 * word is split. Widths of word pieces are taken in proportion to their characters; the widest
 * line (trailing spaces excluded) is a lower bound of the text's width, so the result errs small.
 */
export function splitWordCap(
  lines: readonly { readonly text: string; readonly width: number }[],
  current: number,
): number | null {
  const room = Math.max(0, ...lines.map((line) => share(line, line.text.trimEnd().length)));
  let widest = 0;
  for (let i = 0; i < lines.length - 1; i++) {
    if (!splitAt(lines, i)) continue;
    let word = share(lines[i]!, /\S+$/u.exec(lines[i]!.text)![0].length);
    let j = i + 1;
    // A word may run over whole lines before it ends.
    while (splitAt(lines, j) && !/\s/u.test(lines[j]!.text)) word += lines[j++]!.width;
    word += share(lines[j]!, /^\S+/u.exec(lines[j]!.text)![0].length);
    widest = Math.max(widest, word);
    i = j - 1;
  }
  if (!widest) return null;
  // Four percent spare for piece widths estimated from character counts.
  return room > 0 ? (current * room * 0.96) / widest : 1;
}

/**
 * Token typography and text color; the OS font scale always applies (`allowFontScaling`). With
 * `wholeWords` (on by default, every variant: no screen shows a word split across lines), a layout
 * that splits a word lowers this text's own font multiplier to the size at which the split words
 * fit (from that one line report; any later report that still splits lowers it again), never
 * below the regular size. `wholeWords={false}` is for text that is not words.
 */
export const AppText = forwardRef<
  Text,
  TextProps & {
    readonly variant?: TypographyRole;
    readonly tone?: TextTone;
    readonly color?: string;
    readonly align?: TextStyle['textAlign'];
    readonly wholeWords?: boolean;
  }
>(function AppText(
  { variant = 'body', tone = 'primary', color, align, style, wholeWords, onTextLayout, ...props },
  ref,
) {
  const { colors, fontScale, width: windowWidth } = useTheme();
  const fit = wholeWords ?? true;
  const text = typeof props.children === 'string' ? props.children : null;
  // The fitted multiplier belongs to one text at one OS size; a new text or size starts again.
  const [fitted, setFitted] = useState<{ key: string; cap: number } | null>(null);
  const key = `${text ?? ''}|${fontScale}`;
  const own = props.maxFontSizeMultiplier ?? undefined;
  const start = Math.min(own && own > 0 ? own : fontScale, fontScale);
  const fittedCap = fitted?.key === key ? fitted.cap : undefined;
  // Before any line is reported, the longest word is sized to fit the screen's width less the
  // usual margins (a bound that does not depend on this text's own layout, so it cannot shrink
  // itself step by step). The line report then lowers it further where a word still splits.
  const flat = StyleSheet.flatten([textStyle(variant), style]);
  const base = flat.fontSize ?? 16;
  const widthCap = fit ? longestWordCap(text, windowWidth - TEXT_MARGINS, base) : Infinity;
  const lowest = Math.min(fittedCap ?? start, widthCap);
  const cap = lowest < start ? Math.max(1, Math.floor(lowest * 100) / 100) : fittedCap;
  const layout = (event: NativeSyntheticEvent<TextLayoutEventData>) => {
    onTextLayout?.(event);
    if (!fit || start <= 1) return;
    const current = cap ?? start;
    const needed = splitWordCap(event.nativeEvent.lines, current);
    if (needed === null || current <= 1) return;
    // One report is enough: iOS may not report the lines again after the size changes, so the
    // next size is the one at which the split words fit, at least one step down.
    const next = Math.min(Math.round((current - 0.15) * 100) / 100, Math.floor(needed * 100) / 100);
    setFitted({ key, cap: Math.max(1, next) });
  };
  return (
    <Text
      ref={ref}
      {...props}
      // A fitted size is given as the size itself, not as a limit on the OS scale: iOS measures a
      // text again when its size changes, but not when only its limit does (the box kept the
      // earlier height and the line report repeated the earlier lines).
      allowFontScaling={cap === undefined}
      {...(fit ? { onTextLayout: layout } : onTextLayout ? { onTextLayout } : {})}
      style={[
        textStyle(variant),
        { color: color ?? colors.sem.text[tone] },
        align ? { textAlign: align } : null,
        style,
        cap === undefined
          ? null
          : {
              fontSize: base * cap,
              ...(flat.lineHeight ? { lineHeight: flat.lineHeight * cap } : {}),
            },
      ]}
    />
  );
});

/**
 * Small outline glyphs drawn with text so no icon font or extra native module is needed. They are
 * always decorative: the accessible name comes from the surrounding label.
 */
const glyphs = {
  check: '✓',
  chevronDown: '▾',
  chevronRight: '›',
  chevronLeft: '‹',
  close: '✕',
  search: '⌕',
  warning: '!',
  info: 'i',
  error: '×',
  lock: '▣',
  dash: '–',
  calendar: '▦',
  menu: '≡',
  theme: '◐',
} as const;

export function Glyph({
  name,
  color,
  size = 16,
}: {
  readonly name: keyof typeof glyphs;
  readonly color: string;
  readonly size?: number;
}) {
  return (
    <Text
      accessible={false}
      importantForAccessibility="no-hide-descendants"
      accessibilityElementsHidden
      allowFontScaling
      maxFontSizeMultiplier={1.5}
      style={{ color, fontSize: size, lineHeight: Math.round(size * 1.25), fontWeight: '600' }}
    >
      {glyphs[name]}
    </Text>
  );
}

/** Text hidden from sight but read by screen readers (context such as "Situação:"). */
export function ScreenReaderOnly({ children }: { readonly children: ReactNode }) {
  return (
    <Text
      style={{ position: 'absolute', width: 1, height: 1, opacity: 0 }}
      allowFontScaling={false}
    >
      {children}
    </Text>
  );
}

export function announce(message: string) {
  AccessibilityInfo.announceForAccessibility(message);
}

/**
 * Moves screen-reader focus to a mounted element (and input focus for a field or an imperative
 * handle). Elements that are gone are skipped silently: the caller decides any fallback.
 */
export function moveFocusTo(target: { focus?: () => void } | null | undefined) {
  if (!target) return;
  const host = typeof (target as { measure?: unknown }).measure === 'function';
  const field = typeof (target as { isFocused?: unknown }).isFocused === 'function';
  // Input focus only for text fields and imperative field handles. A heading or button given
  // native focus on Android is kept in view by its ScrollView on every layout pass, which pins
  // the scroll position; screen-reader focus goes through the accessibility event instead.
  if (field || !host) target.focus?.();
  // Only a running screen reader needs its focus moved; on Android the focus event also moves
  // native focus, which would pin the surrounding ScrollView for everyone else.
  if (host)
    void AccessibilityInfo.isScreenReaderEnabled()
      .then((enabled) => {
        if (enabled) AccessibilityInfo.sendAccessibilityEvent(target as never, 'focus');
      })
      .catch(() => undefined);
}
