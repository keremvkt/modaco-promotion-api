import type { Readable } from 'node:stream';
import { parse } from 'csv-parse';

export interface CsvOptions {
  header: string;
  delimiter?: string;
}

// Stream CSV rows from a Readable, mapping each row to an object keyed by the
// supplied header columns. The header is NOT present in the stream (the
// splitter aligns chunk start AFTER the file header), so we inject the
// column names externally.
export async function* streamCsvRows(
  source: Readable,
  opts: CsvOptions,
): AsyncGenerator<Record<string, string>> {
  const columns = parseHeaderLine(opts.header, opts.delimiter ?? ',');
  const parser = source.pipe(
    parse({
      delimiter: opts.delimiter ?? ',',
      columns,
      skip_empty_lines: true,
      relax_column_count: false,
      trim: true,
    }),
  );

  for await (const record of parser as AsyncIterable<Record<string, string>>) {
    yield record;
  }
}

function parseHeaderLine(line: string, delimiter: string): string[] {
  // The header itself is a CSV row. We parse it as a single line synchronously.
  // We keep this minimal because vendor headers are simple bareword columns.
  const result: string[] = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"' && line[i + 1] === '"') {
      current += '"';
      i++;
      continue;
    }
    if (ch === '"') {
      inQuotes = !inQuotes;
      continue;
    }
    if (ch === delimiter && !inQuotes) {
      result.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  result.push(current.trim());
  return result;
}
