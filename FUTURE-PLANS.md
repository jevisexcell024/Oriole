# Future plans

Ideas agreed but not built yet. Newest first.

## Microsoft sign-in for more than one school

**Status:** planned, not started. Only needed when a second school wants Microsoft sign-in.

Today the Microsoft connection is one shared set of cPanel settings (`MS_TENANT`, `MS_CLIENT_ID` and
a certificate), all belonging to DTI. Only people in DTI's Microsoft directory can sign in; a second
school's students would be refused. (Picking the school that switched auto-create on only stops other,
non-SSO schools from getting in the way. It does not give a second school its own connection.)

Design, in outline:

- **Super Admin, per school:** email domain(s), Microsoft Directory ID and Application ID. Only Super
  Admin sets the domains, so one school can't claim another's, and a domain belongs to one school only.
- **Student flow:** the student types their school email on `/portal` and clicks Continue with
  Microsoft. Oriole finds the school from the email domain and sends them to that school's own
  Microsoft directory. Unknown domain: "We don't recognise that school email"; password login still works.
- **Checks:** the sign-in token must come from that school's directory, and the student must belong to
  that school.
- **Certificate:** one Oriole-owned certificate for all schools (each school's IT uploads the same
  public `.cer`; no per-school secrets stored). The current certificate was made by DTI's IT, who keep a
  copy of its key, so generate Oriole's own before a second school is added: key stays on the server
  (outside the project), DTI's IT adds the new `.cer` next to the old one, then switch
  `MS_CLIENT_CERT_KEY_PATH` and `MS_CLIENT_CERT_THUMBPRINT`, then DTI removes the old one.
- Keep the cPanel settings working as the fallback for the first school, then move them into DTI's
  school record.
- Write a one-page setup guide for a school's IT staff (register the app, upload the `.cer`, grant
  consent, send the two IDs).
- Add tests for the school lookup and the directory/school checks. It changes sign-in, so review before pushing.

## Match the account-security screens to the student portal sign-in

**Status:** planned, not started (an attempt was built and reverted on request).

Give the password screens the same look as the student portal login
(blurred backdrop, cream card, illustration on the left, form on the right):

- `/setup-password` — first-time password setup from the welcome email
- `/reset-password` — student self-service reset from the forgot-password email
- `/force-password-change` — forced change after signing in with a temporary password

Notes for whenever this is picked up:

- Build it as one shared layout component so the three pages stay in sync, rather than three copies.
- Decide first which sign-in design they should follow: the student portal or the staff page.
  `/force-password-change` is also used by staff accounts.
- Keep the existing behaviour and translations (`fpc.*`, `spw.*` keys); this is a visual change only.
- No box-shadows, Manrope only.
- The Super Admin password-change page (`SuperAdminForcePasswordChange.tsx`) is a separate system and was not part of the idea.
