// Browser shim for node:fs — DuplicateGuard persistence via localStorage.
export const existsSync = f => localStorage.getItem('sb:' + f) !== null;
export const readFileSync = f => localStorage.getItem('sb:' + f);
export const writeFileSync = (f, data) => localStorage.setItem('sb:' + f, data);
export const openSync = () => 0; export const closeSync = () => {};
export const unlinkSync = f => localStorage.removeItem('sb:' + f);
export const renameSync = (a, b) => { localStorage.setItem('sb:' + b, localStorage.getItem('sb:' + a)); localStorage.removeItem('sb:' + a); };
export const statSync = () => ({ mtimeMs: Date.now() });
