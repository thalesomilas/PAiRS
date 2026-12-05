/** Escape every regex metacharacter so a symbol name can be embedded in a RegExp. */
export const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\\/-]/g, '\\$&');
