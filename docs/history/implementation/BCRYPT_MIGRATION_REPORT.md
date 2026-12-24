# Bcrypt


### 1. bcrypt
- `src/utils/auth.ts` - `hashPassword()` bcrypt
- `src/utils/auth.ts` - `verifyPassword()` bcrypt SHA256
- `src/handlers/auth.ts` - bcrypt
- `src/handlers/team.ts` - bcrypt
- `src/handlers/auth-drizzle.ts` - Drizzle bcrypt

### 2. bcrypt
- `agents` bcrypt
 - admin@example.com: <BCRYPT_HASH_REDACTED>
 - dacagent@example.com: <BCRYPT_HASH_REDACTED>
- `app_users` bcrypt
 - admin@example.com: <BCRYPT_HASH_REDACTED>
 - agent1@example.com: <BCRYPT_HASH_REDACTED>

### 3.
- `verifyPassword()`
 - bcrypt
 - SHA256 with prefix (sha256$...)
 - SHA256 64
 - bcrypt


- **agents ** bcrypt
 - admin@example.com: <BCRYPT_HASH_REDACTED> (bcrypt)
 - dacagent@example.com: <BCRYPT_HASH_REDACTED> (bcrypt)
- **app_users ** bcrypt
 - admin@example.com: <BCRYPT_HASH_REDACTED> (bcrypt)


```bash
wrangler d1 execute mcis-db --remote --file=./update-passwords-simple.sql
```
4 7


- [x] bcrypt (12 rounds)
- [x] bcrypt
- [x]
- [x]


- [x]
- [x] bcrypt
- [x]
- [x]


### bcrypt
- ****: admin@example.com / <ADMIN_PASSWORD>
- ****: dacagent@example.com / <AGENT_PASSWORD>

### bcrypt
- ****: admin@example.com / <REDACTED>
- ****: agent1@example.com / <REDACTED>


1. ****
 ```bash
 npm run deploy
 ```
 ID: 9a690331-9a52-429b-9f03-a0d2a8928076

2. ****
 ```bash
 wrangler d1 execute mcis-db --remote --file=./update-passwords-simple.sql
 ```
 4

3. ****
 - admin@example.com / <ADMIN_PASSWORD> -
 - dacagent@example.com / <AGENT_PASSWORD> -


- bcrypt (12 rounds) -
-
- bcrypt
-
-


1. **** bcrypt

2. ****bcrypt SHA256 12 rounds

3. ****