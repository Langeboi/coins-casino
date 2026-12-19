// Outgoing email (password resets). Set SMTP_URL (e.g. smtps://user:pass@smtp.example.com:465) and MAIL_FROM.
// Use a transactional mail service (Postmark, Mailgun, Amazon SES, Brevo ...) with SPF/DKIM set up on your domain,
// or reset emails will land in spam. In play mode without SMTP_URL the email is printed to the server log instead.
const config = require('./config');

let transport = null;
const enabled = () => !!config.mail.smtpUrl;

async function send({ to, subject, text }) {
  if (!enabled()) {
    if (config.MODE === 'play') {
      console.log(`[mail] to ${to}: ${subject}\n${text}`);
      return { logged: true };
    }
    throw new Error('SMTP_URL is not set, so no email can be sent');
  }
  transport ||= require('nodemailer').createTransport(config.mail.smtpUrl);
  await transport.sendMail({ from: config.mail.from, to, subject, text });
  return { sent: true };
}

module.exports = { send, enabled };
