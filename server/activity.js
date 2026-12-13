/*
 * When the app was last used (any request except background status polls).
 * Background work (search index walk, preview preparation) backs off while
 * someone is browsing or watching, so the spinning drive serves them first.
 */
let lastUse = Date.now();
export const noteUse = () => { lastUse = Date.now(); };
export const msSinceUse = () => Date.now() - lastUse;
