// Wanderlist settings.
// The publishable key is designed to live inside the app; your data is protected
// by the sign-in and the privacy rules in supabase/setup.sql.

export const SUPABASE_URL = 'https://alnubifwlhztptuyjccz.supabase.co';
export const SUPABASE_KEY = 'sb_publishable_N5QCHR6PVJNcDRO5M3AvzA_qfvKp-KD';

// Google place search. The key only works from the Wanderlist web address (set in Google Cloud).
export const GOOGLE_PLACES_KEY = 'AIzaSyCfUusQQHJ9uQLzD01aQioZwFwWOPbIv9o';

// Symbol used for the price level (e.g. '$' or 'R').
export const CURRENCY = '$';

// How much each score counts toward the overall rating (adds up to 1).
export const WEIGHTS = { food: 0.5, atmosphere: 0.3, service: 0.2 };

// Lock the app again with Face ID after it has been in the background this long.
export const RELOCK_AFTER_MINUTES = 5;
