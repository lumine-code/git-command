const { describe, it } = require("node:test");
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

    globalThis.assertCalledWith(repository.getCommits, {
      allRefs: true,
      limit: lumine.config.get("git-command.logLimit"),
    });
  });
});
