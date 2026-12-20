#!/usr/bin/env node
// App Store Connect API with the team's key, for the iOS release workflow.
// Pure node, no dependencies.
//
//   node scripts/ios/asc.mjs get </path?query>          -> the API's JSON
//   node scripts/ios/asc.mjs post </path> '<json body>' -> the API's JSON
//   node scripts/ios/asc.mjs delete </path>
//
// The key's ids are in ios/asc.json (identifiers, fine to commit). The
// private key is never committed: it is read from
// ~/.private_keys/AuthKey_<keyId>.p8, where xcodebuild looks too.
import {createSign} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const API = 'https://api.appstoreconnect.apple.com/v1';
const here = dirname(fileURLToPath(import.meta.url));
const asc = JSON.parse(readFileSync(resolve(here, '../../ios/asc.json'), 'utf8'));
if (!asc.keyId || !asc.issuerId) {
  console.error('ios/asc.json needs keyId and issuerId');
  process.exit(1);
}
const p8 = readFileSync(
    resolve(homedir(), '.private_keys', `AuthKey_${asc.keyId}.p8`), 'utf8');

function token() {
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const unsigned = b64({alg: 'ES256', kid: asc.keyId, typ: 'JWT'}) + '.' +
      b64({iss: asc.issuerId, iat: now, exp: now + 600, aud: 'appstoreconnect-v1'});
  const signature = createSign('SHA256').update(unsigned).sign(
      {key: p8, dsaEncoding: 'ieee-p1363'}, 'base64url');
  return unsigned + '.' + signature;
}

async function call(method, path, body) {
  const response = await fetch(API + path, {
    method,
    headers: {
      Authorization: 'Bearer ' + token(),
      ...(body ? {'Content-Type': 'application/json'} : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!response.ok) {
    throw new Error(`${method} ${path}: HTTP ${response.status} ${
        (await response.text()).slice(0, 600)}`);
  }
  return method === 'DELETE' ? null : response.json();
}

const [command, path, body] = process.argv.slice(2);
try {
  if (command === 'get') {
    console.log(JSON.stringify(await call('GET', path)));
  } else if (command === 'post') {
    console.log(JSON.stringify(await call('POST', path, JSON.parse(body))));
  } else if (command === 'delete') {
    await call('DELETE', path);
  } else {
    console.error('usage: asc.mjs get|post|delete <path> [json]');
    process.exit(1);
  }
} catch (e) {
  console.error(e.message);
  process.exit(1);
}
