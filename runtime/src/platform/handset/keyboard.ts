import {switches} from '../../core/handset/nokia5310-keys';

/** Translate KeyboardEvent.key to a physical phone switch. A null override unbinds a key. */
export function createPhoneKeyMap(overrides: Readonly<Record<string, string | null>> = {}) {
  const bindings = new Map(switches.map(key => [key.shortcut, key.id]));
  const normalize = (key: string) => key.length === 1 ? key.toLowerCase() : key;
  for (const [key, id] of Object.entries({q: 'SoftLeft', e: 'SoftRight', Backspace: 'SoftRight', ...overrides})) {
    if (id === null) bindings.delete(normalize(key));
    else bindings.set(normalize(key), id);
  }
  return (key: string) => bindings.get(normalize(key));
}
