const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { signingConfiguration } = require("../build-signing.cjs");

// This hook only verifies: never re-sign or downgrade a failed Developer ID build.
module.exports = async function checkMacSignature(context) {
  if (context.electronPlatformName !== "darwin") return;
  const signed = signingConfiguration("darwin", process.env).signed;
  if (
    !signed &&
    process.env.GITHUB_ACTIONS === "true" &&
    process.env.GITHUB_EVENT_NAME === "pull_request" &&
    process.env.PAINTWARDEN_DEFER_PR_MAC_SIGNATURE_CHECK === "true"
  ) {
    console.log("Deferring macOS signature verification until after the PR ad-hoc signing step.");
  } else {
    const { checkMacSignature } = await import(
      pathToFileURL(path.resolve(__dirname, "../../../scripts/check-mac-signature.mjs")).href
    );
    await checkMacSignature(
      path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`),
      { adhoc: !signed },
    );
  }
  // Signing must preserve the notices and separately replaceable dynamic libvips.
  await require("./check-notices.cjs")(context);
};
