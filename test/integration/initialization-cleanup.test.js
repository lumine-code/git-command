const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
describe("git-command initialization cleanup", () => {
  let pack;

  beforeEach(async () => {
    if (lumine.packages.isPackageLoaded("git-command"))
      await lumine.packages.unloadPackage("git-command", { serialize: false });
    pack = lumine.packages.loadPackage("git-command");
    pack.initializeForExternalUse("workspace restoration");
  });

  afterEach(async () => {
    if (lumine.packages.isPackageLoaded("git-command"))
      await lumine.packages.unloadPackage("git-command", { serialize: false });
  });

  it("deactivates before activation and can activate again", async () => {
    const scope = pack.lifecycleContext.subscriptions;
    assert.equal(pack.mainActivationStarted, false);
    await assert.doesNotReject(pack.deactivate());
    assert.equal(scope.disposed, true);
    pack = await lumine.packages.activatePackage("git-command");
    assert.equal(pack.mainActivated, true);
    assert.notEqual(pack.lifecycleContext.subscriptions, scope);
  });

  it("unloads before activation starts", async () => {
    assert.equal(pack.mainInitialized, true);
    assert.equal(pack.mainActivationStarted, false);
    await assert.doesNotReject(lumine.packages.unloadPackage("git-command", { serialize: false }));
    assert.equal(lumine.packages.isPackageLoaded("git-command"), false);
  });
});
