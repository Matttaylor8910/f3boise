import * as admin from "firebase-admin";
import * as functionsV1 from "firebase-functions/v1";
import {attachPhoneToAccount, userOrNull} from "./phone-accounts";

/**
 * The app is invite only. A man gets in when someone who is already in gives
 * his F3 name and phone number; the next time that number signs in with a
 * text code, it lands on his account.
 *
 * There are two kinds of man to invite:
 *
 * - One on the roster (he has a Slack account, so we have his email). His
 *   number goes on the Firebase account for that email, the same as when an
 *   admin attaches it.
 * - One who isn't, typically an FNG named this morning. He gets a doc in
 *   `appPax` so his name turns up for the next person who types it, and, once
 *   someone knows his number, a Firebase account that carries the `member`
 *   claim in place of a confirmed email. He can be added without a number
 *   and invited later.
 *
 * Numbers of men who aren't on the roster live only in Firebase Auth, never
 * in Firestore.
 */
const APP_PAX_COLLECTION = "appPax";
const PAX_PHONES_COLLECTION = "paxPhones";
const PENDING_ROLES_COLLECTION = "pendingRoleAssignments";
const USER_PROFILES_COLLECTION = "userProfiles";
const ROSTER_URL = "https://f3-scraper-rs.fly.dev/pax/all";
const BOOTSTRAP_ADMIN = "taylor.matt777@gmail.com";
const REGIONS = ["city-of-trees", "high-desert", "settlers", "canyon"];
const MAX_NAME = 40;

export interface RosterPax {
  name: string;
  email?: string;
}

interface InviteRequest {
  /** His F3 name, as typed. Ignored for a man on the roster. */
  name?: unknown;
  /** E.164. Optional only for a man who isn't on the roster. */
  phone?: unknown;
  /** Roster email: set when he was picked from the roster. */
  email?: unknown;
  /** Home region, for a man who isn't on the roster. */
  region?: unknown;
}

type Fail = functionsV1.https.FunctionsErrorCode;

/**
 * @param {Fail} code The error code
 * @param {string} message What to tell the inviter
 */
export function fail(code: Fail, message: string): never {
  throw new functionsV1.https.HttpsError(code, message);
}

/**
 * A name reduced to what makes it the same name: "Mr. Feeny", "mr-feeny"
 * and "MrFeeny" are one man.
 * @param {string} name An F3 name
 * @return {string} Lowercase letters and digits only
 */
export function nameKey(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]/g, "");
}

/**
 * @return {Promise<RosterPax[]>} Everyone the Slack roster knows
 */
export async function fetchRoster(): Promise<RosterPax[]> {
  try {
    const response = await fetch(ROSTER_URL);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return await response.json() as RosterPax[];
  } catch (e) {
    functionsV1.logger.error("Could not read the roster", e);
    return fail(
      "unavailable", "Couldn't reach the roster. Try again in a minute.");
  }
}

/**
 * @param {string} uid A user
 * @return {Promise<string[]>} The roles on his profile
 */
async function rolesOf(uid: string): Promise<string[]> {
  const snap = await admin.firestore()
    .collection(USER_PROFILES_COLLECTION).doc(uid).get();
  const roles = snap.data()?.["roles"];
  return Array.isArray(roles) ? roles : [];
}

/**
 * A man on the roster: put the number on the account for his email.
 *
 * Whoever holds a man's number can sign in as him, so anyone who is in may
 * do this only for a man with nothing to take: no number yet and no role.
 * Changing a number, or touching anyone with a role, stays with admins.
 * @param {RosterPax} pax His roster entry
 * @param {string} email His roster email, lowercased
 * @param {string} phone The number, in E.164
 * @param {boolean} isAdmin Whether the inviter is an admin
 * @param {object} by Who is inviting him
 * @return {Promise<void>}
 */
async function inviteRosterPax(
  pax: RosterPax, email: string, phone: string, isAdmin: boolean,
  by: {uid: string; name: string}): Promise<void> {
  const account = await userOrNull(admin.auth().getUserByEmail(email));

  if (!isAdmin) {
    if (email === BOOTSTRAP_ADMIN) {
      fail("permission-denied", "An admin has to add his number.");
    }
    if (account?.phoneNumber) {
      if (account.phoneNumber === phone) return;
      fail(
        "failed-precondition",
        "He already signs in with a number ending " +
        `${account.phoneNumber.slice(-2)}. An admin can change it.`);
    }
    const pending = await admin.firestore()
      .collection(PENDING_ROLES_COLLECTION).doc(email).get();
    const roles = account ? await rolesOf(account.uid) : [];
    if (pending.exists || roles.length > 0) {
      fail(
        "permission-denied",
        "He holds a role in the app, so an admin has to add his number.");
    }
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
    paxName: pax.name,
    status: "linked",
    source: "invite",
    uid,
    setByUid: by.uid,
    invitedByName: by.name,
    setAt: admin.firestore.FieldValue.serverTimestamp(),
    linkedAt: admin.firestore.FieldValue.serverTimestamp(),
  });
}

/**
 * A man who isn't on the roster: note him in `appPax`, and if his number is
 * known, make the account that number signs in to.
 * @param {string} name His F3 name, as typed
 * @param {string} region His home region
 * @param {string|null} phone The number in E.164, or null when not known
 * @param {boolean} isAdmin Whether the inviter is an admin
 * @param {object} by Who is adding him
 * @return {Promise<string>} His `appPax` doc id
 */
async function inviteAppPax(
  name: string, region: string, phone: string | null, isAdmin: boolean,
  by: {uid: string; name: string}): Promise<string> {
  const auth = admin.auth();
  // one man per name per region, however it was typed
  const id = `${region}_${nameKey(name)}`;
  const ref = admin.firestore().collection(APP_PAX_COLLECTION).doc(id);
  const existing = (await ref.get()).data();
  const oldUid =
    typeof existing?.["uid"] === "string" ? existing["uid"] as string : null;

  const added = existing ? {} : {
    name,
    nameKey: nameKey(name),
    region,
    hasPhone: false,
    addedByUid: by.uid,
    addedByName: by.name,
    addedAt: admin.firestore.FieldValue.serverTimestamp(),
  };
  if (!phone) {
    await ref.set(added, {merge: true});
    return id;
  }

  const holder = await userOrNull(auth.getUserByPhoneNumber(phone));
  if (holder && holder.uid === oldUid) return id;
  if (oldUid && !isAdmin) {
    fail(
      "failed-precondition",
      "He's already in with a different number. An admin can change it.");
  }
  const holderPax = holder?.customClaims?.["appPaxId"];
  if (holder && (holder.email || (holderPax && holderPax !== id))) {
    fail("already-exists", "That number already belongs to another PAX.");
  }

  // A number that tried to sign in before anyone invited it may have left
  // an empty account behind: that account becomes his.
  const uid = holder?.uid ??
    (await auth.createUser({phoneNumber: phone})).uid;
  await auth.setCustomUserClaims(uid, {
    member: true,
    pax: existing?.["name"] ?? name,
    appPaxId: id,
    region,
  });
  if (oldUid && oldUid !== uid) {
    // his old number no longer gets him in
    await auth.deleteUser(oldUid).catch(() => undefined);
  }

  await ref.set({
    ...added,
    hasPhone: true,
    last2: phone.slice(-2),
    uid,
    invitedByUid: by.uid,
    invitedByName: by.name,
    invitedAt: admin.firestore.FieldValue.serverTimestamp(),
  }, {merge: true});
  return id;
}

/**
 * Someone who is in adds a man by F3 name and, when he knows it, phone
 * number. Answers `{name, kind, invited}`: `invited` is false when the man
 * was only noted, with no number to sign in with yet.
 */
export const invitePax = functionsV1.https.onCall(
  async (data: InviteRequest, context) => {
    const caller = context.auth;
    const callerEmail = caller?.token.email_verified === true ?
      (caller.token.email ?? "").toLowerCase().trim() : "";
    if (!caller || (!callerEmail && caller.token["member"] !== true)) {
      fail("unauthenticated", "Sign in first.");
    }

    const phone = data?.phone ? String(data.phone).trim() : null;
    if (phone && !/^\+1\d{10}$/.test(phone)) {
      fail("invalid-argument", "That phone number doesn't look right.");
    }
    const email =
      data?.email ? String(data.email).toLowerCase().trim() : "";

    const roster = await fetchRoster();
    const isAdmin = callerEmail === BOOTSTRAP_ADMIN ||
      (await rolesOf(caller.uid)).includes("admin");
    const callerOnRoster =
      roster.find((p) => p.email?.toLowerCase() === callerEmail);
    const by = {
      uid: caller.uid,
      name: (callerEmail && callerOnRoster?.name) ||
        String(caller.token["pax"] ?? ""),
    };

    if (email) {
      const pax = roster.find((p) => p.email?.toLowerCase() === email);
      if (!pax) fail("not-found", "He isn't on the roster.");
      if (!phone) fail("invalid-argument", "Add his phone number.");
      await inviteRosterPax(pax, email, phone, isAdmin, by);
      functionsV1.logger.info(`${by.name} invited ${pax.name}`);
      return {name: pax.name, kind: "roster", invited: true};
    }

    const name = String(data?.name ?? "").replace(/\s+/g, " ").trim();
    const region = String(data?.region ?? "");
    if (nameKey(name).length < 2 || name.length > MAX_NAME) {
      fail("invalid-argument", "Give his F3 name.");
    }
    if (!REGIONS.includes(region)) {
      fail("invalid-argument", "Pick his region.");
    }
    if (roster.some((p) => nameKey(p.name) === nameKey(name))) {
      fail(
        "failed-precondition",
        `${name} is already on the roster. Pick him from the list.`);
    }

    const id = await inviteAppPax(name, region, phone, isAdmin, by);
    functionsV1.logger.info(
      `${by.name} ${phone ? "invited" : "added"} ${name}`, {id});
    return {name, kind: "app", invited: !!phone};
  });
