import { createRemoteJWKSet, jwtVerify } from 'jose';

const keys = createRemoteJWKSet(new URL('https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com'));

// Local development only: accepts dummy tokens for Playwright and local testing.
export async function dummyVerifier(token) {
  const match = /^dummy:(\+91[6-9]\d{9})$/.exec(token);
  if (!match) throw new Error('Invalid dummy sign-in token.');
  const phone = match[1];
  const username = phone === '+919999999998' ? 'admin' : phone === '+919999999997' ? 'khilraj' : '';
  return { uid: `dummy-${phone.slice(1)}`, phone: username ? '' : phone, email: username ? `${username}@accounts.mission-selection.invalid` : '', username };
}

export function firebaseVerifier(projectId) {
  return async token => {
    if (!projectId) throw Object.assign(new Error('Phone sign-in is not configured.'), { status: 503 });
    const { payload } = await jwtVerify(token, keys, {
      algorithms: ['RS256'],
      audience: projectId,
      issuer: `https://securetoken.google.com/${projectId}`,
      requiredClaims: ['sub', 'iat', 'exp', 'auth_time'],
    });
    if (payload.firebase?.sign_in_provider !== 'password' || typeof payload.auth_time !== 'number' ||
        payload.auth_time > Date.now() / 1000) throw new Error('Expected password sign-in.');
    const email = typeof payload.email === 'string' ? payload.email.trim().toLowerCase() : '';
    const suffix = '@accounts.mission-selection.invalid';
    const username = email.endsWith(suffix) ? email.slice(0, -suffix.length) : '';
    return { uid: payload.sub, phone: payload.phone_number || '', email, username, authTime: payload.auth_time };
  };
}
