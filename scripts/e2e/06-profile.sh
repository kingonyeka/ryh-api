#!/usr/bin/env bash
# Profile & settings → Profile tab: details, address, emergency contact and the photo.
source "$(dirname "$0")/lib.sh"
ensure_member

section "Personal details"
call PATCH /v1/account/profile '{}'
check "An empty save is refused" 400 code=validation_failed
call PATCH /v1/account/profile '{"email":"someone@example.com"}'
check "Email can't be changed here (it needs a code)" 400 code=validation_failed
call PATCH /v1/account/profile '{"firstName":"","timeZone":"Mars/Olympus","address":{"country":"Nigeria"}}'
check "Bad values are refused, field by field" 400 code=validation_failed errors.2.field~=.
call PATCH /v1/account/profile "{\"firstName\":\"$FIRST_NAME\",\"lastName\":\"$LAST_NAME\",\"timeZone\":\"Africa/Lagos\"}"
check "Name and time zone saved" 200 firstName="$FIRST_NAME" lastName="$LAST_NAME" fullName="$FIRST_NAME $LAST_NAME" timeZone=Africa/Lagos

section "Address and emergency contact"
call PATCH /v1/account/profile '{"address":{"line1":"12 Admiralty Way","city":"Lagos","region":"Lagos","postalCode":"106104","country":"ng"},"emergencyContact":{"name":"Ada Owonikoko","relationship":"Sister","phone":"+234 809 876 5432"}}'
check "Saved (country upper-cased, phone tidied)" 200 address.country=NG address.city=Lagos emergencyContact.phone=+2348098765432
call PATCH /v1/account/profile '{"emergencyContact":null}'
check "Emergency contact removed; address kept" 200 emergencyContact= address.city=Lagos
call PATCH /v1/account/profile '{"emergencyContact":{"name":"Ada Owonikoko","relationship":"Sister","phone":"+2348098765432"}}'
check "Emergency contact added back" 200 emergencyContact.name="Ada Owonikoko"
call GET /v1/account/me
check "GET /v1/account/me shows it all" 200 firstName="$FIRST_NAME" address.country=NG emergencyContact.relationship=Sister

section "Profile photo"
PHOTO="$WORK/photo.png"
make_photo "$PHOTO"
call DELETE /v1/account/photo
upload /v1/account/photo "$PHOTO"
check "Photo uploaded (cropped to 512×512 WebP)" 200 'avatarUrl~=/avatars/.+\.webp$'
FIRST_URL="$(json avatarUrl)"
info "avatarUrl: $FIRST_URL"
upload /v1/account/photo "$PHOTO"
check "A second photo replaces it" 200 'avatarUrl~=\.webp$'
SECOND_URL="$(json avatarUrl)"
call POST /v1/account/photo/undo
check "Undo: back to the previous photo" 200 avatarUrl="$FIRST_URL"
call POST /v1/account/photo/undo
check "Undo again: swaps back" 200 avatarUrl="$SECOND_URL"
call DELETE /v1/account/photo
check "Remove photo" 200 avatarUrl=
call POST /v1/account/photo/undo
check "Undo brings it back" 200 avatarUrl="$SECOND_URL"

section "Photos that are refused"
printf 'definitely not an image' >"$WORK/fake.jpg"
upload /v1/account/photo "$WORK/fake.jpg" image/jpeg
check "A file that isn't really an image" 415 code=photo_unsupported
node -e 'require("fs").writeFileSync(process.argv[1], Buffer.alloc(5 * 1024 * 1024 + 10))' "$WORK/big.jpg"
upload /v1/account/photo "$WORK/big.jpg" image/jpeg
check "A file over 5 MB" 413 code=photo_too_large
call PUT /v1/account/photo
check "No file at all" 400 code=photo_missing

finish
