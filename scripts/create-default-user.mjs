#!/usr/bin/env node
// ============================================================
// Creates the default workspace owner, already email-confirmed, so no
// confirmation email is needed. The `handle_new_user` trigger gives the
// user their own account as its owner.
//
// Usage (from the repo root):
//
//   NEXT_PUBLIC_SUPABASE_URL=https://<project>.supabase.co \
//   SUPABASE_SERVICE_ROLE_KEY=<service role key> \
//   DEFAULT_USER_PASSWORD='<password>' \
//   node scripts/create-default-user.mjs
//
// The password is read from the environment on purpose: it must not be
// committed to the repo. Email and name are fixed below.
//
// Safe to re-run: if the user already exists it reports that and exits
// without changing anything.
// ============================================================

import { createClient } from '@supabase/supabase-js';

const DEFAULT_USER = {
  email: 'contactfardin22@gmail.com',
  fullName: 'Fardin',
};

const url = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const password = process.env.DEFAULT_USER_PASSWORD;

function fail(message) {
  console.error(`✖ ${message}`);
  process.exit(1);
}

if (!url) fail('Set NEXT_PUBLIC_SUPABASE_URL (or SUPABASE_URL).');
if (!serviceKey) fail('Set SUPABASE_SERVICE_ROLE_KEY.');
if (!password) fail('Set DEFAULT_USER_PASSWORD.');
if (password.length < 6) fail('DEFAULT_USER_PASSWORD must be at least 6 characters.');

const admin = createClient(url, serviceKey, {
  auth: { autoRefreshToken: false, persistSession: false },
});

const { data, error } = await admin.auth.admin.createUser({
  email: DEFAULT_USER.email,
  password,
  email_confirm: true,
  user_metadata: { full_name: DEFAULT_USER.fullName },
});

if (error) {
  if (error.code === 'email_exists' || /already (been )?registered|already exists/i.test(error.message)) {
    console.log(`• ${DEFAULT_USER.email} already exists. Nothing changed.`);
    process.exit(0);
  }
  fail(`Could not create ${DEFAULT_USER.email}: ${error.message}`);
}

console.log(`✔ Created ${DEFAULT_USER.email} (${data.user.id}), email already confirmed.`);
