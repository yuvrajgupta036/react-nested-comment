// Integration-test launcher. This file runs in PLAIN Node (not inside VS Code).
//
// @vscode/test-electron downloads a real VS Code build (first run only, cached under
// .vscode-test/), launches it with THIS extension loaded, and then runs the test suite
// pointed to by `extensionTestsPath` inside that VS Code's extension host.

import * as path from "path";
import { runTests } from "@vscode/test-electron";

async function main(): Promise<void> {
  try {
    // If this launcher is itself started from an Electron-based host (e.g. an editor's
    // integrated terminal), ELECTRON_RUN_AS_NODE may be set in the environment. The child
    // VS Code we spawn would inherit it and boot as plain Node instead of the GUI app,
    // rejecting its own launch flags ("bad option: --no-sandbox"). Clear it here so the
    // spawned process starts as a normal Electron app. No-op in a plain shell.
    delete process.env.ELECTRON_RUN_AS_NODE;

    // At runtime this file lives at out/test/integration/runTest.js, so the repo root
    // (which contains package.json) is three levels up.
    const extensionDevelopmentPath = path.resolve(__dirname, "../../../");
    // The compiled Mocha runner (index.js) that VS Code will load in the host.
    const extensionTestsPath = path.resolve(__dirname, "./index");

    await runTests({ extensionDevelopmentPath, extensionTestsPath });
  } catch (err) {
    console.error("Failed to run integration tests:", err);
    process.exit(1);
  }
}

main();
