# Login Component Documentation

## Overview

`frontend/src/views/Login.vue` is the standalone sign-in page (route `/login`). It takes no props and emits no events; authentication runs through composables and, on success, the router navigates to `/dashboard`.

## Layout

A single rounded shell with two panels:

- **Brand stage** (left): deep-blue panel with the shared `DiscRing` motif (`@/components/ui/DiscRing.vue`), brand mark, product copy and the LINE / Facebook Messenger channel chips.
- **Sign-in panel** (right): email and password fields, show/hide password toggle, error alert and a single submit button (label 「登入」, 「登入中」 while loading).

A light/dark toggle is stored in `localStorage` under `login-theme`. Styling uses the `--ui-*` tokens from `frontend/src/style.css` and the global `.ui-field` / `.ui-input` classes, not page-local gradients.

## Behaviour

- **Validation** uses Vue computed properties and the validators in `frontend/src/utils/login-validation.ts`. Email is required and must match a basic email pattern. Any non-empty password is accepted for submission. Errors appear after a field loses focus or the form is submitted, then clear as the user corrects the input. Invalid fields leave the submit button enabled. Submitting moves focus to the first invalid field.
- **Autofill** is handled by `syncFields()`, which reads both inputs on `input`, `change`, `blur` and submit. This picks up values that password managers fill without dispatching an input event for each field.
- **Lockout**: `useLoginAttempts` records failed attempts client-side and blocks submits while locked, showing its lock message.
- **Forced password change**: when the login result has `mustChangePassword`, the page opens `ForcedPasswordChange` (`@/components/auth/ForcedPasswordChange.vue`) with the returned `tempToken` and agent info.
- **Errors**: failed logins show the auth store error in an `role="alert"` banner.

## Dependencies

- Composables: `useAuth`, `useLoginAttempts`, `useI18n`
- Store: `useAuthStore` (`@/stores/auth`)
- Vue Router

## Tests

- [Validator tests](../../../frontend/src/utils/login-validation.test.ts) cover the email and password rules.
- [Component tests](../../../frontend/tests/unit/views/Login.test.ts) cover error visibility, corrections, autofill without input events and focus on the first invalid field.

Run both suites from `frontend/` with `bun run test:run tests/unit/views/Login.test.ts src/utils/login-validation.test.ts`.
