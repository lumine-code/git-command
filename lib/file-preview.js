const fs = require("fs/promises");
const path = require("path");
const { StringDecoder } = require("string_decoder");

const MAX_PREVIEW_LENGTH = 12_000;
const MAX_PREVIEW_BYTES = (MAX_PREVIEW_LENGTH + 1) * 4;
const MAX_UNTRACKED_PREVIEW_FILES = 24;
const MAX_UNTRACKED_PREVIEW_BYTES = 256 * 1024;
const UNTRACKED_PREVIEW_CONCURRENCY = 4;

// Read enough UTF-8 bytes for the preview and one extra character to detect
// truncation. Large untracked files must not be read in full on the UI thread.
async function readFilePreview(filePath, { signal, maxBytes = MAX_PREVIEW_BYTES } = {}) {
  signal?.throwIfAborted();
  const file = await fs.open(filePath, "r");
  try {
    signal?.throwIfAborted();
    const buffer = Buffer.alloc(Math.min(MAX_PREVIEW_BYTES, maxBytes));
    let length = 0;
    while (length < buffer.length) {
      const { bytesRead } = await file.read(buffer, length, buffer.length - length, null);
      signal?.throwIfAborted();
      if (bytesRead === 0) break;
      length += bytesRead;
    }
    const decoder = new StringDecoder("utf8");
    const contents = decoder.write(buffer.subarray(0, length));
    const text = length < buffer.length ? contents + decoder.end() : contents;
    return length === buffer.length || text.length > MAX_PREVIEW_LENGTH
      ? `${text.slice(0, MAX_PREVIEW_LENGTH)}\n…`
      : text;
  } finally {
    await file.close();
  }
}

async function readUntrackedPreviews(workingDirectory, paths, total, { signal } = {}) {
  const maxBytes = Math.floor(MAX_UNTRACKED_PREVIEW_BYTES / paths.length);
  const previews = [];
  for (let index = 0; index < paths.length; index += UNTRACKED_PREVIEW_CONCURRENCY) {
    signal?.throwIfAborted();
    const batch = paths.slice(index, index + UNTRACKED_PREVIEW_CONCURRENCY);
    const texts = await Promise.all(
      batch.map(async (filePath) => {
        try {
          return await readFilePreview(path.join(workingDirectory, filePath), { signal, maxBytes });
        } catch {
          signal?.throwIfAborted();
          return "Unable to read this untracked file.";
        }
      }),
    );
    for (const [index, filePath] of batch.entries()) {
      previews.push(`Untracked: ${filePath}\n\n${texts[index]}`);
    }
  }
  if (total > paths.length) {
    previews.push(`${total - paths.length} additional untracked files omitted.`);
  }
  return previews.join("\n\n");
}

module.exports = {
  MAX_PREVIEW_LENGTH,
  MAX_UNTRACKED_PREVIEW_FILES,
  readFilePreview,
  readUntrackedPreviews,
};
