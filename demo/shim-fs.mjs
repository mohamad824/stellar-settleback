// Browser shim for node:fs — DuplicateGuard persistence via localStorage.
export const existsSync = f => localStorage.getItem('sb:' + f) !== null;
export const readFileSync = f => localStorage.getItem('sb:' + f);
export const writeFileSync = (f, data) => localStorage.setItem('sb:' + f, data);
