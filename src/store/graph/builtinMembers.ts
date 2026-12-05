/**
 * Member names that built-in and standard-library objects answer to. A call
 * `x.set()` on an unknown receiver is far more likely a Map than the one
 * workspace class that happens to declare `set`, so uniqueness in the
 * workspace proves nothing for these names.
 */

const words = (s: string): ReadonlySet<string> => new Set(s.split(' '));

const JS = words(
  'add all append apply assign at bind call catch clear close concat debug delete dispose emit end entries error every exec ' +
    'filter finally find findIndex flat flatMap forEach from get has includes indexOf info join keys lastIndexOf log map match ' +
    'matchAll max min next now off on once open padEnd padStart parse pipe pop push read reduce reject remove repeat replace ' +
    'resolve reverse run set shift slice some sort splice split start startsWith endsWith stop stringify test then toString ' +
    'trim trimEnd trimStart unshift update values valueOf warn watch write'
);

const PYTHON = words(
  'add append clear close copy count decode encode endswith extend find format get index insert items join keys lower open ' +
    'pop read remove replace reverse run set sort split startswith strip update upper values write'
);

export function isBuiltinMember(name: string, fromPath: string): boolean {
  if (/\.[cm]?[jt]sx?$/.test(fromPath)) return JS.has(name);
  if (fromPath.endsWith('.py')) return PYTHON.has(name);
  return false;
}
