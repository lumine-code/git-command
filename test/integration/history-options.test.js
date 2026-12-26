const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { isDeepStrictEqual } = require("node:util");
const Controller = require("../../lib/controller");

describe("Git history consumers", () => {
  it("requests all refs without passing a Git CLI flag as a revision", async (t) => {
    const controller = Object.create(Controller.prototype);
    const repository = {
      getCommits: t.mock.fn(
        ((value) => () => {
          return Promise.resolve(value);
        })({ commits: [] }),
      ),
    };
    controller.getRepository = () => repository;
    const pendingSelection = {};
    controller.modals = {
      pendingSelection,
      showSelection: t.mock.fn(
        ((value) => () => {
          return Promise.resolve(value);
        })(pendingSelection),
      ),
      updateSelection: t.mock.fn(async () => {}),
    };

    await controller.cherryPick();

    assert.ok(
      ((calls, expected) => calls.some((call) => isDeepStrictEqual(call.arguments, expected)))(
        repository.getCommits.mock.calls,
        [
          {
            allRefs: true,
            limit: lumine.config.get("git-command.logLimit"),
          },
        ],
      ),
    );
  });
});
