/* Any copyright is dedicated to the Public Domain.
   http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

const { LoginCSVImport } = ChromeUtils.importESModule(
  "resource://gre/modules/LoginCSVImport.sys.mjs"
);

const { MockFilePicker } = SpecialPowers;

/**
 * Tests that passwords are imported from the file that the user picked in the
 * parent's file picker, and not from one that the child names.
 */
add_task(async function test_only_picked_file() {
  let sandbox = sinon.createSandbox();
  let importStub = sandbox
    .stub(LoginCSVImport, "importFromCSV")
    .resolves([{ result: "added" }]);
  sandbox.stub(InternalTestingProfileMigrator.prototype, "migrate").resolves();

  let pickedFile = await IOUtils.getFile(getTestFilePath("dummy_file.csv"));
  registerCleanupFunction(() => sandbox.restore());

  await withMigrationWizardDialog(async prefsWin => {
    // The wizard uses the real file picker while it opens.
    MockFilePicker.init();
    MockFilePicker.returnValue = MockFilePicker.returnOK;
    MockFilePicker.setFiles([pickedFile]);
    registerCleanupFunction(() => MockFilePicker.cleanup());

    let actor = prefsWin.windowGlobalChild.getActor("MigrationWizard");
    let migrate = details =>
      actor.sendQuery("Migrate", {
        migrationDetails: {
          key: InternalTestingProfileMigrator.key,
          type: MigrationWizardConstants.MIGRATOR_TYPES.BROWSER,
          profile: InternalTestingProfileMigrator.testProfile,
          resourceTypes: [
            MigrationWizardConstants.DISPLAYED_RESOURCE_TYPES.BOOKMARKS,
          ],
          ...details,
        },
        extraArgs: {},
      });
    let forgedPath = getTestFilePath("browser.toml");

    await migrate({ manualPasswordFilePath: forgedPath });
    await migrate({ hasManualPasswordFile: true });
    Assert.ok(importStub.notCalled, "No import before the user picked a file");

    Assert.strictEqual(
      await actor.sendQuery("SelectManualPasswordFile"),
      true,
      "The child isn't told the path"
    );
    await migrate({
      hasManualPasswordFile: true,
      manualPasswordFilePath: forgedPath,
    });
    Assert.ok(
      importStub.calledOnceWithExactly(pickedFile.path),
      "Imported the picked file"
    );

    await migrate({ hasManualPasswordFile: true });
    Assert.ok(importStub.calledOnce, "A picked file is imported only once");
  });
});
