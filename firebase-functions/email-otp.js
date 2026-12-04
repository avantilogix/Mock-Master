import {createHash, randomInt, randomUUID} from 'node:crypto';
import nodemailer from 'nodemailer';
import {resetOtpEmail, signupOtpEmail} from './email-templates.js';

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

// Returns null when SMTP is not configured, so callers can skip optional emails.
export function createMailer({host, port, username, password, fromAddress, fromName = 'Mission Selection'}) {
  if (!host || !port || !username || !password || !fromAddress) return null;
  return {
    send: (to, template) => sendSmtpEmail({host, port, username, password, fromAddress, fromName, to, template}),
  };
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
    let resetName = '';
    if (purpose === 'reset' && validateReset) {
      try {
        const valid = await validateReset({username, email});
        if (!valid) return res.status(404).json({error: 'Account not found.'});
        resetName = typeof valid === 'object' ? valid.firstName || '' : '';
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
          template: (purpose === 'reset' ? resetOtpEmail : signupOtpEmail)({
            code: challenge.code, name: purpose === 'reset' ? resetName || username : body.firstName || username,
          }),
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
