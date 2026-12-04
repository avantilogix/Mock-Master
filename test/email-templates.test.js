import assert from 'node:assert/strict';
import test from 'node:test';
import {resetOtpEmail, signupOtpEmail, welcomeEmail} from '../firebase-functions/email-templates.js';

test('OTP and welcome emails share the branded layout and escape user-supplied names', () => {
  const hostile = '<script>alert(1)</script>Rahul';
  for (const email of [signupOtpEmail({name: hostile, code: '482915'}), resetOtpEmail({name: hostile, code: '482915'}),
    welcomeEmail({name: hostile, email: 'rahul@example.com', username: 'rahul'})]) {
    assert.match(email.html, /Mission Selection/);
    assert.match(email.html, /email-logo\.png/);
    assert.match(email.html, /With you until the selection/);
    assert.equal(email.html.includes('<script>'), false);
    assert.ok(email.subject && email.text);
  }
  assert.match(signupOtpEmail({name: 'Rahul', code: '482915'}).subject, /^482915 is your Mission Selection sign-up code$/);
  assert.match(resetOtpEmail({name: 'Rahul', code: '482915'}).html, /4 8 2 9 1 5/);
  assert.match(resetOtpEmail({name: '', code: '482915'}).html, /Hi there,/);
  assert.match(welcomeEmail({name: 'Rahul', email: 'rahul@example.com'}).html, /Go to my dashboard/);
});
