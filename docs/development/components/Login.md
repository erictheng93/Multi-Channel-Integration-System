# Login Component Documentation

## Overview

`frontend/src/views/Login.vue` is the standalone sign-in page (route `/login`). It takes no props and emits no events; authentication runs through composables and, on success, the router navigates to `/dashboard`.

## Layout

A single rounded shell with two panels:

- **Brand stage** (left): deep-blue panel with the shared `DiscRing` motif (`@/components/ui/DiscRing.vue`), brand mark, product copy and the LINE / Facebook Messenger channel chips.
- **Sign-in panel** (right): email and password fields, show/hide password toggle, error alert and a single submit button (label 「登入」, 「登入中」 while loading).

A light/dark toggle is stored in `localStorage` under `login-theme`. Styling uses the `--ui-*` tokens from `frontend/src/style.css` and the global `.ui-field` / `.ui-input` classes, not page-local gradients.

## Behaviour

- **Validation** (`frontend/src/utils/login-validation.ts`): the email must be filled and match a basic email pattern; the password only has to be non-empty. Password composition rules belong to the create/change-password screens, not login. The submit button stays enabled; errors appear under a field once it was touched or the form was submitted, and focus moves to the first invalid field.
- **Lockout**: `useLoginAttempts` records failed attempts client-side and blocks submits while locked, showing its lock message.
- **Forced password change**: when the login result has `mustChangePassword`, the page opens `ForcedPasswordChange` (`@/components/auth/ForcedPasswordChange.vue`) with the returned `tempToken` and agent info.
- **Errors**: failed logins show the auth store error in an `role="alert"` banner.

## Dependencies

- Composables: `useAuth`, `useModernForm` (`@/composables/useModernVue`), `useLoginAttempts`, `useI18n`
- Store: `useAuthStore` (`@/stores/auth`)
- Vue Router

## Tests

`frontend/src/utils/login-validation.ts` is the unit-testable part of this page. There is no `Login.vue` test file in `frontend/src/views/`.
