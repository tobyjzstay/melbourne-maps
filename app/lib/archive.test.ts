import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { packBlock, unpackBlock, type ArchiveFrame } from "./archive";

const frame = (source: string, at: number, body: string): ArchiveFrame => ({
  source,
  at,
  body: Buffer.from(body, "utf8"),
});

describe("packBlock / unpackBlock", () => {
  test("returns every frame, in order, byte for byte", () => {
    const frames = [
      frame("tram-vp", 1_000, "\x00\x01binary-ish\xff"),
      frame("tram-tu", 1_500, "another payload"),
      frame("tt-boards", 2_000, JSON.stringify({ stops: 1658 })),
    ];
    const read = unpackBlock(packBlock(frames));
    assert.equal(read.length, 3);
    assert.deepEqual(
      read.map((f) => [f.source, f.at, Buffer.from(f.body).toString("utf8")]),
      frames.map((f) => [f.source, f.at, Buffer.from(f.body).toString("utf8")]),
    );
  });

  test("survives a payload containing the header's newline", () => {
    // The header is delimited by the FIRST newline, so a payload full of them must not confuse the split.
    const frames = [frame("tt-fleet", 1, "line\nline\nline\n")];
    const read = unpackBlock(packBlock(frames));
    assert.equal(
      Buffer.from(read[0].body).toString("utf8"),
      "line\nline\nline\n",
    );
  });

  test("keeps an empty payload as an empty payload", () => {
    const read = unpackBlock(packBlock([frame("tram-vp", 5, "")]));
    assert.equal(read.length, 1);
    assert.equal(read[0].body.byteLength, 0);
  });

  test("compresses a block far better than its frames alone", () => {
    // The reason for batching: successive polls of a feed are nearly identical, and a per-frame codec
    // cannot see across them. Four near-identical frames should pack to well under four times one.
    const one = "x".repeat(20_000) + "vehicle-42-position";
    const four = [0, 1, 2, 3].map((i) => frame("tram-vp", i, one + i));
    const single = packBlock([four[0]]).byteLength;
    assert.ok(
      packBlock(four).byteLength < single * 2,
      `four frames packed to ${packBlock(four).byteLength}, one packs to ${single}`,
    );
  });

  test("rejects a block whose header disagrees with its payload", () => {
    const block = packBlock([frame("tram-vp", 1, "abcdef")]);
    // Truncating the compressed block is the realistic corruption: a half-written file.
    assert.throws(() => unpackBlock(block.subarray(0, block.length - 4)));
  });
});
