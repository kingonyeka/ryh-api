#!/usr/bin/env bash
# Commerce · the shop: products, prices per currency, filters, and who may see admin endpoints.
source "$(dirname "$0")/lib.sh"
source "$(dirname "$0")/commerce-lib.sh"
title "14 · Commerce: products"

section "The shop (no sign-in needed)"
call GET /v1/products
check "Products and the currencies on offer" 200 'products.0.id~=^[0-9a-f-]{36}$' 'currencies~=NGN'
load_products
call GET /v1/products/initial-consultation
check "A product by its slug" 200 kind=consultation 'prices.0.unitAmount~=^[0-9]+$'
call GET "/v1/products/$PROGRAM"
check "…or by its ID: the 12-week program, payable in 3" 200 slug=12-week-program prices.0.maxInstallments=3
call GET "/v1/products?kind=video"
check "Filter by kind" 200 products.0.kind=video
call GET "/v1/products?kind=consultation&refId=initial-consultation"
check "Find another service's item (kind + refId)" 200 "products.0.id=$CONSULTATION"
call GET "/v1/products?currency=NGN"
check "Filter by currency" 200 products.0.prices.0.currency=NGN
call GET /v1/products/no-such-product
check "Unknown product" 404 code=product_not_found
call GET "/v1/products?kind=car"
check "Unknown kind" 400

section "Members can't use the admin endpoints"
call GET /v1/admin/products
check "Signed out" 401
ensure_member
call GET /v1/admin/products
check "A member" 403
call GET /v1/admin/orders
check "A member can't see everyone's orders" 403

finish
