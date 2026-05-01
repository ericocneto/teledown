import { buildChannelSlug, describeVideoMessage, sanitizeFileName } from "../download-utils";

describe("download utilities", () => {
  it("builds stable channel slugs", () => {
    expect(
      buildChannelSlug({
        id: "12345",
        title: "Vídeos da Semana",
        username: "canal_de_video"
      })
    ).toBe("canal-de-video-12345");
  });

  it("describes regular video messages", () => {
    const descriptor = describeVideoMessage({
      id: 42,
      media: {
        document: {
          attributes: [
            { className: "DocumentAttributeVideo" },
            { className: "DocumentAttributeFilename", fileName: "summer-trip.mp4" }
          ],
          mimeType: "video/mp4",
          size: 2048
        }
      }
    });

    expect(descriptor).toEqual({
      fileName: "summer-trip.mp4",
      messageId: 42,
      mimeType: "video/mp4",
      size: 2048
    });
  });

  it("ignores animated mp4 documents", () => {
    const descriptor = describeVideoMessage({
      id: 99,
      media: {
        document: {
          attributes: [
            { className: "DocumentAttributeVideo" },
            { className: "DocumentAttributeAnimated" }
          ],
          mimeType: "video/mp4"
        }
      }
    });

    expect(descriptor).toBeNull();
  });

  it("falls back to message based file names", () => {
    const descriptor = describeVideoMessage({
      id: 7,
      media: {
        document: {
          attributes: [{ className: "DocumentAttributeVideo" }],
          mimeType: "video/webm"
        }
      }
    });

    expect(descriptor?.fileName).toBe("message-7.webm");
  });

  it("sanitizes reserved characters in filenames", () => {
    expect(sanitizeFileName('bad:/name*?.mp4')).toBe("bad--name--.mp4");
  });
});
