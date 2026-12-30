# Delta DCM AI Technical Support — Security Specification

## 1. Data Invariants
- Every `kb_docs` document and `bom_items` document contains strictly public engineering data (zero PII: no emails, phone numbers, addresses, or credentials).
- Public visitors can read `active` records in `kb_docs` and `bom_items` so the open shared link works immediately without sign-in.
- Only verified administrators (`request.auth.token.email_verified == true` AND either `request.auth.token.email == 'morsymahmoud188@gmail.com'` or an existing `/admins/{uid}` marker doc) can create, update, archive, or delete documents in `kb_docs` or `bom_items`.
- Every `bom_items` record MUST reference an existing parent document in `/kb_docs/{docId}` on creation (`exists()`).
- `createdAt` and `updatedAt` timestamps MUST equal `request.time`.
- `createdBy` and `createdAt` (and `docId` on `bom_items`) are immutable after creation.
- All document IDs match `^[a-zA-Z0-9_\-]+$` and length `<= 128`.
- `tags` arrays on `kb_docs` are capped at `<= 10` elements with first-element string guard when non-empty.

## 2. Adversarial Test Payloads ("Dirty Dozen")
1. **Unauthenticated KbDoc create**: `{ title: "Hack", ... }` without auth -> `PERMISSION_DENIED`.
2. **Non-admin verified user KbDoc create**: signed in as `attacker@example.com` -> `PERMISSION_DENIED`.
3. **Spoofed admin email with `email_verified: false`**: `email: "morsymahmoud188@gmail.com", email_verified: false` -> `PERMISSION_DENIED`.
4. **Shadow field injection on KbDoc create**: adding `isVerified: true` -> `PERMISSION_DENIED` (`hasOnly`).
5. **Owner spoofing on KbDoc create**: `createdBy: "other_uid"` != `request.auth.uid` -> `PERMISSION_DENIED`.
6. **Client timestamp forgery on create**: `createdAt: Timestamp(2020-01-01)` != `request.time` -> `PERMISSION_DENIED`.
7. **Orphaned BomItem create**: `docId: "non_existent_doc"` -> `PERMISSION_DENIED` (`exists()`).
8. **ID poisoning attack**: document path `/kb_docs/invalid id with spaces!` or `> 128` chars -> `PERMISSION_DENIED` (`isValidId`).
9. **Oversized array / Denial of Wallet**: `tags` with 25 entries -> `PERMISSION_DENIED` (`size() <= 10`).
10. **Value poisoning on update**: setting `title` to `12345` or 5000-char string -> `PERMISSION_DENIED` (`isValidKbDoc`).
11. **Immutable field mutation on update**: changing `createdBy` or `createdAt` or `docId` -> `PERMISSION_DENIED`.
12. **Self-assigned admin privilege escalation**: non-admin writing `/admins/{ownUid}` -> `PERMISSION_DENIED`.
