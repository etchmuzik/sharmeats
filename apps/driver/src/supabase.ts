import Constants from 'expo-constants';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';

const config = Constants.expoConfig;
const isRiderStaging = config?.android?.package === 'eg.sharmeats.driver.staging' ||
  config?.extra?.riderStaging != null;
const staging = config?.extra?.riderStaging;
const url = isRiderStaging
  ? staging?.url === 'https://pyrncwbdavitwbmnnfds.supabase.co' ? staging.url : undefined
  : process.env.EXPO_PUBLIC_SUPABASE_URL;
const anonKey = isRiderStaging
  ? typeof staging?.anonKey === 'string' ? staging.anonKey : undefined
  : process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY;

let cached: SupabaseClient | null = null;

/**
 * Supabase client for the driver app. Sessions persist via AsyncStorage so a
 * driver stays logged in across restarts (important — they shouldn't re-auth
 * every shift). detectSessionInUrl is off (native, no URL callback).
 */
export function getSupabase(): SupabaseClient {
  if (cached) return cached;
  if (!url || !anonKey) {
    throw new Error(
      'Supabase env not configured. Set EXPO_PUBLIC_SUPABASE_URL and EXPO_PUBLIC_SUPABASE_ANON_KEY.',
    );
  }
  cached = createClient(url, anonKey, {
    auth: {
      storage: AsyncStorage,
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: false,
    },
  });
  return cached;
}

export function isSupabaseConfigured(): boolean {
  return !!url && !!anonKey;
}
