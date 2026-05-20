export interface ChunkMessage {
  fileId: string;
  bucket: string;
  key: string;
  chunkIndex: number;
  totalChunks: number;
  startByte: number;
  endByte: number;
  header: string;
}
