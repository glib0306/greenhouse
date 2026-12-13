'use strict';
/**
 * Last-resort password reset, run on the server PC when nobody can sign in
 * (for example the only administrator forgot the password and has no recovery code).
 *
 *   npm run user:reset-password -- <username>
 *   npm run user:reset-password -- --list
 *
 * For the desktop app's database, point it at the app's settings file first:
 *   set "GHN_ENV_FILE=%APPDATA%\Greenhouse IIMS\config.env"
 *
 * It sets a random temporary password, unlocks the account, signs out all of the user's sessions
 * and prints the temporary password once. The user must choose a new password at the next sign-in.
 * Anyone who can run this already controls the PC and the database, so it adds no new access.
 */
const crypto = require('crypto');
const db = require('../src/db');
const auth = require('../src/lib/auth');

function tempPassword() {
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
  const b = crypto.randomBytes(12); let s = '';
  for (let i = 0; i < 12; i++) s += A[b[i] % A.length];
  return s.slice(0, 10) + '7k'; // policy: letters and digits
}

(async function () {
  const arg = process.argv[2];
  if (!arg) { console.error('Usage: npm run user:reset-password -- <username>   (or --list)'); process.exit(2); }
  if (arg === '--list') {
    const rows = await db.query('SELECT u.username, r.code AS role, u.is_active FROM users u JOIN roles r ON r.id=u.role_id ORDER BY u.id');
    rows.forEach(function (r) { console.log('  ' + r.username.padEnd(16) + r.role + (r.is_active ? '' : '  (inactive)')); });
    process.exit(0);
  }
  const u = await db.one('SELECT id, username FROM users WHERE username=?', [arg]);
  if (!u) { console.error('No user "' + arg + '". Use --list to see the users.'); process.exit(1); }
  const pw = tempPassword();
  auth.checkPasswordPolicy(pw);
  await db.query('UPDATE users SET password_hash=?, password_changed_at=NULL, failed_logins=0, locked_until=NULL, is_active=1, token_version=token_version+1 WHERE id=?', [await auth.hashPassword(pw), u.id]);
  await auth.audit({ user: null, ip: 'console' }, 'password_reset_cli', 'users', u.id, { username: u.username });
  await auth.securityEvent('password_reset_cli', u.username, 'console', 'reset on the server console');
  console.log('Password of "' + u.username + '" reset. Temporary password (shown once):\n\n    ' + pw + '\n\nSign in with it; you will be asked to choose a new password.');
  process.exit(0);
})().catch(function (e) { console.error(e.message); process.exit(1); });
