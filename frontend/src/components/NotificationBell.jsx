import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { Bell, Trash2, X } from 'lucide-react';
import { api } from '../lib/api';
import { readCache, writeCache } from '../lib/swrCache';

function timeAgo(iso) {
  if (!iso) return '';
  const diff = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
  if (diff < 60) return 'Just now';
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  return `${Math.floor(diff / 86400)}d ago`;
}

function SwipeableNotificationItem({ item, onOpen, onDismiss }) {
  const startXRef = useRef(0);
  const draggingRef = useRef(false);
  const [offsetX, setOffsetX] = useState(0);
  const [removing, setRemoving] = useState(false);

  const handleTouchStart = (e) => {
    startXRef.current = e.touches[0].clientX;
    draggingRef.current = true;
  };

  const handleTouchMove = (e) => {
    if (!draggingRef.current) return;
    const dx = e.touches[0].clientX - startXRef.current;
    setOffsetX(dx);
  };

  const handleTouchEnd = () => {
    if (!draggingRef.current) return;
    draggingRef.current = false;
    if (Math.abs(offsetX) > 90) {
      setRemoving(true);
      setOffsetX(offsetX > 0 ? 420 : -420);
      setTimeout(() => onDismiss(item.id), 180);
    } else {
      setOffsetX(0);
    }
  };

  const opacity = Math.max(0.15, 1 - Math.abs(offsetX) / 220);

  return (
    <div className="relative overflow-hidden bg-rose-500">
      <div className="pointer-events-none absolute inset-0 flex items-center justify-between px-5 text-white">
        <Trash2 className="h-4 w-4" />
        <Trash2 className="h-4 w-4" />
      </div>
      <div
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
        style={{
          transform: `translateX(${offsetX}px)`,
          opacity,
          transition: draggingRef.current ? 'none' : 'transform 180ms ease, opacity 180ms ease',
        }}
        className={`relative flex items-start gap-2.5 px-4 py-3.5 ${
          item.is_read ? 'bg-white' : 'bg-brand-50/60'
        } ${removing ? 'pointer-events-none' : ''}`}
      >
        <button
          type="button"
          onClick={() => onOpen(item)}
          className="min-w-0 flex-1 text-left"
        >
          <div className="flex items-center gap-2">
            {!item.is_read && (
              <span className="h-2 w-2 shrink-0 rounded-full bg-rose-500" />
            )}
            <p className="truncate text-sm font-bold text-slate-900">{item.title}</p>
          </div>
          {item.body && (
            <p className="mt-0.5 text-xs leading-snug text-slate-600">{item.body}</p>
          )}
          <p className="mt-1 text-[10px] font-medium text-slate-400">{timeAgo(item.created_at)}</p>
        </button>
        <button
          type="button"
          onClick={() => onDismiss(item.id)}
          className="shrink-0 rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-rose-600"
          title="Dismiss"
          aria-label="Dismiss notification"
        >
          <X className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
}

export default function NotificationBell({ compact = false }) {
  const navigate = useNavigate();
  const cached = readCache('notifications_inbox');
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState(() => cached?.results || []);
  const [unread, setUnread] = useState(() => cached?.unread_count || 0);
  const [clearing, setClearing] = useState(false);

  const saveInbox = (list, unreadCount) => {
    setItems(list);
    setUnread(unreadCount);
    writeCache('notifications_inbox', { results: list, unread_count: unreadCount });
  };

  const fetchNotifications = async () => {
    if (!navigator.onLine) return;
    try {
      const { data } = await api.get('/auth/notifications/');
      saveInbox(data.results || [], Number(data.unread_count || 0));
    } catch {
      // keep cached inbox if offline or temporary failure
    }
  };

  useEffect(() => {
    const t = setTimeout(fetchNotifications, 2000);
    const onVisible = () => {
      if (document.visibilityState === 'visible') fetchNotifications();
    };
    const onSwMessage = (ev) => {
      if (ev?.data?.type === 'PUSH_RECEIVED') fetchNotifications();
    };
    document.addEventListener('visibilitychange', onVisible);
    if (navigator.serviceWorker) {
      navigator.serviceWorker.addEventListener('message', onSwMessage);
    }
    return () => {
      clearTimeout(t);
      document.removeEventListener('visibilitychange', onVisible);
      if (navigator.serviceWorker) {
        navigator.serviceWorker.removeEventListener('message', onSwMessage);
      }
    };
  }, []);

  useEffect(() => {
    if (!open) return undefined;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prev;
    };
  }, [open]);

  const handleOpenDrawer = () => {
    setOpen(true);
    fetchNotifications();
    if (unread > 0) {
      api.post('/auth/notifications/mark-read/', {}).catch(() => {});
      saveInbox(
        items.map((n) => ({ ...n, is_read: true })),
        0
      );
    }
  };

  const handleOpenItem = (item) => {
    setOpen(false);
    if (item.url) navigate(item.url);
  };

  const handleDismiss = async (id) => {
    const next = items.filter((n) => n.id !== id);
    const nextUnread = next.filter((n) => !n.is_read).length;
    saveInbox(next, nextUnread);
    try {
      await api.delete(`/auth/notifications/${id}/`);
    } catch {
      fetchNotifications();
    }
  };

  const handleClearAll = async () => {
    if (!items.length) return;
    setClearing(true);
    saveInbox([], 0);
    try {
      await api.delete('/auth/notifications/clear/');
    } catch {
      fetchNotifications();
    } finally {
      setClearing(false);
    }
  };

  const handleMarkAllRead = () => {
    if (unread === 0) return;
    api.post('/auth/notifications/mark-read/', {}).catch(() => {});
    saveInbox(
      items.map((n) => ({ ...n, is_read: true })),
      0
    );
  };

  const todayStr = new Date().toISOString().slice(0, 10);
  const todayItems = items.filter((n) => (n.created_at || '').slice(0, 10) === todayStr);
  const earlierItems = items.filter((n) => (n.created_at || '').slice(0, 10) !== todayStr);

  return (
    <>
      <button
        type="button"
        onClick={handleOpenDrawer}
        className={`relative flex items-center justify-center rounded-xl text-slate-700 transition hover:bg-slate-100 active:scale-95 ${
          compact ? 'h-9 w-9' : 'h-10 w-10 border border-slate-200 bg-white'
        }`}
        aria-label="Notifications"
        title="Notifications"
      >
        <Bell className="h-5 w-5" />
        {unread > 0 && (
          <span className="absolute -right-0.5 -top-0.5 flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-rose-600 px-1 text-[10px] font-bold text-white shadow-sm">
            {unread > 99 ? '99+' : unread}
          </span>
        )}
      </button>

      {open &&
        createPortal(
          <div
            className="fixed inset-0 z-[999] flex items-end justify-center bg-slate-900/45 backdrop-blur-[1px] sm:items-start sm:justify-end sm:p-4"
            onClick={() => setOpen(false)}
          >
            <div
              className="flex max-h-[82vh] w-full flex-col overflow-hidden rounded-t-3xl bg-white pb-[env(safe-area-inset-bottom)] shadow-2xl sm:mt-14 sm:max-w-sm sm:rounded-2xl sm:pb-0"
              onClick={(e) => e.stopPropagation()}
            >
              {/* Mobile drag handle */}
              <div className="flex justify-center pt-2.5 sm:hidden">
                <span className="h-1 w-10 rounded-full bg-slate-200" />
              </div>

              <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3">
                <div>
                  <h2 className="text-base font-bold text-brand-900">Notifications</h2>
                  {items.length > 0 && (
                    <p className="text-[11px] text-slate-400">Swipe left or right to dismiss</p>
                  )}
                </div>
                <div className="flex items-center gap-1.5">
                  {unread > 0 && (
                    <button
                      type="button"
                      onClick={handleMarkAllRead}
                      className="rounded-lg bg-brand-50 px-2.5 py-1.5 text-xs font-bold text-brand-800 hover:bg-brand-100"
                    >
                      Mark read
                    </button>
                  )}
                  {items.length > 0 && (
                    <button
                      type="button"
                      disabled={clearing}
                      onClick={handleClearAll}
                      className="rounded-lg bg-rose-50 px-2.5 py-1.5 text-xs font-bold text-rose-700 hover:bg-rose-100 disabled:opacity-50"
                    >
                      Clear all
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setOpen(false)}
                    className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100"
                    aria-label="Close"
                  >
                    <X className="h-5 w-5" />
                  </button>
                </div>
              </div>

              <div className="flex-1 overflow-y-auto overscroll-contain">
                {items.length === 0 ? (
                  <div className="flex flex-col items-center justify-center px-6 py-14 text-center">
                    <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-slate-100 text-slate-400">
                      <Bell className="h-6 w-6" />
                    </div>
                    <p className="text-sm font-bold text-slate-700">No notifications</p>
                    <p className="mt-1 text-xs text-slate-400">
                      New orders, deliveries, payments & alerts will show here.
                    </p>
                  </div>
                ) : (
                  <div className="divide-y divide-slate-100">
                    {todayItems.length > 0 && (
                      <>
                        <div className="bg-slate-50 px-4 py-1.5 text-[10px] font-bold uppercase tracking-wider text-slate-500">
                          Today ({todayItems.length})
                        </div>
                        {todayItems.map((item) => (
                          <SwipeableNotificationItem
                            key={item.id}
                            item={item}
                            onOpen={handleOpenItem}
                            onDismiss={handleDismiss}
                          />
                        ))}
                      </>
                    )}
                    {earlierItems.length > 0 && (
                      <>
                        <div className="bg-slate-50 px-4 py-1.5 text-[10px] font-bold uppercase tracking-wider text-slate-500">
                          Earlier ({earlierItems.length})
                        </div>
                        {earlierItems.map((item) => (
                          <SwipeableNotificationItem
                            key={item.id}
                            item={item}
                            onOpen={handleOpenItem}
                            onDismiss={handleDismiss}
                          />
                        ))}
                      </>
                    )}
                  </div>
                )}
              </div>
            </div>
          </div>,
          document.body
        )}
    </>
  );
}
