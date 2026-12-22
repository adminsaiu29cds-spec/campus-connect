/** A tab of people who left. Anyone in it is kept out of the import, wherever else they are still listed. */
export const LEFT = /withdraw|discontinu|left|dropped|on break|or break/i;
export const leavers = (tab: string, rows: string[][]) => ({ tab, prns: [...new Set(rows.flat().map((c) => String(c).replace(/\s+/g, "").toUpperCase()).filter((c) => /^(?=.*\d)[A-Z0-9/_-]{6,30}$/.test(c)))] });
