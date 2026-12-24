# Defect ledger

One row per defect found while building the game, keyed by `defectSignature`. A fix is closed only
with a permanent regression test.

| defectSignature | Found in | What was wrong | Attempted approaches | Regression test | Status |
|---|---|---|---|---|---|
| AUTH_CODE_CONFIRMS_FOREIGN_SIGNUP | Review by the 2.0 session | A one-time code confirmed whichever sign-up came last for an address, so a stranger could sign up with someone else's address and have the owner's code open an account with the stranger's password. | Sign-ups are set aside outside `users`; the code works only with the ticket cookie of the browser that signed up. | accounts.test.ts: "opens the account of whoever typed the code" | CLOSED |
| MAIL_FLOOD_PER_RECIPIENT | Review by the 2.0 session | One client could have ten mails a minute sent to any address, and each brought five fresh guesses at a code. | Five mails an hour and ten a day for each address, known or not. | accounts.test.ts: "sends one address only a few mails" | CLOSED |
| FORGOT_PASSWORD_ORACLE | Review by the 2.0 session | "Forgot password" waited for the mail server, and could fail, only for addresses with an account. | The answer goes out before the address is looked up; failures are logged. | accounts.test.ts: "answers a forgotten password before it knows" | CLOSED |
| OTP_ATTEMPTS_ORACLE | Fixing AUTH_CODE_CONFIRMS_FOREIGN_SIGNUP | Guesses ran out only where a sign-up was really pending, which told known from unknown addresses. | Both cases store a pending sign-up; no code fits the one for a known address. | accounts.test.ts: "runs out of guesses alike" | CLOSED |
| IPV6_RATE_LIMIT_BYPASS | Review by the 2.0 session | Limits counted single IPv6 addresses, of which every customer has 2^64. | Counted per /64; mapped IPv4 addresses and ports are recognised. | accounts.test.ts: "counts an IPv6 customer as one" | CLOSED |
| GUEST_ROW_FOR_LOOKING | Review by the 2.0 session | Reading the Codex without a cookie stored a guest for 180 days. | Reading stores nothing; guests who build nothing are cleared after two days. | accounts.test.ts: "keeps nothing about somebody who only looks" | CLOSED |
| THAI_SARA_AM_SPLIT | Seeding a world with Thai names | NFKC took the vowel sara am apart, so "น้ำฝน" was stored with its tone mark below the ring. | Composed again after normalising. | core.test.ts: "keeps the Thai vowel sara am whole" | CLOSED |
