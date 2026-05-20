// Compute byte-range chunks for a CSV that:
//  - skip the header on every worker (chunk 0 starts AFTER header)
//  - never split a row across two chunks (each chunk boundary aligned to \n+1)
//
// The splitter calls findNextNewline() with small "peek" reads (~512 bytes)
// at each candidate boundary; this keeps memory usage O(1) regardless of
// file size.

export interface ChunkRange {
  chunkIndex: number;
  startByte: number;
  endByte: number; // inclusive
}

export interface ComputeChunksArgs {
  fileSize: number;
  headerEndByte: number; // byte offset of the first character AFTER the header's newline
  targetChunkBytes: number;
  // Peek function: given a byte offset, return up to `length` bytes from that
  // offset onward. Implementer typically wraps an S3 GetObject Range request.
  peek: (offset: number, length: number) => Promise<Buffer>;
  peekWindow?: number;
}

export async function computeChunks(args: ComputeChunksArgs): Promise<ChunkRange[]> {
  const { fileSize, headerEndByte, targetChunkBytes } = args;
  const peekWindow = args.peekWindow ?? 512;
  if (fileSize <= headerEndByte) return [];

  const ranges: ChunkRange[] = [];
  let start = headerEndByte;
  let idx = 0;

  while (start < fileSize) {
    const proposedEnd = Math.min(start + targetChunkBytes - 1, fileSize - 1);
    let actualEnd: number;
    if (proposedEnd >= fileSize - 1) {
      actualEnd = fileSize - 1;
    } else {
      // Align end to the next newline boundary, then back up by 1 so we
      // include the newline in this chunk and the next chunk starts at byte
      // newline+1.
      const newlineOffset = await findNextNewline(
        args.peek,
        proposedEnd + 1,
        fileSize,
        peekWindow,
      );
      actualEnd = newlineOffset !== null ? newlineOffset : fileSize - 1;
    }

    ranges.push({ chunkIndex: idx, startByte: start, endByte: actualEnd });
    idx += 1;
    start = actualEnd + 1;
  }

  return ranges;
}

export async function findNextNewline(
  peek: (offset: number, length: number) => Promise<Buffer>,
  start: number,
  fileSize: number,
  peekWindow: number,
): Promise<number | null> {
  let cursor = start;
  while (cursor < fileSize) {
    const length = Math.min(peekWindow, fileSize - cursor);
    const buf = await peek(cursor, length);
    if (buf.length === 0) return null;
    const idx = buf.indexOf(0x0a); // '\n'
    if (idx !== -1) return cursor + idx;
    cursor += buf.length;
  }
  return null;
}

// Read the header from the file's prefix and report the byte offset of the
// first character after the header's newline.
export async function readHeader(
  peek: (offset: number, length: number) => Promise<Buffer>,
  fileSize: number,
  maxHeaderBytes = 16 * 1024,
): Promise<{ header: string; headerEndByte: number }> {
  const length = Math.min(maxHeaderBytes, fileSize);
  const buf = await peek(0, length);
  const idx = buf.indexOf(0x0a);
  if (idx === -1) {
    throw new Error(
      `header newline not found within first ${maxHeaderBytes} bytes; file may be malformed`,
    );
  }
  const headerBytes = buf.subarray(0, idx);
  // Strip optional CR before LF.
  const trimmed = headerBytes[headerBytes.length - 1] === 0x0d
    ? headerBytes.subarray(0, headerBytes.length - 1)
    : headerBytes;
  return { header: trimmed.toString('utf8'), headerEndByte: idx + 1 };
}
