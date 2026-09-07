import zlib from "node:zlib";

// A block of archived API responses, as they were received.
//
// The point of keeping the RAW payload is that every future question stays answerable: a derived table
// answers the questions you thought of when you wrote it, and a protobuf answers the ones you didn't.
// The cost of that is redundancy — successive polls of a realtime feed are nearly identical — so the
// frames are batched and compressed TOGETHER rather than one at a time. Measured on a tram-shaped block
// (four trip-update polls plus a full board and fleet scan, 2.16 MB): gzip per-frame gives 179 KB, zstd
// over the block gives 83 KB. Compressing each frame alone throws that away, because gzip's 32 KB window
// cannot see the previous poll at all — four tram trip-update polls compressed separately came to 48 KB
// against 20 KB as one block.
//
// The container is deliberately dull: a JSON header line naming every frame in order, then the payloads
// end to end. No base64 (which would add a third to the bytes before compression), no per-frame framing
// to parse, and a reader only needs the header to slice out any single frame.

/** One archived response: what it came from, when it was received, and the bytes as received. */
export type ArchiveFrame = {
  /** Which endpoint produced it, e.g. `tram-vp`, `tram-tu`, `tt-boards`, `tt-fleet`. */
  source: string;
  /** Receipt time, epoch ms — NOT the feed's own timestamp, which is what it claims about itself. */
  at: number;
  body: Uint8Array;
};

type BlockHeader = {
  v: 1;
  frames: { source: string; at: number; bytes: number }[];
};

// zstd has been in node:zlib since Node 22 and this runs on 26, but the pinned @types/node is v20 and
// doesn't declare it. Narrowed here rather than casting at each call, and the PARAMETER IDS are read from
// the runtime's own constants instead of hardcoded, so an upgrade can't silently change what they mean.
const zstd = zlib as unknown as {
  zstdCompressSync: (data: Uint8Array, options?: unknown) => Buffer;
  zstdDecompressSync: (data: Uint8Array, options?: unknown) => Buffer;
};
const zstdConstants = zlib.constants as unknown as Record<string, number>;

// windowLog 27 = a 128 MB window, so the codec can reference across every frame in a block however long
// the block is. Level 15 is the knee of the curve: on that 2.16 MB block, level 3 gives 105 KB in 3 ms,
// 15 gives 83 KB in 63 ms, and 19 gives 77 KB but takes 439 ms — seven times the work for 7% more.
const ZSTD_PARAMS = {
  params: {
    [zstdConstants.ZSTD_c_compressionLevel]: 15,
    [zstdConstants.ZSTD_c_windowLog]: 27,
  },
} as const;

/** Frames → one compressed block. */
export function packBlock(frames: ArchiveFrame[]): Buffer {
  const header: BlockHeader = {
    v: 1,
    frames: frames.map((frame) => ({
      source: frame.source,
      at: frame.at,
      bytes: frame.body.byteLength,
    })),
  };
  const body = Buffer.concat([
    Buffer.from(`${JSON.stringify(header)}\n`, "utf8"),
    ...frames.map((frame) => Buffer.from(frame.body)),
  ]);
  return zstd.zstdCompressSync(body, ZSTD_PARAMS);
}

/** One compressed block → the frames that went into it, in order. */
export function unpackBlock(block: Uint8Array): ArchiveFrame[] {
  const body = zstd.zstdDecompressSync(block);
  const split = body.indexOf(0x0a); // the header's terminating newline
  if (split < 0) throw new Error("archive block: no header");
  const header = JSON.parse(body.subarray(0, split).toString("utf8")) as
    | BlockHeader
    | { v: number };
  if (header.v !== 1)
    throw new Error(`archive block: unsupported version ${header.v}`);
  const frames: ArchiveFrame[] = [];
  let at = split + 1;
  for (const frame of (header as BlockHeader).frames) {
    frames.push({
      source: frame.source,
      at: frame.at,
      body: body.subarray(at, at + frame.bytes),
    });
    at += frame.bytes;
  }
  if (at !== body.byteLength)
    throw new Error(
      `archive block: header accounts for ${at - split - 1} bytes, block holds ${body.byteLength - split - 1}`,
    );
  return frames;
}
