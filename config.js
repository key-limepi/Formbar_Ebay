/**
 * Fbay server configuration.
 * Only the Formbar user IDs in adminFormbarIds can open the admin panel.
 * These IDs are checked on the server; hiding the admin link is not the security boundary.
 */
module.exports = {
    adminFormbarIds: [90, 91, 1],
    // Digipog pool that receives the Fbay sales tax and admin contributions.
    poolId: 77,
    // Formbar.js RC web client. Sign-in goes to its OAuth consent page (/oauth/authorize).
    // Do not change this to the production instance.
    formbarOauthUrl: "https://formbeta.yorktechapps.com",
    // Formbar OAuth scopes Fbay asks for (space separated).
    oauthScopes: "app.profile.read app.digipogs.read app.digipogs.transfer",
    // The mascot picture: a file in public/img (SVG, PNG or WebP). Every page loads it from
    // /img/mascot, so swapping the mascot only means changing this name and restarting Fbay.
    mascotImage: "fbay-mascot.svg",
};
