/** Browser codes that need aliases to round-trip through Rust's keytap names. */
const KEY_ALIASES = new Map([
  ['AltLeft', 'Alt'],
  ['AltRight', 'AltGr'],
  ['BracketLeft', 'LeftBracket'],
  ['BracketRight', 'RightBracket'],
  ['Semicolon', 'SemiColon'],
  ['Backslash', 'BackSlash'],
  ['Backquote', 'BackQuote'],
  ['Period', 'Dot'],
  ['Enter', 'Return'],
  ['ArrowUp', 'UpArrow'],
  ['ArrowDown', 'DownArrow'],
  ['ArrowLeft', 'LeftArrow'],
  ['ArrowRight', 'RightArrow'],
]);
const SAME_CODE = /^(?:Space|Tab|Backspace|Delete|Escape|Insert|Home|End|PageUp|PageDown|Minus|Equal|Quote|Comma|Slash|Key[A-Z]|Digit[0-9]|F(?:[1-9]|1[0-2]))$/;
const MAC = typeof navigator !== 'undefined' && /mac/i.test(navigator.platform);

/** Modifier entries are listed in display order. */
const MODIFIERS = [
  { keys: ['ControlLeft', 'ControlRight'], label: MAC ? '⌃' : 'Ctrl' },
  { keys: ['Alt', 'AltGr'], label: MAC ? '⌥' : 'Alt' },
  { keys: ['ShiftLeft', 'ShiftRight'], label: MAC ? '⇧' : 'Shift' },
  { keys: ['MetaLeft', 'MetaRight'], label: MAC ? '⌘' : 'Win' },
  { keys: ['Function'], label: 'fn' },
  { keys: ['CapsLock'], label: '⇪' },
];
const MODIFIER_INFO = new Map(MODIFIERS.flatMap(({ keys, label }, order) =>
  keys.map((name, index) => [name, {
    order,
    label: name === 'AltGr' && !MAC ? 'AltGr' : label,
    side: keys.length === 1 ? null : index === 0 ? 'L' as const : 'R' as const,
  }] as const),
));
const KEY_LABELS = new Map([
  ['Tab', '⇥'], ['Return', '↵'], ['Backspace', '⌫'], ['Delete', '⌦'], ['Escape', 'Esc'],
  ['UpArrow', '↑'], ['DownArrow', '↓'], ['LeftArrow', '←'], ['RightArrow', '→'],
]);

export function canonicalKeyFromEvent({ code }: KeyboardEvent): string | null {
  return KEY_ALIASES.get(code) ??
    (SAME_CODE.test(code) || (code !== 'Alt' && code !== 'AltGr' && MODIFIER_INFO.has(code))
      ? code : null);
}

const base = MAC ? ['MetaRight', 'AltGr'] : ['ControlRight', 'ShiftRight'];
export const DEFAULT_CHORDS = { push: base, toggle: [...base, 'Space'] };

export function displayLabelForKey(name: string): string {
  return MODIFIER_INFO.get(name)?.label ??
    KEY_LABELS.get(name) ??
    name.replace(/^(?:Key(?=[A-Z]$)|Num(?=[0-9]$))/, '');
}

export function modifierSideHint(name: string): 'L' | 'R' | null {
  return MODIFIER_INFO.get(name)?.side ?? null;
}

/** Plain-text chord, e.g. "Right ⌘ + Right ⌥ + Space". */
export function chordLabel(keys: string[]): string {
  return keys.map((key) => {
    const side = modifierSideHint(key);
    return `${side ? (side === 'L' ? 'Left ' : 'Right ') : ''}${displayLabelForKey(key)}`;
  }).join(' + ');
}

function sortOrder(name: string) {
  return MODIFIER_INFO.get(name)?.order ?? MODIFIERS.length;
}

export function sortChordKeys(keys: Iterable<string>): string[] {
  return [...keys].sort((a, b) => sortOrder(a) - sortOrder(b) || a.localeCompare(b));
}
