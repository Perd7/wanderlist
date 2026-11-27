// Face ID lock using the phone's built-in passkey support (WebAuthn).
// The app stays signed in; Face ID is asked each time it is opened.

const KEY = 'wl.faceid';

const b64u = {
  encode(buf) {
    let s = '';
    new Uint8Array(buf).forEach(b => { s += String.fromCharCode(b); });
    return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  },
  decode(str) {
    const s = atob(str.replace(/-/g, '+').replace(/_/g, '/'));
    return Uint8Array.from(s, c => c.charCodeAt(0));
  },
};

function randomBytes(n = 32) {
  return crypto.getRandomValues(new Uint8Array(n));
}

export async function faceIdAvailable() {
  try {
    return !!(window.PublicKeyCredential &&
      await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable());
  } catch {
    return false;
  }
}

export function faceIdEnabledFor(userId) {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || 'null');
    return !!(v && v.userId === userId && v.credId);
  } catch {
    return false;
  }
}

export async function enableFaceId(userId, name) {
  const cred = await navigator.credentials.create({
    publicKey: {
      challenge: randomBytes(),
      rp: { name: 'Wanderlist', id: location.hostname },
      user: { id: new TextEncoder().encode(userId), name: name || 'Wanderlist', displayName: name || 'Wanderlist' },
      pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
      authenticatorSelection: { authenticatorAttachment: 'platform', userVerification: 'required', residentKey: 'preferred' },
      timeout: 60000,
      attestation: 'none',
    },
  });
  if (!cred) throw new Error('cancelled');
  localStorage.setItem(KEY, JSON.stringify({ userId, credId: b64u.encode(cred.rawId) }));
}

export function disableFaceId() {
  localStorage.removeItem(KEY);
}

export async function unlockWithFaceId() {
  const v = JSON.parse(localStorage.getItem(KEY) || 'null');
  if (!v) return true;
  const assertion = await navigator.credentials.get({
    publicKey: {
      challenge: randomBytes(),
      rpId: location.hostname,
      allowCredentials: [{ type: 'public-key', id: b64u.decode(v.credId) }],
      userVerification: 'required',
      timeout: 60000,
    },
  });
  return !!assertion;
}
