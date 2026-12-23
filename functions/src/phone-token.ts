import * as admin from "firebase-admin";
import * as functionsV1 from "firebase-functions/v1";
import {attachPhoneToAccount, userOrNull} from "./phone-accounts";

/**
 * A man lets himself in from a link only he was sent.
 *
 * When we message a man in Slack, his link carries a long random token.
 * `phoneLinkTokens/{sha256 of the token}` says whose it is, written by
 * scripts/slack-breakdown-dm.js: the token itself is in his DM and nowhere
 * else. Slack delivering it to his account is the proof of who he is, the
 * same proof as the emailed link in phone-link.ts.
 *
 * Nothing here is called by the app, so nothing makes him wait. The app
 * reads the token's doc straight from Firestore (knowing its id is knowing
 * the token), and once he has proved a phone number with a text code it
 * writes `claims/{his uid}` under it and carries on. That write lands here,
 * and the number goes on his account behind him.
 *
 * The token is good for one thing: putting the phone number he proves on
 * his account. It never signs anyone in by itself, it stops working once
 * used, and it expires.
 *
 * It will not replace a number: a man whose account already has a phone
 * signs in with that phone, so a link that leaks can't take over an account
 * that is already set up.
 */
const TOKENS_COLLECTION = "phoneLinkTokens";
const PAX_PHONES_COLLECTION = "paxPhones";
const DEAD_LINK =
  "That link isn't good any more. Ask for a fresh one in Slack.";

/**
 * Work out whether this claim stands, and link the number if it does.
 * @param {string} hash The token doc's id
 * @param {string} uid Who claimed it: the account a phone just signed in to
 * @return {Promise<object>} What to write back on the claim
 */
async function settle(
  hash: string, uid: string,
): Promise<{status: "linked"; moved: boolean} |
    {status: "error"; error: string}> {
  const refuse = (error: string) => ({status: "error" as const, error});
  const tokenRef = admin.firestore().collection(TOKENS_COLLECTION).doc(hash);
  const held = (await tokenRef.get()).data();
  const email = String(held?.["email"] ?? "").toLowerCase().trim();
  if (!held || !email) return refuse(DEAD_LINK);

  // The number comes from the account itself, never from what was written
  const claimant = await userOrNull(admin.auth().getUser(uid));
  const phone = claimant?.phoneNumber;
  if (!phone) return refuse("Sign in with your phone number first.");

  if (held["usedAt"]) {
    // Opened twice by the same man: nothing left to do
    return held["usedByUid"] === uid ?
      {status: "linked", moved: false} : refuse(DEAD_LINK);
  }
  if (Date.now() > (held["expiresAt"]?.toMillis?.() ?? 0)) {
    return refuse(DEAD_LINK);
  }

  const account = await userOrNull(admin.auth().getUserByEmail(email));
  if (account?.phoneNumber && account.phoneNumber !== phone) {
    return refuse(
      "Your account already has a number, ending in " +
      `${account.phoneNumber.slice(-2)}. Sign in with that one.`);
  }

  let owner: string;
  try {
    owner = await attachPhoneToAccount(email, phone);
  } catch (e) {
    if ((e as {code?: string}).code === "already-exists") {
      return refuse("That number already belongs to another PAX.");
    }
    throw e;
  }
  const name = String(held["paxName"] ?? "");
  // Written as already linked, so linkPaxPhone only adds the public hint
  await admin.firestore().collection(PAX_PHONES_COLLECTION).doc(email).set({
    phone,
    paxName: name,
    status: "linked",
    source: "self",
    via: "slack-link",
    uid: owner,
    setByUid: owner,
    setAt: admin.firestore.FieldValue.serverTimestamp(),
    linkedAt: admin.firestore.FieldValue.serverTimestamp(),
  });
  await tokenRef.update({
    usedAt: admin.firestore.FieldValue.serverTimestamp(),
    usedByUid: owner,
  });
  functionsV1.logger.info(`${name} linked his own phone from his link`);
  // `moved`: the number went onto an account he already had, and the
  // stand-in he was signed in to is gone
  return {status: "linked", moved: owner !== uid};
}

/**
 * A phone that just signed in claims the token from its link. Writes back
 * `status` (`linked`, with `moved`, or `error` with the reason) for the app
 * to pick up when it gets there.
 */
export const claimPhoneToken = functionsV1.firestore
  .document(`${TOKENS_COLLECTION}/{hash}/claims/{uid}`)
  .onCreate(async (snap, context) => {
    let result;
    try {
      result = await settle(context.params.hash, context.params.uid);
    } catch (e) {
      functionsV1.logger.error("Could not link a phone from a link", e);
      result = {
        status: "error",
        error: "Couldn't link your number just now. Try again.",
        retry: true,
      };
    }
    await snap.ref.update(result);
  });
