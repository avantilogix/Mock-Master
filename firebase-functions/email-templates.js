const BRAND = 'Mission Selection';
const TAGLINE = 'With you until the selection';
const APP_URL = (process.env.PUBLIC_APP_URL || 'https://mission-selection-ba819.web.app').replace(/\/+$/, '');
const SUPPORT_EMAIL = process.env.EMAIL_FROM_ADDRESS || 'support@avantilogix.com';
const LOGO_URL = `${APP_URL}/assets/email-logo.png`;
const FONT = "Inter,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";

const NAVY = '#15233f';
const GOLD = '#d9a62b';
const INK = '#4a5872';
const HEADING = '#15233f';
const MUTED = '#8a96ab';
const BLUE = '#1f4fa8';

export const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, character =>
  ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'})[character]);

// A greeting name is user-supplied, so keep it short and free of markup.
export const greetingName = value => String(value ?? '').replace(/[<>\r\n]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 50) || 'there';

function layout({preheader, content}) {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light"><title>${BRAND}</title></head>
<body style="margin:0;padding:0;background:#f3f6fc;font-family:${FONT};color:${INK};-webkit-text-size-adjust:100%">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent">${escapeHtml(preheader)}</div>
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f3f6fc"><tr><td align="center" style="padding:32px 14px">
<table role="presentation" width="560" cellspacing="0" cellpadding="0" style="width:100%;max-width:560px;background:#ffffff;border:1px solid #e4e9f2;border-radius:18px;overflow:hidden">
<tr><td style="background:${NAVY};padding:22px 32px;border-bottom:4px solid ${GOLD}">
<table role="presentation" cellspacing="0" cellpadding="0"><tr>
<td style="padding-right:14px"><img src="${LOGO_URL}" width="52" height="52" alt="" style="display:block;width:52px;height:52px;border-radius:50%;background:#ffffff"></td>
<td style="font-family:${FONT};font-size:23px;font-weight:700;color:#ffffff;line-height:1.2">${BRAND}</td>
</tr></table></td></tr>
<tr><td style="padding:34px 32px 8px">${content}</td></tr>
<tr><td style="padding:8px 32px 30px"><div style="border-top:1px solid #e4e9f2;padding-top:22px;font-size:13px;line-height:1.75;color:${MUTED}">
<strong style="color:${HEADING}">${BRAND}</strong> – ${TAGLINE}<br>
Need help? Write to <a href="mailto:${SUPPORT_EMAIL}" style="color:${BLUE};text-decoration:none">${SUPPORT_EMAIL}</a><br>
This is an automated email, please do not reply.</div></td></tr>
</table></td></tr></table></body></html>`;
}

const heading = text => `<h1 style="margin:0 0 14px;font-size:27px;line-height:1.25;font-weight:700;color:${HEADING}">${text}</h1>`;
const paragraph = (html, extra = '') => `<p style="margin:0 0 18px;font-size:16px;line-height:1.65;color:${INK};${extra}">${html}</p>`;

function codeBox(label, code) {
  const spaced = String(code).split('').join(' ');
  return `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:6px 0 22px"><tr>
<td align="center" style="background:#eef3fd;border:1px solid #d8e2f6;border-radius:14px;padding:24px 12px">
<div style="font-size:13px;letter-spacing:3px;text-transform:uppercase;color:#6b7a95;margin-bottom:10px">${label}</div>
<div style="font-size:38px;font-weight:700;letter-spacing:8px;color:${BLUE};font-family:${FONT}">${spaced}</div>
</td></tr></table>`;
}

const notice = html => `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:0 0 22px"><tr>
<td style="background:#fff6df;border-left:4px solid ${GOLD};border-radius:8px;padding:16px 20px;font-size:15px;line-height:1.6;color:#6b4d08">${html}</td></tr></table>`;

export function signupOtpEmail({name, code}) {
  const who = greetingName(name);
  return {
    subject: `${code} is your ${BRAND} sign-up code`,
    text: `Verify your email\n\nHi ${who},\n\nWelcome to ${BRAND}! Use this code to complete your registration:\n\n${code}\n\nThis code expires in 10 minutes. Never share it with anyone.\n\nDidn't request this? You can safely ignore this email – no account is created until the code is entered.\n\n${BRAND} – ${TAGLINE}\nNeed help? ${SUPPORT_EMAIL}`,
    html: layout({preheader: `Your sign-up code is ${code}. It expires in 10 minutes.`, content: [
      heading('Verify your email'),
      paragraph(`Hi ${escapeHtml(who)},`, 'margin-bottom:12px'),
      paragraph(`Welcome to ${BRAND}! Use the code below to complete your registration.`),
      codeBox('Email verification code', code),
      paragraph(`This code expires in <strong>10 minutes</strong>. Never share it with anyone – the ${BRAND} team will never ask for it.`, 'font-size:15px'),
      notice(`<strong>Didn’t request this?</strong> You can safely ignore this email – no account is created until the code is entered.`),
    ].join('')}),
  };
}

export function resetOtpEmail({name, code}) {
  const who = greetingName(name);
  return {
    subject: `${code} is your ${BRAND} password reset code`,
    text: `Reset your password\n\nHi ${who},\n\nWe received a request to reset the password for your ${BRAND} account. Use this code to continue:\n\n${code}\n\nThis code expires in 10 minutes. Never share it with anyone – the ${BRAND} team will never ask for it.\n\nDidn't request this? You can safely ignore this email – your password will not change. If you keep getting these emails, please contact support.\n\n${BRAND} – ${TAGLINE}\nNeed help? ${SUPPORT_EMAIL}`,
    html: layout({preheader: `Your password reset code is ${code}. It expires in 10 minutes.`, content: [
      heading('Reset your password'),
      paragraph(`Hi ${escapeHtml(who)},`, 'margin-bottom:12px'),
      paragraph(`We received a request to reset the password for your ${BRAND} account. Use the code below to continue.`),
      codeBox('Password reset code', code),
      paragraph(`This code expires in <strong>10 minutes</strong>. Never share it with anyone – the ${BRAND} team will never ask for it.`, 'font-size:15px'),
      notice(`<strong>Didn’t request this?</strong> You can safely ignore this email – your password will not change. If you keep getting these emails, please contact support.`),
    ].join('')}),
  };
}

export function welcomeEmail({name, email, username}) {
  const who = greetingName(name);
  const items = ['Access your study material and notes', 'Attempt mock tests and track your progress',
    'Stay updated with announcements and schedules'];
  return {
    subject: `Welcome to ${BRAND}, ${who}!`,
    text: `Welcome aboard, ${who}!\n\nYour ${BRAND} account is ready. You've taken the first step towards your selection – we'll be with you all the way.\n\nWhat you can do now:\n${items.map(item => `- ${item}`).join('\n')}\n\nGo to my dashboard: ${APP_URL}\n\nYour account: ${username ? `username ${username}, ` : ''}${email}\nIf you didn't create this account, please contact us right away at ${SUPPORT_EMAIL}.\n\n${BRAND} – ${TAGLINE}`,
    html: layout({preheader: `Your ${BRAND} account is ready.`, content: [
      heading(`Welcome aboard, ${escapeHtml(who)}! 🎯`),
      paragraph(`Your ${BRAND} account is ready. You’ve taken the first step towards your selection – we’ll be with you all the way.`),
      `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:6px 0 26px"><tr><td style="background:#eef3fd;border:1px solid #d8e2f6;border-radius:14px;padding:22px 24px">
<div style="font-size:14px;font-weight:700;letter-spacing:1px;text-transform:uppercase;color:${HEADING};margin-bottom:12px">What you can do now</div>
${items.map(item => `<div style="font-size:16px;line-height:1.5;color:${INK};padding:5px 0"><span style="color:${GOLD};font-weight:700;padding-right:10px">✔</span>${item}</div>`).join('')}
</td></tr></table>`,
      `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:0 0 26px"><tr><td align="center">
<a href="${APP_URL}" style="display:inline-block;background:${BLUE};color:#ffffff;font-size:16px;font-weight:700;text-decoration:none;padding:16px 36px;border-radius:10px">Go to my dashboard</a></td></tr></table>`,
      paragraph(`Your account is registered with <strong>${escapeHtml(email)}</strong>${username ? ` (username <strong>${escapeHtml(username)}</strong>)` : ''}. If you didn’t create this account, please contact us right away at <a href="mailto:${SUPPORT_EMAIL}" style="color:${BLUE};text-decoration:none">${SUPPORT_EMAIL}</a>.`, 'font-size:15px'),
    ].join('')}),
  };
}
