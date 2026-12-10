// lib/push-store.js
// Almacenamiento 100% anónimo de suscripciones Web Push (sin placas ni datos personales)

import crypto from 'node:crypto';

const SUBS_HASH_KEY = 'hnc:push:subscriptions';
const LAST_EVENT_KEY = 'hnc:push:last_event_id';

const memorySubs = new Map();
let memoryLastEventId = '';

function getRedisConfig() {
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
  return url && token ? { url, token } : null;
}

async function redisCommand(commandArray) {
  const cfg = getRedisConfig();
  if (!cfg) return null;

  const res = await fetch(cfg.url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${cfg.token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(commandArray),
  });

  if (!res.ok) {
    throw new Error(`Redis error: ${res.status}`);
  }
  const data = await res.json();
  return data.result;
}

export function hashEndpoint(endpoint) {
  return crypto.createHash('sha256').update(String(endpoint)).digest('hex');
}

export async function savePushSubscription(subscription) {
  const id = hashEndpoint(subscription.endpoint);
  const serialized = JSON.stringify(subscription);

  if (getRedisConfig()) {
    await redisCommand(['HSET', SUBS_HASH_KEY, id, serialized]);
  } else {
    memorySubs.set(id, serialized);
  }
  return id;
}

export async function removePushSubscriptionByEndpoint(endpoint) {
  const id = hashEndpoint(endpoint);
  if (getRedisConfig()) {
    await redisCommand(['HDEL', SUBS_HASH_KEY, id]);
  } else {
    memorySubs.delete(id);
  }
}

export async function getAllPushSubscriptions() {
  if (getRedisConfig()) {
    const rawList = await redisCommand(['HVALS', SUBS_HASH_KEY]);
    if (!Array.isArray(rawList)) return [];
    return rawList
      .map((item) => {
        try {
          return JSON.parse(item);
        } catch {
          return null;
        }
      })
      .filter(Boolean);
  }
  return Array.from(memorySubs.values()).map((item) => JSON.parse(item));
}

export async function getLastBroadcastEventId() {
  if (getRedisConfig()) {
    const val = await redisCommand(['GET', LAST_EVENT_KEY]);
    return val || '';
  }
  return memoryLastEventId;
}

export async function setLastBroadcastEventId(eventId) {
  if (getRedisConfig()) {
    await redisCommand(['SET', LAST_EVENT_KEY, String(eventId)]);
  } else {
    memoryLastEventId = String(eventId);
  }
}
