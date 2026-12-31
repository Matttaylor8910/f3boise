import * as admin from "firebase-admin";
import * as functionsV1 from "firebase-functions/v1";
import {attachPhoneToAccount, userOrNull} from "./phone-accounts";

admin.initializeApp();

const PENDING_ROLES_COLLECTION = "pendingRoleAssignments";
const USER_PROFILES_COLLECTION = "userProfiles";

/**
 * Move the roles waiting under this email onto the user's profile and
 * consume the pending doc. Does nothing when nothing is pending.
 *
 * Only ever call this for a user whose email is verified: accounts are made
 * with the email the public roster has on file, so until the owner clicks
 * the confirmation link anyone could hold an account under a Nantan's email.
 * @param {string} uid The user's uid
 * @param {string} email The user's verified email
 * @return {Promise<string[]|null>} The merged roles, or null if none pending
 */
async function mergePendingRolesInto(
  uid: string, email: string): Promise<string[] | null> {
  const db = admin.firestore();
  const pendingRef =
    db.collection(PENDING_ROLES_COLLECTION).doc(email.toLowerCase().trim());
  const pendingSnap = await pendingRef.get();
  if (!pendingSnap.exists) return null;

  const pendingData = pendingSnap.data();
  const rawPending = pendingData?.["roles"];
  const pendingRoles: string[] =
    Array.isArray(rawPending) ? [...rawPending] : [];

  if (pendingRoles.length === 0) {
    await pendingRef.delete();
    return null;
  }

  const profileRef = db.collection(USER_PROFILES_COLLECTION).doc(uid);
  const profileSnap = await profileRef.get();
  const rawExisting = profileSnap.data()?.["roles"];
  const existingRoles: string[] =
    Array.isArray(rawExisting) ? [...rawExisting] : [];

  // Merge: union + dedupe + sort
  const merged =
    [...new Set([...existingRoles, ...pendingRoles])].sort(
      (a, b) => a.localeCompare(b));

  await profileRef.set(
    {
      roles: merged,
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    },
    {merge: true},
  );

  // Delete the consumed pending doc
  await pendingRef.delete();

  functionsV1.logger.info(
    `Merged pending roles for ${email} into uid ${uid}`,
    {roles: merged});
  return merged;
}

/**
 * On first sign-in, check whether a pending role assignment exists for this
 * user's email and merge it into their userProfiles document.
 *
 * This enables email-first provisioning: admins/nantans can assign roles to a
 * Pax before they have ever signed into the app.
 *
 * Email-link sign-ins arrive already verified. A password sign-up does not,
 * so its roles wait until the app calls claimPendingRoles after the owner
 * confirms the email.
 */
export const mergePendingRoles = functionsV1.auth.user().onCreate(
  async (user) => {
    const email = user.email?.toLowerCase().trim();
    if (!email) return;
    if (!user.emailVerified) {
      functionsV1.logger.info(
        `Leaving pending roles for ${email} until the email is verified`);
      return;
    }
    await mergePendingRolesInto(user.uid, email);
  });

/**
 * Called by the app once a password account's email has been confirmed:
 * hands over any roles that were waiting for it. Idempotent.
 */
export const claimPendingRoles = functionsV1.https.onCall(
  async (_data, context) => {
    const auth = context.auth;
    if (!auth) {
      throw new functionsV1.https.HttpsError(
        "unauthenticated", "Sign in first.");
    }
    const email = auth.token.email?.toLowerCase().trim();
    if (!email || auth.token.email_verified !== true) {
      throw new functionsV1.https.HttpsError(
        "failed-precondition", "Confirm your email first.");
    }
    const roles = await mergePendingRolesInto(auth.uid, email);
    if (!roles) {
      functionsV1.logger.debug(`No pending roles for ${email}`);
    }
    return {roles: roles ?? []};
  });

const PAX_PHONES_COLLECTION = "paxPhones";
const PAX_PHONE_HINTS_COLLECTION = "paxPhoneHints";

/**
 * The public trace of a linked number: that the PAX has one, and its last
 * two digits. Lets the sign-in screen offer him a text code.
 * @param {string} email The PAX's roster email, lowercased
 * @return {FirebaseFirestore.DocumentReference} The hint doc
 */
function phoneHintRef(email: string): FirebaseFirestore.DocumentReference {
  return admin.firestore().collection(PAX_PHONE_HINTS_COLLECTION).doc(email);
}

/**
 * An admin attaches a phone number to a PAX by writing
 * `paxPhones/{email}` straight from the app (Firestore rules let only
 * admins do it). This carries the number over to Firebase Auth and writes
 * back how it went, which the admin page shows live.
 *
 * Only `pending` docs are linked: a PAX who adds his own number in the app
 * records it as already `linked`, and our own answer is never `pending`, so
 * this cannot loop. Every `linked` doc, whoever wrote it, gets its public
 * hint; anything else has none.
 */
export const linkPaxPhone = functionsV1.firestore
  .document(`${PAX_PHONES_COLLECTION}/{email}`)
  .onWrite(async (change, context) => {
    const email = String(context.params.email).toLowerCase().trim();
    const before = change.before.data();
    const after = change.after.data();

    if (!after) {
      // Number removed: take it off the account if it is still there
      const account = await userOrNull(admin.auth().getUserByEmail(email));
      if (account?.phoneNumber && account.phoneNumber === before?.["phone"]) {
        await admin.auth().updateUser(account.uid, {phoneNumber: null});
        functionsV1.logger.info(`Removed the phone number from ${email}`);
      }
      await phoneHintRef(email).delete();
      return;
    }

    const phone = after["phone"];
    if (after["status"] === "linked" && typeof phone === "string") {
      await phoneHintRef(email).set({last2: phone.slice(-2)});
      return;
    }
    await phoneHintRef(email).delete();
    if (after["status"] !== "pending") return;
    if (typeof phone !== "string" || !/^\+1\d{10}$/.test(phone)) {
      await change.after.ref.update({
        status: "error",
        error: "That phone number doesn't look right.",
      });
      return;
    }

    try {
      const uid = await attachPhoneToAccount(email, phone);
      await change.after.ref.update({
        status: "linked",
        uid,
        linkedAt: admin.firestore.FieldValue.serverTimestamp(),
      });
      functionsV1.logger.info(`Linked a phone number to ${email}`, {uid});
    } catch (e) {
      const known = e instanceof functionsV1.https.HttpsError;
      functionsV1.logger.error(`Could not link a phone to ${email}`, e);
      await change.after.ref.update({
        status: "error",
        error: known ? (e as Error).message :
          "Couldn't link that number. Try again.",
      });
    }
  });

export {
  analyticsHello, pruneAnalyticsBatches, rollUpAnalytics,
} from "./analytics";
export {syncApiSnapshot} from "./api-snapshot";
export {invitePax} from "./invites";
export {completePhoneLink, requestPhoneLink} from "./phone-link";
export {claimPhoneToken} from "./phone-token";
export {scanEventImage} from "./event-scan";
export {eventsFeed} from "./events-feed";
export {postEventsDigest, postNewEvent} from "./events-slack";
export {syncNationBackblasts} from "./nation-sync";
export {editBackblastPax} from "./backblast-edit";
export {beatdownPlan, beatdownPreblasts} from "./beatdown-plan";

export {mcp} from "./mcp";
