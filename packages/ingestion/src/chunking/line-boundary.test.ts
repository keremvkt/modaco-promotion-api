import { describe, expect, it } from 'vitest';
import {
  computeChunks,
  findNextNewline,
  readHeader,
} from './line-boundary.js';

function bufFromString(s: string): Buffer {
  return Buffer.from(s, 'utf8');
}

function makePeek(buf: Buffer) {
  return async (offset: number, length: number): Promise<Buffer> => {
    return buf.subarray(offset, Math.min(buf.length, offset + length));
  };
}

describe('findNextNewline', () => {
  it('returns the first newline offset at or after start', async () => {
    const buf = bufFromString('hello\nworld\n');
    expect(await findNextNewline(makePeek(buf), 0, buf.length, 4)).toBe(5);
    expect(await findNextNewline(makePeek(buf), 6, buf.length, 4)).toBe(11);
  });

  it('returns null when no newline found', async () => {
    const buf = bufFromString('no newlines here');
    expect(await findNextNewline(makePeek(buf), 0, buf.length, 4)).toBeNull();
  });

  it('crosses peek window boundaries', async () => {
    // newline at offset 10, peek window 3 => requires 4 peeks
    const buf = bufFromString('aaaaaaaaaa\nbbb');
    expect(await findNextNewline(makePeek(buf), 0, buf.length, 3)).toBe(10);
  });
});

describe('readHeader', () => {
  it('extracts header before first newline and reports byte after newline', async () => {
    const buf = bufFromString('sku,name,base_price\nA,one,10\nB,two,20\n');
    const { header, headerEndByte } = await readHeader(makePeek(buf), buf.length);
    expect(header).toBe('sku,name,base_price');
    expect(headerEndByte).toBe(20);
  });

  it('strips trailing CR (CRLF header)', async () => {
    const buf = bufFromString('a,b,c\r\nrow1\n');
    const { header } = await readHeader(makePeek(buf), buf.length);
    expect(header).toBe('a,b,c');
  });

  it('throws if no newline within window', async () => {
    const buf = bufFromString('abcdefghij');
    await expect(readHeader(makePeek(buf), buf.length, 5)).rejects.toThrow(/header newline/);
  });
});

describe('computeChunks', () => {
  it('aligns chunk boundaries to newlines (no row splitting)', async () => {
    // Header: "h\n" (2 bytes). Rows: "row1\n", "row2\n", ..., 5 rows.
    const content =
      'h\n' + ['row1\n', 'row2\n', 'row3\n', 'row4\n', 'row5\n'].join('');
    const buf = bufFromString(content);
    const chunks = await computeChunks({
      fileSize: buf.length,
      headerEndByte: 2, // after "h\n"
      targetChunkBytes: 6, // small to force multiple chunks
      peek: makePeek(buf),
      peekWindow: 8,
    });

    // Verify every chunk starts AFTER a newline (except chunk 0 which starts
    // at headerEndByte, which equals \n+1 of the header).
    for (let i = 0; i < chunks.length; i++) {
      const c = chunks[i]!;
      if (i === 0) {
        expect(c.startByte).toBe(2);
      } else {
        const prev = chunks[i - 1]!;
        // current start = prev end + 1
        expect(c.startByte).toBe(prev.endByte + 1);
        // prev.endByte byte is a newline
        expect(buf[prev.endByte]).toBe(0x0a);
      }
    }
    // Last chunk reaches end of file
    const last = chunks[chunks.length - 1]!;
    expect(last.endByte).toBe(buf.length - 1);
  });

  it('returns empty when file has no rows past header', async () => {
    const buf = bufFromString('h\n');
    const chunks = await computeChunks({
      fileSize: buf.length,
      headerEndByte: 2,
      targetChunkBytes: 100,
      peek: makePeek(buf),
    });
    expect(chunks).toEqual([]);
  });

  it('handles single-chunk case', async () => {
    const buf = bufFromString('h\nrow1\nrow2\n');
    const chunks = await computeChunks({
      fileSize: buf.length,
      headerEndByte: 2,
      targetChunkBytes: 1000,
      peek: makePeek(buf),
    });
    expect(chunks).toHaveLength(1);
    expect(chunks[0]).toEqual({
      chunkIndex: 0,
      startByte: 2,
      endByte: buf.length - 1,
    });
  });
});
