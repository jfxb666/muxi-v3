const packageBuild = require("./package.json").build;

module.exports = {
  ...packageBuild,
  win: {
    ...packageBuild.win,
    forceCodeSigning: true,
  },
};
