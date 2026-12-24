import { api } from './api';

function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; i += 1) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

export function isPushSupported() {
  return (
    typeof window !== 'undefined' &&
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window
  );
}

export async function getPushState() {
  if (!isPushSupported()) {
    return { supported: false, configured: false, permission: 'unsupported', subscribed: false };
  }
  const permission = Notification.permission;
  let configured = false;
  try {
    const { data } = await api.get('/auth/push/vapid-key/');
    configured = Boolean(data?.configured && data?.public_key);
  } catch {
    configured = false;
  }
  let subscribed = false;
  try {
    const reg = await navigator.serviceWorker.getRegistration('/sw.js') || await navigator.serviceWorker.ready;
    if (reg?.pushManager) {
      const existing = await reg.pushManager.getSubscription();
      subscribed = Boolean(existing);
    }
  } catch {
    subscribed = false;
  }
  return { supported: true, configured, permission, subscribed };
}

export async function enablePushNotifications() {
  if (!isPushSupported()) {
    throw new Error('This browser does not support push notifications.');
  }
  const { data } = await api.get('/auth/push/vapid-key/');
  if (!data?.configured || !data?.public_key) {
    throw new Error('Server VAPID keys are not configured yet.');
  }
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') {
    throw new Error(
      permission === 'denied'
        ? 'Notifications are blocked in browser settings.'
        : 'Notification permission was not granted.'
    );
  }
  await navigator.serviceWorker.register('/sw.js');
  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (!sub) {
    sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(data.public_key),
    });
  }
  const json = sub.toJSON();
  await api.post('/auth/push/subscribe/', {
    endpoint: json.endpoint,
    keys: json.keys,
  });
  return true;
}

export async function disablePushNotifications() {
  if (!isPushSupported()) return;
  try {
    const reg = await navigator.serviceWorker.getRegistration('/sw.js') || await navigator.serviceWorker.ready;
    const sub = await reg?.pushManager?.getSubscription();
    if (sub) {
      await api.post('/auth/push/unsubscribe/', { endpoint: sub.endpoint }).catch(() => {});
      await sub.unsubscribe();
    } else {
      await api.post('/auth/push/unsubscribe/', {}).catch(() => {});
    }
  } catch {
    // ignore cleanup error
  }
}

export async function sendTestNotification() {
  const { data } = await api.post('/auth/push/test/');
  return data;
}
