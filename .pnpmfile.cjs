/**
 * argon2's install script runs `cross-env … node-gyp-build`. With the security
 * override of cross-spawn@7.1.0, that path breaks Windows GitHub runners: the
 * spawned shim resolves to
 * `<repo>/node-gyp-build@4.8.4/node_modules/node-gyp-build/bin.js` (MODULE_NOT_FOUND).
 * Invoke node-gyp-build directly; ZERO_AR_DATE can be set by the environment when
 * reproducible native timestamps are required.
 */
function readPackage(pkg) {
  if (pkg.name === "argon2" && typeof pkg.scripts?.install === "string" && pkg.scripts.install.includes("cross-env")) {
    pkg.scripts.install = "node-gyp-build";
  }
  return pkg;
}

module.exports = {
  hooks: {
    readPackage,
  },
};
