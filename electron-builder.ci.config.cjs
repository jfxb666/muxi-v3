const packageBuild = require("./package.json").build;

module.exports = {
  ...packageBuild,
  directories: {
    ...packageBuild.directories,
    output: "out-ci",
  },
};
