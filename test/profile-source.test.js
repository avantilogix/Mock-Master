import assert from 'node:assert/strict';
import test from 'node:test';
import {canonicalEmail, canonicalMobile, canonicalPhone, missingProfileFields} from '../firebase-functions/profile.js';

test('contact details come from the users record, falling back to its older phone field', () => {
  assert.equal(canonicalMobile({mobile: '91700 14412'}), '9170014412');
  assert.equal(canonicalMobile({mobile: '', phone: '+919170014412'}), '9170014412');
  assert.equal(canonicalPhone({mobile: '9170014412', phone: '+911111111111'}), '+919170014412');
  assert.equal(canonicalMobile({mobile: '12345', phone: ''}), '');
  assert.equal(canonicalEmail({email: 'solanki@accounts.mission-selection.invalid'}), '');
  assert.equal(canonicalEmail({email: ' Asha@Example.com '}), 'asha@example.com');
});

test('profile completeness accepts an older phone number but still needs a real email', () => {
  const legacy = {name: 'Tirth Prajapati', firstName: 'Tirth', lastName: 'Prajapati', phone: '+919876543210', email: ''};
  assert.deepEqual(missingProfileFields(legacy), ['email']);
  assert.deepEqual(missingProfileFields({...legacy, email: 'tirth@example.com'}), []);
});
