const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const {
  MAX_PREVIEW_LENGTH,
  MAX_UNTRACKED_PREVIEW_FILES,
  readFilePreview,
  readUntrackedPreviews,
} = require("../../lib/file-preview");

describe("Untracked file previews", () => {
  let directory;
  let filePath;

  beforeEach(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), "git-preview-"));
    filePath = path.join(directory, "untracked.txt");
  });

  afterEach(() => fs.rmSync(directory, { recursive: true, force: true }));

  it("preserves small UTF-8 files", async () => {
    const text = "Zażółć gęślą jaźń 🦊\n";
    fs.writeFileSync(filePath, text);
    assert.equal(await readFilePreview(filePath), text);
  });

  it("truncates previews by text length", async () => {
    const text = "ż".repeat(MAX_PREVIEW_LENGTH + 1);
    fs.writeFileSync(filePath, text);
    assert.equal(await readFilePreview(filePath), `${text.slice(0, MAX_PREVIEW_LENGTH)}\n…`);
  });

  it("bounds the bytes read from a large untracked file", async (t) => {
    fs.writeFileSync(filePath, "x");
    fs.truncateSync(filePath, 128 * 1024 * 1024);
    const open = fs.promises.open.bind(fs.promises);
    let bytesRead = 0;
    let closed = false;
    t.mock.method(fs.promises, "open", async (...args) => {
      const file = await open(...args);
      const read = file.read.bind(file);
      const close = file.close.bind(file);
      file.read = async (...readArgs) => {
        const result = await read(...readArgs);
        bytesRead += result.bytesRead;
        return result;
      };
      file.close = async () => {
        closed = true;
        return close();
      };
      return file;
    });

    assert.equal((await readFilePreview(filePath)).endsWith("\n…"), true);
    assert.ok(bytesRead <= (MAX_PREVIEW_LENGTH + 1) * 4);
    assert.equal(closed, true);
  });

  it("bounds the aggregate read and reports omitted files", async (t) => {
    const fileNames = Array.from({ length: MAX_UNTRACKED_PREVIEW_FILES }, (_, index) =>
      String(index),
    );
    let activeReads = 0;
    let peakReads = 0;
    let bytesRead = 0;
    const open = t.mock.method(fs.promises, "open", async () => {
      activeReads++;
      peakReads = Math.max(peakReads, activeReads);
      return {
        async read(buffer) {
          bytesRead += buffer.length;
          buffer.fill("x");
          return { bytesRead: buffer.length };
        },
        async close() {
          activeReads--;
        },
      };
    });

    const text = await readUntrackedPreviews(directory, fileNames, 1_000);
    assert.ok(peakReads <= 4);
    assert.ok(activeReads === 0);
    assert.ok(bytesRead <= 256 * 1024);
    assert.equal(open.mock.callCount(), MAX_UNTRACKED_PREVIEW_FILES);
    assert.ok(
      text.includes(1_000 - MAX_UNTRACKED_PREVIEW_FILES + " additional untracked files omitted."),
    );
  });
});
