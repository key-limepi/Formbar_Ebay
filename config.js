/**
 * Fbay server configuration.
 * Add Formbar user IDs allowed to open the admin panel to adminFormbarIds.
 * These IDs are checked on the server; hiding the admin link is not the security boundary.
 */
module.exports = {
    adminFormbarIds: [
        // Example: 12345,
    ],
    poolId: 77,
    // Formbar.js RC web client login page. Do not change this to the production instance.
    formbarLoginUrl: "https://formbeta.yorktechapps.com/oauth",
};
