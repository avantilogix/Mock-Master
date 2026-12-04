export const PROFILE_INCOMPLETE_CODE = 'profile-incomplete';
export const PROFILE_INCOMPLETE_MESSAGE = 'Complete your profile (first name, last name, mobile number and email) to continue.';

const SYNTHETIC_EMAIL = '@accounts.mission-selection.invalid';
const clean = value => {
  const text = typeof value === 'string' ? value.trim() : '';
  return ['null', 'undefined'].includes(text.toLowerCase()) ? '' : text;
};

const INDIAN_MOBILE = /^[6-9]\d{9}$/;
const tenDigits = value => String(value ?? '').replace(/\D/g, '').replace(/^91(?=[6-9]\d{9}$)/, '');

// The users record is the only source of contact details: `mobile` first, then the older `phone` field kept on the same record.
export function canonicalMobile(student) {
  const mobile = tenDigits(clean(student?.mobile));
  if (INDIAN_MOBILE.test(mobile)) return mobile;
  const legacy = tenDigits(clean(student?.phone));
  return INDIAN_MOBILE.test(legacy) ? legacy : '';
}

export const canonicalPhone = student => {
  const mobile = canonicalMobile(student);
  return mobile ? `+91${mobile}` : '';
};

export function canonicalEmail(student) {
  const email = clean(student?.email).toLowerCase();
  return email.endsWith(SYNTHETIC_EMAIL) ? '' : email;
}

// Every field collected at sign-up must exist on the account; admins are exempt.
export function missingProfileFields(student) {
  const missing = [];
  const name = clean(student?.name);
  const [firstFromName = ''] = name.split(/\s+/);
  if (!clean(student?.firstName) && !firstFromName) missing.push('firstName');
  if (!clean(student?.lastName) && name.split(/\s+/).length < 2) missing.push('lastName');
  if (!canonicalMobile(student)) missing.push('mobile');
  if (!canonicalEmail(student)) missing.push('email');
  return missing;
}

// While the profile is incomplete only these calls work, so the user can finish it or leave.
export function allowedWhileIncomplete(method, path) {
  if ((method === 'GET' || method === 'PUT' || method === 'DELETE') && path === '/me') return true;
  return method === 'POST' && path === '/session/release';
}

export function incompleteProfileBody(missing) {
  return {error: PROFILE_INCOMPLETE_MESSAGE, code: PROFILE_INCOMPLETE_CODE, missing};
}
