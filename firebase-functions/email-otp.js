import {createHash, randomInt, randomUUID} from 'node:crypto';
import nodemailer from 'nodemailer';

function otpTemplate({code, purpose, fromName}) {
  const isReset = purpose === 'reset';
  const title = isReset ? 'Reset your password' : 'Verify your email';
  const intro = isReset ?
    'Use this code to verify your email and create a new password.' :
    'Use this code to complete your Mission Selection registration.';
  const subject = `${code} is your ${fromName} ${isReset ? 'password reset' : 'sign-up'} code`;
  const html = `<!doctype html>
<html><body style="margin:0;background:#f4f7fb;font-family:Arial,sans-serif;color:#172033">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="padding:32px 16px">
<tr><td align="center"><table role="presentation" width="520" cellspacing="0" cellpadding="0" style="max-width:520px;width:100%;background:#fff;border-radius:16px;overflow:hidden;border:1px solid #e6ebf2">
<tr><td style="padding:28px 32px;background:#15233c;color:#fff"><strong style="font-size:20px">${fromName}</strong></td></tr>
<tr><td style="padding:32px"><h1 style="margin:0 0 12px;font-size:24px">${title}</h1>
<p style="margin:0 0 24px;color:#526174;line-height:1.6">${intro}</p>
<div style="padding:20px;text-align:center;background:#eef4ff;border-radius:12px;border:1px solid #dbe7ff">
<span style="font-size:34px;font-weight:700;letter-spacing:10px;color:#1f4fa3">${code}</span></div>
<p style="margin:24px 0 0;color:#526174;font-size:14px;line-height:1.6">This code expires in 10 minutes. If you did not request it, you can ignore this email.</p>
</td></tr></table></td></tr></table></body></html>`;
  const text = `${title}\n\n${intro}\n\nYour code: ${code}\n\nThis code expires in 10 minutes.`;
  return {subject, text, html};
}

async function sendSmtpEmail({host, port, username, password, fromAddress, fromName, to, template}) {
  const transporter = nodemailer.createTransport({
    host,
    port,
    secure: Number(port) === 465,
    auth: {user: username, pass: password},
  });
  await transporter.sendMail({
    from: {name: fromName, address: fromAddress},
    to,
    subject: template.subject,
    text: template.text,
    html: template.html,
  });
}

export function createEmailOtpStore() {
  const challenges = new Map();
  return {
    send({email, username = '', purpose = 'signup', fixedCode = ''}) {
      const normalizedEmail = email.trim().toLowerCase();
      if (!normalizedEmail) throw new Error('Email address is required.');
      const code = fixedCode || String(randomInt(100000, 1000000));
      const challengeId = randomUUID();
      challenges.set(challengeId, {
        email: normalizedEmail,
        username: username.trim().toLowerCase(),
        purpose,
        codeHash: createHash('sha256').update(code).digest('hex'),
        expiresAt: Date.now() + 10 * 60_000,
        attempts: 0,
        verified: false,
      });
      return {challengeId, code};
    },
    verify(challengeId, code) {
      const challenge = challenges.get(challengeId);
      if (!challenge) throw Object.assign(new Error('The verification request has expired. Send a new OTP.'), {status: 410});
      if (challenge.expiresAt < Date.now()) {
        challenges.delete(challengeId);
        throw Object.assign(new Error('That OTP expired. Send a new OTP.'), {status: 410});
      }
      if (challenge.attempts >= 5) throw Object.assign(new Error('Too many incorrect attempts. Send a new OTP.'), {status: 429});
      const hash = createHash('sha256').update(String(code)).digest('hex');
      if (hash !== challenge.codeHash) {
        challenge.attempts++;
        throw Object.assign(new Error('The OTP is incorrect.'), {status: 422});
      }
      challenge.verified = true;
      return challenge;
    },
    consume(challengeId) {
      const challenge = challenges.get(challengeId);
      if (!challenge?.verified || challenge.expiresAt < Date.now()) {
        throw Object.assign(new Error('Verify the email OTP before continuing.'), {status: 403});
      }
      challenges.delete(challengeId);
      return challenge;
    },
  };
}

export function registerEmailOtpRoutes(api, {
  store, dummyLogin = false, smtpHost, smtpPort, smtpUsername, smtpPassword,
  fromAddress, fromName = 'Mission Selection', validateReset, validateSignup,
}) {
  api.post('/auth/email-otp/send', async (req, res) => {
    const body = req.body || {};
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(422).json({error: 'Enter a valid email address.'});
    }
    const purpose = body.purpose === 'reset' ? 'reset' : 'signup';
    const username = typeof body.username === 'string' ? body.username.trim().toLowerCase() : '';
    if (purpose === 'reset' && !/^[A-Za-z0-9][A-Za-z0-9._-]{2,29}$/.test(username)) {
      return res.status(422).json({error: 'Enter a valid username.'});
    }
    if (purpose === 'reset' && validateReset) {
      try {
        const valid = await validateReset({username, email});
        if (!valid) return res.status(404).json({error: 'Account not found.'});
      } catch (error) {
        return res.status(error.status || 404).json({error: error.message || 'Account not found.'});
      }
    }
    if (purpose === 'signup' && validateSignup) {
      try {
        const result = await validateSignup({username, email});
        if (result?.taken) {
          return res.status(409).json({
            error: result.field === 'email'
              ? 'This email address is already registered. Sign in or use Forgot Password.'
              : 'This username is already taken. Choose another username.',
            code: 'account-already-registered',
          });
        }
      } catch (error) {
        return res.status(error.status || 409).json({
          error: error.message || 'This account could not be registered.',
          code: error.code,
        });
      }
    }
    const challenge = store.send({email, username, purpose, fixedCode: dummyLogin ? '123456' : ''});
    if (!dummyLogin) {
      if (!smtpHost || !smtpPort || !smtpUsername || !smtpPassword || !fromAddress) {
        return res.status(503).json({error: 'Email OTP service is not configured. Configure Mailtrap in .env.'});
      }
      try {
        await sendSmtpEmail({
          host: smtpHost, port: smtpPort, username: smtpUsername, password: smtpPassword,
          fromAddress, fromName, to: email,
          template: otpTemplate({code: challenge.code, purpose, fromName}),
        });
      } catch (error) {
        console.error('Email OTP delivery failed:', error);
        return res.status(502).json({error: 'Could not send the OTP email. Please try again.'});
      }
    }
    res.json({challengeId: challenge.challengeId, dummyCode: dummyLogin ? '123456' : undefined});
  });

  api.post('/auth/email-otp/verify', (req, res) => {
    try {
      const challenge = store.verify(req.body?.challengeId, req.body?.code);
      res.json({verificationToken: challenge.verified ? req.body.challengeId : ''});
    } catch (error) {
      res.status(error.status || 422).json({error: error.message});
    }
  });
}
