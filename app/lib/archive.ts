import zlib from "node:zlib";

// A block of archived API responses, raw as received, so questions nobody thought of yet stay answerable.
//
// Successive polls are nearly identical, so frames are compressed together: on a 2.16 MB tram block, gzip per
// frame gave 179 KB and zstd over the block 83 KB (gzip's 32 KB window can't see the previous poll).
//
// Container: a JSON header line naming every frame in order, then the payloads end to end. No base64 (a third
// more bytes before compression), and the header alone is enough to slice out any frame.

/** One archived response. */
export type ArchiveFrame = {
  /** Receipt time, epoch ms, not the feed's own timestamp. */
  at: number;
  body: Uint8Array;
  /** The producing endpoint, e.g. `tram-vp`, `tram-tu`, `tt-boards`, `tt-fleet`. */
  source: string;
};

type BlockHeader = {
  frames: { at: number; bytes: number; source: string }[];
  v: 1;
};

// zstd is in node:zlib since Node 22 (this runs on 26), but the pinned @types/node v20 doesn't declare it. The
// parameter ids come from the runtime's constants rather than hardcoded.
const zstd = zlib as unknown as {
  zstdCompressSync: (data: Uint8Array, options?: unknown) => Buffer;
  zstdDecompressSync: (data: Uint8Array, options?: unknown) => Buffer;
};
const zstdConstants = zlib.constants as unknown as Record<string, number>;

// windowLog 27 = a 128 MB window, spanning every frame in a block. Level 15 is the knee: on the 2.16 MB block,
// level 3 gives 105 KB in 3 ms, 15 gives 83 KB in 63 ms, 19 gives 77 KB in 439 ms.
const ZSTD_PARAMS = {
  params: {
    [zstdConstants.ZSTD_c_compressionLevel]: 15,
    [zstdConstants.ZSTD_c_windowLog]: 27,
  },
} as const;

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

export function unpackBlock(block: Uint8Array): ArchiveFrame[] {
  const body = zstd.zstdDecompressSync(block);
  const split = body.indexOf(0x0a); // the header's terminating newline
  if (split < 0) throw new Error("archive block: no header");
  const header = JSON.parse(body.subarray(0, split).toString("utf8")) as
    BlockHeader | { v: number };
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
