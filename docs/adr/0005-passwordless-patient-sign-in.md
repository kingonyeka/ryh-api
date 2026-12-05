# 0005. Passwordless patient sign-in

Status: Accepted (designs, 27 Nov 2026)

## Context

The designs (LG·01–05, P2·14–16) sign patients in with an email link and an SMS code; most patients sign in rarely.

## Decision

Single-use email links (15 min; 24 h in the booking email) plus a 6-digit SMS code; optional password. Staff use invite-only email codes with lockout.

## Consequences

Fewer password resets and credential-stuffing risk; depends on email and SMS delivery, so rate limits and SMS-pumping protection are required.
