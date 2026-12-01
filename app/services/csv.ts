export const MAX_CSV_BYTES = 1_000_000;
const MAX_CSV_ROWS = 2_000;

export class CsvInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CsvInputError";
  }
}

export function parseCsv(input: string, headers: readonly string[]) {
  if (new TextEncoder().encode(input).length > MAX_CSV_BYTES) {
    throw new CsvInputError("Use a CSV file of 1 MB or less.");
  }
  const csv = input.replace(/^\uFEFF/, "");
  const records: string[][] = [];
  let record: string[] = [];
  let value = "";
  let inQuotes = false;
  let closedQuote = false;
  let pendingRecord = false;

  function finishField() {
    record.push(value);
    value = "";
    closedQuote = false;
  }

  function finishRecord() {
    finishField();
    records.push(record);
    if (records.length > MAX_CSV_ROWS + 1) {
      throw new CsvInputError(`Use at most ${MAX_CSV_ROWS} data records per import.`);
    }
    record = [];
    pendingRecord = false;
  }

  for (let index = 0; index < csv.length; index++) {
    const character = csv[index];
    pendingRecord = true;
    if (inQuotes) {
      if (character !== '"') {
        value += character;
      } else if (csv[index + 1] === '"') {
        value += '"';
        index++;
      } else {
        inQuotes = false;
        closedQuote = true;
      }
    } else if (character === ",") {
      finishField();
    } else if (character === "\n" || character === "\r") {
      if (character === "\r" && csv[index + 1] === "\n") index++;
      finishRecord();
    } else if (closedQuote || (character === '"' && value.length > 0)) {
      throw new CsvInputError(`Invalid quoting at CSV record ${records.length + 1}.`);
    } else if (character === '"') {
      inQuotes = true;
    } else {
      value += character;
    }
  }
  if (inQuotes) throw new CsvInputError("The CSV contains an unclosed quoted field.");
  if (pendingRecord) finishRecord();

  const [actual, ...data] = records;
  if (!actual || actual.length !== headers.length || headers.some((header, index) => header !== actual[index])) {
    throw new CsvInputError("The CSV column names and order must match the template.");
  }
  if (data.length === 0) throw new CsvInputError("Add at least one CSV data record.");
  data.forEach((row, index) => {
    if (row.length !== headers.length) {
      throw new CsvInputError(`CSV record ${index + 2} has the wrong number of fields.`);
    }
  });
  return data;
}
