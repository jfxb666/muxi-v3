const packageBuild = require("./package.json").build;

module.exports = {
  ...packageBuild,
  directories: {
    ...packageBuild.directories,
    output: "out-ci",
  },
  // CI smoke-test packaging intentionally omits optional Whisper binaries/models.
  // The production package continues to use package.json's normal extraResources.
  extraResources: [],
};
