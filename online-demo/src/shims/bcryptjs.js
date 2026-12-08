// The online demo has no real accounts, so passwords are compared directly (keeps start-up fast).
export const hash = async pw => 'demo$' + pw;
export const compare = async (pw, h) => h === 'demo$' + pw;
export const hashSync = pw => 'demo$' + pw;
export const compareSync = (pw, h) => h === 'demo$' + pw;
export default { hash, compare, hashSync, compareSync };
