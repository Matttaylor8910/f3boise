import * as admin from "firebase-admin";
import * as functionsV1 from "firebase-functions/v1";
import {fail, fetchRoster} from "./invites";
import {attachPhoneToAccount} from "./phone-accounts";

/**
 * How a PAX who is already in Slack lets himself in, without waiting for an
 * invite: he proves a phone number with a text code, then proves the email
 * his Slack account uses by opening a sign-in link sent to it. Holding both,
 * the number goes on the account for that email.
 *
 * The two proofs happen in different sessions, and maybe on different
 * devices (the code on his phone, the email on his laptop), so the number
 * waits here in between:
 *
 * 1. requestPhoneLink, called by the session that proved the phone, notes
 *    the number under the email he typed.
 * 2. completePhoneLink, called by the session that opened the email link,
 *    puts that number on the account.
 *
 * Anyone can type anyone's email in step 1, so step 2 never links a number
 * the caller hasn't named: a PAX who opens a link he didn't ask for is shown
 * the number and asked, and can say it isn't his.
 */
const REQUESTS_COLLECTION = "phoneLinkRequests";
const PAX_PHONES_COLLECTION = "paxPhones";
/** How long the emailed link has to be opened. */
const REQUEST_TTL_MS = 60 * 60 * 1000;

/**
 * The signed-in phone asks to be tied to a roster email. Answers the PAX's
 * name, so the app can say who the email belongs to.
 */
export const requestPhoneLink = functionsV1.https.onCall(
  async (data: {email?: unknown}, context) => {
    const phone = context.auth?.token.phone_number;
    if (!context.auth || !phone) {
      fail("unauthenticated", "Sign in with your phone number first.");
    }
    const email = String(data?.email ?? "").toLowerCase().trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      fail("invalid-argument", "That email doesn't look right.");
    }
    const roster = await fetchRoster();
    const pax = roster.find((p) => p.email?.toLowerCase() === email);
    if (!pax) {
      fail(
        "not-found",
        "That email isn't on the F3 Boise Slack. " +
        "Use the one your Slack account is under.");
    }
    await admin.firestore().collection(REQUESTS_COLLECTION).doc(email).set({
      phone,
      paxName: pax.name,
      requestedByUid: context.auth.uid,
      requestedAt: admin.firestore.FieldValue.serverTimestamp(),
    });
    return {name: pax.name};
  });

/**
 * The session that opened the email link finishes the job. Pass the number
 * being linked as `phone`: the browser that asked remembers it, and any
 * other is told the number (`confirm`) so the PAX can say yes or no. With
 * `decline`, the waiting request is thrown away.
 *
 * Answers `{linked: true, phone, name}`, `{linked: false, confirm, name}`
 * when it needs the number named, or `{linked: false}` when nothing is
 * waiting for this email.
 */
export const completePhoneLink = functionsV1.https.onCall(
  async (data: {phone?: unknown; decline?: unknown}, context) => {
    const token = context.auth?.token;
    const email = (token?.email ?? "").toLowerCase().trim();
    if (!context.auth || !email || token?.email_verified !== true) {
      fail("unauthenticated", "Open the link in your email first.");
    }

    const ref =
      admin.firestore().collection(REQUESTS_COLLECTION).doc(email);
    const request = (await ref.get()).data();
    const phone = request?.["phone"];
    const requestedAt = request?.["requestedAt"]?.toMillis?.() ?? 0;
    if (typeof phone !== "string" ||
        Date.now() - requestedAt > REQUEST_TTL_MS || data?.decline === true) {
      if (request) await ref.delete();
      return {linked: false};
    }
    const name = String(request?.["paxName"] ?? "");
    if (data?.phone !== phone) {
      return {linked: false, confirm: phone, name};
    }

    let uid: string;
    try {
      uid = await attachPhoneToAccount(email, phone);
    } catch (e) {
      if ((e as {code?: string}).code === "already-exists") {
        fail("already-exists", "That number already belongs to another PAX.");
      }
      throw e;
    }
    // Written as already linked, so linkPaxPhone only adds the public hint
    await admin.firestore().collection(PAX_PHONES_COLLECTION).doc(email).set({
      phone,
      paxName: name,
      status: "linked",
      source: "self",
      uid,
      setByUid: context.auth.uid,
      setAt: admin.firestore.FieldValue.serverTimestamp(),
      linkedAt: admin.firestore.FieldValue.serverTimestamp(),
    });
    await ref.delete();
    functionsV1.logger.info(`${name} linked his own phone by email link`);
    return {linked: true, phone, name};
  });
