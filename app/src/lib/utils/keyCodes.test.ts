import { expect, test } from 'bun:test';
import { canonicalKeyFromEvent, chordLabel, displayLabelForKey, modifierSideHint, sortChordKeys } from './keyCodes';

test('normalizes keyboard codes to keytap names while preserving modifier sides and order', () => {
  const canonical = (code: string) => canonicalKeyFromEvent({ code } as KeyboardEvent);
  expect(['AltLeft', 'AltRight', 'MetaRight', 'ArrowUp', 'KeyA', 'F12', 'F13', 'NumpadAdd'].map(canonical))
    .toEqual(['Alt', 'AltGr', 'MetaRight', 'UpArrow', 'KeyA', 'F12', null, null]);
  expect(sortChordKeys(['KeyA', 'MetaRight', 'AltGr', 'ControlLeft']))
    .toEqual(['ControlLeft', 'AltGr', 'MetaRight', 'KeyA']);
  expect(['Alt', 'AltGr', 'Function', 'KeyA'].map(modifierSideHint)).toEqual(['L', 'R', null, null]);
  expect(['KeyA', 'Num1', 'UpArrow'].map(displayLabelForKey)).toEqual(['A', '1', '↑']);
  expect(chordLabel(['ShiftLeft', 'ControlRight', 'Space'])).toMatch(/^Left \S+ \+ Right \S+ \+ Space$/);
});
