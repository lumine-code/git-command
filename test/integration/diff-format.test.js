const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const Controller = require("../../lib/controller");

describe("Git diff display", () => {
  it("renders staged index and unstaged patches through the typed diff API", async (t) => {
    const controller = Object.create(Controller.prototype);
    controller.runRaw = t.mock.fn();
    const repository = {
      ensureStatusSnapshot: () =>
        Promise.resolve({ head: { unborn: false, oid: "a".repeat(64) }, files: [] }),
      getDiff: t.mock.fn(({ to }) =>
        Promise.resolve({
          schemaVersion: 1,
          files: [],
          rawPatch: to?.type === "index" ? "+staged-index\n" : "+worktree\n",
        }),
      ),
    };

    const text = await controller.diffText(repository, ["example.txt"]);

    assert.deepEqual(repository.getDiff.mock.calls[0].arguments[0], {
      from: { type: "commit", revision: "HEAD" },
      to: { type: "index" },
      paths: ["example.txt"],
      format: "both",
    });
    assert.deepEqual(repository.getDiff.mock.calls[1].arguments[0], {
      paths: ["example.txt"],
      format: "both",
    });
    assert.equal(controller.runRaw.mock.callCount(), 0);
    assert.ok(text.includes("+staged-index"));
    assert.ok(text.includes("+worktree"));
  });

  it("uses an algorithm-neutral empty endpoint for an unborn index", async (t) => {
    const controller = Object.create(Controller.prototype);
    const repository = {
      ensureStatusSnapshot: () => Promise.resolve({ head: { unborn: true }, files: [] }),
      getDiff: t.mock.fn(
        ((value) => () => {
          return value;
        })(Promise.resolve({ schemaVersion: 1, files: [], rawPatch: "" })),
      ),
    };

    await controller.diffText(repository);

    assert.deepEqual(repository.getDiff.mock.calls[0].arguments[0].from, { type: "empty" });
  });

  it("prepares tracked sections without opening untracked files", async (t) => {
    const controller = Object.create(Controller.prototype);
    const open = t.mock.method(require("fs/promises"), "open", () => {});
    const repository = {
      ensureStatusSnapshot: async () => ({
        head: { unborn: false },
        files: Array.from({ length: 300 }, (_, index) => ({
          path: "file-" + index,
          untracked: true,
        })),
      }),
      getDiff: async () => ({ files: [], rawPatch: "+tracked diff" }),
      getWorkingDirectory: () => __dirname,
    };

    const { sections } = await controller.diffData(repository);
    assert.deepEqual(
      sections.map(({ id }) => id),
      ["staged", "unstaged", "untracked"],
    );
    assert.equal(sections[0].rawPatch, "+tracked diff");
    assert.equal(typeof sections[2].loadText, "function");
    assert.equal(open.mock.callCount(), 0);
  });
});
