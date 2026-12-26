const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { parseCommandLine } = require("../../lib/command-line");

describe("Git argument parsing", () => {
  it("splits ordinary arguments and quoted values", () => {
    assert.deepEqual(parseCommandLine("commit -m \"A useful message\" --author='A User'"), [
      "commit",
      "-m",
      "A useful message",
      "--author=A User",
    ]);
  });

  it("preserves empty quoted arguments and Windows paths", () => {
    assert.deepEqual(parseCommandLine('show "" C:\\work\\file.txt "C:\\two words\\file.txt"'), [
      "show",
      "",
      "C:\\work\\file.txt",
      "C:\\two words\\file.txt",
    ]);
  });

  it("supports escaped whitespace and quotes", () => {
    assert.deepEqual(parseCommandLine('log --grep=fix\\ parser "say \\"hello\\""'), [
      "log",
      "--grep=fix parser",
      'say "hello"',
    ]);
  });

  it("rejects an unterminated quote", () => {
    assert.throws(
      () => parseCommandLine('commit -m "unfinished'),
      (error) => error instanceof Error && error.message === "Unterminated double quote.",
    );
  });
});
