// Everything that talks to Supabase lives here, so other files stay simple.
import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.58.0/+esm';
import { SUPABASE_URL, SUPABASE_KEY } from './config.js';

export const sb = createClient(SUPABASE_URL, SUPABASE_KEY, {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false },
});

// In-memory copy of what we've loaded. The database is the source of truth.
export const state = { user: null, profiles: [], me: null, settings: null };

export async function loadProfiles() {
  const { data, error } = await sb.from('profiles').select('*').order('sort_order');
  if (error) throw error;
  state.profiles = data;
  state.me = data.find((p) => p.user_id === state.user.id) || null;
}

export async function loadSettings() {
  let { data, error } = await sb.from('user_settings').select('*').eq('user_id', state.user.id).maybeSingle();
  if (error) throw error;
  if (!data) {
    const ins = await sb.from('user_settings').insert({ user_id: state.user.id }).select().single();
    if (ins.error) throw ins.error;
    data = ins.data;
  }
  state.settings = data;
}

// Settings belong to one login only (row-level security enforces this too).
export async function saveSettings(patch) {
  const { data, error } = await sb
    .from('user_settings')
    .update({ ...patch, updated_at: new Date().toISOString() })
    .eq('user_id', state.user.id)
    .select()
    .single();
  if (error) throw error;
  state.settings = data;
}

// Saves only if nobody changed the profile since we loaded it.
// If someone did, we throw a "conflict" error instead of overwriting their change.
export async function saveProfile(profile, patch) {
  const { data, error } = await sb
    .from('profiles')
    .update(patch)
    .eq('id', profile.id)
    .eq('version', profile.version)
    .select();
  if (error) throw error;
  if (!data.length) {
    const e = new Error('conflict');
    e.conflict = true;
    throw e;
  }
  const i = state.profiles.findIndex((p) => p.id === profile.id);
  state.profiles[i] = data[0];
  if (data[0].user_id === state.user.id) state.me = data[0];
  return data[0];
}

// Live updates: when the other phone changes something, we hear about it.
export function subscribe(onChange) {
  return sb
    .channel('household')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'profiles' }, async () => {
      try { await loadProfiles(); onChange('profiles'); } catch (e) { /* offline: will refresh later */ }
    })
    .subscribe();
}
