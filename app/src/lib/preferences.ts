/** Read the persisted state written by previous desktop builds. */
export function readPreference(key: string, field: string): string | undefined {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? 'null')?.state?.[field];
    return typeof value === 'string' ? value : undefined;
  } catch {
    return undefined;
  }
}
