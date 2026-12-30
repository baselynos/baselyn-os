// An empty workbook (one sheet, "Sheet1"), made by the same writer that saves one. "New spreadsheet" calls this.
export async function blankXlsx(): Promise<Uint8Array> {
  const [{ writeXlsx }, { newBook }] = await Promise.all([import("./io.ts"), import("./model.ts")]);
  return writeXlsx(newBook());
}
