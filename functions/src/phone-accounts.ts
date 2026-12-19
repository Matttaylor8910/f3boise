import {randomBytes} from "crypto";
import * as admin from "firebase-admin";
import * as functionsV1 from "firebase-functions/v1";

/**
 * Putting a phone number on the Firebase account that belongs to a roster
 * email. Shared by the admin page's trigger (linkPaxPhone) and by invites.
 */

/**
 * Look a user up, answering null instead of throwing when there is none.
 * @param {Promise<admin.auth.UserRecord>} lookup The Admin SDK lookup
 * @return {Promise<admin.auth.UserRecord|null>} The user, or null
 */
export async function userOrNull(
  lookup: Promise<admin.auth.UserRecord>,
): Promise<admin.auth.UserRecord | null> {
  try {
    return await lookup;
  } catch (e) {
    if ((e as {code?: string}).code === "auth/user-not-found") return null;
    throw e;
  }
}

/**
 * Put a phone number on the one Firebase account that belongs to this
 * email, so signing in with a text code lands on the same account as
 * signing in with the email. Makes the account if the PAX has never signed
 * in. An admin vouching for the number stands in for the confirmation
 * email, so the account ends up with its email verified.
 * @param {string} email The PAX's roster email, lowercased
 * @param {string} phone The number to attach, in E.164
 * @return {Promise<string>} The uid of the account now holding both
 */
export async function attachPhoneToAccount(
  email: string, phone: string): Promise<string> {
  const auth = admin.auth();
  const holder = await userOrNull(auth.getUserByPhoneNumber(phone));
  const account = await userOrNull(auth.getUserByEmail(email));

  if (holder && account && holder.uid === account.uid) {
    if (!account.emailVerified) await takeOverUnverified(account.uid);
    return account.uid;
  }

  if (holder) {
    if (holder.email) {
      throw new functionsV1.https.HttpsError(
        "already-exists",
        `That number is already on the account for ${holder.email}.`);
    }
    // The number signed in before anyone attached it, which left an
    // account with a phone and nothing else.
    if (!account) {
      // Make that account his: he may be signed in to it right now.
      await auth.updateUser(holder.uid, {email, emailVerified: true});
      return holder.uid;
    }
    await auth.deleteUser(holder.uid);
  }

  if (!account) {
    const created = await auth.createUser({
      email,
      emailVerified: true,
      phoneNumber: phone,
    });
    return created.uid;
  }

  if (!account.emailVerified) await takeOverUnverified(account.uid);
  await auth.updateUser(account.uid, {phoneNumber: phone});
  return account.uid;
}

/**
 * Roster emails are public, so an account whose email was never confirmed
 * may have been made by anyone. Before it is trusted, lock out whoever made
 * it: scramble the password and end its sessions. The PAX gets in with his
 * phone, or a password reset sent to the email that really is his.
 * @param {string} uid The unverified account
 * @return {Promise<void>}
 */
async function takeOverUnverified(uid: string): Promise<void> {
  const auth = admin.auth();
  const password = randomBytes(32).toString("base64url");
  await auth.updateUser(uid, {password, emailVerified: true});
  await auth.revokeRefreshTokens(uid);
}
