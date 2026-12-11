/**
 * Public key that checks license signatures (Ed25519, base64 of the 32 raw bytes).
 *
 * Empty until you run the license tool once on YOUR computer:
 *
 *   node packages/license-tool/license-tool.mjs keygen
 *
 * keygen keeps the private key outside this repository and writes only the public key here.
 * While it is empty the app works in trial mode (14 days) and cannot activate a license.
 * The private key must never be in the app or in this repository (spec "Selling").
 */
export const LICENSE_PUBLIC_KEY = '';
