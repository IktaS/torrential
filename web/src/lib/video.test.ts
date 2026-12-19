import { describe, expect, test } from "bun:test";
import type { Job } from "../wire";
import { holdsVideo, spanCovers } from "./video";

const job = (title: string, span: string) => ({ title: { title, span, release: null } }) as Job;

describe("spanCovers", () => {
  test("a film covers only a film", () => {
    expect(spanCovers("film", "tt0063350")).toBe(true);
    expect(spanCovers("film", "tt9999901:1:2")).toBe(false);
    expect(spanCovers("complete", "tt0063350")).toBe(false);
  });

  test("an episode, a season, several seasons, and a complete series cover what they name", () => {
    expect(spanCovers("s1e2", "tt9999901:1:2")).toBe(true);
    expect(spanCovers("s1e2", "tt9999901:1:3")).toBe(false);
    expect(spanCovers("s1", "tt9999901:1:2")).toBe(true);
    expect(spanCovers("s1", "tt9999901:2:1")).toBe(false);
    expect(spanCovers("s1-2", "tt9999901:2:1")).toBe(true);
    expect(spanCovers("s1-2", "tt9999901:3:1")).toBe(false);
    expect(spanCovers("complete", "tt9999901:3:1")).toBe(true);
  });
});

describe("holdsVideo", () => {
  test("matches the download's title and the episode its span covers", () => {
    expect(holdsVideo(job("tt9999901", "s1"), "tt9999901:1:2")).toBe(true);
    expect(holdsVideo(job("tt9999901", "s1"), "tt9999901:2:1")).toBe(false);
    expect(holdsVideo(job("tt0063350", "film"), "tt9999901:1:2")).toBe(false);
  });
});
