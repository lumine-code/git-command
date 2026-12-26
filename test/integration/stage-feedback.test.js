const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const { isDeepStrictEqual } = require("node:util");
const fs = require("node:fs"),
  os = require("node:os"),
  path = require("node:path");
describe("Saved staging feedback", () => {
  let directory, root, repository, editor, controller;
  beforeEach(async () => {
    root = fs.realpathSync.native(os.tmpdir());
    directory = fs.realpathSync.native(fs.mkdtempSync(path.join(root, "git-stage-feedback-")));
    repository = await lumine.repositories.initialize(directory, { initialBranch: "main" });
    const operations = repository.getOperations();
    await operations.setConfig("user.name", "Controlled Stage");
    await operations.setConfig("user.email", "stage@example.invalid");
    const file = path.join(directory, "example.txt");
    fs.writeFileSync(file, "saved disk version\n");
    await operations.stageFiles(["example.txt"]);
    await operations.commit("Controlled saved baseline");
    editor = await lumine.workspace.open(file);
    lumine.repositories.setActiveRepository(repository, { pin: true });
    controller = (
      await lumine.packages.activatePackage("git-command")
    ).mainModule.ensureController();
  });
  afterEach(async () => {
    lumine.repositories.setActiveRepository(null);
    await lumine.packages.deactivatePackage("git-command");
    editor.destroy();
    await lumine.repositories.forget(repository);
    if (
      path.dirname(directory) !== root ||
      !path.basename(directory).startsWith("git-stage-feedback-")
    )
      throw new Error("Unsafe owned scratch cleanup");
    await fs.promises.rm(directory, {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 50,
    });
  });
  it("reports that actual unsaved editor edits were excluded while retaining saved disk staging", async (t) => {
    editor.setText("unsaved editor version\n");
    const success = t.mock.method(lumine.notifications, "addSuccess", () => {});
    await controller.perform("stage-current-file");
    const indexed = await repository
      .getOperations()
      .executeGit(["show", ":example.txt"], { readOnly: true });
    assert.equal(indexed.stdout, "saved disk version\n");
    assert.equal(editor.getText(), "unsaved editor version\n");
    assert.equal(editor.getFileState(), "modified");
    assert.ok(
      success.mock.calls.some((call) =>
        isDeepStrictEqual(call.arguments, [
          "Staged saved version of example.txt; unsaved editor changes were excluded",
        ]),
      ),
    );
  });
  it("keeps ordinary staging feedback for a saved editor", async (t) => {
    const success = t.mock.method(lumine.notifications, "addSuccess", () => {});
    await controller.perform("stage-current-file");
    assert.ok(
      success.mock.calls.some((call) => isDeepStrictEqual(call.arguments, ["Staged example.txt"])),
    );
  });
  it("keeps current staging failures and does not announce success", async (t) => {
    t.mock.method(
      repository.getOperations(),
      "stageFiles",
      ((value) => () => {
        return Promise.reject(value);
      })(new Error("Controlled stage failed")),
    );
    const error = t.mock.method(lumine.notifications, "addError", () => {}),
      success = t.mock.method(lumine.notifications, "addSuccess", () => {});
    await controller.perform("stage-current-file");
    assert.equal(success.mock.callCount(), 0);
    assert.ok(
      ((calls, expected) => calls.some((call) => isDeepStrictEqual(call.arguments, expected)))(
        error.mock.calls,
        [
          "Git stage-current-file failed",
          {
            detail: "Controlled stage failed",
            dismissable: true,
          },
        ],
      ),
    );
  });
});
