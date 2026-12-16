# Security Specification & TDD Plan (`firestore.rules`)

## 1. Data Invariants
1. **Authenticated & Verified Identity**: All workspace mutations require `request.auth != null` and `request.auth.token.email_verified == true`.
2. **No Self-Assigned Privileges**: A new user creating `users/{uid}` may only create their own document (`uid == request.auth.uid`) with `role == 'guest'` and `active == true`, unless they match the verified bootstrap administrator email (`komasputra2018@gmail.com`).
3. **PII Isolation**: `users/{uid}` contains `email` and is readable only by the document owner (`request.auth.uid == userId`) or an active `admin`/`superadmin`. `list` on `/users` is restricted strictly to `isAdmin()`.
4. **Role-Tiered Writes**:
   - `superadmin`: Full governance, audit log deletion, `rbac_matrix`/`raci_matrix` updates, and Super Admin user edits.
   - `admin`: User management (non-superadmin), app config, branding/logo, public appearance, plus all manager/staff/viewer capabilities.
   - `manager`: Product catalog management (`products/*`, `legacy_import_dismissed`), delete receipts/statements/archives, plus all staff capabilities.
   - `staff`: Create/update operational records (`receipts/*`, `statements/*`, `vending_meta/default`, `vending_sales_chunks/*`, `archives/*`, `report_vending_prefs`, `pos_templates`, `daily_settlements`, `workspace_versions`).
   - `viewer` / `guest`: Read-only access to operational workspace collections; `guest` cannot read `audit_logs` or `users` list.
5. **Immutable Audit Trail & Archives**: `audit_logs/*` and `archives/*` cannot be updated (`allow update: if false`). `audit_logs/*` creation requires `userUid == request.auth.uid` and `createdAt == request.time`.
6. **Strict Schema & Boundary Validation**: Every write uses a dedicated `isValid*()` helper checking `hasAll`, `hasOnly`, data types, string `.size()` limits, bounded list sizes, `isValidId()` on document IDs, and `request.time` on `createdAt`/`updatedAt`.
7. **Default-Deny Catch-All**: `match /{document=**} { allow read, write: if false; }` is the first rule inside `match /databases/{database}/documents`.

## 2. The "Dirty Dozen" Attack Payloads (Expected: `PERMISSION_DENIED`)
1. Unauthenticated read of `/receipts/r_1` -> Denied (`request.auth == null`).
2. Unverified email user creating `/receipts/r_1` (`email_verified: false`) -> Denied.
3. User creating `/users/{otherUid}` (identity spoofing) -> Denied.
4. Non-bootstrap user creating `/users/{myUid}` with `role: 'superadmin'` (privilege escalation) -> Denied.
5. Non-admin reading `/users/{otherUid}` (PII leak) -> Denied.
6. Non-admin listing `/users` -> Denied.
7. Shadow field injection: creating `/products/1` with extra ghost key `isApproved: true` -> Denied (`hasOnly`).
8. Staff user creating `/products/1` (unauthorized role) -> Denied (`isProductManager`).
9. Guest user creating `/receipts/1` -> Denied (`isEditor`).
10. Resource poisoning: creating `/receipts/` with 200-char doc ID or >300KB `thumb` -> Denied (`isValidId` / size bound).
11. Timestamp forgery: creating `/audit_logs/log1` with client-provided past `createdAt` instead of `request.time` -> Denied.
12. Audit tampering: updating an existing `/audit_logs/log1` document -> Denied (`allow update: if false`).
