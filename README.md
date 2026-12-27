# Softqira Gym Management

Mobile-first, multi-gym management platform. Each gym has an isolated workspace; initial hosting stays on free tiers.

## Delivery checklist
- [x] Verify GitHub repository
- [x] Provision dedicated Neon project and managed Auth
- [x] Core database schema and cross-workspace reference tests
- [ ] End-to-end authenticated API tenant isolation tests
- [ ] Sign-up, email verification, login and session recovery
- [ ] Gym onboarding, owner dashboard, branches and staff permissions
- [ ] Membership plans, registration, renewals and payment ledger
- [ ] QR check-in, attendance, trainers and class bookings
- [ ] Member portal, workout plans and progress history
- [ ] Opt-in notification preferences and reminders
- [ ] Reports and audited platform admin
- [ ] Responsive UI and accessibility
- [ ] Live deployment and end-to-end verification

Authentication provisioning alone does not indicate working signup/login. No customer launch or real charges yet.

## Architecture
GitHub source; Neon Postgres and managed authentication; authenticated API; Cloudflare static frontend. Keep DB credentials server-side. Derive identity from verified tokens on each request; enforce workspace-scoped authorization and composite foreign keys. Private default access. Audit staff actions. Record payments without moving funds. Integrations are opt-in and must stay within free quotas.
