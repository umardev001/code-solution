# license-tool

Sirf **aap ke apne PC** ke liye (spec "Selling": "Private key kabhi app ya code repository mein na ho.
License banane wala chhota tool alag rahe"). Is folder mein koi key nahi. App mein sirf **public key**
jati hai (`packages/shared/src/license-key.ts`).

Node 18+ chahiye, koi npm package nahi.

| Command | Kaam |
|---|---|
| `keygen [--out <folder>] [--no-write] [--force]` | Ek dafa: Ed25519 key pair. Private key `~/.qrmenu-license/qrmenu-license-private.pem` (repo ke andar likhne se inkaar karta hai). Public key `license-key.ts` mein likhta hai |
| `issue --key <pem> --device QRM-…  --edition lite\|pro [--tables N] (--days N \| --expires YYYY-MM-DD \| --lifetime) [--customer "Naam"] [--features a,b]` | Ek device ka license (`QRM1.…`) |
| `verify <key> [--pub <base64>]` | Key ka signature aur andar ki maloomat |
| `device <raw machine id>` | Raw machine id se device code (support ke liye) |

Tafseel: main README, "Phase 5 → License banana".
