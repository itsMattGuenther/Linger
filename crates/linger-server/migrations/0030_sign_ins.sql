-- Where you're signed in, and signing one out (#1085, PROTOCOL §2 and §5). A
-- sign-in is a family of refresh tokens: renewing keeps the family.
--
-- What each one is running on goes in `device_label`, which has been here
-- since 0001 and was never written: one word, the app's `device` (`windows`,
-- `iphone`, …), NULL until its app says. Nothing else is kept about a device
-- (docs/decisions.md).
--
-- `part_of` is the family this one belongs to, when it isn't a sign-in of its
-- own: the iPhone's share window (#820) is part of its phone's. It isn't in
-- the person's list, and it ends with the phone. A share window signed in
-- before this has NULL here, and counts as one of its own until the app next
-- asks for a new one.
ALTER TABLE refresh_tokens ADD COLUMN part_of BLOB;

-- Every request asks whether the sign-in its access token names is still
-- going (`auth::STILL_SIGNED_IN_SQL`). A renewal keeps the token it used up
-- for 30 days, so a device in daily use has about 2,900 rows and one of them
-- counts. This index holds only the ones that count, so that question is one
-- entry of it, and "everywhere this person is signed in" a handful.
CREATE INDEX idx_refresh_live ON refresh_tokens(user_id, family_id) WHERE revoked_at IS NULL;
