import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ManifestStore } from "../manifest-store";

describe("ManifestStore", () => {
  it("writes sorted manifest entries and reads them back", async () => {
    const directory = await mkdtemp(join(tmpdir(), "teledown-manifest-"));

    try {
      const store = new ManifestStore(directory);
      await store.save([
        {
          fileName: "z.mp4",
          messageId: 12,
          status: "pending",
          updatedAt: "2026-01-01T00:00:00.000Z"
        },
        {
          fileName: "a.mp4",
          messageId: 4,
          status: "completed",
          updatedAt: "2026-01-01T00:00:00.000Z"
        }
      ]);

      const manifest = await store.load();
      expect(manifest.map((entry) => entry.messageId)).toEqual([4, 12]);
    } finally {
      await rm(directory, { force: true, recursive: true });
    }
  });
});
