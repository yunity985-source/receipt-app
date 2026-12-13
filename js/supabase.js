// Supabase への接続（URL と Publishable key は公開前提の値）
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

export const SUPABASE_URL = 'https://wqiqvjajwaadoreiyvav.supabase.co';
export const SUPABASE_KEY = 'sb_publishable_za5kXDHDIAbripRhAXjuuw_KOMOxQ_u';

export const supabase = createClient(SUPABASE_URL, SUPABASE_KEY, {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
});
