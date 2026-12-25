const packageBuild = require("./package.json").build;

module.exports = {
  ...packageBuild,
  extraResources: (packageBuild.extraResources || []).filter(
    (r) => !(typeof r === "object" && r && r.from === "resources/whisper"),
  ),
  directories: {
    ...packageBuild.directories,
    output: "out-ci",
  },
};
