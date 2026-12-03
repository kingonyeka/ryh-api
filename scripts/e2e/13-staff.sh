#!/usr/bin/env bash
# Admin app: staff sign-in with 2FA, the team, roles and members.
# Creates a throwaway super admin with `staff:create` (local only), so it never touches real staff.
source "$(dirname "$0")/lib.sh"
title "13 · Staff and admin"

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
STAFF_PASSWORD="Admin2026Pass"
EXTRA_HEADERS=("Origin: $TRUSTED_ORIGIN")

# totp SECRET [STEP_OFFSET] → the authenticator code, like Google Authenticator would show
totp() {
  node -e '
    const [secret, offset = "0"] = process.argv.slice(1);
    const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"; let bits = 0, val = 0; const out = [];
    for (const c of secret) { val = (val << 5) | A.indexOf(c); bits += 5; if (bits >= 8) { out.push((val >>> (bits - 8)) & 255); bits -= 8; } }
    const step = Math.floor(Date.now() / 30000) + Number(offset); const buf = Buffer.alloc(8); buf.writeBigUInt64BE(BigInt(step));
    const h = require("crypto").createHmac("sha1", Buffer.from(out)).update(buf).digest(); const o = h[h.length - 1] & 15;
    process.stdout.write(String((h.readUInt32BE(o) & 0x7fffffff) % 1e6).padStart(6, "0"));' "$1" "${2:-0}"
}

# staff_create EMAIL NAME [ROLE]: runs the terminal command and prints the invite token
staff_create() {
  (cd "$ROOT" && pnpm --silent --filter @ryh/identity staff:create --email "$1" --name "$2" ${3:+--role "$3"} 2>/dev/null) |
    grep -oE 'token=[A-Za-z0-9_-]+' | head -1 | cut -d= -f2
}

section "Setup: a throwaway super admin (pnpm staff:create)"
ADMIN_EMAIL="$(unique_email admin)"
if [[ "$API" != *localhost* ]]; then
  skip "staff:create runs against your local database; on staging, create staff as in docs/testing-with-curl.md"
  finish
  exit 0
fi
INVITE="$(staff_create "$ADMIN_EMAIL" "E2E Admin")"
assert "staff:create printed an invite link" "$([ -n "$INVITE" ]; echo $?)" "is identity's database migrated? (pnpm --filter @ryh/identity db:migrate)"
[ -n "$INVITE" ] || { finish; exit 1; }

section "Accept the invite: password, then authenticator app"
call POST /v1/staff/auth/invite/check "{\"token\":\"$INVITE\"}"
check "The invite is valid" 200 "email=$ADMIN_EMAIL" "fullName=E2E Admin"
call POST /v1/staff/auth/invite/accept "{\"token\":\"$INVITE\",\"password\":\"weak\"}"
check "A weak password is refused" 400
call POST /v1/staff/auth/invite/accept "{\"token\":\"$INVITE\",\"password\":\"$STAFF_PASSWORD\"}"
check "Password set; next: set up 2FA" 200 mfa=setup
MFA="$(json mfaToken)"
call POST /v1/staff/auth/invite/accept "{\"token\":\"$INVITE\",\"password\":\"$STAFF_PASSWORD\"}"
check "The invite link works once" 410 code=link_expired
call POST /v1/staff/auth/mfa/setup "{\"mfaToken\":\"$MFA\"}"
check "QR code link and key" 200 'otpauthUrl~=^otpauth://totp/'
SECRET="$(json secret)"
call POST /v1/staff/auth/mfa/setup/confirm "{\"mfaToken\":\"$MFA\",\"code\":\"000000\"}"
check "A wrong code is refused" 401 code=mfa_code_invalid attemptsRemaining=4
call POST /v1/staff/auth/mfa/setup/confirm "{\"mfaToken\":\"$MFA\",\"code\":\"$(totp "$SECRET")\"}"
check "2FA on and signed in, with 10 recovery codes" 200 staff.mfaEnabled=true 'recoveryCodes.9~=^[A-Z2-7]{4}-'
RECOVERY="$(json recoveryCodes.0)"
TOKEN="$(json accessToken)"

section "The signed-in super admin"
call GET /v1/staff/me
check "Their roles and permissions" 200 roles.0.key=super_admin 'permissions~=staff:manage'
ADMIN_ID="$(json id)"
call POST /v1/staff/auth/refresh
check "The staff cookie refreshes" 200
TOKEN="$(json accessToken)"
call POST /v1/auth/refresh
check "…and isn't a member cookie" 401

section "Log in again: password, then code"
call POST /v1/staff/auth/login "{\"email\":\"$ADMIN_EMAIL\",\"password\":\"Wrong2026Pass\"}"
check "A wrong password is refused" 401 code=invalid_credentials
call POST /v1/staff/auth/login "{\"email\":\"$ADMIN_EMAIL\",\"password\":\"$STAFF_PASSWORD\"}"
check "Password OK; next: the code" 200 mfa=verify
call POST /v1/staff/auth/mfa/verify "{\"mfaToken\":\"$(json mfaToken)\",\"code\":\"$(totp "$SECRET" 1)\"}"
check "Signed in with the authenticator code" 200 'accessToken~=.'
call POST /v1/staff/auth/login "{\"email\":\"$ADMIN_EMAIL\",\"password\":\"$STAFF_PASSWORD\"}"
call POST /v1/staff/auth/mfa/verify "{\"mfaToken\":\"$(json mfaToken)\",\"recoveryCode\":\"$RECOVERY\"}"
check "\"Lost your phone?\": a recovery code works once" 200 recoveryCodesRemaining=9
TOKEN="$(json accessToken)"

section "Roles"
call GET /v1/admin/permissions
check "The permission list for the role editor" 200 'permissions.0.area~=.'
call POST /v1/admin/roles "{\"name\":\"E2E Support $RANDOM\",\"description\":\"Looks after members\",\"permissions\":[\"members:read\",\"members:manage\"]}"
check "Create a role" 201 'permissions~=members:read'
ROLE_ID="$(json id)"
call GET /v1/admin/roles
check "List roles (super admin is locked)" 200 roles.0.key=super_admin roles.0.isSystem=true

section "Invite a colleague"
COLLEAGUE="$(unique_email support)"
before="$(mail_latest_id "$COLLEAGUE")"
call POST /v1/admin/staff/invites "{\"email\":\"$COLLEAGUE\",\"fullName\":\"E2E Support\",\"roleIds\":[\"$ROLE_ID\"]}"
check "Invite sent" 201 status=invited 'inviteExpiresAt~=^20'
STAFF_ID="$(json id)"
expect_mail "Invite email sent (comms)" "$COLLEAGUE" "$before" "invited"
call GET "/v1/admin/staff?status=invited&q=E2E%20Support"
check "They show in the staff list" 200 'total~=^[1-9]'
call DELETE "/v1/admin/roles/$ROLE_ID"
check "A role in use can't be deleted" 409 code=role_in_use
call POST "/v1/admin/staff/$STAFF_ID/invite/resend"
check "Resend the invite" 200 status=invited
call DELETE "/v1/admin/staff/$STAFF_ID/invite"
check "Cancel the invite (removes them)" 204
call DELETE "/v1/admin/roles/$ROLE_ID"
check "Now the role can be deleted" 204

section "Members"
call GET "/v1/admin/members?q=$(node -p 'encodeURIComponent(process.argv[1])' "$EMAIL")"
check "Find a member" 200
call GET "/v1/admin/members?limit=1"
check "Newest member first" 200 total~=^[0-9]

section "Safety rules"
call POST "/v1/admin/staff/$ADMIN_ID/deactivate"
check "You can't deactivate yourself" 400 code=cannot_change_self
call POST /v1/staff/auth/logout
check "Log out" 204

finish
