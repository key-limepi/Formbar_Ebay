/**
 * Fbay server configuration.
 * Only the Formbar user IDs in adminFormbarIds can open the admin panel.
 * These IDs are checked on the server; hiding the admin link is not the security boundary.
 */
module.exports = {
    adminFormbarIds: [90, 91, 1],
    // Digipog pool that receives the Fbay sales tax and admin contributions.
    poolId: 77,
    // Formbar.js RC web client login page. Do not change this to the production instance.
    formbarLoginUrl: "https://formbeta.yorktechapps.com/oauth",
};
