/** Parses CSV text into rows of fields (RFC 4180 quoting, CRLF or LF line endings). */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') {
        quoted = false;
      } else {
        field += c;
      }
    } else if (c === '"' && field === "") {
      quoted = true;
    } else if (c === ",") {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else {
      field += c;
    }
  }
  if (field !== "" || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((f) => f.trim() !== ""));
}

/** Parses a runner data file: a JSON array of objects, or CSV with a header row. */
export function parseDataFile(text: string): Record<string, string>[] {
  const trimmed = text.replace(/^\uFEFF/, "").trim();
  if (!trimmed) throw new Error("The data file is empty");

  if (trimmed.startsWith("[")) {
    const parsed: unknown = JSON.parse(trimmed);
    if (!Array.isArray(parsed)) throw new Error("Expected a JSON array of objects");
    return parsed.map((item, i) => {
      if (!item || typeof item !== "object" || Array.isArray(item)) throw new Error(`Row ${i + 1} is not an object`);
      return Object.fromEntries(Object.entries(item).map(([k, v]) => [k, typeof v === "string" ? v : JSON.stringify(v)]));
    });
  }

  const [header, ...rows] = parseCsv(trimmed);
  const keys = header.map((h) => h.trim());
  if (keys.every((k) => !k)) throw new Error("The CSV header row is empty");
  return rows.map((r) => Object.fromEntries(keys.flatMap((k, i) => (k ? [[k, r[i] ?? ""]] : []))));
}
