// Escape backslashes first so an existing slash cannot cancel the pipe escape.
export const escapeCell = value => String(value).replace(/[\\|]/g, ch => '\\' + ch);
