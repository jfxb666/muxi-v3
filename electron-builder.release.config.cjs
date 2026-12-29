const packageBuild = module.require("./package.json").build;

module.exports = {
  ...packageBuild,
  directories: { ...packageBuild.directories, output: "out-release" },
  win: {
    ...packageBuild.win,
    forceCodeSigning: true,
  },
};
