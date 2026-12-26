const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { formatBlame, formatCommits, formatStatus, parseStashes } = require("../../lib/formatters");

describe("Git output formatters", () => {
  const repository = {
    getWorkingDirectory: () => "/workspace/example",
  };

  it("formats a status snapshot with branch, counts, and paths", () => {
    const output = formatStatus(
      {
        head: { name: "feature", detached: false },
        upstream: { name: "origin/feature", ahead: 2, behind: 1 },
        counts: { total: 2, staged: 1, unstaged: 1, conflicted: 0 },
        files: [
          {
            path: "new.txt",
            originalPath: null,
            indexStatus: "A",
            worktreeStatus: null,
            untracked: false,
          },
          {
            path: "renamed.txt",
            originalPath: "old.txt",
            indexStatus: null,
            worktreeStatus: "M",
            untracked: false,
          },
        ],
      },
      repository,
    );

    assert.ok(output.includes("feature -> origin/feature (+2 -1)"));
    assert.ok(output.includes("A  new.txt"));
    assert.ok(output.includes(" M old.txt -> renamed.txt"));
  });

  it("formats commit bodies and blame rows", () => {
    const date = new Date("2026-01-02T03:04:05Z");
    assert.ok(
      formatCommits([
        {
          sha: "0123456789abcdef",
          author: { name: "Lumine", date },
          subject: "Subject",
          body: "First line\nSecond line",
        },
      ]).includes("0123456789  2026-01-02  Lumine"),
    );

    assert.ok(
      formatBlame({
        lines: [
          {
            line: 7,
            sha: "abcdef0123456789",
            author: { name: "A User" },
            summary: "Change a line",
          },
        ],
      }).includes("    7  abcdef01  A User  Change a line"),
    );
  });

  it("reports a clean tree when the shared snapshot contains only ignored entries", () => {
    const output = formatStatus(
      {
        head: { name: "main" },
        counts: { total: 0, staged: 0, unstaged: 0, conflicted: 0 },
        files: [{ path: "node_modules/", ignored: true }],
      },
      repository,
    );

    assert.ok(output.includes("Working tree clean."));
    assert.ok(!output.includes("node_modules"));
  });

  it("parses machine-formatted stash rows", () => {
    const stashes = parseStashes("stash@{0}\0two minutes ago\0On main: work\n");
    assert.equal(stashes.length, 1);
    assert.partialDeepStrictEqual(stashes[0], {
      reference: "stash@{0}",
      relativeDate: "two minutes ago",
      subject: "On main: work",
    });
  });
});
