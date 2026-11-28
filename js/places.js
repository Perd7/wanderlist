// Google place search: suggestions while you type, then the details of the place you pick.
import { GOOGLE_PLACES_KEY } from './config.js';
import { reviewTips, formatTips } from './reviews.js';

const BASE = 'https://places.googleapis.com/v1';
const FIELDS = 'id,displayName,formattedAddress,shortFormattedAddress,googleMapsUri,websiteUri,types,primaryType,priceLevel,rating,userRatingCount,reviews';
const PRICE = {
  PRICE_LEVEL_INEXPENSIVE: 1,
  PRICE_LEVEL_MODERATE: 2,
  PRICE_LEVEL_EXPENSIVE: 3,
  PRICE_LEVEL_VERY_EXPENSIVE: 4,
};

const FOOD = new Set([
  'restaurant', 'cafe', 'coffee_shop', 'bar', 'pub', 'wine_bar', 'bakery', 'meal_takeaway', 'meal_delivery',
  'food', 'food_court', 'ice_cream_shop', 'dessert_shop', 'juice_shop', 'tea_house', 'bar_and_grill',
  'steak_house', 'pizzeria', 'bistro', 'diner', 'brewery', 'winery', 'cafeteria', 'deli', 'confectionery',
]);
const ACTIVITY = new Set([
  'amusement_park', 'amusement_center', 'aquarium', 'bowling_alley', 'zoo', 'wildlife_park', 'spa', 'gym',
  'movie_theater', 'water_park', 'golf_course', 'ski_resort', 'adventure_sports_center', 'karaoke',
  'night_club', 'casino', 'tour_agency', 'concert_hall', 'performing_arts_theater', 'opera_house', 'stadium',
  'arena', 'sports_complex', 'sports_activity_location', 'ice_skating_rink', 'go_karting_venue', 'paintball_center',
  'escape_room', 'comedy_club', 'dance_hall', 'event_venue', 'swimming_pool', 'fitness_center', 'yoga_studio',
  'massage', 'skateboard_park', 'cycling_park', 'miniature_golf_course', 'video_arcade', 'planetarium',
]);

export const placesEnabled = () => !!GOOGLE_PLACES_KEY;

export function newSession() {
  return crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2);
}

export function guessType(types = [], primary) {
  const all = [primary, ...types].filter(Boolean);
  if (all.some(t => FOOD.has(t) || t.endsWith('_restaurant'))) return 'restaurant';
  if (all.some(t => ACTIVITY.has(t))) return 'activity';
  return 'place';
}

async function call(url, opts) {
  const res = await fetch(url, opts);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error((body.error && body.error.message) || `Google search failed (${res.status})`);
    err.status = res.status;
    throw err;
  }
  return body;
}

export async function searchPlaces(input, session, signal) {
  const body = await call(`${BASE}/places:autocomplete`, {
    method: 'POST',
    signal,
    headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': GOOGLE_PLACES_KEY },
    body: JSON.stringify({ input, sessionToken: session }),
  });
  return (body.suggestions || [])
    .filter(s => s.placePrediction)
    .slice(0, 6)
    .map(({ placePrediction: p }) => ({
      id: p.placeId,
      main: (p.structuredFormat && p.structuredFormat.mainText && p.structuredFormat.mainText.text) || (p.text && p.text.text) || '',
      sub: (p.structuredFormat && p.structuredFormat.secondaryText && p.structuredFormat.secondaryText.text) || '',
      type: guessType(p.types || []),
    }));
}

// session is optional: pass it when the place was picked from search suggestions.
export async function placeDetails(id, session) {
  const qs = new URLSearchParams({ languageCode: 'en' });
  if (session) qs.set('sessionToken', session);
  const p = await call(`${BASE}/places/${encodeURIComponent(id)}?${qs}`, {
    headers: { 'X-Goog-Api-Key': GOOGLE_PLACES_KEY, 'X-Goog-FieldMask': FIELDS },
  });
  const type = guessType(p.types || [], p.primaryType);
  return {
    googlePlaceId: p.id,
    name: (p.displayName && p.displayName.text) || '',
    address: p.shortFormattedAddress || p.formattedAddress || '',
    mapsUrl: p.googleMapsUri || null,
    website: p.websiteUri || null,
    type,
    price: PRICE[p.priceLevel] || null,
    rating: typeof p.rating === 'number' ? p.rating : null,
    ratingCount: typeof p.userRatingCount === 'number' ? p.userRatingCount : null,
    tips: formatTips(reviewTips(p.reviews || [])) || null,
  };
}
