// Switch a feature on or off for a man, by the email or phone number he
// signs in with. The app reads featureFlags/<flag>/members/<uid>, and
// firestore.rules guards the feature's data with the same document.
//
// Usage (from the repo root):
//   GOOGLE_APPLICATION_CREDENTIALS=~/.config/firebase/<you>_application_default_credentials.json \
//     node scripts/feature-flag.js messaging list
//   ... node scripts/feature-flag.js messaging on someone@example.com
//   ... node scripts/feature-flag.js messaging on +12085551234
//   ... node scripts/feature-flag.js messaging off someone@example.com
const admin = require('../functions/node_modules/firebase-admin');

const [flag, action, who] = process.argv.slice(2);
if (!flag || !['on', 'off', 'list'].includes(action) || (action !== 'list' && !who)) {
  console.error('Usage: node scripts/feature-flag.js <flag> on|off|list [email or +phone]');
  process.exit(1);
}

admin.initializeApp({projectId: 'f3-boise'});
const members = admin.firestore().collection(`featureFlags/${flag}/members`);

async function main() {
  if (action === 'list') {
    const all = await members.get();
    for (const doc of all.docs) console.log(doc.id, doc.data().label || '');
    console.log(`${all.size} with ${flag} on`);
    return;
  }
  const user = who.startsWith('+') ? await admin.auth().getUserByPhoneNumber(who) :
                                    await admin.auth().getUserByEmail(who);
  if (action === 'on') {
    await members.doc(user.uid).set({
      label: user.displayName || '',
      addedAt: admin.firestore.FieldValue.serverTimestamp(),
    });
    console.log(`${flag} is on for ${user.uid}`);
  } else {
    await members.doc(user.uid).delete();
    console.log(`${flag} is off for ${user.uid}`);
  }
}

main().catch(error => {
  console.error(error.message);
  process.exit(1);
});
