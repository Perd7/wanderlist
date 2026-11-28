// Talks to Supabase (the online database). Also includes a "demo" mode with
// sample data so the app can be tried without signing in: add ?demo to the address.
import { SUPABASE_URL, SUPABASE_KEY } from './config.js';

export const isDemo = new URLSearchParams(location.search).has('demo');

const SUPABASE_LIB = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm';
const URL_CACHE_KEY = 'wl.urls';
const URL_LIFETIME = 7 * 24 * 3600; // seconds

function uuid() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map(x => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

function check({ data, error }) {
  if (error) throw error;
  return data;
}

class SupabaseBackend {
  constructor(sb) {
    this.sb = sb;
    this.user = null;
    try { this.urlCache = JSON.parse(localStorage.getItem(URL_CACHE_KEY) || '{}'); } catch { this.urlCache = {}; }
  }

  async getUser() {
    const { data } = await this.sb.auth.getSession();
    this.user = data.session ? data.session.user : null;
    return this.user;
  }

  onAuthChange(cb) {
    this.sb.auth.onAuthStateChange((_event, session) => {
      this.user = session ? session.user : null;
      cb(this.user);
    });
  }

  async signIn(email, password) {
    const data = check(await this.sb.auth.signInWithPassword({ email, password }));
    this.user = data.user;
    return data.user;
  }

  async signOut() {
    await this.sb.auth.signOut();
    this.user = null;
    localStorage.removeItem(URL_CACHE_KEY);
    this.urlCache = {};
  }

  async loadAll() {
    const t = name => this.sb.from(name).select('*');
    const [profiles, places, visits, reviews, photos] = await Promise.all([
      t('profiles'), t('places'), t('visits'), t('reviews'), t('photos'),
    ]);
    return {
      profiles: check(profiles), places: check(places), visits: check(visits),
      reviews: check(reviews), photos: check(photos),
    };
  }

  async createProfile(name) {
    check(await this.sb.from('profiles').insert({ id: this.user.id, display_name: name }));
  }

  async renameProfile(name) {
    check(await this.sb.from('profiles').update({ display_name: name }).eq('id', this.user.id));
  }

  async savePlace(fields, id) {
    const run = f => (id
      ? this.sb.from('places').update(f).eq('id', id).select().single()
      : this.sb.from('places').insert(f).select().single());
    let res = await run(fields);
    // If the database update for the place search hasn't been run yet, save without the new fields.
    if (res.error && /website_url|maps_url|google_place_id|tips|google_rating/.test(res.error.message || '')) {
      const { website_url, maps_url, google_place_id, tips, google_rating, google_rating_count, ...rest } = fields;
      res = await run(rest);
    }
    return check(res);
  }

  // Asks the "find-menu" helper in Supabase for a working menu link. Returns null if none found.
  async findMenu(website) {
    try {
      const { data, error } = await this.sb.functions.invoke('find-menu', { body: { website } });
      if (error) return null;
      return (data && data.menu_url) || null;
    } catch {
      return null;
    }
  }

  async removeFiles(paths) {
    for (let i = 0; i < paths.length; i += 100) {
      const chunk = paths.slice(i, i + 100);
      if (chunk.length) await this.sb.storage.from('photos').remove(chunk);
    }
  }

  async deletePlace(id, filePaths) {
    await this.removeFiles(filePaths);
    check(await this.sb.from('places').delete().eq('id', id));
  }

  async createVisit(placeId, date) {
    return check(await this.sb.from('visits').insert({ place_id: placeId, visit_date: date }).select().single());
  }

  async updateVisit(id, fields) {
    check(await this.sb.from('visits').update(fields).eq('id', id));
  }

  async deleteVisit(id, filePaths) {
    await this.removeFiles(filePaths);
    check(await this.sb.from('visits').delete().eq('id', id));
  }

  async saveReview(visitId, fields) {
    check(await this.sb.from('reviews').upsert(
      { visit_id: visitId, author_id: this.user.id, ...fields },
      { onConflict: 'visit_id,author_id' },
    ));
  }

  async deleteReview(id) {
    check(await this.sb.from('reviews').delete().eq('id', id));
  }

  async uploadPhoto({ placeId, visitId, kind, full, thumb, width, height }) {
    const id = uuid();
    const path = `${placeId}/${id}.jpg`;
    const thumbPath = `${placeId}/${id}_t.jpg`;
    const bucket = this.sb.storage.from('photos');
    const opts = { contentType: 'image/jpeg', cacheControl: '31536000', upsert: false };
    check(await bucket.upload(path, full, opts));
    check(await bucket.upload(thumbPath, thumb, opts));
    return check(await this.sb.from('photos').insert({
      id, place_id: placeId, visit_id: visitId || null, kind, path, thumb_path: thumbPath, width, height,
    }).select().single());
  }

  async deletePhoto(photo) {
    await this.removeFiles([photo.path, photo.thumb_path]);
    check(await this.sb.from('photos').delete().eq('id', photo.id));
  }

  // Returns { path: url } for the given storage paths, re-using cached links.
  async signedUrls(paths) {
    const now = Date.now();
    const out = {};
    const missing = [];
    for (const p of paths) {
      const c = this.urlCache[p];
      if (c && c.e - now > 24 * 3600 * 1000) out[p] = c.u;
      else missing.push(p);
    }
    for (let i = 0; i < missing.length; i += 100) {
      const chunk = missing.slice(i, i + 100);
      const res = await this.sb.storage.from('photos').createSignedUrls(chunk, URL_LIFETIME);
      if (res.error) continue;
      for (const r of res.data || []) {
        if (r.signedUrl && r.path) {
          out[r.path] = r.signedUrl;
          this.urlCache[r.path] = { u: r.signedUrl, e: now + URL_LIFETIME * 1000 };
        }
      }
    }
    if (missing.length) {
      try { localStorage.setItem(URL_CACHE_KEY, JSON.stringify(this.urlCache)); } catch { /* full */ }
    }
    return out;
  }
}

// ---------------------------------------------------------------------------
// Demo mode: everything lives in memory and resets when the page reloads.

class DemoBackend {
  constructor() {
    const J = 'demo-jacques', E = 'demo-este';
    const daysAgo = n => new Date(Date.now() - n * 864e5).toISOString();
    const dateAgo = n => daysAgo(n).slice(0, 10);
    this.users = { [J]: { id: J, email: 'jacques@demo' }, [E]: { id: E, email: 'este@demo' } };
    this.user = this.users[J];
    this.files = {};
    const place = (o) => ({
      id: uuid(), address: null, price_level: null, wish_note: null, done: false, me_too: false,
      cover_path: null, menu_url: null, website_url: null, maps_url: null, google_place_id: null, tips: null, google_rating: null, google_rating_count: null, created_by: o.owner_id, updated_by: o.owner_id,
      created_at: daysAgo(o.age || 1), updated_at: daysAgo(o.age || 1), ...o,
    });
    const p1 = place({ owner_id: J, name: 'The Olive Tree', type: 'restaurant', address: '12 Long Street, Cape Town', price_level: 2, done: true, age: 40, updated_by: E, wish_note: 'Pieter said the lamb is amazing.' });
    const p2 = place({ owner_id: J, name: 'Table Mountain cableway', type: 'activity', address: 'Tafelberg Road, Cape Town', price_level: 2, me_too: true, age: 30 });
    const p3 = place({ owner_id: J, name: 'Kirstenbosch Gardens', type: 'place', address: 'Rhodes Drive, Newlands', price_level: 1, age: 20 });
    const p4 = place({ owner_id: J, name: 'Sushi Box', type: 'restaurant', price_level: 3, age: 5 });
    const p5 = place({ owner_id: E, name: 'La Petite Ferme', type: 'restaurant', address: 'Franschhoek Pass Road, Franschhoek', price_level: 4, age: 25, wish_note: 'For our anniversary?' });
    const p6 = place({ owner_id: E, name: 'Hot air balloon ride', type: 'activity', address: 'Paarl', price_level: 4, age: 15, me_too: true });
    const p7 = place({ owner_id: E, name: 'Boulders Beach penguins', type: 'place', address: 'Simon\'s Town', price_level: 1, done: true, age: 60 });
    const v1 = { id: uuid(), place_id: p1.id, visit_date: dateAgo(12), created_by: J, created_at: daysAgo(12) };
    const v2 = { id: uuid(), place_id: p7.id, visit_date: dateAgo(50), created_by: E, created_at: daysAgo(50) };
    this.db = {
      profiles: [
        { id: J, display_name: 'Jacques', created_at: daysAgo(90) },
        { id: E, display_name: 'EstÃ©', created_at: daysAgo(90) },
      ],
      places: [p1, p2, p3, p4, p5, p6, p7],
      visits: [v1, v2],
      reviews: [
        { id: uuid(), visit_id: v1.id, author_id: J, food: 5, atmosphere: 4, service: 4, would_go_again: true, notes: 'Lamb shank was incredible. Get the malva pudding.', created_at: daysAgo(12), updated_at: daysAgo(12) },
        { id: uuid(), visit_id: v1.id, author_id: E, food: 4, atmosphere: 5, service: 3, would_go_again: true, notes: 'Lovely courtyard. Service was a bit slow.', created_at: daysAgo(11), updated_at: daysAgo(11) },
        { id: uuid(), visit_id: v2.id, author_id: E, food: null, atmosphere: 5, service: null, would_go_again: true, notes: 'Go early before the crowds.', created_at: daysAgo(50), updated_at: daysAgo(50) },
      ],
      photos: [],
    };
  }

  async getUser() { return this.user; }
  onAuthChange(cb) { this.authCb = cb; }
  async signIn() { return this.user; }
  async signOut() { this.user = null; if (this.authCb) this.authCb(null); }
  switchUser() {
    this.user = this.user.id === 'demo-jacques' ? this.users['demo-este'] : this.users['demo-jacques'];
    return this.user;
  }
  async wait() { return new Promise(r => setTimeout(r, 120)); }
  touch(placeId) {
    const p = this.db.places.find(x => x.id === placeId);
    if (p) { p.updated_by = this.user.id; p.updated_at = new Date().toISOString(); }
  }

  async loadAll() {
    await this.wait();
    return JSON.parse(JSON.stringify(this.db));
  }
  async createProfile(name) { this.db.profiles.push({ id: this.user.id, display_name: name, created_at: new Date().toISOString() }); }
  async renameProfile(name) { this.db.profiles.find(p => p.id === this.user.id).display_name = name; }

  async savePlace(fields, id) {
    await this.wait();
    if (id) {
      const p = this.db.places.find(x => x.id === id);
      Object.assign(p, fields);
      this.touch(id);
      return { ...p };
    }
    const now = new Date().toISOString();
    const p = {
      id: uuid(), address: null, price_level: null, wish_note: null, done: false, me_too: false,
      cover_path: null, menu_url: null, website_url: null, maps_url: null, google_place_id: null, tips: null, google_rating: null, google_rating_count: null, created_by: this.user.id, updated_by: this.user.id,
      created_at: now, updated_at: now, ...fields,
    };
    this.db.places.push(p);
    return { ...p };
  }
  async deletePlace(id) {
    await this.wait();
    const visitIds = this.db.visits.filter(v => v.place_id === id).map(v => v.id);
    this.db.reviews = this.db.reviews.filter(r => !visitIds.includes(r.visit_id));
    this.db.visits = this.db.visits.filter(v => v.place_id !== id);
    this.db.photos = this.db.photos.filter(p => p.place_id !== id);
    this.db.places = this.db.places.filter(p => p.id !== id);
  }
  async createVisit(placeId, date) {
    await this.wait();
    const v = { id: uuid(), place_id: placeId, visit_date: date, created_by: this.user.id, created_at: new Date().toISOString() };
    this.db.visits.push(v);
    this.touch(placeId);
    return { ...v };
  }
  async updateVisit(id, fields) {
    const v = this.db.visits.find(x => x.id === id);
    Object.assign(v, fields);
    this.touch(v.place_id);
  }
  async deleteVisit(id) {
    const v = this.db.visits.find(x => x.id === id);
    this.db.reviews = this.db.reviews.filter(r => r.visit_id !== id);
    this.db.photos = this.db.photos.filter(p => p.visit_id !== id);
    this.db.visits = this.db.visits.filter(x => x.id !== id);
    if (v) this.touch(v.place_id);
  }
  async saveReview(visitId, fields) {
    await this.wait();
    const now = new Date().toISOString();
    let r = this.db.reviews.find(x => x.visit_id === visitId && x.author_id === this.user.id);
    if (r) Object.assign(r, fields, { updated_at: now });
    else {
      r = { id: uuid(), visit_id: visitId, author_id: this.user.id, food: null, atmosphere: null, service: null, would_go_again: null, notes: null, created_at: now, updated_at: now, ...fields };
      this.db.reviews.push(r);
    }
    const v = this.db.visits.find(x => x.id === visitId);
    if (v) this.touch(v.place_id);
  }
  async deleteReview(id) {
    const r = this.db.reviews.find(x => x.id === id);
    this.db.reviews = this.db.reviews.filter(x => x.id !== id);
    const v = r && this.db.visits.find(x => x.id === r.visit_id);
    if (v) this.touch(v.place_id);
  }
  async uploadPhoto({ placeId, visitId, kind, full, thumb, width, height }) {
    await this.wait();
    const id = uuid();
    const path = `${placeId}/${id}.jpg`;
    const thumbPath = `${placeId}/${id}_t.jpg`;
    this.files[path] = URL.createObjectURL(full);
    this.files[thumbPath] = URL.createObjectURL(thumb);
    const row = { id, place_id: placeId, visit_id: visitId || null, kind, path, thumb_path: thumbPath, width, height, uploaded_by: this.user.id, created_at: new Date().toISOString() };
    this.db.photos.push(row);
    this.touch(placeId);
    return { ...row };
  }
  async deletePhoto(photo) {
    this.db.photos = this.db.photos.filter(p => p.id !== photo.id);
    this.touch(photo.place_id);
  }
  async signedUrls(paths) {
    const out = {};
    for (const p of paths) if (this.files[p]) out[p] = this.files[p];
    return out;
  }
  async findMenu() {
    // The demo has no menu finder; real menu links are only looked up when signed in.
    await new Promise(r => setTimeout(r, 600));
    return null;
  }
}

export async function createBackend() {
  if (isDemo) return new DemoBackend();
  const { createClient } = await import(SUPABASE_LIB);
  const sb = createClient(SUPABASE_URL, SUPABASE_KEY, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false, storageKey: 'wl.auth' },
  });
  return new SupabaseBackend(sb);
}
