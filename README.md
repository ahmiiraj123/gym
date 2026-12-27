# Softqira Gym Management

Mobile-first, multi-gym management platform. Each gym has an isolated workspace; initial hosting stays on free tiers.

## Delivery checklist
- [x] Verify GitHub repository
- [x] Provision dedicated Neon project and managed Auth
- [x] Core database schema and cross-workspace reference tests
- [x] Authenticated API tenant isolation tests (QA)
- [x] QA signup, sign-in, session recovery and sign-out
- [ ] Verify real email OTP delivery
- [x] Gym onboarding, owner dashboard, branches, staff invitations and permissions (QA)
- [x] Membership plans, registration, renewals and manual payment ledger (QA)
- [x] One-time QR generation, redemption, replay denial, manual attendance, class capacity (QA)
- [ ] Physical phone camera scanner test and trainer schedule overlap checks
- [x] Member invitation, membership, attendance and class portal (QA)
- [ ] Workout plans and progress history
- [ ] Opt-in notification preferences and reminders
- [ ] Reports and audited platform admin
- [ ] Responsive UI and accessibility
- [ ] Live deployment and end-to-end verification

Authentication provisioning alone does not indicate working signup/login. No customer launch or real charges yet.

## Architecture
GitHub source; Neon Postgres and managed authentication; authenticated API; Cloudflare static frontend. Keep DB credentials server-side. Derive identity from verified tokens on each request; enforce workspace-scoped authorization and composite foreign keys. Private default access. Audit staff actions. Record payments without moving funds. Integrations are opt-in and must stay within free quotas.
