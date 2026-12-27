# Softqira Gym Management

Mobile-first, multi-gym management platform. Each gym has an isolated workspace; initial hosting stays on free tiers.

## Delivery checklist
- [x] Verify GitHub repository
- [x] Provision dedicated Neon project and managed Auth
- [x] Core database schema and cross-workspace reference tests
- [x] Authenticated API tenant isolation tests (QA)
- [x] QA signup, sign-in, session recovery and sign-out
- [x] Production email OTP delivery and verified signup
- [x] Gym onboarding, owner dashboard, branches, staff invitations and permissions (QA)
- [x] Membership plans, registration, renewals and manual payment ledger (QA)
- [x] One-time QR generation, redemption, replay denial, manual attendance, class capacity (QA)
- [x] Trainer schedule overlap rejection (QA)
- [ ] Physical phone camera scanner test
- [x] Member invitation, membership, attendance and class portal (QA)
- [x] Assigned trainer workout plans and private member progress logs (QA)
- [x] In-app membership and class reminders with preferences (QA)
- [ ] External WhatsApp/email notifications (not enabled)
- [x] Reports, platform admin role gate and audited suspension/restore (QA)
- [ ] Enroll real verified platform administrator
- [x] Responsive layouts, labelled controls and browser owner/member flows (QA)
- [ ] Physical-device accessibility/mobile review
- [x] Initial production deployment, live signup UI, assets, health, signed-out rejection, CORS
- [x] Real production verified signup
- [ ] Physical camera test and platform admin enrollment

Initial production release: https://br-steep-rice-bgu8a7i3-gymapi.compute.c-9.eu-central-1.aws.neon.tech/\n\nLive on Neon Free, using a small hosted frontend on the API while Cloudflare sign-in is unavailable. QA tested all listed flows using fictional accounts only. Production has no seeded QA gyms or accounts. Email OTP delivery and verification were confirmed in a real signup. The production platform administrator will be linked only to the owner's verified account after explicit approval; no default credential or self-promotion. No payment transactions or external reminders are enabled.

## Architecture
GitHub source; Neon Postgres and managed authentication; authenticated API; Initially served via Neon Function; Cloudflare static hosting remains the intended commercial frontend after access is available. Keep DB credentials server-side. Derive identity from verified tokens on each request; enforce workspace-scoped authorization and composite foreign keys. Private default access. Audit staff actions. Record payments without moving funds. Integrations are opt-in and must stay within free quotas.

## Rebuild
- Install dependencies in `backend/` and `web/` using npm.
- Run `npm run build` in `web/`, then copy `web/app.js` to `web/app.txt` for the bundled hosted release.
- Bundle `backend/preview.mjs` with esbuild (Node 24, ESM, text loaders for .html/.css/.txt, createRequire banner); zip `index.mjs` at archive root. Deploy as `gymapi` with an exact `ALLOWED_ORIGINS` value and the branch's managed Auth trusted domain. Never include database secrets in the frontend.
- Apply migrations in numeric order on isolated QA first. Set up production platform admin only after verifying the owner's identity; do not publish or hardcode credentials.
