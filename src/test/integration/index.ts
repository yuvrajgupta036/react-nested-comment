// Mocha runner executed INSIDE the VS Code extension host (launched by runTest.ts).
//
// VS Code calls the exported `run()` and waits for the returned promise. We build a Mocha
// instance programmatically and load every compiled *.test.js sibling in this folder.
//
// We discover files with fs.readdirSync rather than `glob` to avoid depending on a glob
// version (glob's API has changed across major versions).

import * as path from "path";
import * as fs from "fs";
import Mocha from "mocha";

export function run(): Promise<void> {
  const mocha = new Mocha({
    ui: "bdd", // we use describe()/it(), matching the unit tests
    color: true,
    timeout: 20000, // launching an editor + running a command needs headroom
  });

  const testsRoot = __dirname;
  const testFiles = fs
    .readdirSync(testsRoot)
    .filter((file) => file.endsWith(".test.js"));

  for (const file of testFiles) {
    mocha.addFile(path.join(testsRoot, file));
  }

  return new Promise((resolve, reject) => {
    try {
      mocha.run((failures) => {
        if (failures > 0) {
          reject(new Error(`${failures} integration test(s) failed.`));
        } else {
          resolve();
        }
      });
    } catch (err) {
      reject(err);
    }
  });
}
