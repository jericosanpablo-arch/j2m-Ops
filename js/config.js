/* Shared database (Supabase). Leave both values empty to keep all data in this browser only.

   Project URL:      Supabase dashboard > Project Settings > API (looks like https://abcdefgh.supabase.co)
   Publishable key:  same page (starts with "sb_publishable_", or the older "anon" key starting with "eyJ")

   These two values are safe to publish. The database checks every request itself and only answers
   people on the member list (see supabase/setup.sql).
   NEVER put the secret key or the service_role key here. */
window.J2M_CONFIG = {
  supabaseUrl: '',
  supabaseKey: '',
};
