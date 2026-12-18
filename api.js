// Supabase Auth, Database, Private Storage & Edge Function AI client
// Pinned @supabase/supabase-js@2.120.1

const SUPABASE_URL = 'https://ejvtqymqxwasdcsgnpwq.supabase.co';
const SUPABASE_KEY = 'sb_publishable_buv5_XSpF8IK16VnsQsAWQ_n4NU-6Js';
const SDK_URL = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.120.1/+esm';

let sb = null;
const signedUrlCache = new Map(); // path -> { url, exp }

export async function getClient() {
  if (sb) return sb;
  const mod = await import(SDK_URL);
  sb = mod.createClient(SUPABASE_URL, SUPABASE_KEY, {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: true
    }
  });
  return sb;
}

// -------- Auth --------

export async function getCurrentUser() {
  const client = await getClient();
  const { data } = await client.auth.getSession();
  return data?.session?.user || null;
}

export async function onAuthChange(cb) {
  const client = await getClient();
  return client.auth.onAuthStateChange((_event, session) => {
    cb(session?.user || null);
  });
}

export async function signInEmail(email, password) {
  const client = await getClient();
  const { data, error } = await client.auth.signInWithPassword({
    email: email.trim(),
    password
  });
  if (error) throw error;
  return data.user;
}

export async function signUpEmail(email, password) {
  const client = await getClient();
  const { data, error } = await client.auth.signUp({
    email: email.trim(),
    password
  });
  if (error) throw error;
  return data;
}

export async function signOut() {
  const client = await getClient();
  signedUrlCache.clear();
  await client.auth.signOut();
}

// -------- Storage (Private bucket: wardrobe-images) --------

export async function uploadItemImage(userId, itemId, blob) {
  const client = await getClient();
  const ext = blob.type === 'image/jpeg' ? 'jpg' : blob.type === 'image/png' ? 'png' : 'webp';
  const path = `${userId}/${itemId}.${ext}`;
  const { error } = await client.storage
    .from('wardrobe-images')
    .upload(path, blob, {
      contentType: blob.type || 'image/webp',
      upsert: true
    });
  if (error) throw error;
  signedUrlCache.delete(path);
  return path;
}

export async function deleteStoragePaths(paths) {
  const clean = (paths || []).filter(Boolean);
  if (!clean.length) return;
  const client = await getClient();
  await client.storage.from('wardrobe-images').remove(clean);
  clean.forEach((p) => signedUrlCache.delete(p));
}

export async function resolveImageUrls(paths) {
  const now = Date.now();
  const result = {};
  const missing = [];

  for (const p of paths) {
    if (!p) continue;
    const cached = signedUrlCache.get(p);
    if (cached && cached.exp > now + 60_000) {
      result[p] = cached.url;
    } else {
      missing.push(p);
    }
  }

  if (missing.length) {
    const client = await getClient();
    const { data, error } = await client.storage
      .from('wardrobe-images')
      .createSignedUrls(missing, 3600);
    if (!error && Array.isArray(data)) {
      const exp = now + 45 * 60 * 1000;
      for (const row of data) {
        if (row.path && row.signedUrl) {
          signedUrlCache.set(row.path, { url: row.signedUrl, exp });
          result[row.path] = row.signedUrl;
        }
      }
    }
  }

  return result;
}

// -------- Wardrobe Items --------

const ITEM_COLUMNS =
  'id, user_id, name, category, subcategory, colors, color_hex, styles, seasons, warmth, occasions, comfort, fit, notes, image_path, original_image_path, polished_image_data, image_path_2, polished_image_data_2, needs_polish, in_laundry, laundry_since, wear_count, wears_since_wash, max_wears, last_worn_at, favorite, created_at, updated_at';

export async function fetchItems() {
  const client = await getClient();
  const { data, error } = await client
    .from('wardrobe_items')
    .select(ITEM_COLUMNS)
    .order('created_at', { ascending: false });
  if (error) throw error;
  return data || [];
}

export async function createItem(itemRow) {
  const client = await getClient();
  const { data, error } = await client
    .from('wardrobe_items')
    .insert(itemRow)
    .select(ITEM_COLUMNS)
    .single();
  if (error) throw error;
  return data;
}

export async function updateItem(id, patch) {
  const client = await getClient();
  const { data, error } = await client
    .from('wardrobe_items')
    .update(patch)
    .eq('id', id)
    .select(ITEM_COLUMNS)
    .single();
  if (error) throw error;
  return data;
}

export async function deleteItem(item) {
  const client = await getClient();
  const { error } = await client.from('wardrobe_items').delete().eq('id', item.id);
  if (error) throw error;
  await deleteStoragePaths([item.image_path, item.original_image_path, item.image_path_2]);
}

export async function clearAllLaundry(userId) {
  const client = await getClient();
  const { error } = await client
    .from('wardrobe_items')
    .update({ in_laundry: false, laundry_since: null, wears_since_wash: 0 })
    .eq('user_id', userId)
    .eq('in_laundry', true);
  if (error) throw error;
}

export async function markItemsWorn(items) {
  const client = await getClient();
  const now = new Date().toISOString();
  const autoLaundered = [];

  await Promise.all(
    items.map(async (it) => {
      const nextWearCount = (it.wear_count || 0) + 1;
      const maxWears = Number(it.max_wears ?? 2);
      const nextSinceWash = (it.wears_since_wash || 0) + 1;
      const shouldWash = maxWears > 0 && nextSinceWash >= maxWears;

      const patch = {
        wear_count: nextWearCount,
        wears_since_wash: nextSinceWash,
        last_worn_at: now
      };
      if (shouldWash) {
        patch.in_laundry = true;
        patch.laundry_since = now;
        autoLaundered.push(it.name);
      }
      const { error } = await client.from('wardrobe_items').update(patch).eq('id', it.id);
      if (error) throw error;
    })
  );

  return autoLaundered;
}

// -------- Outfits --------

export async function fetchOutfits() {
  const client = await getClient();
  const { data, error } = await client
    .from('wardrobe_outfits')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(40);
  if (error) throw error;
  return data || [];
}

export async function saveOutfit(outfitRow) {
  const client = await getClient();
  const { data, error } = await client
    .from('wardrobe_outfits')
    .insert(outfitRow)
    .select('*')
    .single();
  if (error) throw error;
  return data;
}

export async function deleteOutfit(id) {
  const client = await getClient();
  const { error } = await client.from('wardrobe_outfits').delete().eq('id', id);
  if (error) throw error;
}

// -------- Profile & Wishlist --------

export async function fetchProfile(userId) {
  const client = await getClient();
  const { data, error } = await client
    .from('wardrobe_profiles')
    .select('*')
    .eq('user_id', userId)
    .maybeSingle();
  if (error) throw error;
  return (
    data || {
      user_id: userId,
      city: 'Бат-Ям',
      lat: 32.0171,
      lon: 34.7454,
      style_notes: '',
      style_profile: {},
      pinterest_style_dna: {},
      preferred_stores: ['ASOS'],
      wishlist: []
    }
  );
}

export async function upsertProfile(profileRow) {
  const client = await getClient();
  const { data, error } = await client
    .from('wardrobe_profiles')
    .upsert(profileRow, { onConflict: 'user_id' })
    .select('*')
    .single();
  if (error) throw error;
  return data;
}

// -------- Outfit Feedback & Learned Style Rules --------

export async function fetchStyleRules() {
  const client = await getClient();
  const { data, error } = await client
    .from('wardrobe_style_rules')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(200);
  if (error) return [];
  return data || [];
}

export async function saveStyleRule(ruleRow) {
  const client = await getClient();
  const { data, error } = await client
    .from('wardrobe_style_rules')
    .insert(ruleRow)
    .select('*')
    .single();
  if (error) throw error;
  return data;
}

export async function saveOutfitFeedback(fbRow) {
  const client = await getClient();
  const { data, error } = await client
    .from('wardrobe_feedback')
    .insert(fbRow)
    .select('*')
    .single();
  if (error) throw error;
  return data;
}

// -------- Edge Function: wardrobe-ai --------

async function invokeAI(payload) {
  const client = await getClient();
  const { data, error } = await client.functions.invoke('wardrobe-ai', {
    body: payload
  });
  if (error) {
    throw new Error(error.message || 'Ошибка соединения с ИИ-стилистом');
  }
  return data || {};
}

export async function pingAI() {
  try {
    return await invokeAI({ action: 'ping' });
  } catch (err) {
    return { ok: false, has_ai_key: false, error: err.message };
  }
}

export async function analyzeItemAI(imageBase64, mimeType) {
  return await invokeAI({
    action: 'analyze_item',
    image_base64: imageBase64,
    mime_type: mimeType
  });
}

export async function studioPhotoAI(imageBase64, mimeType, itemHint) {
  return await invokeAI({
    action: 'studio_photo',
    image_base64: imageBase64,
    mime_type: mimeType,
    item_hint: itemHint
  });
}

export async function suggestOutfitsAI(params) {
  return await invokeAI({
    action: 'suggest_outfits',
    ...params
  });
}

export async function shopIdeasAI(params) {
  return await invokeAI({
    action: 'shop_ideas',
    ...params
  });
}
